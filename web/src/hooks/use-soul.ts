import { useQuery, type QueryClient } from "@tanstack/react-query";
import { fetchJSON } from "@/lib/transport";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { ProfileSoulResponse } from "@hermes/protocol";
import { soulApiPath } from "@/lib/soul-commit";

// 后端 CONTEXT_FILE_MAX_CHARS：SOUL.md 超出此长度会在注入系统提示词时被截断
// （是软上限，写入本身不会被拒绝）。
export const SOUL_CHAR_LIMIT = 20_000;

// 60s 内重访直接渲染缓存，不再每次进页都阻塞在「加载人格中…」等一次 RTT。
// 人格页打开期间另外按 pollMs 轮询 + 回到窗口时重拉，用来发现外部修改。
export const SOUL_STALE_TIME_MS = 60_000;

function fetchSoul(profile: string, signal?: AbortSignal) {
  return fetchJSON(soulApiPath(profile), { signal }, ProfileSoulResponse);
}

// SOUL.md 按档案（profile）存储，端点把档案名放在 URL path 里，
// 因此这里显式带上当前激活档案名（含 "default"，后端可正确解析）。
// 写入统一走 lib/soul-commit 的 writeSoulWithHistory（会记录版本历史）。
export function useSoul(options: { profile?: string; pollMs?: number } = {}) {
  const active = useActiveProfileName();
  const profile = options.profile ?? active;
  return useQuery<ProfileSoulResponse>({
    queryKey: ["soul", profile],
    queryFn: ({ signal }) => fetchSoul(profile, signal),
    staleTime: SOUL_STALE_TIME_MS,
    refetchInterval: options.pollMs,
    refetchOnWindowFocus: options.pollMs ? "always" : true,
  });
}

// 配置侧栏 hover 人格入口时预取，点进页面时数据已在缓存或在途。
export function prefetchSoul(qc: QueryClient, profile: string): void {
  void qc.prefetchQuery({
    queryKey: ["soul", profile],
    queryFn: ({ signal }) => fetchSoul(profile, signal),
    staleTime: SOUL_STALE_TIME_MS,
  });
}
