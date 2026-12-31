import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useStore } from "jotai";
import type { ProviderProbeResult } from "@hermes/protocol";
import { Alert, Button, Field, Input, Select, Textarea } from "@hermes/shared-ui";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useGateway } from "@/hooks/use-gateway";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import { customProviderPresetsFromConfig } from "@/lib/provider-catalog";
import { requestProbeProvider } from "@/lib/gateway-rpc";
import { localNetworkPermissionHint } from "@/lib/local-network-hint";
import { redactProbeSecret, sanitizeProbeResult } from "@/lib/provider-probe";
import { recordFeatureUsed } from "@/lib/telemetry-features";
import {
  AUXILIARY_LAN_ERROR_PATTERN,
  AUXILIARY_LAN_UNREACHABLE_MESSAGE,
  AUXILIARY_TASK_BY_ID,
  auxiliaryFormFromConfig,
  buildAuxiliarySlotPatch,
  fetchProfileConfigDirect,
  getAuxiliaryModelOptions,
  getAuxiliarySlot,
  hasAuxiliaryRouteChanged,
  hasNonEmptyExtraBody,
  hasRemovedExtraBodyKeys,
  isAuxiliaryProfileBusy,
  isEffectiveAuxiliaryRouteSettled,
  isLikelyVisionCapable,
  isPrivateOrLocalBaseUrl,
  resolveAuxiliaryProbeTarget,
  runSerializedAuxiliaryMutation,
  sanitizeDisplayBaseUrl,
  subscribeAuxiliaryProfileBusy,
  type AuxiliaryMainModelFallback,
  type AuxiliaryProbeFeedback,
  type AuxiliaryProbeRequestParams,
  type AuxiliaryProbeTarget,
} from "@/lib/auxiliary-config";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { extractErrorCarriers, formatOperationError } from "@/lib/error-normalizer";
import { activeProfileAtom } from "@/stores/ui";
import { ModelCombobox } from "@/components/settings/model-combobox";
import type { AuxiliaryTaskDefinition, AuxiliaryTaskForm, AuxiliaryTaskId } from "@/routes/settings-models-constants";
import s from "./capability-hub.module.css";

export type AuxiliaryProbeProviderFn = (params: AuxiliaryProbeRequestParams) => Promise<ProviderProbeResult>;

export interface AuxiliarySlotEditorProps {
  taskId: AuxiliaryTaskId;
  taskDef?: AuxiliaryTaskDefinition;
  saveLabel?: string;
  showResetButton?: boolean;
  mainModelFallback?: AuxiliaryMainModelFallback;
  probeProvider?: AuxiliaryProbeProviderFn;
  onSaved?: () => void;
}

const fallbackProbeProvider: AuxiliaryProbeProviderFn = (params) => {
  recordFeatureUsed("model_speed_test");
  return requestProbeProvider(params);
};

