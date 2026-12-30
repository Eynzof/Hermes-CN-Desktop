import { useCallback, useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { SubagentTranscriptRow } from "@hermes/protocol";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
import { isMethodUnsupportedError } from "@/lib/message-actions";
import { attachmentGeneration } from "@/lib/session-map";
import { requestSubagentTail, requestSubagentTranscript } from "@/lib/subagent-rpc";
import { gwConnectionAtom } from "@/stores/chat";

export interface UseSubagentTranscriptOptions {
  sessionId?: string | null;
  subagentId?: string | null;
  ownerProfile?: string | null;
  enabled?: boolean;
  /** When true, gently polls incremental cursor updates while visible & connected. */
  running?: boolean;
  limit?: number;
  pollIntervalMs?: number;
}

export interface SubagentTranscriptRefreshOptions {
  /** Skip setting `loading: true` and preserve already-loaded earlier pages when possible. */
  quiet?: boolean;
}

export interface SubagentTranscriptState {
  rows: SubagentTranscriptRow[];
  nextCursor: string | null;
  /** True when earlier pages can be loaded on demand via `loadMore()` (finished transcripts > limit). */
  hasMore: boolean;
  loadingMore: boolean;
  available: boolean;
  running: boolean;
  /** Explicit `running` boolean reported by Core's `session.transcript`, or null before first response. */
  authoritativeRunning: boolean | null;
  childSessionId: string | null;
  tailText: string;
  tailTruncated: boolean;
  source: "transcript" | "tail" | "none";
  loading: boolean;
  error: string | null;
  /** True when `error` originated from `loadMore()` pagination rather than initial/tail refresh. */
  loadMoreError?: boolean;
  refresh: (options?: SubagentTranscriptRefreshOptions) => Promise<void>;
  /** Loads the next older page when `hasMore` is true; resolves `true` iff new rows were prepended. */
  loadMore: () => Promise<boolean>;
}

const DEFAULT_POLL_MS = 3_000;
const DEFAULT_LIMIT = 200;

type TranscriptOrder = "oldest" | "latest";
type FetchMode = "initial" | "incremental" | "older" | "tail_refresh";

// Latch unsupported `session.transcript(subagent_id)` per gateway attachment generation
// so running polls on older backends go straight to `subagent.tail` (1 RPC instead of 2).
let unsupportedTranscriptGen: number | null = null;

export function __resetSubagentTranscriptUnsupportedLatchForTests(): void {
  unsupportedTranscriptGen = null;
}

function transcriptRowDedupKey(row: SubagentTranscriptRow): string | null {
  if (typeof row.row_id !== "number") return null;
  return `${row.row_kind ?? "message"}:${row.row_id}:${row.tool_call_id ?? ""}`;
}

function mergePrependedRows(
  older: readonly SubagentTranscriptRow[],
  existing: readonly SubagentTranscriptRow[],
): SubagentTranscriptRow[] {
  if (older.length === 0) return existing as SubagentTranscriptRow[];
  if (existing.length === 0) return [...older];
  const existingKeys = new Set<string>();
  for (const row of existing) {
    const key = transcriptRowDedupKey(row);
    if (key !== null) existingKeys.add(key);
  }
  const uniqueOlder =
    existingKeys.size > 0
      ? older.filter((row) => {
          const key = transcriptRowDedupKey(row);
          return key === null || !existingKeys.has(key);
        })
      : older;
  return [...uniqueOlder, ...existing];
}

function mergeLatestTailRows(
  existing: readonly SubagentTranscriptRow[],
  incoming: readonly SubagentTranscriptRow[],
): { rows: SubagentTranscriptRow[]; overlapped: boolean } {
  if (incoming.length === 0) {
    return { rows: existing as SubagentTranscriptRow[], overlapped: existing.length > 0 };
  }
  if (existing.length === 0) {
    return { rows: [...incoming], overlapped: false };
  }

  let minIncomingRowId = Number.POSITIVE_INFINITY;
  const incomingKeys = new Set<string>();
  for (const row of incoming) {
    if (typeof row.row_id === "number" && row.row_id < minIncomingRowId) {
      minIncomingRowId = row.row_id;
    }
    const key = transcriptRowDedupKey(row);
    if (key !== null) incomingKeys.add(key);
  }

  let maxExistingRowId = Number.NEGATIVE_INFINITY;
  for (const row of existing) {
    if (typeof row.row_id === "number" && row.row_id > maxExistingRowId) {
      maxExistingRowId = row.row_id;
    }
  }

  // Require real row_id overlap (`minIncomingRowId <= maxExistingRowId`); if the latest
  // window jumped ahead by more than `limit` rows or rotated, replace cleanly without
  // stitching a silent middle gap.
  if (
    !Number.isFinite(minIncomingRowId) ||
    !Number.isFinite(maxExistingRowId) ||
    minIncomingRowId > maxExistingRowId
  ) {
    return { rows: [...incoming], overlapped: false };
  }

  const keptEarlier = existing.filter((row) => {
    if (typeof row.row_id !== "number") return false;
    const key = transcriptRowDedupKey(row);
    if (row.row_id < minIncomingRowId) {
      return key === null || !incomingKeys.has(key);
    }
    if (row.row_id === minIncomingRowId && row.row_kind === "compaction") {
      return key === null || !incomingKeys.has(key);
    }
    return false;
  });

  return {
    rows: keptEarlier.length > 0 ? [...keptEarlier, ...incoming] : [...incoming],
    overlapped: true,
  };
}

/**
 * Reusable subagent transcript hook shared by H272 and H273.
 * Fetches structured conversation rows from `session.transcript({ session_id, subagent_id })`,
 * with automatic fallback (and per-connection unsupported latch) to `subagent.tail`.
 *
 * - Freshly running children load with `order: "oldest"` for forward incremental cursor polling.
 * - Finished children (and completion catch-up on `running: true -> false`) use `order: "latest"`
 *   so the final answer (>200 rows included) is immediately visible and earlier pages load via `loadMore()`.
 * - Resumed children (`running: false -> true`, e.g. `subagent.continue`) stay in `"latest"` tail mode
 *   so >200-row transcripts never reset back to `[1..200]` or lose already-loaded earlier pages.
 */
export function useSubagentTranscript({
  sessionId,
  subagentId,
  ownerProfile,
  enabled = true,
  running = false,
  limit = DEFAULT_LIMIT,
  pollIntervalMs = DEFAULT_POLL_MS,
}: UseSubagentTranscriptOptions): SubagentTranscriptState {
  const connectionState = useAtomValue(gwConnectionAtom);
  const [rows, setRows] = useState<SubagentTranscriptRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pageOrder, setPageOrder] = useState<TranscriptOrder>(() =>
    running ? "oldest" : "latest",
  );
  const [available, setAvailable] = useState(false);
  const [wireRunning, setWireRunning] = useState(running);
  const [authoritativeRunning, setAuthoritativeRunning] = useState<boolean | null>(null);
  const [childSessionId, setChildSessionId] = useState<string | null>(null);
  const [tailText, setTailText] = useState("");
  const [tailTruncated, setTailTruncated] = useState(false);
  const [source, setSource] = useState<"transcript" | "tail" | "none">("none");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState(false);

  const rowsRef = useRef<SubagentTranscriptRow[]>([]);
  const cursorRef = useRef<string | null>(null);
  const loadedOlderPagesRef = useRef(false);
  const pageOrderRef = useRef<TranscriptOrder>(running ? "oldest" : "latest");
  const reqSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingCatchUpRef = useRef(false);
  const runningRef = useRef(running);
  runningRef.current = running;
  const prevRunningRef = useRef(running);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
      inFlightRef.current = false;
      pendingCatchUpRef.current = false;
    };
  }, []);

  useEffect(() => {
    reqSeqRef.current += 1;
    inFlightRef.current = false;
    pendingCatchUpRef.current = false;
    cursorRef.current = null;
    loadedOlderPagesRef.current = false;
    rowsRef.current = [];
    const initialOrder: TranscriptOrder = runningRef.current ? "oldest" : "latest";
    pageOrderRef.current = initialOrder;
    prevRunningRef.current = runningRef.current;
    setPageOrder(initialOrder);
    setRows([]);
    setNextCursor(null);
    setAvailable(false);
    setWireRunning(runningRef.current);
    setAuthoritativeRunning(null);
    setChildSessionId(null);
    setTailText("");
    setTailTruncated(false);
    setSource("none");
    setLoading(false);
    setLoadingMore(false);
    setError(null);
    setLoadMoreError(false);
  }, [sessionId, subagentId, ownerProfile]);

  const fetchOnce = useCallback(
    async (
      mode: FetchMode,
      options?: { quiet?: boolean; forceOrder?: TranscriptOrder },
    ): Promise<boolean> => {
      const sid = sessionId?.trim();
      const childId = subagentId?.trim();
      if (!enabled || !sid || !childId || connectionState !== "open") return false;

      // Avoid overlapping incremental polls starving slow remote responses (>3s).
      // If the child finished (`running` already false) while an initial load is still in-flight,
      // arm one quiet `order: "latest"` catch-up right after the in-flight request settles.
      if ((mode === "incremental" || mode === "tail_refresh") && inFlightRef.current) {
        if (!runningRef.current) pendingCatchUpRef.current = true;
        return false;
      }
      if (mode === "older") {
        if (inFlightRef.current || pageOrderRef.current !== "latest" || !cursorRef.current) {
          return false;
        }
      }

      const seq = (reqSeqRef.current += 1);
      inFlightRef.current = true;
      if (mode === "initial" && !options?.quiet) setLoading(true);
      if (mode === "older") setLoadingMore(true);
      setError(null);
      setLoadMoreError(false);

      const order: TranscriptOrder =
        mode === "tail_refresh"
          ? "latest"
          : mode === "initial"
            ? (options?.forceOrder ?? (runningRef.current ? "oldest" : "latest"))
            : pageOrderRef.current;
      if (mode === "initial" || mode === "tail_refresh") {
        pageOrderRef.current = order;
        setPageOrder(order);
      }

      const currentGen = attachmentGeneration();
      const transcriptUnsupported = unsupportedTranscriptGen === currentGen;

      try {
        if (transcriptUnsupported) {
          if (mode === "older") {
            setLoadingMore(false);
            return false;
          }
          const tail = await requestSubagentTail(sid, childId, ownerProfile);
          if (!mountedRef.current || reqSeqRef.current !== seq) return false;
          setWireRunning(runningRef.current);
          if (tail.available) {
            setAvailable(true);
            setTailText(tail.text ?? "");
            setTailTruncated(Boolean(tail.truncated));
            setSource("tail");
          } else {
            setAvailable(false);
            setTailText("");
            setTailTruncated(false);
            setSource("none");
          }
          setLoading(false);
          setLoadingMore(false);
          return false;
        }

        const result = await requestSubagentTranscript(sid, childId, {
          cursor:
            mode === "initial" || mode === "tail_refresh" ? undefined : cursorRef.current,
          limit,
          order,
          profile: ownerProfile,
        });
        if (!mountedRef.current || reqSeqRef.current !== seq) return false;

        if (typeof result.running === "boolean") {
          setAuthoritativeRunning(result.running);
        }

        if (result.available === false) {
          if (mode === "older") {
            cursorRef.current = null;
            setNextCursor(null);
            setLoadingMore(false);
            return false;
          }
          const tail = await requestSubagentTail(sid, childId, ownerProfile).catch(() => null);
          if (!mountedRef.current || reqSeqRef.current !== seq) return false;
          setWireRunning(result.running ?? runningRef.current);
          setChildSessionId(result.child_session_id ?? null);
          if (tail?.available) {
            setAvailable(true);
            setTailText(tail.text ?? "");
            setTailTruncated(Boolean(tail.truncated));
            setSource("tail");
          } else {
            setAvailable(false);
            setTailText("");
            setTailTruncated(false);
            setSource("none");
          }
          setLoading(false);
          setLoadingMore(false);
          return false;
        }

        const incomingRows = result.rows ?? [];
        const nextCur = result.next_cursor ?? null;
        let prependedRows = false;
        if (mode === "older") {
          const prevLen = rowsRef.current.length;
          const merged = mergePrependedRows(incomingRows, rowsRef.current);
          loadedOlderPagesRef.current = true;
          rowsRef.current = merged;
          setRows(merged);
          cursorRef.current = nextCur;
          setNextCursor(nextCur);
          prependedRows = merged.length > prevLen;
        } else if (mode === "tail_refresh") {
          // Real Core always returns `reset: true` when `cursor` is omitted; determine
          // continuity by real `row_id` overlap instead of branching on `result.reset`.
          const merged = mergeLatestTailRows(rowsRef.current, incomingRows);
          rowsRef.current = merged.rows;
          setRows(merged.rows);
          if (!merged.overlapped) {
            loadedOlderPagesRef.current = false;
            cursorRef.current = nextCur;
            setNextCursor(nextCur);
          } else if (!loadedOlderPagesRef.current) {
            cursorRef.current = nextCur;
            setNextCursor(nextCur);
          }
        } else if (mode === "initial" || result.reset) {
          loadedOlderPagesRef.current = false;
          rowsRef.current = incomingRows;
          setRows(incomingRows);
          cursorRef.current = nextCur;
          setNextCursor(nextCur);
        } else {
          const nextRows = [...rowsRef.current, ...incomingRows];
          rowsRef.current = nextRows;
          setRows(nextRows);
          cursorRef.current = nextCur;
          setNextCursor(nextCur);
        }
        setAvailable(true);
        setWireRunning(result.running ?? runningRef.current);
        setChildSessionId(result.child_session_id ?? null);
        setSource("transcript");
        setLoading(false);
        setLoadingMore(false);
        return prependedRows;
      } catch (transcriptErr) {
        if (!mountedRef.current || reqSeqRef.current !== seq) return false;
        if (!transcriptUnsupported && isMethodUnsupportedError(transcriptErr)) {
          unsupportedTranscriptGen = currentGen;
        }
        // Fallback to subagent.tail when session.transcript(subagent_id) is unavailable on older Core.
        if (!transcriptUnsupported && mode !== "older") {
          try {
            const tail = await requestSubagentTail(sid, childId, ownerProfile);
            if (!mountedRef.current || reqSeqRef.current !== seq) return false;
            if (tail.available) {
              setAvailable(true);
              setTailText(tail.text ?? "");
              setTailTruncated(Boolean(tail.truncated));
              setSource("tail");
              setLoading(false);
              setLoadingMore(false);
              return false;
            }
          } catch {
            // Preserve original transcript error below if tail also fails.
          }
        }
        if (!mountedRef.current || reqSeqRef.current !== seq) return false;
        setError(transcriptErr instanceof Error ? transcriptErr.message : String(transcriptErr));
        setLoadMoreError(mode === "older");
        setLoading(false);
        setLoadingMore(false);
        return false;
      } finally {
        if (reqSeqRef.current === seq) {
          inFlightRef.current = false;
          if (
            pendingCatchUpRef.current &&
            mountedRef.current &&
            enabled &&
            connectionState === "open" &&
            isAppVisible()
          ) {
            pendingCatchUpRef.current = false;
            void Promise.resolve().then(() => {
              if (!mountedRef.current || reqSeqRef.current !== seq) return;
              void fetchOnce("tail_refresh", { quiet: true });
            });
          }
        }
      }
    },
    [connectionState, enabled, limit, ownerProfile, sessionId, subagentId],
  );

  const refresh = useCallback(
    async (options?: SubagentTranscriptRefreshOptions) => {
      pendingCatchUpRef.current = false;
      if (options?.quiet) {
        if (pageOrderRef.current === "latest") {
          await fetchOnce("tail_refresh", { quiet: true });
        } else {
          await fetchOnce("incremental", { quiet: true });
        }
        return;
      }
      cursorRef.current = null;
      loadedOlderPagesRef.current = false;
      await fetchOnce("initial");
    },
    [fetchOnce],
  );

  const loadMore = useCallback(async (): Promise<boolean> => {
    if (pageOrderRef.current !== "latest" || !cursorRef.current) return false;
    return await fetchOnce("older");
  }, [fetchOnce]);

  // Initial load on identity/connection open (never re-runs with loading flicker on `running` flip).
  useEffect(() => {
    if (!enabled || !sessionId?.trim() || !subagentId?.trim() || connectionState !== "open") {
      reqSeqRef.current += 1;
      inFlightRef.current = false;
      pendingCatchUpRef.current = false;
      setLoading(false);
      setLoadingMore(false);
      return;
    }
    if (isAppVisible()) {
      void fetchOnce("initial");
    }
    return () => {
      reqSeqRef.current += 1;
      inFlightRef.current = false;
      pendingCatchUpRef.current = false;
    };
  }, [connectionState, enabled, fetchOnce, sessionId, subagentId]);

  // Visible-only live polling while running, plus quiet `order: "latest"` catch-up on completion.
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;

    if (!enabled || !sessionId?.trim() || !subagentId?.trim() || connectionState !== "open") return;

    if (!running) {
      if (wasRunning) {
        if (inFlightRef.current || !isAppVisible()) {
          pendingCatchUpRef.current = true;
        } else {
          // Quiet `order: "latest"` catch-up ensures the final turn (>200 rows included) is
          // never stranded and earlier pages stay reachable via `loadMore()`.
          void fetchOnce("tail_refresh", { quiet: true });
        }
      }
      return subscribeAppVisibility((visible) => {
        if (visible && pendingCatchUpRef.current) {
          pendingCatchUpRef.current = false;
          void fetchOnce("tail_refresh", { quiet: true });
        }
      });
    }

    const pollLive = () => {
      if (pageOrderRef.current === "latest") {
        void fetchOnce("tail_refresh", { quiet: true });
      } else {
        void fetchOnce("incremental");
      }
    };

    // Resumed child (`false -> true`, e.g. after `subagent.continue`): refresh tail quietly
    // without wiping >200-row transcripts back to `[1..200]` or flashing `loading: true`.
    if (!wasRunning && isAppVisible()) {
      pollLive();
    }

    let timer: number | undefined;
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
      }
    };
    const startTimer = () => {
      stopTimer();
      if (!isAppVisible()) return;
      timer = window.setInterval(() => {
        if (isAppVisible()) pollLive();
      }, pollIntervalMs);
    };
    startTimer();
    const unsubVis = subscribeAppVisibility((visible) => {
      if (visible) {
        pollLive();
        startTimer();
      } else {
        stopTimer();
      }
    });
    return () => {
      stopTimer();
      unsubVis();
    };
  }, [connectionState, enabled, fetchOnce, pollIntervalMs, running, sessionId, subagentId]);

  const hasMore = source === "transcript" && pageOrder === "latest" && Boolean(nextCursor);

  return {
    rows,
    nextCursor,
    hasMore,
    loadingMore,
    available,
    running: wireRunning,
    authoritativeRunning,
    childSessionId,
    tailText,
    tailTruncated,
    source,
    loading,
    error,
    loadMoreError,
    refresh,
    loadMore,
  };
}
