import { useCallback, useEffect, useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Alert, Button, LoadingState } from "@hermes/shared-ui";
import type { MoaConfigResponse, MoaPresetConfig } from "@hermes/protocol";
import { useMoaConfig, useMoaSource, useSaveMoaConfig } from "@/hooks/use-moa-config";
import { useModelOptions } from "@/hooks/use-model-options";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useGateway } from "@/hooks/use-gateway";
import { conflictsWithLegacy, type MoaConfigSource } from "@/lib/moa-config-source";
import {
  areMoaPresetsEqual,
  buildPresetFromTemplate,
  cloneMoaConfig,
  cloneMoaPreset,
  validateMoaPresetName,
  validateMoaPresetSlots,
  type MoaTemplateKind,
} from "@/lib/moa-config-utils";
import { MOA_PROVIDER_SLUG } from "@/lib/moa-display";
import {
  confirmSessionModel,
  ModelSelectionCancelled,
} from "@/lib/confirm-session-model";
import { rememberLastUsedModel } from "@/lib/last-used-model";
import { rememberSessionModelOverride } from "@/lib/session-model-override";
import { isGatewaySessionAttached, resolveGatewaySessionId } from "@/lib/session-map";
import { sessionProfileOf } from "@/lib/session-profile";
import { readModelUsageLog } from "@/lib/model-usage-log";
import { useOptionalConfirm } from "@/lib/use-confirm";
import { activeSessionIdAtom } from "@/stores/ui";
import { buildCandidates } from "@/components/chat/goose-composer-model-picker";
import { MoaFlowEditor } from "@/components/settings/moa-flow-editor";
import {
  MoaDirtyGuardDialog,
  MoaNewPresetDialog,
  type NewPresetSource,
} from "@/components/settings/moa-new-preset-dialog";
import { MoaPresetList } from "@/components/settings/moa-preset-list";
import type { MoaModelCandidate } from "@/components/settings/moa-slot-picker";
import s from "@/components/settings/settings-moa-panel.module.css";

type PendingIntent =
  | { kind: "select"; target: string }
  | { kind: "new"; source: NewPresetSource }
  | { kind: "set-default" }
  | { kind: "delete" };

const declineGuardedModel = async () => false;

export function MoaPanel() {
  const profile = useActiveProfileName();
  return <MoaEditor key={profile} />;
}

