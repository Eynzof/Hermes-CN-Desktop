import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  getNetworkProxyStatus,
  probeNetworkProxy,
  type CoreNetworkProxyProbeResult,
  type CoreNetworkProxyStatus,
  type NetworkProxyProbeTarget,
} from "@hermes/protocol";
import { isDemoMode } from "@/demo/flag";
import { isConnectionTransitioning } from "@/lib/connection-fence";
import { runtime } from "@/lib/runtime";
import type {
  NetworkProxyBridge,
  NetworkProxyConfig,
  NetworkProxyStatus,
  NetworkProxyTarget,
  NetworkProxyTestResult,
} from "@/lib/tauri-bridge";
import { fetchJSON } from "@/lib/transport";
import {
  DEFAULT_MANUAL_PROXY,
  cloneNetworkProxyConfig,
  describeProxyIpcError,
  isCorruptProxyConfigError,
  networkProxyConfigsEqual,
} from "@/components/connection/network-proxy-model";

export type CoreNetworkProxyState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "offline" }
  | { kind: "unsupported" }
  | { kind: "ready"; data: CoreNetworkProxyStatus }
  | { kind: "error"; message: string };

export interface RunningGatewayRevertTarget {
  version: number;
  config: NetworkProxyConfig;
}

const RUNTIME_INFO_QUERY_KEY = ["desktop-runtime-info"] as const;

function readDesktopProxyBridge(): NetworkProxyBridge | null {
  if (typeof window === "undefined") return null;
  const candidate = window.hermesDesktop as (typeof window.hermesDesktop & Partial<NetworkProxyBridge>) | undefined;
  if (
    candidate &&
    typeof candidate.proxyGetStatus === "function" &&
    typeof candidate.proxyTestDraft === "function" &&
    typeof candidate.proxySaveConfig === "function" &&
    typeof candidate.proxyResetToSystem === "function"
  ) {
    return candidate as NetworkProxyBridge;
  }
  return null;
}

function subscribeRuntimeChange(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("hermes-runtime-changed", listener);
  return () => window.removeEventListener("hermes-runtime-changed", listener);
}

