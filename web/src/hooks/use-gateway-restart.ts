import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { fetchJSON, postJSON } from "@/lib/transport";
import { debugBus } from "@/lib/debug-bus";
import { forceExistingGatewayReconnect } from "@/lib/gateway-client";
import { runtime } from "@/lib/runtime";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  beginRuntimeTransition,
  endRuntimeTransition,
} from "@/lib/runtime-transition";
import {
  GATEWAY_RESTART_ACTION_NAME,
  classifyGatewayActionStatus,
  gatewayRestartResponseError,
  isGatewayRestartObservedRunning,
  isGatewayRestartBusy,
  isGatewayRestartLocked,
  type GatewayActionStatusResponse,
  type GatewayRuntimeStatus,
  type GatewayRestartPhase,
  type GatewayRestartResponse,
} from "@/lib/gateway-restart";

const POLL_INTERVAL_MS = 1_500;
const MAX_POLL_ATTEMPTS = 40;
const MAX_STATUS_FAILURES_BEFORE_FALLBACK = 2;
const SUCCESS_RESET_MS = 10_000;

interface GatewayRestartState {
  phase: GatewayRestartPhase;
  message: string | null;
  pid?: number | null;
}

const INITIAL_STATE: GatewayRestartState = {
  phase: "idle",
  message: null,
};

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  return String(error || "网关重启失败");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function recordRestartDebug(
  level: "info" | "warn" | "error",
  summary: string,
  payload?: Record<string, unknown>,
): void {
  debugBus.push({
    type: "gateway",
    level,
    summary,
    payload,
  });
}