export function formatAuxiliaryProbeFeedback(
  result: ProviderProbeResult,
  target: Extract<AuxiliaryProbeTarget, { kind: "ready" }>,
): AuxiliaryProbeFeedback {
  const targetUrl = target.targetBaseUrl ? sanitizeDisplayBaseUrl(target.targetBaseUrl) : undefined;
  const latency = Math.max(0, Math.round(result.latency_ms ?? 0));
  if (result.ok) {
    const count = typeof result.model_count === "number" ? result.model_count : 0;
    const metrics = count > 0 ? `${latency} ms · 可用模型 ${count} 个` : `${latency} ms`;
    const rawModels = Array.isArray((result as { models?: unknown }).models)
      ? ((result as { models?: unknown[] }).models ?? [])
      : (result.sample_models ?? []);
    const listed = rawModels.filter((m): m is string => typeof m === "string").map((m) => m.trim()).filter(Boolean);
    if (target.targetModel && listed.length > 0) {
      if (listed.includes(target.targetModel)) {
        return {
          tone: "ok",
          title: target.isAutoFallback ? "主模型连接成功 · 模型可用" : "连接成功 · 模型可用",
          metrics,
          detail: target.isAutoFallback
            ? `已测试当前主模型（${target.providerLabel} · ${target.targetModel}），接口连通且模型可用。`
            : `目标模型 ${target.targetModel} 可用。`,
          targetUrl,
        };
      }
      return {
        tone: "warn",
        title: target.isAutoFallback ? "主模型接口可连通" : "接口可连通",
        metrics,
        detail: `接口可连通，但返回列表中未找到 ${target.targetModel}，请核对模型 ID（部分中转站不列出全部模型）。`,
        targetUrl,
      };
    }
    return {
      tone: "ok",
      title: target.isAutoFallback ? "主模型连接成功" : "连接成功",
      metrics,
      detail: target.isAutoFallback
        ? `已测试当前主模型（${target.providerLabel}${target.targetModel ? ` · ${target.targetModel}` : ""}），接口测试已通过。`
        : "接口可正常连通。",
      targetUrl,
    };
  }
  const rawError = (result.error ?? "").trim();
  const kind = result.error_kind as string | null;
  const status = result.status_code ?? null;
  const metrics = latency > 0 ? `${latency} ms` : undefined;
  const err = (title: string, detail: string, extraHint?: string): AuxiliaryProbeFeedback => ({
    tone: "err", title, metrics, detail, extraHint, targetUrl,
  });
  if (isPrivateOrLocalBaseUrl(target.targetBaseUrl) && (kind === "timeout" || kind === "network" || AUXILIARY_LAN_ERROR_PATTERN.test(rawError))) {
    return err(
      kind === "timeout" ? "局域网/本机连接超时" : "无法连上局域网/本机服务",
      AUXILIARY_LAN_UNREACHABLE_MESSAGE,
      localNetworkPermissionHint(rawError, target.targetBaseUrl) ?? undefined,
    );
  }
  if (kind === "auth" || status === 401 || status === 403) {
    return err("鉴权失败", `API Key 无效、未配置或无访问权限${status ? `（状态码 ${status}）` : ""}，请检查服务商密钥或下方独立 API Key。`);
  }
  if (kind === "protocol" || status === 404 || status === 405 || /protocol|wrong version/i.test(rawError)) {
    return err("接口地址或协议不匹配", `目标服务未按预期协议响应${status ? `（状态码 ${status}）` : ""}，请核对自定义接口地址与接口协议设置。`);
  }
  if (status === 429) return err("请求受限或额度不足", "目标服务返回限流或额度不足（状态码 429），请稍后重试或检查账户额度。");
  if (kind === "timeout") return err("连接超时", "目标服务在超时时间内未响应，请检查网络连接、代理设置或服务商状态后重试。");
  if (kind === "network") return err("无法连接目标服务", "连接被拒绝或目标地址不可达，请检查接口地址、端口与网络代理设置。");
  return err(
    status != null ? "服务返回异常响应" : "测试连接失败",
    status != null ? `目标服务返回异常状态（状态码 ${status}），请检查接口地址、接口协议或稍后重试。` : "未能完成连通校验，请检查服务商、接口地址与密钥配置后重试。",
  );
}

function formatAuxiliaryProbeException(
  error: unknown,
  target: Extract<AuxiliaryProbeTarget, { kind: "ready" }>,
  submittedSecret?: string,
): AuxiliaryProbeFeedback {
  const targetUrl = target.targetBaseUrl ? sanitizeDisplayBaseUrl(target.targetBaseUrl) : undefined;
  const raw = extractErrorCarriers(error).rawMessage;
  if (isPrivateOrLocalBaseUrl(target.targetBaseUrl) && AUXILIARY_LAN_ERROR_PATTERN.test(raw)) {
    return {
      tone: "err",
      title: "无法连上局域网/本机服务",
      detail: AUXILIARY_LAN_UNREACHABLE_MESSAGE,
      extraHint: localNetworkPermissionHint(raw, target.targetBaseUrl) ?? undefined,
      targetUrl,
    };
  }
  return {
    tone: "err",
    title: "测试连接失败",
    detail: redactProbeSecret(formatOperationError(error, "测试连接", "connection"), submittedSecret),
    targetUrl,
  };
}

