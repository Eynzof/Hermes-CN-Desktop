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
  available: boolean;
  running: boolean;
  childSessionId: string | null;
  tailText: string;
  tailTruncated: boolean;
  source: "transcript" | "tail" | "none";
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const DEFAULT_POLL_MS = 3_000;
const DEFAULT_LIMIT = 200;

// Latch unsupported `session.transcript(subagent_id)` per gateway attachment generation
// so running polls on older backends go straight to `subagent.tail` (1 RPC instead of 2).
let unsupportedTranscriptGen: number | null = null;

export function __resetSubagentTranscriptUnsupportedLatchForTests(): void {
  unsupportedTranscriptGen = null;
}

/**
 * Reusable subagent transcript hook shared by H272 and H273.
 * Fetches structured conversation rows from `session.transcript({ session_id, subagent_id })`,
 * with automatic fallback (and per-connection unsupported latch) to `subagent.tail`.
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
  const [available, setAvailable] = useState(false);
  const [wireRunning, setWireRunning] = useState(running);
  const [childSessionId, setChildSessionId] = useState<string | null>(null);
  const [tailText, setTailText] = useState("");
  const [tailTruncated, setTailTruncated] = useState(false);
  const [source, setSource] = useState<"transcript" | "tail" | "none">("none");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cursorRef = useRef<string | null>(null);
  const reqSeqRef = useRef(0);
  const inFlightRef = useRef(false);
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
    };
  }, []);

  useEffect(() => {
    reqSeqRef.current += 1;
    inFlightRef.current = false;
    cursorRef.current = null;
    prevRunningRef.current = runningRef.current;
    setRows([]);
    setNextCursor(null);
    setAvailable(false);
    setWireRunning(runningRef.current);
    setChildSessionId(null);
    setTailText("");
    setTailTruncated(false);
    setSource("none");
    setLoading(false);
    setError(null);
  }, [sessionId, subagentId, ownerProfile]);

  const fetchOnce = useCallback(
    async (incremental: boolean) => {
      const sid = sessionId?.trim();
      const childId = subagentId?.trim();
      if (!enabled || !sid || !childId || connectionState !== "open") return;
      // Avoid overlapping incremental polls starving slow remote responses (>3s).
      if (incremental && inFlightRef.current) return;

      const seq = (reqSeqRef.current += 1);
      inFlightRef.current = true;
      if (!incremental) setLoading(true);
      setError(null);

      const currentGen = attachmentGeneration();
      const transcriptUnsupported = unsupportedTranscriptGen === currentGen;

      try {
        if (transcriptUnsupported) {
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
          return;
        }

        const result = await requestSubagentTranscript(sid, childId, {
          cursor: incremental ? cursorRef.current : undefined,
          limit,
          order: "oldest",
          profile: ownerProfile,
        });
        if (!mountedRef.current || reqSeqRef.current !== seq) return;

        if (result.available === false) {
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
          return;
        }

        const incomingRows = result.rows ?? [];
        setRows((prev) =>
          !incremental || result.reset ? incomingRows : [...prev, ...incomingRows],
        );
        const nextCur = result.next_cursor ?? null;
        cursorRef.current = nextCur;
        setNextCursor(nextCur);
        setAvailable(true);
        setWireRunning(result.running ?? runningRef.current);
        setChildSessionId(result.child_session_id ?? null);
        setSource("transcript");
        setLoading(false);
      } catch (transcriptErr) {
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        if (!transcriptUnsupported && isMethodUnsupportedError(transcriptErr)) {
          unsupportedTranscriptGen = currentGen;
        }
        // Fallback to subagent.tail when session.transcript(subagent_id) is unavailable on older Core.
        if (!transcriptUnsupported) {
          try {
            const tail = await requestSubagentTail(sid, childId, ownerProfile);
            if (!mountedRef.current || reqSeqRef.current !== seq) return;
            if (tail.available) {
              setAvailable(true);
              setTailText(tail.text ?? "");
              setTailTruncated(Boolean(tail.truncated));
              setSource("tail");
              setLoading(false);
              return;
            }
          } catch {
            // Preserve original transcript error below if tail also fails.
          }
        }
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        setError(transcriptErr instanceof Error ? transcriptErr.message : String(transcriptErr));
        setLoading(false);
      } finally {
        if (reqSeqRef.current === seq) {
          inFlightRef.current = false;
        }
      }
    },
    [connectionState, enabled, limit, ownerProfile, sessionId, subagentId],
  );

  const refresh = useCallback(async () => {
    cursorRef.current = null;
    await fetchOnce(false);
  }, [fetchOnce]);

  // Initial load on identity/connection open (never re-runs with loading flicker on `running` flip).
  useEffect(() => {
    if (!enabled || !sessionId?.trim() || !subagentId?.trim() || connectionState !== "open") {
      reqSeqRef.current += 1;
      inFlightRef.current = false;
      return;
    }
    if (isAppVisible()) {
      void fetchOnce(false);
    }
    return () => {
      reqSeqRef.current += 1;
      inFlightRef.current = false;
    };
  }, [connectionState, enabled, fetchOnce, sessionId, subagentId]);

  // Visible-only incremental polling while running, plus quiet incremental catch-up on completion.
  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = running;

    if (!enabled || !sessionId?.trim() || !subagentId?.trim() || connectionState !== "open") return;

    if (!running) {
      if (wasRunning && isAppVisible()) {
        void fetchOnce(true);
      }
      return subscribeAppVisibility((visible) => {
        if (visible) void fetchOnce(true);
      });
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
        if (isAppVisible()) void fetchOnce(true);
      }, pollIntervalMs);
    };
    startTimer();
    const unsubVis = subscribeAppVisibility((visible) => {
      if (visible) {
        void fetchOnce(true);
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

  return {
    rows,
    nextCursor,
    available,
    running: wireRunning,
    childSessionId,
    tailText,
    tailTruncated,
    source,
    loading,
    error,
    refresh,
  };
}