export function useGatewayRestartAction() {
  const queryClient = useQueryClient();
  const confirmApi = useOptionalConfirm();
  const [state, setReactState] = useState<GatewayRestartState>(INITIAL_STATE);
  const stateRef = useRef(state);
  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const resetTimerRef = useRef<number | null>(null);
  const transitionTokenRef = useRef<number | null>(null);
  const restartRef = useRef<(() => Promise<void>) | null>(null);

  const releaseTransition = useCallback(() => {
    if (transitionTokenRef.current !== null) {
      endRuntimeTransition(transitionTokenRef.current);
      transitionTokenRef.current = null;
    }
  }, []);

  const setState = useCallback((next: GatewayRestartState) => {
    stateRef.current = next;
    if (mountedRef.current) setReactState(next);
  }, []);

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  const scheduleSuccessReset = useCallback(() => {
    clearResetTimer();
    resetTimerRef.current = window.setTimeout(() => {
      if (stateRef.current.phase === "success") {
        setState(INITIAL_STATE);
      }
    }, SUCCESS_RESET_MS);
  }, [clearResetTimer, setState]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearResetTimer();
      releaseTransition();
      runIdRef.current += 1;
    };
  }, [clearResetTimer, releaseTransition]);

  const refreshAfterRestart = useCallback(async () => {
    await Promise.allSettled([
      runtime.refreshGatewayUrl(),
      queryClient.invalidateQueries({ queryKey: ["status"] }),
      queryClient.invalidateQueries({ queryKey: ["desktop-runtime-info"] }),
    ]);
    forceExistingGatewayReconnect("gateway-restart");
  }, [queryClient]);

  const finishSuccess = useCallback(async (runId: number, message: string) => {
    if (!mountedRef.current || runIdRef.current !== runId) return;
    recordRestartDebug("info", "Gateway restart completed", { message });
    setState({ phase: "success", message });
    scheduleSuccessReset();
    try {
      await refreshAfterRestart();
    } finally {
      releaseTransition();
    }
  }, [refreshAfterRestart, releaseTransition, scheduleSuccessReset, setState]);

  const trackRestart = useCallback(async (runId: number) => {
    let statusFailures = 0;

    for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
      await sleep(POLL_INTERVAL_MS);
      if (!mountedRef.current || runIdRef.current !== runId) return;

      try {
        const status = await fetchJSON<GatewayActionStatusResponse>(
          `/api/actions/${encodeURIComponent(GATEWAY_RESTART_ACTION_NAME)}/status?lines=40`,
        );
        statusFailures = 0;
        if (!mountedRef.current || runIdRef.current !== runId) return;

        const classification = classifyGatewayActionStatus(status);
        if (!classification.done) {
          const runtimeStatus = await fetchJSON<GatewayRuntimeStatus>("/api/status")
            .catch(() => null);
          if (
            runtimeStatus &&
            isGatewayRestartObservedRunning(status, runtimeStatus)
          ) {
            await finishSuccess(runId, "网关已重启");
            return;
          }

          setState({
            phase: "running",
            message: classification.message,
            pid: status.pid,
          });
          continue;
        }

        if (classification.ok) {
          await finishSuccess(runId, classification.message);
        } else {
          recordRestartDebug("error", "Gateway restart action failed", {
            message: classification.message,
            exitCode: status.exit_code,
            pid: status.pid,
          });
          setState({
            phase: "error",
            message: classification.message,
            pid: status.pid,
          });
          releaseTransition();
        }
        return;
      } catch {
        statusFailures += 1;
        if (statusFailures >= MAX_STATUS_FAILURES_BEFORE_FALLBACK) {
          recordRestartDebug("warn", "Gateway restart status polling unavailable; assuming request was accepted", {
            failures: statusFailures,
          });
          await finishSuccess(runId, "正在重启网关，稍后刷新连接…");
          return;
        }
      }
    }

    await finishSuccess(runId, "正在后台重启网关…");
  }, [finishSuccess, setState]);

  const restart = useCallback(async () => {
    if (isGatewayRestartBusy(stateRef.current.phase)) {
      recordRestartDebug("warn", "Gateway restart click ignored because another restart is running", {
        phase: stateRef.current.phase,
      });
      return;
    }

    clearResetTimer();
    releaseTransition();
    const runId = runIdRef.current + 1;
    runIdRef.current = runId;
    transitionTokenRef.current = beginRuntimeTransition({
      kind: "kernel-restart",
      overlayMode: "when-offline",
      onRetry: () => {
        void restartRef.current?.();
      },
    });
    recordRestartDebug("info", "Gateway restart click accepted", {
      platform: runtime.platform,
      phase: stateRef.current.phase,
    });
    setState({ phase: "starting", message: "正在请求重启网关…" });

    try {
      // Unified Managed Gateway (v1.1 M2): chat and IM share one managed
      // process. Confirm before restarting if turns are actively streaming,
      // then restart through Desktop's unified lifecycle command instead of
      // calling `/api/gateway/restart`.
      const isUnifiedManaged =
        runtime.isNativeGateway() &&
        runtime.getConnectionMode() === "managed" &&
        typeof window.hermesDesktop?.restartManagedRuntime === "function";

      if (isUnifiedManaged) {
        let activeTurns: number | null = 0;
        if (typeof window.hermesDesktop?.backgroundStatus === "function") {
          try {
            const snapshot = await window.hermesDesktop.backgroundStatus();
            activeTurns =
              snapshot?.activeTurnsUnknown === true || typeof snapshot?.activeTurns !== "number"
                ? null
                : snapshot.activeTurns;
          } catch {
            activeTurns = null;
          }
        }
        if (activeTurns === null || activeTurns > 0) {
          const prompt = activeTurns === null
            ? "无法确认是否有进行中的桌面、浏览器或消息平台任务，重启网关可能中断当前回复。确认重启吗？"
            : `当前有 ${activeTurns} 个活跃对话或消息平台任务正在执行，重启网关会中断当前回复并随后自动重连。确认重启吗？`;
          const confirmed = confirmApi
            ? await confirmApi.confirm({
                title: "确认重启网关",
                body: prompt,
                confirmLabel: "确认重启",
                cancelLabel: "取消",
                danger: true,
              })
            : typeof window.confirm === "function"
              ? window.confirm(prompt)
              : true;
          if (!mountedRef.current || runIdRef.current !== runId) {
            releaseTransition();
            return;
          }
          if (!confirmed) {
            releaseTransition();
            setState(INITIAL_STATE);
            return;
          }
        }
        setState({ phase: "running", message: "正在重启网关…" });
        const result = await window.hermesDesktop!.restartManagedRuntime!();
        if (!mountedRef.current || runIdRef.current !== runId) {
          releaseTransition();
          return;
        }
        if (!result.ok) {
          throw new Error(result.error || "网关重启失败");
        }
        await finishSuccess(runId, "网关已重启");
        return;
      }

      await runtime.refreshGatewayUrl();
      if (!mountedRef.current || runIdRef.current !== runId) {
        releaseTransition();
        return;
      }

      const response = await postJSON<GatewayRestartResponse>("/api/gateway/restart", {});
      if (!mountedRef.current || runIdRef.current !== runId) {
        releaseTransition();
        return;
      }

      const structuredError = gatewayRestartResponseError(response);
      if (structuredError) throw new Error(structuredError);

      const pid = response.pid ?? null;
      recordRestartDebug("info", "Gateway restart request accepted by dashboard", {
        pid,
        action: response.name ?? GATEWAY_RESTART_ACTION_NAME,
      });
      setState({
        phase: "running",
        message: "正在重启网关…",
        pid,
      });
      void trackRestart(runId);
    } catch (error) {
      releaseTransition();
      if (!mountedRef.current || runIdRef.current !== runId) return;
      const message = errorMessage(error);
      recordRestartDebug("error", "Gateway restart request failed", { message });
      setState({
        phase: "error",
        message,
      });
    }
  }, [clearResetTimer, confirmApi, releaseTransition, setState, trackRestart]);

  restartRef.current = restart;

  const reset = useCallback(() => {
    clearResetTimer();
    releaseTransition();
    runIdRef.current += 1;
    setState(INITIAL_STATE);
  }, [clearResetTimer, releaseTransition, setState]);

  return {
    ...state,
    busy: isGatewayRestartBusy(state.phase),
    locked: isGatewayRestartLocked(state.phase),
    restart,
    reset,
  };
}