/** Safe outside QueryClientProvider so isolated route tests without TanStack Query still mount cleanly. */
function useOptionalGatewayProbe(override?: AuxiliaryProbeProviderFn): AuxiliaryProbeProviderFn {
  const queryClient = useContext(QueryClientContext);
  if (override) return override;
  if (!queryClient) return fallbackProbeProvider;
  // eslint-disable-next-line react-hooks/rules-of-hooks
  const { probeProvider } = useGateway();
  return probeProvider as AuxiliaryProbeProviderFn;
}

export function AuxiliarySlotEditor(props: AuxiliarySlotEditorProps) {
  const profile = useActiveProfileName();
  return <AuxiliarySlotEditorInner key={`${profile}:${props.taskId}`} profile={profile} {...props} />;
}

function AuxiliarySlotEditorInner({
  profile,
  taskId,
  taskDef,
  saveLabel = "保存设置",
  showResetButton = true,
  mainModelFallback,
  probeProvider: probeProviderOverride,
  onSaved,
}: AuxiliarySlotEditorProps & { profile: string }) {
  const store = useStore();
  const initialStoreProfileRef = useRef(store.get(activeProfileAtom));
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const isSameProfileScope = useCallback(
    (startGen: number) =>
      isCurrentProfileGeneration(startGen) &&
      store.get(activeProfileAtom) === initialStoreProfileRef.current,
    [store],
  );
  const isScopeActive = useCallback(
    (startGen: number) => mountedRef.current && isSameProfileScope(startGen),
    [isSameProfileScope],
  );
  const { data: config, refetch: refetchConfig } = useConfig(true, profile);
  const patchConfig = usePatchConfig(profile);
  const { catalog } = useProviderCatalog();
  const probeProvider = useOptionalGatewayProbe(probeProviderOverride);
  const profileBusy = useSyncExternalStore(
    useCallback((listener) => subscribeAuxiliaryProfileBusy(profile, listener), [profile]),
    useCallback(() => isAuxiliaryProfileBusy(profile), [profile]),
    () => false,
  );
  const mutating = patchConfig.isPending || profileBusy;

  const allProviders = useMemo(() => {
    const custom = customProviderPresetsFromConfig(config, catalog.providers);
    return [...catalog.providers, ...custom];
  }, [catalog.providers, config]);

  const def = taskDef ?? AUXILIARY_TASK_BY_ID[taskId] ?? {
    id: taskId,
    name: taskId,
    shortName: taskId,
    description: "",
    defaultTimeout: 60,
    group: "advanced" as const,
  };
  const savedForm = useMemo(() => auxiliaryFormFromConfig(config, taskId, def), [config, def, taskId]);
  const savedFormKey = useMemo(() => JSON.stringify(savedForm), [savedForm]);
  const prevSavedFormKeyRef = useRef(savedFormKey);
  const [form, setForm] = useState<AuxiliaryTaskForm>(savedForm);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeFeedback, setProbeFeedback] = useState<AuxiliaryProbeFeedback | null>(null);
  const probeOpRef = useRef(0);

  // Sync form from server config only when the persisted value changes AND the
  // user has no unsaved local draft (R3 P2). Comparing against prevSavedFormKeyRef
  // also prevents post-save snap-back while the refetch is still in flight.
  useEffect(() => {
    if (dirty || savedFormKey === prevSavedFormKeyRef.current) return;
    prevSavedFormKeyRef.current = savedFormKey;
    probeOpRef.current += 1;
    setProbing(false);
    setProbeFeedback(null);
    setForm(savedForm);
  }, [dirty, savedForm, savedFormKey]);

  const supportsTimeout = def.supportsTimeout !== false;
  const supportsExtraBody = def.supportsExtraBody !== false;
  const existingSlot = getAuxiliarySlot(config, taskId);
  const showFallbackGuard =
    Boolean(def?.supportsAllowMainFallback) ||
    "allow_main_fallback" in existingSlot ||
    form.allowMainFallback === false;
  const hasInlineKey = Boolean(existingSlot.api_key);
  const hasExtraBody = supportsExtraBody && hasNonEmptyExtraBody(existingSlot.extra_body);
  const isAuto = form.provider === "auto";
  const canReset = !isAuto || hasInlineKey || Boolean(existingSlot.base_url) || hasExtraBody;
  const modelOptions = getAuxiliaryModelOptions(form.provider, allProviders, form.model);
  const showVisionWarn =
    taskId === "vision" && !isAuto && !isLikelyVisionCapable(form.provider, form.model, allProviders);
  const probeTarget = useMemo(
    () =>
      resolveAuxiliaryProbeTarget({
        config,
        form,
        def,
        allProviders,
        profile,
        mainModelFallback,
      }),
    [allProviders, config, def, form, mainModelFallback, profile],
  );
  const probeButtonLabel =
    isAuto && probeTarget.kind === "ready" ? "测试当前主模型连接" : "测试连接";

  const clearProbeState = () => {
    probeOpRef.current += 1;
    setProbing(false);
    setProbeFeedback(null);
  };

  const update = (patch: Partial<AuxiliaryTaskForm>) => {
    clearProbeState();
    setDirty(true);
    setSaved(false);
    setError("");
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleProbe = async () => {
    if (probing || mutating) return;
    if (probeTarget.kind === "auto_unavailable") return;
    if (probeTarget.kind === "invalid") {
      setProbeFeedback({
        tone: "err",
        title: "接口地址格式无效",
        detail: probeTarget.message,
      });
      return;
    }
    const startGen = getProfileSwitchGeneration();
    const opId = ++probeOpRef.current;
    const submittedKey = form.apiKey.trim();
    setProbing(true);
    setProbeFeedback(null);
    try {
      const rawResult = await probeProvider(probeTarget.params);
      if (!isScopeActive(startGen) || probeOpRef.current !== opId) return;
      const cleanResult = sanitizeProbeResult(rawResult, submittedKey);
      setProbeFeedback(formatAuxiliaryProbeFeedback(cleanResult, probeTarget));
    } catch (err) {
      if (!isScopeActive(startGen) || probeOpRef.current !== opId) return;
      setProbeFeedback(formatAuxiliaryProbeException(err, probeTarget, submittedKey));
    } finally {
      if (isScopeActive(startGen) && probeOpRef.current === opId) {
        setProbing(false);
      }
    }
  };

  const handleSave = async () => {
    clearProbeState();
    setError("");
    setSaved(false);
    const { patch, error: validationError } = buildAuxiliarySlotPatch(config, taskId, form, def);
    if (validationError || !patch) {
      setError(validationError ?? "参数校验失败");
      return;
    }
    const startGen = getProfileSwitchGeneration();
    const boundProfile = profile;
    const nextProvider = form.provider.trim() || "auto";
    const nextBaseUrl = nextProvider === "auto" ? "" : form.baseUrl.trim();
    const desiredApiMode = def?.supportsApiMode ? (form.apiMode ?? "").trim() : "";
    let settledBaseUrl = nextBaseUrl;

    try {
      await runSerializedAuxiliaryMutation(boundProfile, [taskId], async (ctx) => {
        const latestConfig = await fetchProfileConfigDirect(boundProfile);
        const currentExistingSlot = getAuxiliarySlot(latestConfig, taskId);
        const freshBuilt = buildAuxiliarySlotPatch(latestConfig, taskId, form, def);
        if (freshBuilt.error || !freshBuilt.patch) {
          throw new Error(freshBuilt.error ?? "参数校验失败");
        }
        const baseSlot: Record<string, unknown> = nextProvider === "auto"
          ? {
              ...freshBuilt.patch.auxiliary[taskId],
              provider: "auto",
              model: "",
              base_url: "",
              api_key: "",
              ...(supportsExtraBody ? { extra_body: {} } : {}),
            }
          : freshBuilt.patch.auxiliary[taskId];
        const nextExtraBody =
          supportsExtraBody &&
          baseSlot.extra_body &&
          typeof baseSlot.extra_body === "object" &&
          !Array.isArray(baseSlot.extra_body)
            ? (baseSlot.extra_body as Record<string, unknown>)
            : {};
        const hasRemovedKeys =
          supportsExtraBody && hasRemovedExtraBodyKeys(currentExistingSlot.extra_body, nextExtraBody);
        const hasPreservedExtraKeys = Object.keys(nextExtraBody).length > 0;
        if (hasRemovedKeys && hasPreservedExtraKeys) {
          throw new Error(
            "当前内核暂不支持原地删除 extra_body 中的部分字段（避免中断导致保留字段丢失）。请先点击「改回自动」或清空 extra_body 保存后，再重新填入需要保留的 JSON 字段。",
          );
        }
        const needsFullClear = hasRemovedKeys && !hasPreservedExtraKeys;
        const oldProviderNorm =
          typeof currentExistingSlot.provider === "string"
            ? currentExistingSlot.provider.trim().toLowerCase()
            : "";
        const newProviderNorm = nextProvider.trim().toLowerCase();
        const providerChanged =
          (oldProviderNorm === "auto" ? "" : oldProviderNorm) !==
          (newProviderNorm === "auto" ? "" : newProviderNorm);
        const needsApiModeReapply = Boolean(
          desiredApiMode && hasAuxiliaryRouteChanged(currentExistingSlot, nextProvider, nextBaseUrl),
        );

        if (needsFullClear) {
          await patchConfig.mutateAsync({
            auxiliary: { [taskId]: { ...baseSlot, extra_body: "" } },
          });
        } else {
          await patchConfig.mutateAsync({ auxiliary: { [taskId]: baseSlot } });
        }

        // Complete Step 2 using an independent profile-bound GET that cannot be canceled by
        // profile switching (R4 P1-1), handles Core-stripped carried base_url (R4 P1-2), and
        // refuses to overwrite a newer concurrent client's non-empty api_mode (R4 P1-3).
        if (needsFullClear || needsApiModeReapply) {
          if (!ctx.isLatest(taskId)) return;
          const followUp: Record<string, unknown> = {};
          if (needsFullClear) followUp.extra_body = {};
          if (needsApiModeReapply) {
            const postStep1 = await fetchProfileConfigDirect(boundProfile);
            const liveSlot = getAuxiliarySlot(postStep1, taskId);
            const liveApiMode = typeof liveSlot.api_mode === "string" ? liveSlot.api_mode.trim() : "";
            settledBaseUrl = typeof liveSlot.base_url === "string" ? liveSlot.base_url : "";
            if (!isEffectiveAuxiliaryRouteSettled(liveSlot, nextProvider, nextBaseUrl, providerChanged)) {
              if (isScopeActive(startGen)) void refetchConfig?.();
              throw new Error(
                `该槽位在保存期间已被其他客户端修改（当前服务商：${String(liveSlot.provider || "auto")}，协议：${liveApiMode || "自动"}），已保留最新配置并刷新。`,
              );
            }
            if (liveApiMode && liveApiMode !== desiredApiMode) {
              if (isScopeActive(startGen)) void refetchConfig?.();
              throw new Error(
                `该槽位接口协议在保存期间已被其他客户端更新为 ${liveApiMode}，未用旧值 ${desiredApiMode} 覆盖，请确认最新配置。`,
              );
            }
            if (!liveApiMode) {
              followUp.api_mode = desiredApiMode;
            }
          }
          if (Object.keys(followUp).length > 0) {
            await patchConfig.mutateAsync({ auxiliary: { [taskId]: followUp } });
          }
        }

        // Independent authoritative readback check (R3 P1-3 / R4 P1-1).
        if (desiredApiMode) {
          const readback = await fetchProfileConfigDirect(boundProfile);
          const readbackSlot = getAuxiliarySlot(readback, taskId);
          settledBaseUrl = typeof readbackSlot.base_url === "string" ? readbackSlot.base_url : settledBaseUrl;
          const persistedMode = String(readbackSlot.api_mode ?? "").trim();
          if (persistedMode !== desiredApiMode) {
            throw new Error(
              `接口协议（api_mode）保存未生效：期望 ${desiredApiMode}，实际回读为 ${persistedMode || "空"}。`,
            );
          }
        }
      });

      if (!isScopeActive(startGen)) return;
      setDirty(false);
      setForm((prev) => ({
        ...prev,
        apiKey: "",
        baseUrl: nextProvider === "auto" ? "" : settledBaseUrl,
        ...(nextProvider === "auto" ? { model: "", extraBody: "" } : {}),
      }));
      setSaved(true);
      onSaved?.();
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setError(formatOperationError(err, "保存配置"));
    }
  };

  const handleReset = async () => {
    clearProbeState();
    setError("");
    setSaved(false);
    const startGen = getProfileSwitchGeneration();
    const boundProfile = profile;
    try {
      await runSerializedAuxiliaryMutation(boundProfile, [taskId], async (ctx) => {
        const latestConfig = await fetchProfileConfigDirect(boundProfile);
        const currentExistingSlot = getAuxiliarySlot(latestConfig, taskId);
        const currentHasExtraBody =
          supportsExtraBody && hasNonEmptyExtraBody(currentExistingSlot.extra_body);
        const existingApiMode =
          def?.supportsApiMode && typeof currentExistingSlot.api_mode === "string"
            ? currentExistingSlot.api_mode.trim()
            : "";
        const needsApiModeReapply = Boolean(
          existingApiMode && hasAuxiliaryRouteChanged(currentExistingSlot, "auto", ""),
        );
        // Preserve slot-specific fields like review.api_mode and background_review.enabled
        // by omitting them from the deep-merge reset payload.
        const resetSlot: Record<string, unknown> = {
          provider: "auto",
          model: "",
          base_url: "",
          api_key: "",
          ...(supportsExtraBody ? { extra_body: currentHasExtraBody ? "" : {} } : {}),
          ...(supportsTimeout ? { timeout: null } : {}),
          ...(taskId === "vision" ? { download_timeout: null } : {}),
        };
        await patchConfig.mutateAsync({ auxiliary: { [taskId]: resetSlot } });
        if (currentHasExtraBody || needsApiModeReapply) {
          if (!ctx.isLatest(taskId)) return;
          const followUp: Record<string, unknown> = {};
          if (currentHasExtraBody) followUp.extra_body = {};
          if (needsApiModeReapply) {
            const postStep1 = await fetchProfileConfigDirect(boundProfile);
            const liveSlot = getAuxiliarySlot(postStep1, taskId);
            const liveApiMode = typeof liveSlot.api_mode === "string" ? liveSlot.api_mode.trim() : "";
            if (!isEffectiveAuxiliaryRouteSettled(liveSlot, "auto", "", true)) {
              if (isScopeActive(startGen)) void refetchConfig?.();
              throw new Error(
                `该槽位在重置期间已被其他客户端修改（当前服务商：${String(liveSlot.provider || "auto")}，协议：${liveApiMode || "自动"}），已保留最新配置并刷新。`,
              );
            }
            if (liveApiMode && liveApiMode !== existingApiMode) {
              if (isScopeActive(startGen)) void refetchConfig?.();
              throw new Error(
                `重置期间接口协议已被其他客户端更新为 ${liveApiMode}，未用旧值 ${existingApiMode} 覆盖，请确认最新配置。`,
              );
            }
            if (!liveApiMode) {
              followUp.api_mode = existingApiMode;
            }
          }
          if (Object.keys(followUp).length > 0) {
            await patchConfig.mutateAsync({ auxiliary: { [taskId]: followUp } });
          }
        }
        if (existingApiMode) {
          const readback = await fetchProfileConfigDirect(boundProfile);
          const persistedMode = String(getAuxiliarySlot(readback, taskId).api_mode ?? "").trim();
          if (persistedMode !== existingApiMode) {
            throw new Error(
              `重置后接口协议（api_mode）未保留：期望 ${existingApiMode}，实际回读为 ${persistedMode || "空"}。`,
            );
          }
        }
      });

      if (!isScopeActive(startGen)) return;
      setForm((prev) => ({
        ...prev,
        provider: "auto",
        model: "",
        baseUrl: "",
        apiKey: "",
        timeout: "",
        downloadTimeout: "",
        extraBody: "",
      }));
      setDirty(false);
      setSaved(true);
      onSaved?.();
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setError(formatOperationError(err, "重置配置"));
    }
  };

  return (
    <div className={s.stack}>
      {def?.supportsEnabledToggle ? (
        <div className={s.row}>
          <div className={s.rowText}>
            <div className={s.rowLabel}>
              <span>自动后台复盘</span>
            </div>
            <div className={s.rowSub}>
              关闭后不再在对话结束后自动进行后台复盘（手动使用 /refine 仍可用）。
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-label="自动后台复盘"
            aria-checked={form.enabled !== false}
            className={s.toggle}
            data-on={form.enabled !== false ? "true" : undefined}
            onClick={() => update({ enabled: !(form.enabled !== false) })}
          />
        </div>
      ) : null}

      {showFallbackGuard ? (
        <div className={s.row}>
          <div className={s.rowText}>
            <div className={s.rowLabel}>
              <span>失败时禁止静默回退主模型</span>
            </div>
            <div className={s.rowSub}>
              开启后，辅助模型超时或限流时直接报错，不将后台请求静默发给主对话模型。
            </div>
          </div>
          <Button
            variant="plain"
            role="switch"
            aria-label="失败时禁止静默回退主模型"
            data-testid={`aux-fallback-guard-${taskId}`}
            aria-checked={form.allowMainFallback === false}
            className={s.toggle}
            data-on={form.allowMainFallback === false ? "true" : undefined}
            onClick={() => update({ allowMainFallback: form.allowMainFallback === false })}
          />
        </div>
      ) : null}

      <div className={s.formGrid3}>
        <Field label="服务商">
          <Select
            aria-label={`${def.name}服务商`}
            value={form.provider}
            onChange={(event) => {
              const nextProvider = event.target.value;
              const preset = allProviders.find((item) => item.id === nextProvider);
              update({
                provider: nextProvider,
                model: nextProvider === "auto" ? "" : preset?.defaultModel ?? "",
                // Clear inherited custom base_url when switching providers so an old provider's
                // custom endpoint is never carried onto the new provider (R4 P1-2).
                ...(nextProvider !== form.provider ? { baseUrl: "" } : {}),
              });
            }}
          >
            <option value="auto">自动（优先沿用主模型）</option>
            {allProviders.map((provider) => (
              <option key={provider.id} value={provider.id}>
                {provider.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field label="模型 ID">
          {isAuto ? (
            <Input value="" placeholder="自动模式下无需指定" disabled />
          ) : (
            <ModelCombobox
              label={`${def.name}模型`}
              value={form.model}
              onChange={(model) => update({ model })}
              options={modelOptions}
              placeholder="输入或选择模型 ID"
            />
          )}
        </Field>

        {def?.supportsApiMode ? (
          <Field label="接口协议">
            <Select
              aria-label={`${def.name}接口协议`}
              value={form.apiMode ?? ""}
              onChange={(event) => update({ apiMode: event.target.value })}
            >
              <option value="">自动（跟随服务商）</option>
              <option value="chat_completions">OpenAI Chat Completions</option>
              <option value="anthropic_messages">Anthropic Messages</option>
              <option value="codex_responses">OpenAI Responses</option>
            </Select>
          </Field>
        ) : supportsTimeout ? (
          <Field label={`超时（秒，默认 ${def.defaultTimeout}）`}>
            <Input
              aria-label={`${def.name}超时`}
              value={form.timeout}
              placeholder={String(def.defaultTimeout)}
              onChange={(event) => update({ timeout: event.target.value })}
            />
          </Field>
        ) : null}
      </div>

      {showVisionWarn ? (
        <Alert tone="warning" layout="inline">
          <p>
            选中的模型 <code>{form.model}</code> 看起来不支持图片输入，请改选视觉模型（如 Qwen-VL / Gemini / Claude / GPT-4o）。
          </p>
        </Alert>
      ) : null}

      <details className={s.collapse}>
        <summary className={s.collapseSummary}>
          <span>高级设置</span>
          <span>展开</span>
        </summary>
        <div className={s.collapseBody}>
          <div className={taskId === "vision" ? s.formGrid3 : s.formGrid2}>
            <Field label="自定义接口地址">
              <Input
                value={form.baseUrl}
                placeholder="可选，OpenAI 兼容地址"
                onChange={(event) => update({ baseUrl: event.target.value })}
              />
            </Field>
            <Field label="独立 API Key">
              <Input
                type="password"
                value={form.apiKey}
                placeholder={hasInlineKey ? "已保存独立密钥（留空不变）" : "可选，留空沿用服务商密钥"}
                onChange={(event) => update({ apiKey: event.target.value })}
              />
            </Field>
            {taskId === "vision" ? (
              <Field label="图片下载超时（秒）">
                <Input
                  value={form.downloadTimeout}
                  placeholder="30"
                  onChange={(event) => update({ downloadTimeout: event.target.value })}
                />
              </Field>
            ) : null}
          </div>
          {supportsExtraBody ? (
            <Field label="额外请求参数（JSON，可选）">
              <Textarea
                rows={3}
                value={form.extraBody}
                placeholder='例如 {"temperature": 0.1}'
                onChange={(event) => update({ extraBody: event.target.value })}
              />
            </Field>
          ) : null}
        </div>
      </details>

      {error ? <div className={s.feedbackErr} role="alert">{error}</div> : null}
      {saved ? <div className={s.feedbackOk}>✓ 已保存 {def.name} 配置</div> : null}

      {probeFeedback ? (
        <div
          className={s.probeCard}
          data-tone={probeFeedback.tone}
          data-testid={`aux-probe-feedback-${taskId}`}
          role={probeFeedback.tone === "err" ? "alert" : "status"}
          aria-live="polite"
        >
          <div className={s.probeHead}>
            <span className={s.probeTitle}>{probeFeedback.title}</span>
            {probeFeedback.metrics ? (
              <span className={s.probeMetrics}>{probeFeedback.metrics}</span>
            ) : null}
          </div>
          <p className={s.probeDetail}>{probeFeedback.detail}</p>
          {probeFeedback.extraHint ? (
            <p className={s.probeDetail}>{probeFeedback.extraHint}</p>
          ) : null}
          {probeFeedback.targetUrl ? (
            <p className={s.probeTarget}>目标地址：{probeFeedback.targetUrl}</p>
          ) : null}
        </div>
      ) : null}

      <div className={s.rowActions}>
        <Button
          type="button"
          variant="solid"
          tone="accent"
          loading={patchConfig.isPending}
          disabled={mutating}
          onClick={() => void handleSave()}
        >
          {saveLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          loading={probing}
          disabled={mutating || probing || probeTarget.kind === "auto_unavailable"}
          title={probeTarget.kind === "auto_unavailable" ? probeTarget.message : undefined}
          data-testid={`aux-probe-btn-${taskId}`}
          onClick={() => void handleProbe()}
        >
          {probeButtonLabel}
        </Button>
        {showResetButton && canReset ? (
          <Button
            type="button"
            variant="outline"
            disabled={mutating || probing}
            onClick={() => void handleReset()}
          >
            改回自动
          </Button>
        ) : null}
      </div>

      {probeTarget.kind === "auto_unavailable" ? (
        <div className={s.probeHint} data-testid={`aux-probe-auto-hint-${taskId}`}>
          {probeTarget.message}
        </div>
      ) : null}
    </div>
  );
}
