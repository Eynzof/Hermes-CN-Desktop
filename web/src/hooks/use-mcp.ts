import { getDefaultStore } from "jotai";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { deleteJSON, fetchJSON, postJSON, putJSON } from "@/lib/transport";
import { getGatewayClient } from "@/lib/gateway-client";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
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

const mcpPath = (name: string, suffix = "", profile?: string) =>
  withProfileQuery(`/api/mcp/servers/${encodeURIComponent(name)}${suffix}`, profile);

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
  return useMutation<McpServer, Error, McpServerCreate>({
    mutationFn: (body) =>
      postJSON(withProfileQuery("/api/mcp/servers", profile), body, McpServer),
    onSuccess: () => qc.invalidateQueries({ queryKey: [SERVERS_KEY] }),
  });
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
    onSuccess: () => qc.invalidateQueries({ queryKey: [SERVERS_KEY] }),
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
