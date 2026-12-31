import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useStatus } from "@/hooks/use-status";
import { useConfig, useModelInfo } from "@/hooks/use-config";
import { useEnvVars } from "@/hooks/use-env";
import { useOAuthProviders } from "@/hooks/use-oauth-providers";
import { useSkills } from "@/hooks/use-skills";
import { useMcpServers } from "@/hooks/use-mcp-servers";
import { useEnvironmentCheck } from "@/hooks/use-environment-check";
import { useRuntimeInfo } from "@/hooks/use-runtime-update";
import { useSkillsHubSources } from "@/hooks/use-cn-skills-market";
import { useNetworkProxy } from "@/hooks/use-network-proxy";
import { useGatewayRestartAction } from "@/hooks/use-gateway-restart";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { DESKTOP_VERSION } from "@/lib/build-info";
import { useLastUsedModel } from "@/lib/last-used-model";
import {
  isCommunityFeaturesEnabled,
  refreshRemoteConfig,
  remoteConfigStateAtom,
} from "@/lib/remote-config";
import { detectHostOS, runtime } from "@/lib/runtime";
import { withProfileQuery } from "@/lib/session-profile";
import { fetchJSON } from "@/lib/transport";
import { getVersionCheckState } from "@/lib/version-check";
import { gwConnectionAtom } from "@/stores/chat";
import { describeProxyIpcError } from "@/components/connection/network-proxy-model";
import {
  buildCommunityDoctorModel,
  buildRedactedDiagnosticsSummary,
  isConfigIssuesUnsupportedError,
  normalizeConfigIssuesResponse,
  redactDiagnosticText,
  redactLocalPath,
  redactYamlForPreview,
  type ConfigIssuesState,
  type StorageEstimateInfo,
} from "@/lib/community-doctor";

export interface ConfigPreviewResult {
  ok: boolean;
  pathLabel: string;
  yaml: string;
  error?: string;
}

export interface DoctorActionFeedback {
  ok: boolean;
  message: string;
}

function containingDirectory(filePath: string | undefined): string | undefined {
  const trimmed = filePath?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/[\\/]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  if (slash < 0) return undefined;
  if (slash === 0) return normalized.slice(0, 1);
  if (slash === 2 && /^[A-Za-z]:[\\/]/.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, slash);
}

function readDashboardOrigin(): string | null {
  if (typeof window === "undefined") return null;
  const rt = window.__HERMES_RUNTIME__;
  return rt?.dashboardApiBaseUrl ?? rt?.apiBaseUrl ?? null;
}

function resolveHostLabel(envPlatform?: string, envArch?: string): string {
  const os = envPlatform || detectHostOS();
  const arch = envArch || (typeof window !== "undefined" ? window.__HERMES_RUNTIME__?.hostArch : undefined) || "";
  return arch ? `${os} ${arch}` : os;
}

async function readStorageEstimate(): Promise<StorageEstimateInfo | null> {
  if (typeof navigator === "undefined" || typeof navigator.storage?.estimate !== "function") {
    return null;
  }
  try {
    const est = await navigator.storage.estimate();
    if (typeof est.usage === "number" && typeof est.quota === "number") {
      return { usageBytes: est.usage, quotaBytes: est.quota };
    }
    return null;
  } catch {
    return null;
  }
}

const ALL_SCAN_IDS = [
  "config-issues",
  "config-conflict",
  "model-ready",
  "proxy-loopback",
  "cn-sources",
  "runtime-tools",
  "data-dir-storage",
  "extensions-readiness",
  "gateway-status",
  "kernel-compat",
  "port-channel",
] as const;

const DOCTOR_QUERY_KEYS = [
  ["config-issues"],
  ["config"],
  ["model-info"],
  ["env"],
  ["oauth-providers"],
  ["skills"],
  ["mcp-servers"],
  ["skills-hub"],
  ["desktop-environment-check"],
  ["status"],
  ["desktop-runtime-info"],
] as const;

export type DoctorBusyProxyAction = "reset-proxy-system" | "restart-proxy-gateway" | null;

