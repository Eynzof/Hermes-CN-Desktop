import { useCallback, useEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import type { SubagentTranscriptRow } from "@hermes/protocol";
import { isAppVisible, subscribeAppVisibility } from "@/lib/app-visibility";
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

/**
 * Reusable subagent transcript hook shared by H272 and H273.
 * Fetches structured conversation rows from `session.transcript({ session_id, subagent_id })`,
 * with automatic fallback to `subagent.tail` when structured transcript is unavailable on older
 * backends or before the stored child transcript has materialized.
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
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    reqSeqRef.current += 1;
    cursorRef.current = null;
    setRows([]);
    setNextCursor(null);
    setAvailable(false);
    setWireRunning(running);
    setChildSessionId(null);
    setTailText("");
    setTailTruncated(false);
    setSource("none");
    setError(null);
    // Reset only when identity changes, not when `running` flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, subagentId, ownerProfile]);

  const fetchOnce = useCallback(
    async (incremental: boolean) => {
      const sid = sessionId?.trim();
      const childId = subagentId?.trim();
      if (!enabled || !sid || !childId || connectionState !== "open") return;

      const seq = (reqSeqRef.current += 1);
      if (!incremental) setLoading(true);
      setError(null);

      try {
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
          setWireRunning(result.running ?? running);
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
        setWireRunning(result.running ?? running);
        setChildSessionId(result.child_session_id ?? null);
        setSource("transcript");
        setLoading(false);
      } catch (transcriptErr) {
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        // Fallback to subagent.tail when session.transcript(subagent_id) is unavailable on older Core.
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
        if (!mountedRef.current || reqSeqRef.current !== seq) return;
        setError(transcriptErr instanceof Error ? transcriptErr.message : String(transcriptErr));
        setLoading(false);
      }
    },
    [connectionState, enabled, limit, ownerProfile, running, sessionId, subagentId],
  );

  const refresh = useCallback(async () => {
    cursorRef.current = null;
    await fetchOnce(false);
  }, [fetchOnce]);

  useEffect(() => {
    if (!enabled || !sessionId?.trim() || !subagentId?.trim() || connectionState !== "open") return;
    if (isAppVisible()) {
      void fetchOnce(false);
    }
    if (!running) {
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
