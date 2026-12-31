import { useQuery, type QueryClient } from "@tanstack/react-query";
import { resolveSessionIdAliases } from "@/lib/session-map";
import { getUiTurnStats, type UiTurnStats } from "@/lib/ui-store";

const EMPTY_TURN_STATS: UiTurnStats[] = [];
export const TURN_STATS_STALE_TIME_MS = 60_000;

async function fetchSessionTurnStats(taskId: string, profile?: string): Promise<UiTurnStats[]> {
  const aliases = resolveSessionIdAliases(taskId, { includeExpired: true });
  const results = await Promise.all(aliases.map((id) => getUiTurnStats(id, profile)));
  const deduped = new Map<string, UiTurnStats>();
  results.flat().forEach((stat) => deduped.set(stat.id, stat));
  return Array.from(deduped.values()).sort(
    (a, b) =>
      (a.completedAt ?? a.createdAt ?? 0) - (b.completedAt ?? b.createdAt ?? 0) ||
      (a.createdAt ?? 0) - (b.createdAt ?? 0) ||
      a.id.localeCompare(b.id),
  );
}

// 本地 ui-store 的回合统计（TTFT、耗时、tokens）。挂在 TanStack Query 上是
// 为了缓存：旧实现每次切会话都先 setState([]) 再异步 IPC 回填，统计栏总在
// 消息渲染之后才 pop-in，造成一次额外重排。缓存后重访会话时统计与消息同帧
// 渲染。统计只在 message.complete 时写入 ui-store，60s staleTime 不会丢新值
// ——当前回合的实时统计走 runtime 消息自带的 metadata，不依赖这里。
export function useSessionTurnStats(taskId: string | undefined, profile?: string): UiTurnStats[] {
  const owner = profile?.trim() || undefined;
  const query = useQuery<UiTurnStats[]>({
    queryKey: ["ui-turn-stats", owner ?? "", taskId],
    enabled: !!taskId,
    staleTime: TURN_STATS_STALE_TIME_MS,
    queryFn: () => fetchSessionTurnStats(taskId!, owner),
  });
  return query.data ?? EMPTY_TURN_STATS;
}

export function prefetchSessionTurnStats(
  qc: QueryClient,
  taskId: string | undefined,
  profile?: string,
): void {
  if (!taskId) return;
  const owner = profile?.trim() || undefined;
  void qc.prefetchQuery({
    queryKey: ["ui-turn-stats", owner ?? "", taskId],
    queryFn: () => fetchSessionTurnStats(taskId, owner),
    staleTime: TURN_STATS_STALE_TIME_MS,
  });
}
