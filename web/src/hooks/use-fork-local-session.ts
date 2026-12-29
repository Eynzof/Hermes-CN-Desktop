import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SessionForkLocalResult } from "@hermes/protocol";
import { captureConnectionFence, isConnectionFenceValid } from "@/lib/connection-fence";
import {
  generateForkRequestId,
  humanizeForkLocalError,
  isForkAdmissionConflictError,
  isForkLocalUnsupportedError,
  requestForkLocalSession,
} from "@/lib/session-fork-local";
import { rememberSessionProfiles } from "@/lib/session-profile";
import { invalidateSessionListQueries } from "@/lib/session-query-sync";
import type { GatewayRequestFn } from "@/stores/gateway-active-sessions";

export interface UseForkLocalSessionInput {
  sessionId?: string | null;
  ownerProfile: string;
  requestFn?: GatewayRequestFn;
  onOpenedChild?: (result: SessionForkLocalResult) => void | Promise<void>;
}

export interface UseForkLocalSessionResult {
  fork: () => Promise<SessionForkLocalResult | null>;
  forking: boolean;
  unsupported: boolean;
  error: string | null;
  clearError: () => void;
}

/**
 * Orchestrates Core's `session.fork_local` RPC for live_im / detached IM sessions:
 * - Generates a stable `request_id` per parent attempt (reused on transient retries,
 *   rotated on parent change, success, or `admission_conflict`).
 * - Guards against double clicks (re-entrancy lock) and connection/profile switches
 *   (connection fence).
 * - Never mutates the parent IM session.
 */
export function useForkLocalSession({
  sessionId,
  ownerProfile,
  requestFn,
  onOpenedChild,
}: UseForkLocalSessionInput): UseForkLocalSessionResult {
  const queryClient = useQueryClient();
  const [forking, setForking] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const parentKeyRef = useRef<string>("");
  const retryRequestIdRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const parentKey = `${ownerProfile}\0${sessionId ?? ""}`;
  useEffect(() => {
    if (parentKeyRef.current !== parentKey) {
      parentKeyRef.current = parentKey;
      retryRequestIdRef.current = null;
      setError(null);
      setUnsupported(false);
    }
  }, [parentKey]);

  const clearError = useCallback(() => setError(null), []);

  const fork = useCallback(async (): Promise<SessionForkLocalResult | null> => {
    const cleanId = sessionId?.trim();
    if (!cleanId || inFlightRef.current || unsupported) return null;

    inFlightRef.current = true;
    setForking(true);
    setError(null);

    const fence = captureConnectionFence();
    const requestId = retryRequestIdRef.current ?? generateForkRequestId();
    retryRequestIdRef.current = requestId;
    const expectedParentKey = parentKey;

    try {
      const result = await requestForkLocalSession(
        {
          sessionId: cleanId,
          requestId,
          profile: ownerProfile,
        },
        requestFn,
      );

      if (
        !mountedRef.current ||
        parentKeyRef.current !== expectedParentKey ||
        !isConnectionFenceValid(fence, { checkAttachmentGen: true })
      ) {
        return null;
      }

      // Completed cleanly: rotate request_id for any future explicit fork click.
      retryRequestIdRef.current = null;
      rememberSessionProfiles([[result.session_id, result.profile]]);
      void invalidateSessionListQueries(queryClient);
      await onOpenedChild?.(result);
      return result;
    } catch (err) {
      if (
        !mountedRef.current ||
        parentKeyRef.current !== expectedParentKey ||
        !isConnectionFenceValid(fence, { checkAttachmentGen: true })
      ) {
        return null;
      }
      if (isForkLocalUnsupportedError(err)) {
        retryRequestIdRef.current = null;
        setUnsupported(true);
        setError(humanizeForkLocalError(err));
        return null;
      }
      if (isForkAdmissionConflictError(err)) {
        // Server rejected request_id reuse against a different parent: force fresh ID next click.
        retryRequestIdRef.current = null;
      }
      setError(humanizeForkLocalError(err));
      return null;
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setForking(false);
      }
    }
  }, [onOpenedChild, ownerProfile, parentKey, queryClient, requestFn, sessionId, unsupported]);

  return { fork, forking, unsupported, error, clearError };
}
