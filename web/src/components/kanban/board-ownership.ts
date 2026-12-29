import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { hashKey, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  $boardSlug,
  boardsKey,
  evictBoardCaches,
  fetchBoards,
  getBoardEpoch,
  invalidateBoardLifetime,
  subscribeBoardLifetime,
  useKanbanScope,
} from "@/lib/kanban/api";
import { useAtomValue } from "@/lib/kanban/store";
import type { BoardsResponse } from "@/lib/kanban/types";

export interface BoardOwnershipSnapshot {
  boardSlug: string;
  gen: number;
  epoch: number;
}

export interface KanbanBoardOwnership {
  /** 解析后的具体看板 slug（'' 表示尚未解析）。 */
  boardSlug: string;
  /** 该看板当前仍存在于 `/boards` 列表里。 */
  boardPresent: boolean;
  /** 该看板 slug 的生命周期代次（看板移除/归档/同 slug 重导入递增）。 */
  boardEpoch: number;
  /** 单调递增的归属代次：切板、看板从 `/boards` 消失、同 slug 重导入或卸载均推进。 */
  ownershipGen: number;
  /** 仅在切板或看板消失/重导入时推进（用于清空选中态与抽屉，不含首次加载）。 */
  resetGen: number;
  boardsIsError: boolean;
  /** 确认/写前捕获归属快照；卸载、无具体 slug 或不在 `/boards` 列表中时返回 null。 */
  capture: () => BoardOwnershipSnapshot | null;
  /** 校验组件仍在挂载、目标看板仍在 `/boards` 且归属代次未变。 */
  isValid: (snapshot: BoardOwnershipSnapshot) => boolean;
  isMounted: () => boolean;
}

interface OwnershipState {
  gen: number;
  resetGen: number;
  slug: string;
  wasPresent: boolean;
  present: boolean;
  mounted: boolean;
}

function resolveOwnership(
  explicitSlug: string,
  selectedSlug: string,
  data: BoardsResponse | undefined,
): { slug: string; present: boolean } {
  const slug = explicitSlug || selectedSlug || data?.current?.trim() || "";
  const present = Boolean(
    slug && Array.isArray(data?.boards) && data.boards.some((meta) => meta.slug === slug),
  );
  return { slug, present };
}

function applyOwnershipTransition(
  state: OwnershipState,
  nextSlug: string,
  nextPresent: boolean,
): { genBumped: boolean; resetBumped: boolean } {
  let genBumped = false;
  let resetBumped = false;
  if (state.slug && nextSlug !== state.slug) {
    state.gen += 1;
    state.resetGen += 1;
    genBumped = true;
    resetBumped = true;
  } else if (state.slug && nextSlug === state.slug && state.wasPresent && !nextPresent) {
    // 当前选中的看板从 /boards 消失：推进代次，即使稍后以同 slug 重导入也不会放行旧确认。
    state.gen += 1;
    state.resetGen += 1;
    genBumped = true;
    resetBumped = true;
  } else if (state.slug && nextSlug === state.slug && !state.wasPresent && nextPresent) {
    state.gen += 1;
    genBumped = true;
  }
  state.slug = nextSlug;
  state.wasPresent = nextPresent;
  state.present = nextPresent;
  return { genBumped, resetBumped };
}

/**
 * 统一看板归属代次守卫（供 Board / SelectionBar / TaskDrawer 共享）：
 * 既绑定具体 `boardSlug`，也通过单调 `ownershipGen` + 同步监听 QueryCache/`$boardSlug`/生命周期事件
 * 识别「看板消失后又同 slug 重导入」（并立即驱逐该 slug 的 board/task/log 缓存与挂起 /dispatch）与组件卸载。
 */
