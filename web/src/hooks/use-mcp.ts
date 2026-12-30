import { useCallback, useState } from "react";
import { getDefaultStore } from "jotai";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteJSON, fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { recordFeatureUsed, setFeatureConfigured } from "@/lib/telemetry-features";
import { getGatewayClient } from "@/lib/gateway-client";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { runtime } from "@/lib/runtime";
import type {
  DiscoverLocalMcpResult,
  ResolvedMcpServerPayload,
} from "@/lib/tauri-bridge-parts/mcp-discovery";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { wireProfile, withProfileQuery } from "@/lib/session-profile";
import { gwSessionIdAtom } from "@/stores/chat";
import { activeProfileAtom } from "@/stores/ui";
import {
  McpEnabledResponse,
  McpServer,
  McpServerCreate,
  McpServersFullResponse,
  McpTestResult,
  MutationOkResponse,
} from "@hermes/protocol";

// 桌面版的 MCP 管理直接打官方上游接口 /api/mcp/*（增删改 / 启停 / 测试）。
// v1.0 内核不再带官方目录（/api/mcp/catalog 为空、安装返回 410），这里不再请求。
// 与只读的 fork 端点 /api/mcp-servers（health 面板用）相互独立。

const SERVERS_KEY = "mcp-servers-full";
const LOCAL_DISCOVERY_KEY = "mcp-local-discovery";

export type McpServerCreatePayload = McpServerCreate & {
  bearer_token?: string;
};

export function buildMcpCreatePayload(
  resolved: ResolvedMcpServerPayload,
): McpServerCreatePayload {
  const name = resolved.name.trim();
  if (resolved.transport === "http") {
    const body: McpServerCreatePayload = {
      name,
      url: resolved.url?.trim(),
    };
    const token = resolved.bearerToken?.trim();
    if (resolved.auth === "header") {
      if (token && token.toLowerCase() !== "bearer") {
        body.auth = "header";
        body.bearer_token = token;
      }
    } else if (resolved.auth) {
      body.auth = resolved.auth;
    }
    return body;
  }

  const body: McpServerCreatePayload = {
    name,
    command: resolved.command?.trim(),
  };
  if (resolved.args && resolved.args.length > 0) body.args = resolved.args;
  if (resolved.env && Object.keys(resolved.env).length > 0) body.env = resolved.env;
  return body;
}

const mcpPath = (name: string, suffix = "", profile?: string) =>
  withProfileQuery(`/api/mcp/servers/${encodeURIComponent(name)}${suffix}`, profile);

export function createMcpServer(
  body: McpServerCreatePayload,
  profile?: string,
): Promise<McpServer> {
  return postJSON(withProfileQuery("/api/mcp/servers", profile), body, McpServer);
}

// GET /api/mcp/servers — 完整服务列表（env 已脱敏）。queryKey 含 profile，
// 与 use-mcp-servers / use-profiles 的 profile-aware 失效保持一致。
export function useMcpServersFull() {
  const profile = useActiveProfileName();
  return useQuery<McpServer[]>({
    queryKey: [SERVERS_KEY, profile],
    queryFn: async ({ signal }) => {
      const r = await fetchJSON(
        withProfileQuery("/api/mcp/servers", profile),
        { signal },
        McpServersFullResponse,
      );
      return r.servers;
    },
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useAddMcpServer() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<McpServer, Error, McpServerCreatePayload>({
    mutationFn: (body) => createMcpServer(body, profile),
    onSuccess: () => {
      recordFeatureUsed("mcp");
      return qc.invalidateQueries({ queryKey: [SERVERS_KEY] });
    },
  });
}

export function useInvalidateMcpServers() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: [SERVERS_KEY] }), [qc]);
}

export function useLocalMcpDiscovery() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  const [rescanning, setRescanning] = useState(false);

  const bridge = typeof window !== "undefined" ? window.hermesDesktop?.mcpDiscovery : undefined;
  const supported = Boolean(bridge) && !runtime.isRemote();

  const query = useQuery<DiscoverLocalMcpResult>({
    queryKey: [LOCAL_DISCOVERY_KEY, profile],
    queryFn: () => bridge!.discover(false),
    enabled: supported,
    staleTime: 20_000,
    gcTime: CONFIG_GC_TIME_MS,
    retry: false,
  });

  const rescan = useCallback(async (): Promise<DiscoverLocalMcpResult | null> => {
    const activeBridge =
      typeof window !== "undefined" ? window.hermesDesktop?.mcpDiscovery : undefined;
    if (!activeBridge || runtime.isRemote()) return null;
    setRescanning(true);
    try {
      const fresh = await activeBridge.discover(true);
      qc.setQueryData([LOCAL_DISCOVERY_KEY, profile], fresh);
      return fresh;
    } finally {
      setRescanning(false);
    }
  }, [profile, qc]);

  const enabled = supported && query.data?.enabled === true;

  return {
    supported,
    enabled,
    isolated: query.data?.isolated === true,
    servers: enabled ? (query.data?.servers ?? []) : [],
    warnings: enabled ? (query.data?.warnings ?? []) : [],
    isLoading: supported && query.isLoading,
    isRescanning: rescanning,
    hasScanned: supported && query.isFetched,
    error: query.error,
    rescan,
  };
}

export function useRemoveMcpServer() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<MutationOkResponse, Error, string>({
    mutationFn: (name) => deleteJSON(mcpPath(name, "", profile), undefined, MutationOkResponse),
    onSuccess: () => qc.invalidateQueries({ queryKey: [SERVERS_KEY] }),
  });
}

export interface SetMcpEnabledInput {
  name: string;
  enabled: boolean;
}

export function useSetMcpEnabled() {
  const qc = useQueryClient();
  const profile = useActiveProfileName();
  return useMutation<McpEnabledResponse, Error, SetMcpEnabledInput>({
    mutationFn: ({ name, enabled }) =>
      putJSON(mcpPath(name, "/enabled", profile), { enabled }, McpEnabledResponse),
    onSuccess: (_res, vars) => {
      if (vars.enabled) recordFeatureUsed("mcp");
      else setFeatureConfigured("mcp", false);
      return qc.invalidateQueries({ queryKey: [SERVERS_KEY] });
    },
  });
}

// 测试连接：后端连服务、列工具、断开。OAuth 服务会在这里触发浏览器授权。
// 不进 query 缓存——结果由调用方按服务名自行存。
export function useTestMcpServer() {
  const profile = useActiveProfileName();
  return useMutation<McpTestResult, Error, string>({
    mutationFn: (name) => postJSON(mcpPath(name, "/test", profile), {}, McpTestResult),
  });
}

export interface ReloadMcpResult {
  status: string;
  message?: string;
}

// 触发官方 reload.mcp（WS JSON-RPC，无 REST 版）。增删改 / 启停后调用即可让改动
// 即时生效：handler 内部全局 shutdown_mcp_servers() + discover_mcp_tools()，再刷新
// 当前会话的工具快照。settings 页通常没有活跃会话，session_id 传空字符串即触发
// 全局重连，下次会话自然用上新配置。confirm:true 跳过会话级确认门。
export async function reloadMcp(profileOverride?: string): Promise<ReloadMcpResult> {
  const store = getDefaultStore();
  const sessionId = store.get(gwSessionIdAtom) ?? "";
  const profile = wireProfile(profileOverride ?? store.get(activeProfileAtom));
  return getGatewayClient().request<ReloadMcpResult>("reload.mcp", {
    session_id: sessionId,
    confirm: true,
    ...(profile ? { profile } : {}),
  });
}
