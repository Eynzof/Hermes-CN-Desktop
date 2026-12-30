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

export interface SubagentTranscriptState {
  rows: SubagentTranscriptRow[];
  nextCursor: string | null;
  /** True when earlier pages can be loaded on demand via `loadMore()` (finished transcripts > limit). */
  hasMore: boolean;
  loadingMore: boolean;
  available: boolean;
  running: boolean;
  childSessionId: string | null;
  tailText: string;
  tailTruncated: boolean;
  source: "transcript" | "tail" | "none";
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
}

const DEFAULT_POLL_MS = 3_000;
const DEFAULT_LIMIT = 200;

type TranscriptOrder = "oldest" | "latest";
type FetchMode = "initial" | "incremental" | "older";

// Latch unsupported `session.transcript(subagent_id)` per gateway attachment generation
// so running polls on older backends go straight to `subagent.tail` (1 RPC instead of 2).
let unsupportedTranscriptGen: number | null = null;

export function __resetSubagentTranscriptUnsupportedLatchForTests(): void {
  unsupportedTranscriptGen = null;
}

function mergePrependedRows(
  older: readonly SubagentTranscriptRow[],
  existing: readonly SubagentTranscriptRow[],
): SubagentTranscriptRow[] {
  if (older.length === 0) return existing as SubagentTranscriptRow[];
  if (existing.length === 0) return [...older];
  const existingIds = new Set<number>();
  for (const row of existing) {
    if (typeof row.row_id === "number") existingIds.add(row.row_id);
  }
  const uniqueOlder =
    existingIds.size > 0
      ? older.filter((row) => typeof row.row_id !== "number" || !existingIds.has(row.row_id))
      : older;
  return [...uniqueOlder, ...existing];
}

