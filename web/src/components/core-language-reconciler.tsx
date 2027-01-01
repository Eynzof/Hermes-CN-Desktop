import { useContext, useEffect, useState } from "react";
import { useAtomValue } from "jotai";
import { QueryClientContext } from "@tanstack/react-query";
import { SysInfoIcon, SysWarnIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { activeProfileAtom } from "@/stores/ui";
import {
  applyExternalCoreChineseLanguage,
  clearManagedLanguageReconcileCache,
  dismissExternalCoreLanguagePrompt,
  probeExternalCoreLanguage,
  reconcileManagedCoreLanguage,
} from "@/lib/core-language-reconcile";
import { runtime } from "@/lib/runtime";
import s from "@/components/app-shell/connection-target-notice.module.css";

/**
 * Silently seeds `display.language: "zh"` on managed Desktop profiles when the
 * key is absent on disk. Never overwrites an explicit language choice (e.g. `"en"`).
 */
export function useManagedCoreLanguageReconcile(): void {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useAtomValue(activeProfileAtom);
  const [runtimeTick, setRuntimeTick] = useState(0);

  useEffect(() => {
    const onRuntimeChanged = () => {
      clearManagedLanguageReconcileCache();
      setRuntimeTick((n) => n + 1);
    };
    window.addEventListener("hermes-runtime-changed", onRuntimeChanged);
    return () => window.removeEventListener("hermes-runtime-changed", onRuntimeChanged);
  }, []);

  useEffect(() => {
    if (!runtime.isManaged() || !runtime.isBackendReady()) return;
    const controller = new AbortController();
    void reconcileManagedCoreLanguage(activeProfile, { signal: controller.signal }).then(
      (result) => {
        if (controller.signal.aborted) return;
        if (result.status === "updated" && queryClient) {
          void queryClient.invalidateQueries({ queryKey: ["config", activeProfile] });
        }
      },
    );
    return () => controller.abort();
  }, [activeProfile, queryClient, runtimeTick]);
}

/**
 * Prompt-once banner for attached external (local or remote) Core instances
 * whose `display.language` is unset or non-Chinese. Never mutates external
 * Core configuration without explicit user confirmation.
 */
export function ExternalCoreLanguageBanner() {
  const queryClient = useContext(QueryClientContext);
  const activeProfile = useAtomValue(activeProfileAtom);
  const [promptState, setPromptState] = useState<{
    visible: boolean;
    currentLanguage: string | null;
  }>({ visible: false, currentLanguage: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runtimeTick, setRuntimeTick] = useState(0);

  useEffect(() => {
    const onRuntimeChanged = () => setRuntimeTick((n) => n + 1);
    window.addEventListener("hermes-runtime-changed", onRuntimeChanged);
    return () => window.removeEventListener("hermes-runtime-changed", onRuntimeChanged);
  }, []);

  useEffect(() => {
    if (!runtime.isAttached() || !runtime.isBackendReady()) {
      setPromptState({ visible: false, currentLanguage: null });
      setError(null);
      return;
    }
    const controller = new AbortController();
    void probeExternalCoreLanguage(activeProfile, { signal: controller.signal }).then((probe) => {
      if (controller.signal.aborted) return;
      setPromptState({ visible: probe.shouldPrompt, currentLanguage: probe.currentLanguage });
      if (!probe.shouldPrompt) setError(null);
    });
    return () => controller.abort();
  }, [activeProfile, runtimeTick]);

  if (!promptState.visible) return null;

  const handleSwitchToChinese = async () => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await applyExternalCoreChineseLanguage(activeProfile);
      if (outcome.ok) {
        setPromptState({ visible: false, currentLanguage: "zh" });
        if (queryClient) {
          void queryClient.invalidateQueries({ queryKey: ["config"] });
        }
        return;
      }
      setError(outcome.error);
    } finally {
      setBusy(false);
    }
  };

  const handleKeepCurrent = () => {
    dismissExternalCoreLanguagePrompt(activeProfile);
    setPromptState({ visible: false, currentLanguage: promptState.currentLanguage });
    setError(null);
  };

  const heading = promptState.currentLanguage
    ? `当前外部内核语言为 ${promptState.currentLanguage}，系统提示与报错可能显示非中文`
    : "当前外部内核未设置中文语言，系统提示与报错默认显示英文";

  return (
    <div
      className={s.notice}
      data-tone={error ? "error" : "normal"}
      data-testid="external-core-language-banner"
      role={error ? "alert" : "status"}
    >
      <span className={s.icon} data-tone={error ? "error" : "info"} aria-hidden="true">
        {error ? <SysWarnIcon size={16} /> : <SysInfoIcon size={16} />}
      </span>
      <div className={s.copy}>
        <div className={s.heading}>
          <strong className={s.title}>{heading}</strong>
          <span className={s.subtitle}>是否将所连内核的语言切换为简体中文？</span>
        </div>
        {error && <div className={s.detail} role="alert">{error}</div>}
      </div>
      <div className={s.actions}>
        <Button
          variant="solid"
          tone="accent"
          size="sm"
          loading={busy}
          onClick={() => void handleSwitchToChinese()}
        >
          {busy ? "切换中…" : "切换为中文"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={handleKeepCurrent}
        >
          保持当前语言
        </Button>
      </div>
    </div>
  );
}