export function useKanbanBoardOwnership(
  explicitBoardSlug?: string,
  parentOwnership?: KanbanBoardOwnership,
): KanbanBoardOwnership {
  const qc = useQueryClient();
  const scope = useKanbanScope();
  const selectedSlug = useAtomValue($boardSlug);
  const boardsQuery = useQuery({
    enabled: !parentOwnership,
    queryKey: boardsKey(scope),
    queryFn: fetchBoards,
    staleTime: 30_000,
  });

  const explicitTrimmed = explicitBoardSlug?.trim() ?? "";
  const explicitRef = useRef(explicitTrimmed);
  explicitRef.current = explicitTrimmed;

  const local = resolveOwnership(explicitTrimmed, selectedSlug.trim(), boardsQuery.data);
  const candidateSlug = parentOwnership ? parentOwnership.boardSlug : local.slug;
  const boardPresent = parentOwnership ? parentOwnership.boardPresent : local.present;

  const stateRef = useRef<OwnershipState>({
    gen: 1,
    resetGen: 0,
    slug: candidateSlug,
    wasPresent: boardPresent,
    present: boardPresent,
    mounted: true,
  });
  const seenSlugsRef = useRef<Set<string>>(
    new Set(Array.isArray(boardsQuery.data?.boards) ? boardsQuery.data.boards.map((b) => b.slug) : []),
  );
  const hasLoadedBoardsRef = useRef<boolean>(Array.isArray(boardsQuery.data?.boards));
  const handlingLocalInvalidationRef = useRef(false);
  const [syncedGen, setSyncedGen] = useState(1);
  const [syncedResetGen, setSyncedResetGen] = useState(0);

  if (!parentOwnership) {
    applyOwnershipTransition(stateRef.current, candidateSlug, boardPresent);
  }

  useEffect(() => {
    stateRef.current.mounted = true;
    return () => {
      stateRef.current.mounted = false;
      stateRef.current.gen += 1;
    };
  }, []);

  useEffect(() => {
    if (parentOwnership) return;
    const key = boardsKey(scope);
    const targetHash = hashKey(key);

    const reconcileBoardsList = (data: BoardsResponse | undefined, removedEvent = false) => {
      if (removedEvent) {
        if (seenSlugsRef.current.size > 0) {
          handlingLocalInvalidationRef.current = true;
          try {
            for (const goneSlug of seenSlugsRef.current) {
              invalidateBoardLifetime(goneSlug);
              evictBoardCaches(qc, scope, goneSlug);
            }
          } finally {
            handlingLocalInvalidationRef.current = false;
          }
          seenSlugsRef.current = new Set();
        }
        hasLoadedBoardsRef.current = false;
        return;
      }
      if (!Array.isArray(data?.boards)) return;
      const nextSlugs = new Set(data.boards.map((meta) => meta.slug));
      if (hasLoadedBoardsRef.current) {
        handlingLocalInvalidationRef.current = true;
        try {
          for (const prevSlug of seenSlugsRef.current) {
            if (!nextSlugs.has(prevSlug)) {
              invalidateBoardLifetime(prevSlug);
              evictBoardCaches(qc, scope, prevSlug);
            }
          }
          for (const addedSlug of nextSlugs) {
            if (!seenSlugsRef.current.has(addedSlug)) {
              evictBoardCaches(qc, scope, addedSlug);
            }
          }
        } finally {
          handlingLocalInvalidationRef.current = false;
        }
      }
      seenSlugsRef.current = nextSlugs;
      hasLoadedBoardsRef.current = true;
    };

    const sync = (data: BoardsResponse | undefined, removedEvent = false) => {
      reconcileBoardsList(data, removedEvent);
      const next = resolveOwnership(explicitRef.current, $boardSlug.get().trim(), data);
      const { genBumped, resetBumped } = applyOwnershipTransition(stateRef.current, next.slug, next.present);
      if (stateRef.current.mounted) {
        if (genBumped) setSyncedGen(stateRef.current.gen);
        if (resetBumped) setSyncedResetGen(stateRef.current.resetGen);
      }
    };

    sync(qc.getQueryData<BoardsResponse>(key));

    const unsubCache = qc.getQueryCache().subscribe((event) => {
      if (event.query.queryHash !== targetHash) return;
      if (event.type === "removed") {
        sync(undefined, true);
      } else if (event.type === "updated" || event.type === "added") {
        sync(event.query.state.data as BoardsResponse | undefined);
      }
    });
    const unsubSlug = $boardSlug.listen(() => {
      sync(qc.getQueryData<BoardsResponse>(key));
    });
    const unsubLifetime = subscribeBoardLifetime((invalidatedSlug) => {
      if (handlingLocalInvalidationRef.current) return;
      if (stateRef.current.slug && stateRef.current.slug === invalidatedSlug) {
        stateRef.current.gen += 1;
        stateRef.current.resetGen += 1;
        if (stateRef.current.mounted) {
          setSyncedGen(stateRef.current.gen);
          setSyncedResetGen(stateRef.current.resetGen);
        }
      }
    });

    return () => {
      unsubCache();
      unsubSlug();
      unsubLifetime();
    };
  }, [parentOwnership, qc, scope]);

  const parentRef = useRef(parentOwnership);
  parentRef.current = parentOwnership;

  const capture = useCallback((): BoardOwnershipSnapshot | null => {
    if (!stateRef.current.mounted) return null;
    if (parentRef.current) return parentRef.current.capture();
    const cur = stateRef.current;
    if (!cur.slug || !cur.present) return null;
    return { boardSlug: cur.slug, gen: cur.gen, epoch: getBoardEpoch(cur.slug) };
  }, []);

  const isValid = useCallback((snapshot: BoardOwnershipSnapshot): boolean => {
    if (!stateRef.current.mounted) return false;
    if (parentRef.current) return parentRef.current.isValid(snapshot);
    const cur = stateRef.current;
    return (
      cur.present &&
      cur.slug === snapshot.boardSlug &&
      cur.gen === snapshot.gen &&
      getBoardEpoch(snapshot.boardSlug) === snapshot.epoch
    );
  }, []);

  const isMounted = useCallback((): boolean => {
    if (!stateRef.current.mounted) return false;
    return parentRef.current ? parentRef.current.isMounted() : true;
  }, []);

  const ownershipGen = parentOwnership
    ? parentOwnership.ownershipGen
    : Math.max(stateRef.current.gen, syncedGen);
  const resetGen = parentOwnership
    ? parentOwnership.resetGen
    : Math.max(stateRef.current.resetGen, syncedResetGen);
  const boardEpoch = parentOwnership ? parentOwnership.boardEpoch : getBoardEpoch(candidateSlug);
  const boardsIsError = parentOwnership ? parentOwnership.boardsIsError : boardsQuery.isError;

  return useMemo<KanbanBoardOwnership>(
    () => ({
      boardSlug: candidateSlug,
      boardPresent,
      boardEpoch,
      ownershipGen,
      resetGen,
      boardsIsError,
      capture,
      isValid,
      isMounted,
    }),
    [boardEpoch, boardPresent, boardsIsError, candidateSlug, capture, isMounted, isValid, ownershipGen, resetGen],
  );
}
