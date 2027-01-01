import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { CodingAgentsCheckResult } from "@hermes/protocol";
import { isDemoMode } from "@/demo/flag";
import { runtime } from "@/lib/runtime";
import { raceAbort } from "@/lib/transport";

const CODING_AGENTS_CHECK_KEY = ["desktop-coding-agents-check"] as const;

export function hasCodingAgentsBridge(): boolean {
  return (
    typeof window !== "undefined" &&
    (runtime.platform !== "web" || isDemoMode()) &&
    Boolean(window.hermesDesktop?.codingAgentsCheck)
  );
}

/** 编程 Agent CLI 检测；桌面壳与浏览器 Demo 模式均通过 hermesDesktop 桥接返回结果。 */
export function useCodingAgentsCheck() {
  return useQuery<CodingAgentsCheckResult>({
    queryKey: CODING_AGENTS_CHECK_KEY,
    queryFn: ({ signal }) => raceAbort(window.hermesDesktop!.codingAgentsCheck!(), signal),
    enabled: hasCodingAgentsBridge(),
    staleTime: 10_000,
    refetchInterval: 60_000,
  });
}

export function useRefreshCodingAgents() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: CODING_AGENTS_CHECK_KEY });
}
