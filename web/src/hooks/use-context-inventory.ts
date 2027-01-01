import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MutationOkResponse, ToolsetsResponse, type ToolsetInfo } from "@hermes/protocol";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { withProfileQuery, wireProfile } from "@/lib/session-profile";
import {
  fetchContextInventory,
  fetchContextItemText,
  type ContextInventoryState,
} from "@/lib/context-inventory";
import { fetchJSON, putJSON } from "@/lib/transport";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import { trackToolsetConfigured } from "@/lib/telemetry-hooks";

/** 弹层要看哪个对话、在那里能做什么。由放输入框的页面提供。 */
export interface ContextInspector {
  /** 缓存用的键：换了对话就是另一份数据。 */
  key: string;
  /** 同一个对话重新取数时加一，取数期间继续显示上一份，不闪。 */
  revision?: number;
  /** 打开弹层时才调用；没有可看的对话时返回 null。 */
  resolveSession: () => Promise<string | null>;
  /** 对话属于别的档案时的档案名；当前档案不填。 */
  profile?: string;
  /** 立即压缩；新对话不提供。 */
  onCompress?: () => Promise<void>;
  /** 开关或阈值改过之后：新对话页要换掉已经提前准备好的那个会话，数字才会跟着变。 */
  onSettingsChanged?: () => void;
}

export const CONTEXT_INVENTORY_KEY = "context-inventory";

/**
 * 只在弹层打开时取数，不跟着每个 token 重算：打开时取一次，回复结束再取一次。
 * 内核还在准备时每秒再问一次，关掉弹层就停。
 */
export function useContextInventory(inspector: ContextInspector, open: boolean, busy: boolean) {
  const qc = useQueryClient();
  const wasOpenRef = useRef(false);
  useEffect(() => {
    if (open && !wasOpenRef.current) recordFeatureUsed("model_context");
    wasOpenRef.current = open;
  }, [open]);
  const query = useQuery<ContextInventoryState>({
    queryKey: [CONTEXT_INVENTORY_KEY, inspector.key, inspector.revision ?? 0],
    queryFn: async () => {
      const sessionId = await inspector.resolveSession();
      return sessionId ? fetchContextInventory(sessionId, inspector.profile) : { status: "empty" };
    },
    enabled: open,
    retry: false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchInterval: (current) => (current.state.data?.status === "building" ? 1_000 : false),
  });
  const previousLoad = useRef({ busy, key: inspector.key });
  useEffect(() => {
    if (previousLoad.current.key === inspector.key && previousLoad.current.busy && !busy && open) {
      void qc.invalidateQueries({ queryKey: [CONTEXT_INVENTORY_KEY, inspector.key] }, { cancelRefetch: false });
    }
    previousLoad.current = { busy, key: inspector.key };
  }, [busy, inspector.key, open, qc]);
  const last = useRef<{ key: string; state: ContextInventoryState } | null>(null);
  if (query.data?.status === "ready") last.current = { key: inspector.key, state: query.data };
  const pending = !query.data || query.data.status === "building";
  const previous = last.current?.key === inspector.key ? last.current.state : undefined;
  return {
    state: pending && previous && !query.isError ? previous : query.data,
    isError: query.isError,
    refetch: query.refetch,
  };
}

/** 一项的原文。可能有隐私，关掉就从内存里丢掉。 */
export function useContextItemText(sessionId: string, item: string | null, profile?: string | null) {
  return useQuery({
    queryKey: ["context-item-text", profile, sessionId, item],
    queryFn: () => fetchContextItemText(sessionId, item!, wireProfile(profile)),
    enabled: Boolean(item),
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useToolsets(enabled: boolean, profile?: string) {
  const active = useActiveProfileName();
  const effective = profile?.trim() || active;
  return useQuery<ToolsetInfo[]>({
    queryKey: ["toolsets", effective],
    queryFn: ({ signal }) =>
      fetchJSON(withProfileQuery("/api/tools/toolsets", effective), { signal }, ToolsetsResponse),
    enabled,
    retry: false,
    staleTime: 60_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useToggleToolset(profile?: string) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const effective = profile?.trim() || active;
  return useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      putJSON(
        withProfileQuery(`/api/tools/toolsets/${encodeURIComponent(name)}`, effective),
        { enabled, ...(profile ? { profile } : {}) },
        MutationOkResponse,
      ),
    onSuccess: (_res, vars) => {
      trackToolsetConfigured(vars.name, vars.enabled);
      void qc.invalidateQueries({ queryKey: ["config"] });
      return qc.invalidateQueries({ queryKey: ["toolsets"] });
    },
  });
}

/** 自动压缩在用到窗口的百分之几时开始。只写这一个键。 */
export function useSaveCompressionThreshold(profile?: string) {
  const qc = useQueryClient();
  const active = useActiveProfileName();
  const effective = profile?.trim() || active;
  return useMutation({
    mutationFn: (percent: number) =>
      putJSON(
        withProfileQuery("/api/config", effective),
        { config: { compression: { threshold: percent / 100 } }, ...(profile ? { profile } : {}) },
        MutationOkResponse,
      ),
    onSuccess: () => {
      recordFeatureUsed("model_context");
      return qc.invalidateQueries({ queryKey: ["config"] });
    },
  });
}
