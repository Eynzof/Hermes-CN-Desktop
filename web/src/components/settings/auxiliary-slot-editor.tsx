import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Field, Input, Select, Textarea } from "@hermes/shared-ui";
import { useConfig, usePatchConfig } from "@/hooks/use-config";
import { useProviderCatalog } from "@/hooks/use-provider-catalog";
import { customProviderPresetsFromConfig } from "@/lib/provider-catalog";
import {
  AUXILIARY_TASK_BY_ID,
  auxiliaryFormFromConfig,
  buildAuxiliarySlotPatch,
  getAuxiliaryModelOptions,
  getAuxiliarySlot,
  isLikelyVisionCapable,
} from "@/lib/auxiliary-config";
import { ModelCombobox } from "@/components/settings/model-combobox";
import type { AuxiliaryTaskForm, AuxiliaryTaskId } from "@/routes/settings-models-constants";
import s from "./capability-hub.module.css";

export interface AuxiliarySlotEditorProps {
  taskId: AuxiliaryTaskId;
  saveLabel?: string;
  showResetButton?: boolean;
  onSaved?: () => void;
}

export function AuxiliarySlotEditor({
  taskId,
  saveLabel = "保存设置",
  showResetButton = true,
  onSaved,
}: AuxiliarySlotEditorProps) {
  const { data: config } = useConfig();
  const patchConfig = usePatchConfig();
  const { catalog } = useProviderCatalog();

  const allProviders = useMemo(() => {
    const custom = customProviderPresetsFromConfig(config, catalog.providers);
    return [...catalog.providers, ...custom];
  }, [catalog.providers, config]);

  const savedForm = useMemo(() => auxiliaryFormFromConfig(config, taskId), [config, taskId]);
  const [form, setForm] = useState<AuxiliaryTaskForm>(savedForm);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setForm(savedForm);
    setError("");
    setSaved(false);
  }, [savedForm, taskId]);

  const def = AUXILIARY_TASK_BY_ID[taskId];
  const existingSlot = getAuxiliarySlot(config, taskId);
  const hasInlineKey = Boolean(existingSlot.api_key);
  const isAuto = form.provider === "auto";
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
    try {
      await patchConfig.mutateAsync(patch);
      setForm((prev) => ({ ...prev, apiKey: "" }));
      setSaved(true);
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "保存失败"));
    }
  };

  const handleReset = async () => {
    setError("");
    setSaved(false);
    try {
      await patchConfig.mutateAsync({
        auxiliary: {
          [taskId]: {
            provider: "auto",
            model: "",
            base_url: "",
            timeout: null,
          },
        },
      });
      setSaved(true);
      onSaved?.();
    } catch (err) {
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
        {showResetButton && !isAuto ? (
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
