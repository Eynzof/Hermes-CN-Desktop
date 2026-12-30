// Session-scoped Git review coordination hook & React context (H284b).
// Tracks each session's turn baseline commit (`revParse("HEAD")`), bumps a
// silent refresh trigger when turns settle, and connects the timeline turn
// summary card to the right-rail Review tab without bloating `detail.tsx`.

import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import { runtime, type ReviewScope } from "@/lib/runtime";
import { reviewRailFocusRequestAtom } from "@/stores/review-rail";

export interface ReviewChatContextValue {
  sessionId: string;
  sessionIds: readonly string[];
  workspaceRoot: string;
  baseRef: string | null;
  busy: boolean;
  refreshTrigger: number;
  onOpenReview: (opts?: { scope?: ReviewScope; filePath?: string | null }) => void;
}

export const ReviewChatContext = createContext<ReviewChatContextValue | null>(null);

export interface PreviewRailReviewTabProps {
  baseRef?: string | null;
  refreshTrigger?: number;
  onOpenCheckpoints?: () => void;
  onAskAgentFix?: (prompt: string) => void;
}

interface UseDetailReviewParams {
  sessionId?: string;
  runtimeSessionId?: string | null;
  workspaceRoot: string;
  busy: boolean;
  onOpenReviewPanel: () => void;
  onOpenCheckpoints: () => void;
  onAskAgentFix: (prompt: string) => void;
}

// Keep recorded turn baselines per `sessionId\0workspaceRoot` across panel toggles
// and route switches within the app session.
const turnBaselineBySession = new Map<string, string | null>();

export function __resetDetailReviewBaselinesForTests(): void {
  turnBaselineBySession.clear();
}

export function useDetailReview({
  sessionId,
  runtimeSessionId,
  workspaceRoot,
  busy,
  onOpenReviewPanel,
  onOpenCheckpoints,
  onAskAgentFix,
}: UseDetailReviewParams) {
  const cwd = workspaceRoot.trim();
  const key = sessionId && cwd ? `${sessionId}\0${cwd}` : "";
  const setFocusRequest = useSetAtom(reviewRailFocusRequestAtom);
  const [baseRef, setBaseRef] = useState<string | null>(() =>
    key ? (turnBaselineBySession.get(key) ?? null) : null,
  );
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const prevBusyRef = useRef<{ key: string; busy: boolean }>({ key, busy });
  const activeKeyRef = useRef(key);
  activeKeyRef.current = key;
  const probeSeqRef = useRef(0);

  const captureBaseline = useCallback(
    (targetKey: string, targetCwd: string) => {
      const seq = (probeSeqRef.current += 1);
      const bridge = typeof window !== "undefined" ? window.hermesDesktop?.git?.review : undefined;
      if (!targetKey || !targetCwd || !bridge || runtime.isRemote()) {
        setBaseRef(null);
        return;
      }
      void bridge
        .revParse({ repoPath: targetCwd, ref: "HEAD" })
        .then((sha) => {
          if (seq !== probeSeqRef.current || activeKeyRef.current !== targetKey) return;
          const clean = sha?.trim() || null;
          turnBaselineBySession.set(targetKey, clean);
          setBaseRef(clean);
        })
        .catch(() => {
          if (seq !== probeSeqRef.current || activeKeyRef.current !== targetKey) return;
          setBaseRef(null);
        });
    },
    [],
  );

  // Sync baseline when session or workspace changes.
  useEffect(() => {
    if (!key) {
      probeSeqRef.current += 1;
      setBaseRef(null);
      return () => {
        probeSeqRef.current += 1;
      };
    }
    if (turnBaselineBySession.has(key)) {
      probeSeqRef.current += 1;
      setBaseRef(turnBaselineBySession.get(key) ?? null);
      return () => {
        probeSeqRef.current += 1;
      };
    }
    captureBaseline(key, cwd);
    return () => {
      probeSeqRef.current += 1;
    };
  }, [captureBaseline, cwd, key]);

  // Capture a fresh baseline when a new turn starts; silently refresh when it settles.
  // Isolated by `key` so switching from an idle session to a streaming session never
  // overwrites the target session's pre-turn baseline with a mid-turn HEAD.
  useEffect(() => {
    const prev = prevBusyRef.current;
    prevBusyRef.current = { key, busy };
    if (prev.key !== key) return;
    if (!prev.busy && busy && key) {
      captureBaseline(key, cwd);
    } else if (prev.busy && !busy) {
      setRefreshTrigger((n) => n + 1);
    }
  }, [busy, captureBaseline, cwd, key]);

  const onOpenReview = useCallback(
    (opts?: { scope?: ReviewScope; filePath?: string | null }) => {
      if (sessionId) {
        setFocusRequest((prev) => ({
          sessionId,
          scope: opts?.scope ?? "lastTurn",
          filePath: opts?.filePath ?? null,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      }
      onOpenReviewPanel();
    },
    [onOpenReviewPanel, sessionId, setFocusRequest],
  );

  const sessionIds = useMemo(
    () => [sessionId, runtimeSessionId].filter((id): id is string => Boolean(id)),
    [runtimeSessionId, sessionId],
  );

  const chatContextValue = useMemo<ReviewChatContextValue | null>(
    () =>
      sessionId
        ? {
            sessionId,
            sessionIds,
            workspaceRoot: cwd,
            baseRef,
            busy,
            refreshTrigger,
            onOpenReview,
          }
        : null,
    [baseRef, busy, cwd, onOpenReview, refreshTrigger, sessionId, sessionIds],
  );

  const reviewTabProps = useMemo<PreviewRailReviewTabProps>(
    () => ({
      baseRef,
      refreshTrigger,
      onOpenCheckpoints,
      onAskAgentFix,
    }),
    [baseRef, onAskAgentFix, onOpenCheckpoints, refreshTrigger],
  );

  return {
    baseRef,
    refreshTrigger,
    chatContextValue,
    reviewTabProps,
  };
}
