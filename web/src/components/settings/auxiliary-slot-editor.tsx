import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useStore } from "jotai";
import { Alert, Button, Field, Input, Select, Textarea } from "@hermes/shared-ui";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import { customProviderPresetsFromConfig } from "@/lib/provider-catalog";
import {
  AUXILIARY_TASK_BY_ID,
  auxiliaryFormFromConfig,
  buildAuxiliarySlotPatch,
  getAuxiliaryModelOptions,
  getAuxiliarySlot,
  hasNonEmptyExtraBody,
  hasRemovedExtraBodyKeys,
  isLikelyVisionCapable,
} from "@/lib/auxiliary-config";
import { getProfileSwitchGeneration, isCurrentProfileGeneration } from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";
import { ModelCombobox } from "@/components/settings/model-combobox";
import type { AuxiliaryTaskForm, AuxiliaryTaskId } from "@/routes/settings-models-constants";
import s from "./capability-hub.module.css";

export interface AuxiliarySlotEditorProps {
  taskId: AuxiliaryTaskId;
  saveLabel?: string;
  showResetButton?: boolean;
  onSaved?: () => void;
}

export function AuxiliarySlotEditor(props: AuxiliarySlotEditorProps) {
  const profile = useActiveProfileName();
  return <AuxiliarySlotEditorInner key={`${profile}:${props.taskId}`} profile={profile} {...props} />;
}