/**
 * Reusable subagent transcript hook shared by H272 and H273.
 * Fetches structured conversation rows from `session.transcript({ session_id, subagent_id })`,
 * with automatic fallback (and per-connection unsupported latch) to `subagent.tail`.
 *
 * - Running children load with `order: "oldest"` for forward incremental cursor polling.
 * - Finished children load with `order: "latest"` so the latest 200 rows appear immediately
 *   and earlier pages can be loaded on demand via `loadMore()` (`nextCursor`).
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
  const [childSessionId, setChildSessionId] = useState<string | null>(null);
  const [tailText, setTailText] = useState("");
  const [tailTruncated, setTailTruncated] = useState(false);
  const [source, setSource] = useState<"transcript" | "tail" | "none">("none");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cursorRef = useRef<string | null>(null);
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
    const initialOrder: TranscriptOrder = runningRef.current ? "oldest" : "latest";
    pageOrderRef.current = initialOrder;
    prevRunningRef.current = runningRef.current;
    setPageOrder(initialOrder);
    setRows([]);
    setNextCursor(null);
    setAvailable(false);
    setWireRunning(runningRef.current);
    setChildSessionId(null);
    setTailText("");
    setTailTruncated(false);
    setSource("none");
    setLoading(false);
    setLoadingMore(false);
    setError(null);
  }, [sessionId, subagentId, ownerProfile]);

  const fetchOnce = useCallback(
    async (
      mode: FetchMode,
      options?: { quiet?: boolean; forceOrder?: TranscriptOrder },
    ) => {
      const sid = sessionId?.trim();
      const childId = subagentId?.trim();
      if (!enabled || !sid || !childId || connectionState !== "open") return;

      // Avoid overlapping incremental polls starving slow remote responses (>3s).
      // If the child finished (`running` already false) while an initial load is still in-flight,
      // arm one quiet catch-up immediately after the in-flight request settles.
      if (mode === "incremental" && inFlightRef.current) {
        if (!runningRef.current) pendingCatchUpRef.current = true;
        return;
      }
      if (mode === "older") {
        if (inFlightRef.current || pageOrderRef.current !== "latest" || !cursorRef.current) {
          return;
        }
      }

      const seq = (reqSeqRef.current += 1);
      inFlightRef.current = true;
      if (mode === "initial" && !options?.quiet) setLoading(true);
      if (mode === "older") setLoadingMore(true);
      setError(null);

      const order: TranscriptOrder =
        mode === "initial"
          ? (options?.forceOrder ?? (runningRef.current ? "oldest" : "latest"))
          : pageOrderRef.current;
      if (mode === "initial") {
        pageOrderRef.current = order;
        setPageOrder(order);
      }

      const currentGen = attachmentGeneration();
      const transcriptUnsupported = unsupportedTranscriptGen === currentGen;

      try {
        if (transcriptUnsupported) {
          if (mode === "older") {
            setLoadingMore(false);
            return;
          }
          const tail = await requestSubagentTail(sid, childId, ownerProfile);
          if (!mountedRef.current || reqSeqRef.current !== seq) return;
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
          return;
        }

        const result = await requestSubagentTranscript(sid, childId, {
          cursor: mode === "initial" ? undefined : cursorRef.current,
          limit,
          order,
          profile: ownerProfile,
        });
        if (!mountedRef.current || reqSeqRef.current !== seq) return;

        if (result.available === false) {
          if (mode === "older") {
            cursorRef.current = null;
            setNextCursor(null);
            setLoadingMore(false);
            return;
          }
          const tail = await requestSubagentTail(sid, childId, ownerProfile).catch(() => null);
          if (!mountedRef.current || reqSeqRef.current !== seq) return;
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
          return;
        }

        const incomingRows = result.rows ?? [];
        setRows((prev) => {
          if (mode === "initial" || result.reset) return incomingRows;
          if (mode === "older") return mergePrependedRows(incomingRows, prev);
          return [...prev, ...incomingRows];
        });
        const nextCur = result.next_cursor ?? null;
        cursorRef.current = nextCur;
        setNextCursor(nextCur);
        setAvailable(true);
        setWireRunning(result.running ?? runningRef.current);
        setChildSessionId(result.child_session_id ?? null);
        setSource("transcript");
        setLoading(false);
        setLoadingMore(false);
      } catch (transcriptErr) {
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        if (!transcriptUnsupported && isMethodUnsupportedError(transcriptErr)) {
          unsupportedTranscriptGen = currentGen;
        }
        // Fallback to subagent.tail when session.transcript(subagent_id) is unavailable on older Core.
        if (!transcriptUnsupported && mode !== "older") {
          try {
            const tail = await requestSubagentTail(sid, childId, ownerProfile);
            if (!mountedRef.current || reqSeqRef.current !== seq) return;
            if (tail.available) {
              setAvailable(true);
              setTailText(tail.text ?? "");
              setTailTruncated(Boolean(tail.truncated));
              setSource("tail");
              setLoading(false);
              setLoadingMore(false);
              return;
            }
          } catch {
            // Preserve original transcript error below if tail also fails.
          }
        }
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        setError(transcriptErr instanceof Error ? transcriptErr.message : String(transcriptErr));
        setLoading(false);
        setLoadingMore(false);
      } finally {
        if (reqSeqRef.current === seq) {
          inFlightRef.current = false;
          if (
            pendingCatchUpRef.current &&
            mountedRef.current &&
            enabled &&
            connectionState === "open"
          ) {
            pendingCatchUpRef.current = false;
            if (isAppVisible()) {
              void Promise.resolve().then(() => {
                if (!mountedRef.current || reqSeqRef.current !== seq) return;
                if (pageOrderRef.current === "oldest") {
                  void fetchOnce("incremental");
                } else {
                  void fetchOnce("initial", { quiet: true, forceOrder: "latest" });
                }
              });
            }
          }
        }
      }
    },
    [connectionState, enabled, limit, ownerProfile, sessionId, subagentId],
  );

  const refresh = useCallback(async () => {
    cursorRef.current = null;
    pendingCatchUpRef.current = false;
    await fetchOnce("initial");
  }, [fetchOnce]);

  const loadMore = useCallback(async () => {
    if (pageOrderRef.current !== "latest" || !cursorRef.current) return;
    await fetchOnce("older");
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

  // Visible-only incremental polling while running, plus quiet incremental catch-up on completion.
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;

    if (!enabled || !sessionId?.trim() || !subagentId?.trim() || connectionState !== "open") return;

    if (!running) {
      if (wasRunning) {
        if (inFlightRef.current) {
          pendingCatchUpRef.current = true;
        } else if (isAppVisible()) {
          void fetchOnce(pageOrderRef.current === "oldest" ? "incremental" : "initial", {
            quiet: true,
          });
        }
      }
      return subscribeAppVisibility((visible) => {
        if (visible && pageOrderRef.current === "oldest") {
          void fetchOnce("incremental");
        }
      });
    }

    // Resumed child (`false -> true`, e.g. after `subagent.continue`): switch from backward `"latest"`
    // paging to forward `"oldest"` streaming so live polls append newly persisted turns cleanly.
    if (!wasRunning && pageOrderRef.current !== "oldest") {
      cursorRef.current = null;
      if (isAppVisible()) {
        void fetchOnce("initial", { quiet: true, forceOrder: "oldest" });
      }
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
        if (isAppVisible()) void fetchOnce("incremental");
      }, pollIntervalMs);
    };
    startTimer();
    const unsubVis = subscribeAppVisibility((visible) => {
      if (visible) {
        void fetchOnce("incremental");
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
    childSessionId,
    tailText,
    tailTruncated,
    source,
    loading,
    error,
    refresh,
    loadMore,
  };
}