export function useCommunityDoctor() {
  const queryClient = useQueryClient();
  const activeProfile = useActiveProfileName();
  const statusQuery = useStatus();
  const modelInfoQuery = useModelInfo();
  const configQuery = useConfig();
  const envQuery = useEnvVars();
  const oauthQuery = useOAuthProviders();
  const skillsQuery = useSkills();
  const mcpQuery = useMcpServers();
  const environmentQuery = useEnvironmentCheck();
  const runtimeInfoQuery = useRuntimeInfo();
  const skillsHubQuery = useSkillsHubSources();
  const networkProxy = useNetworkProxy();
  const gatewayRestart = useGatewayRestartAction();
  const remoteConfig = useAtomValue(remoteConfigStateAtom);
  const gwConnection = useAtomValue(gwConnectionAtom);
  const lastUsedModel = useLastUsedModel();

  const configIssuesQuery = useQuery<ConfigIssuesState>({
    queryKey: ["config-issues", activeProfile],
    enabled: runtime.isBackendReady(),
    retry: false,
    staleTime: 10_000,
    queryFn: async ({ signal }) => {
      try {
        const raw = await fetchJSON<unknown>(
          withProfileQuery("/api/config/issues", activeProfile),
          { signal },
        );
        return { kind: "ready", issues: normalizeConfigIssuesResponse(raw) };
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          throw error;
        }
        if (isConfigIssuesUnsupportedError(error)) {
          return { kind: "unsupported" };
        }
        const message = error instanceof Error ? error.message : String(error || "读取失败");
        return { kind: "error", message };
      }
    },
  });

  const [storageEstimate, setStorageEstimate] = useState<StorageEstimateInfo | null>(null);
  const [probeStates, setProbeStates] = useState<Partial<Record<string, "scanning" | "pending">>>({});
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [lastElapsedMs, setLastElapsedMs] = useState<number | null>(null);
  const [wasCancelled, setWasCancelled] = useState(false);
  const [activeProxyAction, setActiveProxyAction] = useState<DoctorBusyProxyAction>(null);

  const scanRunIdRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const prevProfileRef = useRef(activeProfile);
  const activeProfileRef = useRef(activeProfile);
  activeProfileRef.current = activeProfile;

  useEffect(() => {
    let active = true;
    void readStorageEstimate().then((est) => {
      if (active) setStorageEstimate(est);
    });
    return () => {
      active = false;
      scanAbortRef.current?.abort();
    };
  }, []);

  // Reset scan generation & transient state on profile switch so in-flight profile A requests
  // can never contaminate profile B.
  useEffect(() => {
    if (prevProfileRef.current === activeProfile) return;
    const prevProfile = prevProfileRef.current;
    prevProfileRef.current = activeProfile;
    scanRunIdRef.current += 1;
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setProbeStates({});
    setLastCheckedAt(null);
    setLastElapsedMs(null);
    setWasCancelled(false);
    setActiveProxyAction(null);
    void Promise.allSettled([
      queryClient.cancelQueries({ queryKey: ["config-issues", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["config", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["model-info", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["env", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["oauth-providers", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["skills", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["mcp-servers", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["skills-hub", "sources", prevProfile] }),
      queryClient.cancelQueries({ queryKey: ["status", prevProfile] }),
    ]);
  }, [activeProfile, queryClient]);

  const configIssuesState: ConfigIssuesState = useMemo(() => {
    if (configIssuesQuery.data) return configIssuesQuery.data;
    if (configIssuesQuery.isError) {
      if (isConfigIssuesUnsupportedError(configIssuesQuery.error)) {
        return { kind: "unsupported" };
      }
      const message =
        configIssuesQuery.error instanceof Error
          ? configIssuesQuery.error.message
          : "暂时无法读取配置体检接口";
      return { kind: "error", message: redactDiagnosticText(message) };
    }
    if (wasCancelled) return { kind: "cancelled" };
    if (configIssuesQuery.isFetching && runtime.isBackendReady()) return { kind: "loading" };
    if (configIssuesQuery.isPending && runtime.isBackendReady()) return { kind: "cancelled" };
    return { kind: "ready", issues: [] };
  }, [
    configIssuesQuery.data,
    configIssuesQuery.error,
    configIssuesQuery.isError,
    configIssuesQuery.isFetching,
    configIssuesQuery.isPending,
    wasCancelled,
  ]);

  const model = useMemo(
    () =>
      buildCommunityDoctorModel({
        platform: runtime.platform,
        connectionMode: runtime.getConnectionMode(),
        activeProfile,
        desktopVersion: DESKTOP_VERSION,
        status: statusQuery.data,
        statusError: statusQuery.isError,
        dashboardOrigin: readDashboardOrigin(),
        gwConnection,
        configIssuesState,
        config: configQuery.data,
        modelInfo: modelInfoQuery.data,
        modelInfoError: modelInfoQuery.isError,
        lastUsedModel,
        env: envQuery.data,
        envError: envQuery.isError,
        oauthProviders: oauthQuery.data,
        skills: skillsQuery.data,
        skillsError: skillsQuery.isError,
        mcpSummary: mcpQuery.data?.summary,
        mcpError: mcpQuery.isError,
        networkProxy: {
          desktopSupported: networkProxy.desktopSupported,
          desktopLoading: networkProxy.desktopLoading,
          desktopError: networkProxy.desktopError,
          configCorrupt: networkProxy.configCorrupt,
          restartRequired: networkProxy.restartRequired,
          desktopStatus: networkProxy.desktopStatus,
          coreState: networkProxy.coreState,
          desktopTestResults: networkProxy.desktopTestResults,
          coreProbeResults: networkProxy.coreProbeResults,
        },
        communityEnabled: isCommunityFeaturesEnabled(),
        remoteConfig: {
          channel: remoteConfig.channel,
          revision: remoteConfig.revision,
          manifestVerified: remoteConfig.manifestVerified,
          lastFetchedAt: remoteConfig.lastFetchedAt,
          lastError: remoteConfig.lastError,
          refreshing: remoteConfig.refreshing,
        },
        skillsHubSources: skillsHubQuery.data,
        skillsHubError: skillsHubQuery.isError,
        environmentCheck: environmentQuery.data,
        environmentError: environmentQuery.isError,
        environmentFetching: !wasCancelled && environmentQuery.isFetching,
        runtimeInfo: runtimeInfoQuery.data,
        storageEstimate,
        versionCheckState: getVersionCheckState(),
        probeStates,
      }),
    [
      activeProfile,
      configIssuesState,
      configQuery.data,
      envQuery.data,
      envQuery.isError,
      environmentQuery.data,
      environmentQuery.isError,
      environmentQuery.isFetching,
      gwConnection,
      lastUsedModel,
      mcpQuery.data?.summary,
      mcpQuery.isError,
      modelInfoQuery.data,
      modelInfoQuery.isError,
      networkProxy.configCorrupt,
      networkProxy.coreProbeResults,
      networkProxy.coreState,
      networkProxy.desktopError,
      networkProxy.desktopLoading,
      networkProxy.desktopStatus,
      networkProxy.desktopSupported,
      networkProxy.desktopTestResults,
      networkProxy.restartRequired,
      oauthQuery.data,
      probeStates,
      remoteConfig.channel,
      remoteConfig.lastError,
      remoteConfig.lastFetchedAt,
      remoteConfig.manifestVerified,
      remoteConfig.refreshing,
      remoteConfig.revision,
      runtimeInfoQuery.data,
      skillsHubQuery.data,
      skillsHubQuery.isError,
      skillsQuery.data,
      skillsQuery.isError,
      statusQuery.data,
      statusQuery.isError,
      storageEstimate,
      wasCancelled,
    ],
  );

  const clearProbeIds = useCallback((runId: number, ids: readonly string[]) => {
    if (scanRunIdRef.current !== runId) return;
    setProbeStates((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const id of ids) {
        if (id in next) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const runScan = useCallback(async () => {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    const runId = ++scanRunIdRef.current;
    const scanProfile = activeProfile;
    const startedAt = Date.now();
    setWasCancelled(false);

    const initial: Partial<Record<string, "scanning" | "pending">> = {};
    for (const id of ALL_SCAN_IDS) {
      initial[id] = "scanning";
    }
    setProbeStates(initial);

    const isCurrentRun = () =>
      !controller.signal.aborted &&
      scanRunIdRef.current === runId &&
      activeProfileRef.current === scanProfile;

    const settle = (ids: readonly string[], task: Promise<unknown>) =>
      task.finally(() => {
        if (isCurrentRun()) {
          clearProbeIds(runId, ids);
        }
      });

    const isWeb = runtime.platform === "web";
    const communityOn = isCommunityFeaturesEnabled();

    const tasks: Array<Promise<unknown>> = [
      settle(["config-issues"], configIssuesQuery.refetch()),
      settle(
        ["config-conflict", "model-ready"],
        Promise.allSettled([
          configQuery.refetch(),
          modelInfoQuery.refetch(),
          envQuery.refetch(),
          oauthQuery.refetch(),
        ]),
      ),
      settle(["proxy-loopback"], networkProxy.refresh()),
      settle(
        ["cn-sources"],
        Promise.allSettled([
          communityOn ? refreshRemoteConfig({ force: true, signal: controller.signal }) : Promise.resolve(),
          communityOn ? skillsHubQuery.refetch() : Promise.resolve(),
        ]),
      ),
      settle(
        ["runtime-tools", "data-dir-storage"],
        Promise.allSettled([
          !isWeb && window.hermesDesktop?.environmentCheck ? environmentQuery.refetch() : Promise.resolve(),
          readStorageEstimate().then((est) => {
            if (isCurrentRun()) {
              setStorageEstimate(est);
            }
          }),
        ]),
      ),
      settle(
        ["extensions-readiness"],
        Promise.allSettled([skillsQuery.refetch(), mcpQuery.refetch()]),
      ),
      settle(
        ["gateway-status", "kernel-compat", "port-channel"],
        Promise.allSettled([
          statusQuery.refetch(),
          !isWeb && window.hermesDesktop?.getRuntimeInfo ? runtimeInfoQuery.refetch() : Promise.resolve(),
        ]),
      ),
    ];

    await Promise.allSettled(tasks);

    if (isCurrentRun()) {
      setProbeStates({});
      setLastElapsedMs(Math.max(100, Date.now() - startedAt));
      setLastCheckedAt(Date.now());
    }
  }, [
    activeProfile,
    clearProbeIds,
    configIssuesQuery,
    configQuery,
    envQuery,
    environmentQuery,
    mcpQuery,
    modelInfoQuery,
    networkProxy,
    oauthQuery,
    runtimeInfoQuery,
    skillsHubQuery,
    skillsQuery,
    statusQuery,
  ]);

  const cancelScan = useCallback(() => {
    scanRunIdRef.current += 1;
    scanAbortRef.current?.abort();
    scanAbortRef.current = null;
    setProbeStates({});
    setWasCancelled(true);
    void Promise.allSettled(
      DOCTOR_QUERY_KEYS.map((queryKey) => queryClient.cancelQueries({ queryKey })),
    );
  }, [queryClient]);

  const buildDiagnosticsText = useCallback(
    () =>
      buildRedactedDiagnosticsSummary({
        model,
        profile: activeProfile,
        desktopVersion: DESKTOP_VERSION,
        coreVersion: statusQuery.data?.version || "—",
        hostLabel: resolveHostLabel(environmentQuery.data?.platform, environmentQuery.data?.arch),
      }),
    [activeProfile, environmentQuery.data?.arch, environmentQuery.data?.platform, model, statusQuery.data?.version],
  );

  const loadConfigYamlPreview = useCallback(
    async (signal?: AbortSignal): Promise<ConfigPreviewResult> => {
      const pathLabel = redactLocalPath(statusQuery.data?.config_path || "~/.hermes/config.yaml");
      try {
        const res = await fetchJSON<{ yaml?: unknown }>(
          withProfileQuery("/api/config/raw", activeProfile),
          { signal },
        );
        const rawYaml = typeof res?.yaml === "string" ? res.yaml : "";
        return {
          ok: true,
          pathLabel,
          yaml: redactYamlForPreview(rawYaml),
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error || "读取配置文件失败");
        return {
          ok: false,
          pathLabel,
          yaml: "",
          error: redactDiagnosticText(message),
        };
      }
    },
    [activeProfile, statusQuery.data?.config_path],
  );

  const openConfigDir = useCallback(async (): Promise<DoctorActionFeedback> => {
    if (runtime.platform === "web" || runtime.isRemote()) {
      return { ok: false, message: "当前模式不支持打开本机文件夹。" };
    }
    const configPath = statusQuery.data?.config_path;
    const fallbackDir = containingDirectory(configPath) ?? statusQuery.data?.hermes_home ?? environmentQuery.data?.hermesHome;
    try {
      if (configPath && window.hermesDesktop?.revealInFileManager) {
        await window.hermesDesktop.revealInFileManager(configPath);
        return { ok: true, message: `已在系统文件管理器中定位 ${redactLocalPath(configPath)}` };
      }
      if (fallbackDir && window.hermesDesktop?.openWorkspacePath) {
        const res = await window.hermesDesktop.openWorkspacePath({ path: fallbackDir });
        if (res.ok) {
          return { ok: true, message: `已打开配置所在目录 ${redactLocalPath(fallbackDir)}` };
        }
        return {
          ok: false,
          message: redactDiagnosticText(res.body || res.statusText || "打开配置目录失败"),
        };
      }
      return { ok: false, message: "当前环境暂未提供文件管理器入口。" };
    } catch (error) {
      return {
        ok: false,
        message: redactDiagnosticText(error instanceof Error ? error.message : "打开配置目录失败"),
      };
    }
  }, [environmentQuery.data?.hermesHome, statusQuery.data?.config_path, statusQuery.data?.hermes_home]);

  const openHomeDir = useCallback(async (): Promise<DoctorActionFeedback> => {
    if (runtime.platform === "web" || runtime.isRemote()) {
      return { ok: false, message: "当前模式不支持打开本机文件夹。" };
    }
    const target = statusQuery.data?.hermes_home || environmentQuery.data?.hermesHome;
    if (!target || !window.hermesDesktop?.openWorkspacePath) {
      return { ok: false, message: "未能定位本机数据目录。" };
    }
    try {
      const res = await window.hermesDesktop.openWorkspacePath({ path: target });
      if (res.ok) {
        return { ok: true, message: `已打开数据目录 ${redactLocalPath(target)}` };
      }
      return {
        ok: false,
        message: redactDiagnosticText(res.body || res.statusText || "打开数据目录失败"),
      };
    } catch (error) {
      return {
        ok: false,
        message: redactDiagnosticText(error instanceof Error ? error.message : "打开数据目录失败"),
      };
    }
  }, [environmentQuery.data?.hermesHome, statusQuery.data?.hermes_home]);

  const resetProxyToSystem = useCallback(async (): Promise<DoctorActionFeedback> => {
    setActiveProxyAction("reset-proxy-system");
    try {
      const res = await networkProxy.resetToSystem({ restartGateway: false });
      if (!res) {
        return { ok: false, message: "切换为跟随系统代理失败，请前往网络代理页核对或重试。" };
      }
      if (res.gatewayError?.trim()) {
        return {
          ok: false,
          message: redactDiagnosticText(describeProxyIpcError(res.gatewayError, res.gatewayError)),
        };
      }
      return { ok: true, message: "已切换为「跟随系统」代理模式。" };
    } catch (error) {
      return {
        ok: false,
        message: redactDiagnosticText(
          describeProxyIpcError(error, error instanceof Error ? error.message : "切换为跟随系统代理失败。"),
        ),
      };
    } finally {
      setActiveProxyAction((curr) => (curr === "reset-proxy-system" ? null : curr));
    }
  }, [networkProxy]);

  const restartProxyGateway = useCallback(async (): Promise<DoctorActionFeedback> => {
    setActiveProxyAction("restart-proxy-gateway");
    try {
      if (!networkProxy.desktopStatus) {
        return { ok: false, message: "尚未读取到桌面代理配置，请刷新后重试。" };
      }
      const res = await networkProxy.restartManagedGateway();
      if (!res) {
        return { ok: false, message: "重启托管网关失败，请前往网络代理页核对或重试。" };
      }
      if (res.gatewayError?.trim()) {
        return {
          ok: false,
          message: redactDiagnosticText(describeProxyIpcError(res.gatewayError, res.gatewayError)),
        };
      }
      return { ok: true, message: "托管网关已按最新代理配置完成重启。" };
    } catch (error) {
      return {
        ok: false,
        message: redactDiagnosticText(
          describeProxyIpcError(error, error instanceof Error ? error.message : "重启托管网关失败。"),
        ),
      };
    } finally {
      setActiveProxyAction((curr) => (curr === "restart-proxy-gateway" ? null : curr));
    }
  }, [networkProxy]);

  const busyProxyAction: DoctorBusyProxyAction =
    activeProxyAction ??
    (networkProxy.restarting
      ? "restart-proxy-gateway"
      : networkProxy.resetting
        ? "reset-proxy-system"
        : null);

  return {
    model,
    activeProfile,
    desktopVersion: DESKTOP_VERSION,
    coreVersion: statusQuery.data?.version || "—",
    configPathDisplay: redactLocalPath(statusQuery.data?.config_path || "~/.hermes/config.yaml"),
    lastCheckedAt,
    lastElapsedMs,
    wasCancelled,
    gatewayRestart,
    proxyBusy: busyProxyAction !== null,
    busyProxyAction,
    runScan,
    cancelScan,
    buildDiagnosticsText,
    loadConfigYamlPreview,
    openConfigDir,
    openHomeDir,
    resetProxyToSystem,
    restartProxyGateway,
  };
}