function AuxiliarySlotEditorInner({
  profile,
  taskId,
  saveLabel = "保存设置",
  showResetButton = true,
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
  const { data: config } = useConfig(true, profile);
  const patchConfig = usePatchConfig(profile);
  const { catalog } = useProviderCatalog();

  const allProviders = useMemo(() => {
    const custom = customProviderPresetsFromConfig(config, catalog.providers);
    return [...catalog.providers, ...custom];
  }, [catalog.providers, config]);

  const savedForm = useMemo(() => auxiliaryFormFromConfig(config, taskId), [config, taskId]);
  const [form, setForm] = useState<AuxiliaryTaskForm>(savedForm);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  // Sync form from server config without clearing the saved confirmation banner on post-save refetch.
  useEffect(() => {
    setForm(savedForm);
  }, [savedForm]);

  const def = AUXILIARY_TASK_BY_ID[taskId];
  const existingSlot = getAuxiliarySlot(config, taskId);
  const hasInlineKey = Boolean(existingSlot.api_key);
  const hasExtraBody = hasNonEmptyExtraBody(existingSlot.extra_body);
  const isAuto = form.provider === "auto";
  const canReset = !isAuto || hasInlineKey || Boolean(existingSlot.base_url) || hasExtraBody;
  const modelOptions = getAuxiliaryModelOptions(form.provider, allProviders, form.model);
  const showVisionWarn =
    taskId === "vision" && !isAuto && !isLikelyVisionCapable(form.provider, form.model, allProviders);

  const update = (patch: Partial<AuxiliaryTaskForm>) => {
    setSaved(false);
    setError("");
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const handleSave = async () => {
    setError("");
    setSaved(false);
    const { patch, error: validationError } = buildAuxiliarySlotPatch(config, taskId, form);
    if (validationError || !patch) {
      setError(validationError ?? "参数校验失败");
      return;
    }
    const startGen = getProfileSwitchGeneration();
    const nextProvider = form.provider.trim() || "auto";
    const baseSlot: Record<string, unknown> = nextProvider === "auto"
      ? {
          ...patch.auxiliary[taskId],
          provider: "auto",
          model: "",
          base_url: "",
          api_key: "",
          extra_body: {},
        }
      : patch.auxiliary[taskId];
    const nextExtraBody = (baseSlot.extra_body && typeof baseSlot.extra_body === "object" && !Array.isArray(baseSlot.extra_body))
      ? (baseSlot.extra_body as Record<string, unknown>)
      : {};
    const hasRemovedKeys = hasRemovedExtraBodyKeys(existingSlot.extra_body, nextExtraBody);
    const hasPreservedExtraKeys = Object.keys(nextExtraBody).length > 0;
    if (hasRemovedKeys && hasPreservedExtraKeys) {
      setError("当前内核暂不支持原地删除 extra_body 中的部分字段（避免中断导致保留字段丢失）。请先点击「改回自动」或清空 extra_body 保存后，再重新填入需要保留的 JSON 字段。");
      return;
    }
    const needsFullClear = hasRemovedKeys && !hasPreservedExtraKeys;
    try {
      if (needsFullClear) {
        await patchConfig.mutateAsync({
          auxiliary: { [taskId]: { ...baseSlot, extra_body: "" } },
        });
        if (!isSameProfileScope(startGen)) return;
        await patchConfig.mutateAsync({
          auxiliary: { [taskId]: { extra_body: {} } },
        });
      } else {
        await patchConfig.mutateAsync({ auxiliary: { [taskId]: baseSlot } });
      }
      if (!isScopeActive(startGen)) return;
      setForm((prev) => ({
        ...prev,
        apiKey: "",
        ...(nextProvider === "auto" ? { baseUrl: "", model: "", extraBody: "" } : {}),
      }));
      setSaved(true);
      onSaved?.();
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setError(err instanceof Error ? err.message : String(err || "保存失败"));
    }
  };

  const handleReset = async () => {
    setError("");
    setSaved(false);
    const startGen = getProfileSwitchGeneration();
    const resetSlot = {
      provider: "auto",
      model: "",
      base_url: "",
      api_key: "",
      extra_body: hasExtraBody ? "" : {},
      timeout: null,
      ...(taskId === "vision" ? { download_timeout: null } : {}),
    };
    try {
      await patchConfig.mutateAsync({ auxiliary: { [taskId]: resetSlot } });
      if (!isSameProfileScope(startGen)) return;
      if (hasExtraBody) {
        await patchConfig.mutateAsync({ auxiliary: { [taskId]: { extra_body: {} } } });
      }
      if (!isScopeActive(startGen)) return;
      setSaved(true);
      onSaved?.();
    } catch (err) {
      if (!isScopeActive(startGen)) return;
      setError(err instanceof Error ? err.message : String(err || "重置失败"));
    }
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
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

        <Field label={`超时（秒，默认 ${def.defaultTimeout}）`}>
          <Input
            aria-label={`${def.name}超时`}
            value={form.timeout}
            placeholder={String(def.defaultTimeout)}
            onChange={(event) => update({ timeout: event.target.value })}
          />
        </Field>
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
          <span>高级设置（自定义 Base URL / 内联 API Key{taskId === "vision" ? " / 图片下载超时" : ""} / extra_body）</span>
          <span>展开</span>
        </summary>
        <div className={s.collapseBody}>
          <div className={taskId === "vision" ? s.formGrid3 : s.formGrid2}>
            <Field label="自定义 Base URL">
              <Input
                value={form.baseUrl}
                placeholder="可选，OpenAI 兼容地址"
                onChange={(event) => update({ baseUrl: event.target.value })}
              />
            </Field>
            <Field label="内联 API Key">
              <Input
                type="password"
                value={form.apiKey}
                placeholder={hasInlineKey ? "已保存内联密钥（留空不变）" : "可选，留空走服务商密钥"}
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
          <Field label="extra_body（JSON 对象，可选）">
            <Textarea
              rows={3}
              value={form.extraBody}
              placeholder='例如 {"temperature": 0.1}'
              onChange={(event) => update({ extraBody: event.target.value })}
            />
          </Field>
        </div>
      </details>

      {error ? <div className={s.feedbackErr} role="alert">{error}</div> : null}
      {saved ? <div className={s.feedbackOk}>✓ 已保存 {def.name} 配置</div> : null}

      <div className={s.rowActions}>
        <Button
          type="button"
          variant="solid"
          tone="accent"
          loading={patchConfig.isPending}
          onClick={() => void handleSave()}
        >
          {saveLabel}
        </Button>
        {showResetButton && canReset ? (
          <Button
            type="button"
            variant="outline"
            disabled={patchConfig.isPending}
            onClick={() => void handleReset()}
          >
            改回自动
          </Button>
        ) : null}
      </div>
    </div>
  );
}
