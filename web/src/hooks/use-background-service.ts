import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { recordFeatureUsed, setFeatureConfigured } from "@/lib/telemetry-features";
import type {
  BackgroundServiceSnapshot,
  BackgroundSettings,
  BackgroundSettingsPatch,
  WakeReconnectResult,
} from "@/lib/runtime";

export const BACKGROUND_SERVICE_QUERY_KEY = ["background-service"] as const;

export function isBackgroundBridgeSupported(): boolean {
  return typeof window !== "undefined" && typeof window.hermesDesktop?.backgroundStatus === "function";
}

export function useBackgroundService() {
  const qc = useQueryClient();
  const supported = isBackgroundBridgeSupported();

  useEffect(() => {
    if (!supported) return;
    const offSettings = window.hermesDesktop?.onBackgroundSettingsChanged?.((next) => {
      qc.setQueryData<BackgroundServiceSnapshot | undefined>(
        BACKGROUND_SERVICE_QUERY_KEY,
        (prev) => (prev ? { ...prev, settings: next } : prev),
      );
    });
    const offAutostart = window.hermesDesktop?.onAutostartChanged?.((next) => {
      qc.setQueryData<BackgroundServiceSnapshot | undefined>(
        BACKGROUND_SERVICE_QUERY_KEY,
        (prev) => (prev ? { ...prev, autostart: next } : prev),
      );
    });
    return () => {
      offSettings?.();
      offAutostart?.();
    };
  }, [qc, supported]);

  const query = useQuery<BackgroundServiceSnapshot>({
    queryKey: BACKGROUND_SERVICE_QUERY_KEY,
    queryFn: () => window.hermesDesktop!.backgroundStatus!(),
    enabled: supported,
    refetchInterval: 10_000,
    staleTime: 3_000,
  });

  return {
    supported,
    ...query,
  };
}

export function useSaveBackgroundSettings() {
  const qc = useQueryClient();
  return useMutation<BackgroundSettings, Error, BackgroundSettingsPatch>({
    mutationFn: async (patch) => {
      if (!window.hermesDesktop?.saveBackgroundSettings) {
        throw new Error("当前运行环境不支持保存桌面端后台设置。");
      }
      return window.hermesDesktop.saveBackgroundSettings(patch);
    },
    onSuccess: (updated, patch) => {
      const enabledAny =
        patch.closeBehavior === "keep-background" ||
        patch.closeBehavior === "hide-only" ||
        patch.preventAppNap === true ||
        patch.preventSleepDuringWork === true ||
        patch.preventSleepOnAcGateway === true ||
        patch.wakeReconnectEnabled === true ||
        patch.confirmBeforeQuit === true;
      const configuredAny = Boolean(
        (updated.closeBehavior && updated.closeBehavior !== "quit-all") ||
        updated.preventAppNap ||
        updated.preventSleepDuringWork ||
        updated.preventSleepOnAcGateway ||
        updated.wakeReconnectEnabled,
      );
      if (enabledAny) recordFeatureUsed("background_daemon");
      setFeatureConfigured("background_daemon", configuredAny);
      qc.setQueryData<BackgroundServiceSnapshot | undefined>(
        BACKGROUND_SERVICE_QUERY_KEY,
        (prev) => (prev ? { ...prev, settings: updated } : prev),
      );
      void qc.invalidateQueries({ queryKey: BACKGROUND_SERVICE_QUERY_KEY });
    },
  });
}

export function useWakeReconnect() {
  const qc = useQueryClient();
  return useMutation<WakeReconnectResult, Error, void>({
    mutationFn: async () => {
      if (!window.hermesDesktop?.backgroundWakeReconnect) {
        throw new Error("当前运行环境不支持桌面端唤醒重连。");
      }
      return window.hermesDesktop.backgroundWakeReconnect();
    },
    onSuccess: () => {
      recordFeatureUsed("background_daemon");
      void qc.invalidateQueries({ queryKey: BACKGROUND_SERVICE_QUERY_KEY });
      void qc.invalidateQueries({ queryKey: ["status"] });
    },
  });
}
