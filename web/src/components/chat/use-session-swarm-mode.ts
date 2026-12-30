import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionSwarmMode } from "@hermes/protocol";
import type { useGateway } from "@/hooks/use-gateway";
import { GatewayRpcError } from "@/lib/gateway-client";
import { humanizeGatewayError } from "@/lib/gateway-result";

/** Detect older Core kernels that do not support per-session config.set("swarm_mode"). */
export function isSessionSwarmModeUnsupportedError(error: unknown): boolean {
  if (error instanceof GatewayRpcError) {
    if (error.code === -32601 || error.code === 4002) {
      return true;
    }
    // Older native gateways (e.g. runtime-v1.0.3-cn.17) reject unknown scope-bearing
    // `config.set("swarm_mode")` with `4001 invalid_params`; match that exact reason
    // so genuine session errors (e.g. `4001 session not found`) still report normally.
    if (
      error.code === 4001 &&
      (/\binvalid_params\b/i.test(error.message) || error.data?.reason === "invalid_params")
    ) {
      return true;
    }
  }
  // copy-allow: inspected for error classification, never rendered raw
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /method not found|-32601|unknown config key|not supported|unsupported/i.test(message);
}

export interface UseSessionSwarmModeOptions {
  runtimeSessionId?: string;
  runtimeSessionSwarmMode?: SessionSwarmMode;
  ownerProfile?: string;
  ensureGatewaySession: () => Promise<string>;
  gateway: Partial<ReturnType<typeof useGateway>> | null | undefined;
}

export interface SessionSwarmModeController {
  mode: SessionSwarmMode;
  busy: boolean;
  unsupported: boolean;
  notice: string | null;
  setMode: (nextMode: SessionSwarmMode) => Promise<void>;
  dismissNotice: () => void;
}

const UNSUPPORTED_NOTICE = "当前内核暂不支持蜂群模式，升级内核后可用。";

export function useSessionSwarmMode({
  runtimeSessionId,
  runtimeSessionSwarmMode,
  ownerProfile,
  ensureGatewaySession,
  gateway,
}: UseSessionSwarmModeOptions): SessionSwarmModeController {
  const [busy, setBusy] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [optimisticMode, setOptimisticMode] = useState<SessionSwarmMode | null>(null);
  const generationRef = useRef(0);
  const prevSessionIdRef = useRef(runtimeSessionId);
  const activeSessionIdRef = useRef(runtimeSessionId);
  activeSessionIdRef.current = runtimeSessionId;
  const coldEnsureInFlightRef = useRef(false);
  const pendingCreatedSidRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      generationRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const prev = prevSessionIdRef.current;
    prevSessionIdRef.current = runtimeSessionId;
    if (prev === runtimeSessionId) return;
    if (
      prev === undefined &&
      runtimeSessionId &&
      (coldEnsureInFlightRef.current || pendingCreatedSidRef.current === runtimeSessionId)
    ) {
      pendingCreatedSidRef.current = null;
      return;
    }
    pendingCreatedSidRef.current = null;
    coldEnsureInFlightRef.current = false;
    generationRef.current += 1;
    setBusy(false);
    setOptimisticMode(null);
    setNotice((current) => (current === UNSUPPORTED_NOTICE ? current : null));
  }, [runtimeSessionId]);

  const mode: SessionSwarmMode = optimisticMode ?? runtimeSessionSwarmMode ?? "off";

  const setMode = useCallback(
    async (nextMode: SessionSwarmMode) => {
      if (busy || unsupported || nextMode === mode) return;
      const setSessionSwarmMode = gateway?.setSessionSwarmMode;
      if (typeof setSessionSwarmMode !== "function") {
        setUnsupported(true);
        setNotice(UNSUPPORTED_NOTICE);
        return;
      }
      const reqGen = ++generationRef.current;
      const targetSessionId = runtimeSessionId;
      let ensuredSid: string | null = null;
      pendingCreatedSidRef.current = null;
      coldEnsureInFlightRef.current = targetSessionId === undefined;
      setBusy(true);
      setNotice(null);
      setOptimisticMode(nextMode);
      try {
        const sid = targetSessionId ?? (await ensureGatewaySession());
        if (generationRef.current !== reqGen) return;
        if (targetSessionId === undefined) {
          ensuredSid = sid;
          coldEnsureInFlightRef.current = false;
          if (activeSessionIdRef.current !== undefined && activeSessionIdRef.current !== sid) {
            setOptimisticMode(null);
            return;
          }
          pendingCreatedSidRef.current = sid;
        } else if (activeSessionIdRef.current !== targetSessionId) {
          return;
        }
        await setSessionSwarmMode(sid, nextMode, { scope: "session", profile: ownerProfile });
        if (generationRef.current !== reqGen) return;
        pendingCreatedSidRef.current = null;
        setOptimisticMode(null);
      } catch (error) {
        if (generationRef.current !== reqGen) return;
        coldEnsureInFlightRef.current = false;
        pendingCreatedSidRef.current = null;
        const effectiveTarget = targetSessionId ?? ensuredSid;
        if (
          activeSessionIdRef.current !== undefined &&
          effectiveTarget !== activeSessionIdRef.current
        ) {
          setOptimisticMode(null);
          return;
        }
        setOptimisticMode(null);
        if (isSessionSwarmModeUnsupportedError(error)) {
          setUnsupported(true);
          setNotice(UNSUPPORTED_NOTICE);
        } else {
          const msg = humanizeGatewayError(error);
          setNotice(`切换蜂群模式失败：${msg || "请检查连接后重试"}`);
        }
      } finally {
        if (generationRef.current === reqGen) {
          coldEnsureInFlightRef.current = false;
          setBusy(false);
        }
      }
    },
    [
      busy,
      ensureGatewaySession,
      gateway?.setSessionSwarmMode,
      mode,
      ownerProfile,
      runtimeSessionId,
      unsupported,
    ],
  );

  const dismissNotice = useCallback(() => setNotice(null), []);

  return {
    mode,
    busy,
    unsupported,
    notice,
    setMode,
    dismissNotice,
  };
}