function MoaEditor() {
  const activeProfile = useActiveProfileName();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSessionId = useAtomValue(activeSessionIdAtom);
  const { connectionState, setSessionModel, clearModelConfirmToken } = useGateway();
  const confirmModel = useOptionalConfirm()?.confirm ?? declineGuardedModel;
  const [tryingInChat, setTryingInChat] = useState(false);

  const { data: moaData, isLoading, isError, refetch } = useMoaConfig();
  const source = useMoaSource();
  const saveMoaConfig = useSaveMoaConfig();
  const { data: modelOptions } = useModelOptions();

  const [rebuild, setRebuild] = useState<Extract<MoaConfigSource, { kind: "legacy" }> | null>(null);
  const legacy =
    source.data?.kind === "legacy" && conflictsWithLegacy(source.data, moaData) ? source.data : null;

  // Committed snapshot vs active-preset draft: edits to one preset never leak into
  // another preset, and failed saves always roll back cleanly to the last committed snapshot.
  const [committed, setCommitted] = useState<MoaConfigResponse | null>(null);
  const [selectedPreset, setSelectedPreset] = useState("");
  const [draftPreset, setDraftPreset] = useState<MoaPresetConfig | null>(null);
  const [error, setError] = useState("");
  const [savedFlash, setSavedFlash] = useState(false);

  const [newDialogState, setNewDialogState] = useState<{
    open: boolean;
    source: NewPresetSource;
  }>({ open: false, source: "dual-review" });
  const [pendingIntent, setPendingIntent] = useState<PendingIntent | null>(null);

  const requestedPresetParam = searchParams.get("preset")?.trim() || "";

  useEffect(() => {
    if (!moaData || rebuild) return;
    setCommitted(cloneMoaConfig(moaData));
    setSelectedPreset((prev) => {
      if (requestedPresetParam && moaData.presets[requestedPresetParam]) {
        return requestedPresetParam;
      }
      if (prev && moaData.presets[prev]) return prev;
      return moaData.default_preset in moaData.presets
        ? moaData.default_preset
        : Object.keys(moaData.presets)[0] ?? "";
    });
  }, [moaData, rebuild, requestedPresetParam]);

  useEffect(() => {
    if (!committed || !selectedPreset) return;
    const base = committed.presets[selectedPreset];
    if (base) {
      setDraftPreset(cloneMoaPreset(base));
    }
  }, [committed, selectedPreset]);

  useEffect(() => {
    if (!savedFlash) return;
    const handle = window.setTimeout(() => setSavedFlash(false), 3000);
    return () => window.clearTimeout(handle);
  }, [savedFlash]);

  const { candidates, configuredProviders } = useMemo(() => {
    const usage = typeof window !== "undefined" ? readModelUsageLog() : [];
    const built = buildCandidates(modelOptions ?? null, usage, null);
    const list: MoaModelCandidate[] = built.configured
      .filter((c) => c.providerSlug.toLowerCase() !== MOA_PROVIDER_SLUG)
      .map((c) => ({
        key: c.key,
        providerSlug: c.providerSlug,
        providerName: c.providerName,
        vendor: c.vendor,
        model: c.model,
        iconKey: c.iconKey,
        baseUrl: c.baseUrl,
      }));
    const providers = new Set(list.map((c) => c.providerSlug));
    for (const p of modelOptions?.providers ?? []) {
      if (p.slug.toLowerCase() !== MOA_PROVIDER_SLUG && p.authenticated !== false) {
        providers.add(p.slug);
      }
    }
    return { candidates: list, configuredProviders: providers };
  }, [modelOptions]);

  const presetNames = useMemo(() => Object.keys(committed?.presets ?? {}), [committed]);

  const effectivePresetName = useMemo(() => {
    if (!committed) return "";
    if (committed.presets[selectedPreset]) return selectedPreset;
    if (committed.presets[committed.default_preset]) return committed.default_preset;
    return presetNames[0] ?? "";
  }, [committed, presetNames, selectedPreset]);

  const committedCurrent =
    committed && effectivePresetName ? committed.presets[effectivePresetName] : null;
  const activeDraft = draftPreset ?? committedCurrent;
  const isDirty = Boolean(
    activeDraft && committedCurrent && !areMoaPresetsEqual(activeDraft, committedCurrent),
  );

  const commitConfig = useCallback(
    async (
      nextConfig: MoaConfigResponse,
      nextSelected: string,
      options?: { flash?: boolean },
    ): Promise<boolean> => {
      if (!committed) return false;
      const prevCommitted = cloneMoaConfig(committed);
      const prevSelected = effectivePresetName;
      const prevDraft = activeDraft ? cloneMoaPreset(activeDraft) : null;

      setError("");
      setSavedFlash(false);

      try {
        if (rebuild) {
          const latest = await source.refetch();
          if (latest.isError || JSON.stringify(latest.data) !== JSON.stringify(rebuild)) {
            throw new Error("旧配置有变化，或暂时无法核对。请返回后重新载入。");
          }
        }
        const saved = await saveMoaConfig.mutateAsync(nextConfig);
        const confirmed = cloneMoaConfig(saved ?? nextConfig);
        const resolvedSelected = confirmed.presets[nextSelected]
          ? nextSelected
          : confirmed.default_preset in confirmed.presets
            ? confirmed.default_preset
            : Object.keys(confirmed.presets)[0] ?? "";
        setRebuild(null);
        setCommitted(confirmed);
        setSelectedPreset(resolvedSelected);
        if (resolvedSelected && confirmed.presets[resolvedSelected]) {
          setDraftPreset(cloneMoaPreset(confirmed.presets[resolvedSelected]!));
        }
        if (options?.flash !== false) setSavedFlash(true);
        return true;
      } catch (err) {
        // Full rollback: restore previous committed snapshot, selection, and draft.
        setCommitted(prevCommitted);
        setSelectedPreset(prevSelected);
        if (prevDraft) setDraftPreset(prevDraft);
        setError(`保存失败：${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
    [activeDraft, committed, effectivePresetName, rebuild, saveMoaConfig, source],
  );

  const saveCurrentDraft = useCallback(async (): Promise<boolean> => {
    if (!committed || !effectivePresetName || !activeDraft) return false;
    const slotError = validateMoaPresetSlots(activeDraft);
    if (slotError) {
      setError(slotError);
      return false;
    }
    const nextConfig: MoaConfigResponse = {
      ...cloneMoaConfig(committed),
      presets: {
        ...cloneMoaConfig(committed).presets,
        [effectivePresetName]: cloneMoaPreset(activeDraft),
      },
    };
    return commitConfig(nextConfig, effectivePresetName);
  }, [activeDraft, commitConfig, committed, effectivePresetName]);

  const executeIntent = useCallback(
    async (intent: PendingIntent, baseConfig: MoaConfigResponse) => {
      if (intent.kind === "select") {
        setError("");
        setSavedFlash(false);
        setSelectedPreset(intent.target);
        if (requestedPresetParam) {
          const nextParams = new URLSearchParams(searchParams);
          nextParams.delete("preset");
          setSearchParams(nextParams, { replace: true });
        }
        return;
      }
      if (intent.kind === "new") {
        setError("");
        setNewDialogState({ open: true, source: intent.source });
        return;
      }
      if (intent.kind === "set-default") {
        if (!effectivePresetName || baseConfig.default_preset === effectivePresetName) return;
        const nextConfig: MoaConfigResponse = {
          ...cloneMoaConfig(baseConfig),
          default_preset: effectivePresetName,
        };
        await commitConfig(nextConfig, effectivePresetName);
        return;
      }
      if (intent.kind === "delete") {
        const names = Object.keys(baseConfig.presets);
        if (!effectivePresetName || names.length <= 1) return;
        const remaining = Object.fromEntries(
          Object.entries(baseConfig.presets).filter(([name]) => name !== effectivePresetName),
        );
        const remainingNames = Object.keys(remaining);
        const nextDefault = remaining[baseConfig.default_preset]
          ? baseConfig.default_preset
          : remainingNames[0]!;
        const nextActive =
          baseConfig.active_preset && remaining[baseConfig.active_preset]
            ? baseConfig.active_preset
            : "";
        const nextConfig: MoaConfigResponse = {
          ...baseConfig,
          presets: remaining,
          default_preset: nextDefault,
          active_preset: nextActive,
        };
        await commitConfig(nextConfig, nextDefault);
      }
    },
    [commitConfig, effectivePresetName, requestedPresetParam, searchParams, setSearchParams],
  );

  const guardedRun = useCallback(
    (intent: PendingIntent) => {
      if (!committed) return;
      if (intent.kind === "select" && intent.target === effectivePresetName) return;
      if (isDirty) {
        setPendingIntent(intent);
        return;
      }
      void executeIntent(intent, committed);
    },
    [committed, effectivePresetName, executeIntent, isDirty],
  );

  const handleCreatePreset = async (name: string, presetSource: NewPresetSource) => {
    if (!committed) return;
    const nameCheck = validateMoaPresetName(name, presetNames);
    if (!nameCheck.valid) {
      setError(nameCheck.error ?? "预设名称不合法");
      return;
    }
    const basePreset =
      presetSource === "clone-current"
        ? cloneMoaPreset(committed.presets[effectivePresetName]!)
        : buildPresetFromTemplate(presetSource, candidates, committed.presets[effectivePresetName]);

    const slotError = validateMoaPresetSlots(basePreset);
    if (slotError) {
      setError(slotError);
      setNewDialogState((prev) => ({ ...prev, open: false }));
      return;
    }

    const nextConfig: MoaConfigResponse = {
      ...cloneMoaConfig(committed),
      presets: {
        ...cloneMoaConfig(committed).presets,
        [nameCheck.normalized]: basePreset,
      },
    };
    setNewDialogState((prev) => ({ ...prev, open: false }));
    await commitConfig(nextConfig, nameCheck.normalized);
  };

  const handleRenamePreset = async (nextName: string) => {
    if (!committed || !effectivePresetName || !activeDraft) return;
    const nameCheck = validateMoaPresetName(nextName, presetNames, {
      currentName: effectivePresetName,
    });
    if (!nameCheck.valid) {
      setError(nameCheck.error ?? "预设名称不合法");
      return;
    }
    const slotError = validateMoaPresetSlots(activeDraft);
    if (slotError) {
      setError(slotError);
      return;
    }
    const nextPresets: Record<string, MoaPresetConfig> = {};
    for (const [k, v] of Object.entries(committed.presets)) {
      if (k === effectivePresetName) {
        nextPresets[nameCheck.normalized] = cloneMoaPreset(activeDraft);
      } else {
        nextPresets[k] = cloneMoaPreset(v);
      }
    }
    const nextConfig: MoaConfigResponse = {
      ...committed,
      presets: nextPresets,
      default_preset:
        committed.default_preset === effectivePresetName
          ? nameCheck.normalized
          : committed.default_preset,
      active_preset:
        committed.active_preset === effectivePresetName
          ? nameCheck.normalized
          : committed.active_preset,
    };
    await commitConfig(nextConfig, nameCheck.normalized);
  };

  const handleTryInChat = async () => {
    if (!committed || !effectivePresetName || !activeDraft || tryingInChat) return;
    setError("");
    if (isDirty) {
      const saved = await saveCurrentDraft();
      if (!saved) return;
    }
    const selection = {
      provider: MOA_PROVIDER_SLUG,
      model: effectivePresetName,
      providerName: "Mixture of Agents",
    };
    if (!activeSessionId) {
      rememberLastUsedModel(selection);
      navigate("/");
      return;
    }
    if (connectionState && connectionState !== "open") {
      setError("切换模型失败：当前网关未连接，无法在当前对话启用 MoA 预设。请等待重连后重试。");
      return;
    }
    const mappedGatewayId = resolveGatewaySessionId(activeSessionId);
    const gatewaySessionId =
      mappedGatewayId && isGatewaySessionAttached(mappedGatewayId)
        ? mappedGatewayId
        : isGatewaySessionAttached(activeSessionId)
          ? activeSessionId
          : mappedGatewayId;
    if (!gatewaySessionId) {
      setError("切换模型失败：当前对话尚未建立活跃网关会话映射，请先回到对话激活后再切换，或新建对话试用。");
      return;
    }
    setTryingInChat(true);
    // H192 P0-B: Resolve the conversation's actual owner profile once and pass it
    // consistently to setSessionModel, confirmSessionModel, and onCancel token invalidation.
    const targetProfile =
      sessionProfileOf(gatewaySessionId) ??
      sessionProfileOf(activeSessionId) ??
      activeProfile;
    try {
      const applyModel: typeof setSessionModel = async (sid, model, provider, confirmed) => {
        const res = await setSessionModel(sid, model, provider, confirmed, targetProfile);
        return res ?? {};
      };
      await confirmSessionModel(
        applyModel,
        confirmModel,
        gatewaySessionId,
        effectivePresetName,
        MOA_PROVIDER_SLUG,
        {
          profile: targetProfile,
          onCancel: () => clearModelConfirmToken?.(gatewaySessionId, targetProfile),
        },
      );
      rememberLastUsedModel(selection);
      rememberSessionModelOverride(activeSessionId, selection);
      navigate(`/tasks/${encodeURIComponent(activeSessionId)}`);
    } catch (err) {
      if (err instanceof ModelSelectionCancelled) {
        setError("已取消切换模型，当前对话仍保持原模型。");
      } else {
        setError(`切换模型失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } finally {
      setTryingInChat(false);
    }
  };

  if (isLoading || source.isLoading) {
    return <LoadingState variant="block" label="正在加载 MoA 配置…" />;
  }
  if (isError || !committed || !activeDraft) {
    return (
      <Alert
        tone="warning"
        title="MoA 配置不可用"
        actions={
          <Button variant="outline" tone="warning" onClick={() => void refetch()}>
            重试
          </Button>
        }
      >
        <p>
          没能读取 MoA 配置（/api/model/moa）。可能是内核版本低于 0.18、还不支持 MoA，或者内核暂时连不上。
        </p>
      </Alert>
    );
  }

  if (legacy && !rebuild && moaData) {
    const acting = moaData.presets[moaData.default_preset]?.aggregator;
    return (
      <Alert
        tone="warning"
        title="检测到旧版 MoA 配置"
        actions={
          <Button
            variant="outline"
            onClick={() => {
              const rebuiltConfig: MoaConfigResponse = {
                default_preset: "default",
                active_preset: "",
                presets: { default: cloneMoaPreset(legacy.preset) },
              };
              setRebuild(legacy);
              setCommitted(rebuiltConfig);
              setSelectedPreset("default");
              setDraftPreset(cloneMoaPreset(legacy.preset));
              setError("");
              setSavedFlash(false);
            }}
          >
            从旧配置重建
          </Button>
        }
      >
        <p>
          内核当前实际使用的组合与旧配置不一致
          {acting ? (
            <>
              ，汇总模型是 <code>{acting.provider} / {acting.model}</code>
            </>
          ) : null}
          。你可以从旧配置重建组合，或在对话中换一个模型。
        </p>
      </Alert>
    );
  }

  return (
    <>
      {rebuild ? (
        <Alert tone="warning" title="核对旧配置中的模型">
          <p>下面是当前档案里的旧配置，保存后会成为名为 default 的组合。</p>
          {rebuild.privacy ? (
            <p>
              当前正式版内核保存时会清空隐私过滤设置（privacy_filter）。如果需要保留，请取消并选择其他模型。
            </p>
          ) : null}
        </Alert>
      ) : null}

      <div className={s.workbench} data-testid="moa-workbench">
        {!rebuild ? (
          <MoaPresetList
            presetNames={presetNames}
            presets={committed.presets}
            selectedPreset={effectivePresetName}
            defaultPreset={committed.default_preset}
            activePreset={committed.active_preset}
            isDirty={isDirty}
            disabled={saveMoaConfig.isPending}
            onSelectPreset={(target) => guardedRun({ kind: "select", target })}
            onOpenNewDialog={(tpl?: MoaTemplateKind) =>
              guardedRun({ kind: "new", source: tpl ?? "dual-review" })
            }
          />
        ) : null}

        <MoaFlowEditor
          presetName={effectivePresetName}
          preset={activeDraft}
          existingNames={presetNames}
          defaultPreset={committed.default_preset}
          isDirty={isDirty}
          isSaving={saveMoaConfig.isPending || Boolean(rebuild && source.isFetching)}
          isTryingInChat={tryingInChat}
          isRebuild={Boolean(rebuild)}
          canDelete={presetNames.length > 1}
          error={error}
          savedFlash={savedFlash}
          candidates={candidates}
          configuredProviders={configuredProviders}
          onChangePreset={(updater) => {
            setError("");
            setSavedFlash(false);
            setDraftPreset((prev) => (prev ? updater(prev) : prev));
          }}
          onRenamePreset={(nextName) => void handleRenamePreset(nextName)}
          onSetDefault={() => guardedRun({ kind: "set-default" })}
          onDuplicate={() => guardedRun({ kind: "new", source: "clone-current" })}
          onDelete={() => guardedRun({ kind: "delete" })}
          onSave={() => void saveCurrentDraft()}
          onTryInChat={() => void handleTryInChat()}
          onCancelRebuild={() => {
            setError("");
            setRebuild(null);
            if (moaData) {
              setCommitted(cloneMoaConfig(moaData));
            }
          }}
        />
      </div>

      <MoaNewPresetDialog
        open={newDialogState.open}
        initialSource={newDialogState.source}
        currentPresetName={effectivePresetName}
        existingNames={presetNames}
        busy={saveMoaConfig.isPending}
        onOpenChange={(open) => setNewDialogState((prev) => ({ ...prev, open }))}
        onConfirm={(name, presetSource) => void handleCreatePreset(name, presetSource)}
      />

      <MoaDirtyGuardDialog
        open={pendingIntent !== null}
        presetName={effectivePresetName}
        busy={saveMoaConfig.isPending}
        onCancel={() => setPendingIntent(null)}
        onDiscardAndContinue={() => {
          const intent = pendingIntent;
          setPendingIntent(null);
          if (!intent || !committed) return;
          if (committed.presets[effectivePresetName]) {
            setDraftPreset(cloneMoaPreset(committed.presets[effectivePresetName]!));
          }
          void executeIntent(intent, committed);
        }}
        onSaveAndContinue={async () => {
          const intent = pendingIntent;
          if (!intent || !committed || !activeDraft) {
            setPendingIntent(null);
            return;
          }
          const ok = await saveCurrentDraft();
          setPendingIntent(null);
          if (!ok) return;
          const updatedConfig: MoaConfigResponse = {
            ...cloneMoaConfig(committed),
            presets: {
              ...cloneMoaConfig(committed).presets,
              [effectivePresetName]: cloneMoaPreset(activeDraft),
            },
          };
          void executeIntent(intent, updatedConfig);
        }}
      />
    </>
  );
}