export function useNetworkProxy() {
  const queryClient = useContext(QueryClientContext);
  const bridge = readDesktopProxyBridge();
  const desktopSupported = Boolean(bridge);

  const backendReady = useSyncExternalStore(
    subscribeRuntimeChange,
    () => runtime.isBackendReady(),
    () => false,
  );
  const connectionMode = useSyncExternalStore(
    subscribeRuntimeChange,
    () => runtime.getConnectionMode(),
    () => "managed" as const,
  );

  const [desktopStatus, setDesktopStatus] = useState<NetworkProxyStatus | null>(null);
  const [configSyncSeq, setConfigSyncSeq] = useState<number>(0);
  const [desktopLoading, setDesktopLoading] = useState<boolean>(desktopSupported);
  const [desktopError, setDesktopError] = useState<string | null>(null);
  const [configCorrupt, setConfigCorrupt] = useState<boolean>(false);

  const [coreState, setCoreState] = useState<CoreNetworkProxyState>({ kind: "idle" });
  const [revertTarget, setRevertTarget] = useState<RunningGatewayRevertTarget | null>(null);
  const [revertedToRunning, setRevertedToRunning] = useState<boolean>(false);
  const [restartDismissed, setRestartDismissed] = useState<boolean>(false);

  const [desktopTestResults, setDesktopTestResults] = useState<NetworkProxyTestResult[]>([]);
  const [testingDesktop, setTestingDesktop] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [restarting, setRestarting] = useState<boolean>(false);
  const [resetting, setResetting] = useState<boolean>(false);

  const [coreProbeResults, setCoreProbeResults] = useState<
    Partial<Record<NetworkProxyProbeTarget, CoreNetworkProxyProbeResult>>
  >({});
  const [probingCoreTarget, setProbingCoreTarget] = useState<NetworkProxyProbeTarget | null>(null);
  const [coreProbeError, setCoreProbeError] = useState<string | null>(null);

  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const desktopSeqRef = useRef(0);
  const coreSeqRef = useRef(0);
  const coreAbortRef = useRef<AbortController | null>(null);

  const syncRevertTracking = useCallback(
    (status: NetworkProxyStatus, currentRevert: RunningGatewayRevertTarget | null) => {
      if (
        status.managed &&
        status.gatewayRunning === true &&
        typeof status.gatewayVersion === "number" &&
        status.gatewayVersion === status.savedVersion &&
        !status.gatewayRestartRequired
      ) {
        setRevertTarget({
          version: status.gatewayVersion,
          config: cloneNetworkProxyConfig(status.config),
        });
        setRevertedToRunning(false);
        setRestartDismissed(false);
        return;
      }

      if (
        currentRevert &&
        status.managed &&
        status.gatewayRunning === true &&
        status.gatewayVersion === currentRevert.version &&
        networkProxyConfigsEqual(status.config, currentRevert.config)
      ) {
        setRevertedToRunning(true);
        return;
      }

      setRevertedToRunning(false);
      if (
        currentRevert &&
        (!status.managed ||
          status.gatewayRunning !== true ||
          status.gatewayVersion !== currentRevert.version)
      ) {
        setRevertTarget(null);
      }
    },
    [],
  );

  const revertTargetRef = useRef<RunningGatewayRevertTarget | null>(null);
  revertTargetRef.current = revertTarget;

  const refreshDesktop = useCallback(async () => {
    const activeBridge = readDesktopProxyBridge();
    if (!activeBridge) {
      setDesktopLoading(false);
      return null;
    }
    const seq = ++desktopSeqRef.current;
    setDesktopLoading(true);
    try {
      const next = await activeBridge.proxyGetStatus();
      if (seq !== desktopSeqRef.current) return null;
      setDesktopStatus(next);
      setConfigCorrupt(false);
      setDesktopError(null);
      syncRevertTracking(next, revertTargetRef.current);
      return next;
    } catch (error) {
      if (seq !== desktopSeqRef.current) return null;
      const corrupt = isCorruptProxyConfigError(error);
      setConfigCorrupt(corrupt);
      setDesktopError(describeProxyIpcError(error, "无法读取桌面端网络代理状态。"));
      return null;
    } finally {
      if (seq === desktopSeqRef.current) {
        setDesktopLoading(false);
      }
    }
  }, [syncRevertTracking]);

  const refreshCore = useCallback(async () => {
    coreAbortRef.current?.abort();
    const seq = ++coreSeqRef.current;
    if (!backendReady) {
      setCoreState({ kind: "offline" });
      return null;
    }
    const isPureWebSurface =
      typeof window !== "undefined" && !window.hermesDesktop && runtime.platform === "web";
    if (
      isDemoMode() ||
      isConnectionTransitioning() ||
      (!desktopSupported && !isPureWebSurface)
    ) {
      setCoreState({ kind: "unsupported" });
      return null;
    }
    const controller = new AbortController();
    coreAbortRef.current = controller;
    setCoreState((prev) => (prev.kind === "ready" ? prev : { kind: "loading" }));
    try {
      const data = await getNetworkProxyStatus({ fetchJSON }, { signal: controller.signal });
      if (seq !== coreSeqRef.current) return null;
      if (data === null) {
        setCoreState({ kind: "unsupported" });
        return null;
      }
      setCoreState({ kind: "ready", data });
      return data;
    } catch (error) {
      if (seq !== coreSeqRef.current || controller.signal.aborted) return null;
      const message =
        error instanceof Error && error.message
          ? error.message
          : "暂时无法读取内核侧代理状态。";
      setCoreState({ kind: "error", message });
      return null;
    }
  }, [backendReady, desktopSupported]);

  const refresh = useCallback(async () => {
    await Promise.all([refreshDesktop(), refreshCore()]);
  }, [refreshCore, refreshDesktop]);

  useEffect(() => {
    void refreshDesktop();
  }, [refreshDesktop, connectionMode]);

  useEffect(() => {
    void refreshCore();
    return () => {
      coreAbortRef.current?.abort();
    };
  }, [refreshCore, connectionMode]);

  const testDraft = useCallback(
    async (
      config: NetworkProxyConfig,
      targets: readonly NetworkProxyTarget[] = ["duckduckgo", "xai"],
    ): Promise<NetworkProxyTestResult[]> => {
      const activeBridge = readDesktopProxyBridge();
      if (!activeBridge) return [];
      setTestingDesktop(true);
      setActionError(null);
      try {
        const results = await Promise.all(
          targets.map((target) => activeBridge.proxyTestDraft({ config, target })),
        );
        setDesktopTestResults(results);
        return results;
      } catch (error) {
        setActionError(describeProxyIpcError(error, "代理连通性测试失败，请检查输入格式。"));
        return [];
      } finally {
        setTestingDesktop(false);
      }
    },
    [],
  );

  const afterManagedRestart = useCallback(async () => {
    try {
      await runtime.refreshGatewayUrl();
    } catch {
      // Gateway URL refresh is best-effort; managed-runtime-changed listener also refreshes.
    }
    if (queryClient) {
      await queryClient.invalidateQueries({ queryKey: RUNTIME_INFO_QUERY_KEY });
    }
    await refreshCore();
  }, [queryClient, refreshCore]);

  const saveConfig = useCallback(
    async (
      config: NetworkProxyConfig,
      options?: { restartGateway?: boolean; successMessage?: string },
    ): Promise<NetworkProxyStatus | null> => {
      const activeBridge = readDesktopProxyBridge();
      if (!activeBridge) return null;
      const writeSeq = ++desktopSeqRef.current;
      setDesktopLoading(false);
      const shouldRestart = options?.restartGateway === true;
      if (shouldRestart) setRestarting(true);
      else setSaving(true);
      setActionError(null);
      setActionMessage(null);
      try {
        const next = await activeBridge.proxySaveConfig({
          config,
          restartGateway: shouldRestart,
        });
        if (writeSeq === desktopSeqRef.current) {
          setDesktopStatus(next);
          setConfigSyncSeq((n) => n + 1);
          setConfigCorrupt(false);
          setDesktopError(null);
          setRestartDismissed(false);
          syncRevertTracking(next, revertTargetRef.current);
        }

        if (shouldRestart) {
          await afterManagedRestart();
        }

        if (next.gatewayError) {
          setActionError(describeProxyIpcError(next.gatewayError));
        } else if (options?.successMessage) {
          setActionMessage(options.successMessage);
        } else if (shouldRestart) {
          setActionMessage("已保存代理配置并完成受管内核重启。");
        } else if (next.managed && next.gatewayRestartRequired) {
          setActionMessage("桌面端代理已立即更新；受管内核将在重启后应用新配置。");
        } else {
          setActionMessage("代理配置已保存并立即作用于桌面端请求。");
        }
        return next;
      } catch (error) {
        setActionError(describeProxyIpcError(error, "保存代理配置失败。"));
        return null;
      } finally {
        if (shouldRestart) setRestarting(false);
        else setSaving(false);
      }
    },
    [afterManagedRestart, syncRevertTracking],
  );

  const restartManagedGateway = useCallback(async () => {
    if (!desktopStatus) return null;
    return saveConfig(desktopStatus.config, {
      restartGateway: true,
      successMessage: "受管内核已按最新代理配置完成重启。",
    });
  }, [desktopStatus, saveConfig]);

  const revertToRunningGatewayConfig = useCallback(async () => {
    const target = revertTargetRef.current;
    if (!target) return null;
    return saveConfig(target.config, {
      restartGateway: false,
      successMessage: "已撤回到当前运行内核正在使用的代理配置。",
    });
  }, [saveConfig]);

  const dismissRestartPrompt = useCallback(() => {
    setRestartDismissed(true);
  }, []);

  const resetToSystem = useCallback(
    async (options?: { restartGateway?: boolean }): Promise<NetworkProxyStatus | null> => {
      const activeBridge = readDesktopProxyBridge();
      if (!activeBridge) return null;
      const writeSeq = ++desktopSeqRef.current;
      setDesktopLoading(false);
      const shouldRestart = options?.restartGateway === true;
      setResetting(true);
      setActionError(null);
      setActionMessage(null);
      try {
        const next = await activeBridge.proxyResetToSystem({ restartGateway: shouldRestart });
        if (writeSeq === desktopSeqRef.current) {
          setDesktopStatus(next);
          setConfigSyncSeq((n) => n + 1);
          setConfigCorrupt(false);
          setDesktopError(null);
          setDesktopTestResults([]);
          setRestartDismissed(false);
          syncRevertTracking(next, revertTargetRef.current);
        }
        if (shouldRestart) {
          await afterManagedRestart();
        }
        if (next.gatewayError) {
          setActionError(describeProxyIpcError(next.gatewayError));
        } else {
          setActionMessage("已恢复为默认「跟随系统」模式。");
        }
        return next;
      } catch (error) {
        setActionError(describeProxyIpcError(error, "恢复默认配置失败。"));
        return null;
      } finally {
        setResetting(false);
      }
    },
    [afterManagedRestart, syncRevertTracking],
  );

  const applyEmergencyDirect = useCallback(
    async (options?: { restartGateway?: boolean }): Promise<NetworkProxyStatus | null> => {
      const activeBridge = readDesktopProxyBridge();
      if (!activeBridge) return null;
      const writeSeq = ++desktopSeqRef.current;
      setDesktopLoading(false);
      const shouldRestart = options?.restartGateway === true;
      setResetting(true);
      setActionError(null);
      setActionMessage(null);
      try {
        if (configCorrupt) {
          // Repair a malformed preferences file through Rust's reset path first.
          await activeBridge.proxyResetToSystem({ restartGateway: false });
        }
        const directConfig: NetworkProxyConfig = {
          schemaVersion: 1,
          mode: "direct",
          manual: desktopStatus?.config.manual
            ? { ...desktopStatus.config.manual, credentialRef: null }
            : { ...DEFAULT_MANUAL_PROXY },
          bypass: desktopStatus?.config.bypass ? [...desktopStatus.config.bypass] : [],
        };
        const next = await activeBridge.proxySaveConfig({
          config: directConfig,
          restartGateway: shouldRestart,
        });
        if (writeSeq === desktopSeqRef.current) {
          setDesktopStatus(next);
          setConfigSyncSeq((n) => n + 1);
          setConfigCorrupt(false);
          setDesktopError(null);
          setDesktopTestResults([]);
          setRestartDismissed(false);
          syncRevertTracking(next, revertTargetRef.current);
        }
        if (shouldRestart) {
          await afterManagedRestart();
        }
        if (next.gatewayError) {
          setActionError(describeProxyIpcError(next.gatewayError));
        } else {
          setActionMessage("已切换为「直连」模式。");
        }
        return next;
      } catch (error) {
        setActionError(describeProxyIpcError(error, "切换直连模式失败。"));
        return null;
      } finally {
        setResetting(false);
      }
    },
    [afterManagedRestart, configCorrupt, desktopStatus, syncRevertTracking],
  );

  const probeCore = useCallback(
    async (target: NetworkProxyProbeTarget): Promise<CoreNetworkProxyProbeResult | null> => {
      setProbingCoreTarget(target);
      setCoreProbeError(null);
      try {
        const result = await probeNetworkProxy({ fetchJSON }, { target });
        setCoreProbeResults((prev) => ({ ...prev, [target]: result }));
        return result;
      } catch (error) {
        setCoreProbeError(
          error instanceof Error && error.message
            ? error.message
            : "内核侧联网自检未能完成。",
        );
        return null;
      } finally {
        setProbingCoreTarget(null);
      }
    },
    [],
  );

  const restartRequired = Boolean(
    desktopStatus?.managed && desktopStatus.gatewayRestartRequired && !revertedToRunning,
  );
  const canRevertToRunning = Boolean(
    restartRequired &&
      revertTarget &&
      desktopStatus?.gatewayRunning === true &&
      desktopStatus.gatewayVersion === revertTarget.version,
  );
  const hasCoreConflicts =
    coreState.kind === "ready" &&
    Array.isArray(coreState.data.conflicts) &&
    coreState.data.conflicts.length > 0;

  return {
    desktopSupported,
    backendReady,
    connectionMode,
    desktopStatus,
    configSyncSeq,
    desktopLoading,
    desktopError,
    configCorrupt,
    coreState,
    hasCoreConflicts,
    restartRequired,
    restartDismissed,
    canRevertToRunning,
    revertTarget,
    desktopTestResults,
    testingDesktop,
    saving,
    restarting,
    resetting,
    coreProbeResults,
    probingCoreTarget,
    coreProbeError,
    actionMessage,
    actionError,
    refresh,
    testDraft,
    saveConfig,
    restartManagedGateway,
    revertToRunningGatewayConfig,
    dismissRestartPrompt,
    resetToSystem,
    applyEmergencyDirect,
    probeCore,
  };
}
