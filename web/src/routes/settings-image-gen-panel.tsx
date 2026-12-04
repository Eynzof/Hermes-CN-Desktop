import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Field, Select } from "@hermes/shared-ui";
import type { EnvVarInfo } from "@hermes/protocol";
import { useSaveConfig } from "@/hooks/use-config";
import { useRevealEnv } from "@/hooks/use-env";
import { useGateway } from "@/hooks/use-gateway";
import { providerModelsErrorText } from "@/hooks/use-provider-models";
import { ModelCombobox } from "@/components/settings/model-combobox";
import { getProviderEntry, type ProviderPreset } from "@/lib/provider-catalog";
import {
  buildImageGenUpdate,
  IMAGE_GEN_OFF,
  IMAGE_GEN_OPENAI,
  imageGenModelOptions,
  imageGenStateFromConfig,
  isOtherBackend,
  otherBackendLabel,
  otherBackendName,
  pickImageModelIds,
  type ImageGenState,
} from "@/lib/image-gen-config";
import s from "./settings.module.css";

// 生图服务：让 Agent 的 image_generate 工具走「模型」里配置的中转站（OpenAI 兼容
// /images/generations），或 OpenAI 官方 API。其它后端（FAL、Krea 等）仍由
// config.yaml / CLI 管理，这里只展示，不改写。

export function ImageGenPanel({
  config,
  customProviders,
  envVars,
}: {
  config: Record<string, any>;
  /** 「模型」页里的自定义渠道（id 形如 `custom:<名称>`）。 */
  customProviders: ProviderPreset[];
  envVars: Record<string, EnvVarInfo>;
}) {
  const saveConfig = useSaveConfig();
  const revealEnv = useRevealEnv();
  const { listProviderModels } = useGateway();
  const saved = useMemo(() => imageGenStateFromConfig(config), [config]);
  const [form, setForm] = useState<ImageGenState>(saved);
  const [discovered, setDiscovered] = useState<string[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoverMessage, setDiscoverMessage] = useState("");
  const [error, setError] = useState("");
  const [savedHint, setSavedHint] = useState(false);

  useEffect(() => {
    setForm(saved);
  }, [saved]);

  const selectedCustom = customProviders.find((p) => p.id === form.backend);
  const isCustom = form.backend.startsWith("custom:");
  const isOther = isOtherBackend(form.backend);
  const missingCustom = isCustom && !selectedCustom;
  const anthropicRelay = selectedCustom?.apiMode === "anthropic_messages";
  const openaiKeySet = Boolean(envVars.OPENAI_API_KEY?.is_set);
  const falKeySet = Boolean(envVars.FAL_KEY?.is_set);
  const dirty = form.backend !== saved.backend || form.model.trim() !== saved.model;
  const options = imageGenModelOptions(form.backend, discovered, form.model);

  const update = (patch: Partial<ImageGenState>) => {
    setSavedHint(false);
    setError("");
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const changeBackend = (backend: string) => {
    setDiscovered([]);
    setDiscoverMessage("");
    update({ backend, model: backend === saved.backend ? saved.model : "" });
  };

  const discoverModels = async () => {
    if (!selectedCustom) return;
    setDiscovering(true);
    setDiscoverMessage("");
    try {
      const entry = getProviderEntry(config, selectedCustom.id);
      let apiKey = typeof entry.api_key === "string" ? entry.api_key.trim() : "";
      const keyEnv = String(entry.key_env || entry.api_key_env || "").trim();
      if (!apiKey && keyEnv) apiKey = (await revealEnv.mutateAsync(keyEnv)).value ?? "";
      const result = await listProviderModels({
        provider: selectedCustom.id,
        base_url: selectedCustom.baseUrl,
        api_key: apiKey || undefined,
      });
      if (!result.ok) throw new Error(result.error ?? "模型列表获取失败");
      const picked = pickImageModelIds(result.models);
      setDiscovered(picked);
      setDiscoverMessage(
        picked.length > 0
          ? `从渠道找到 ${picked.length} 个生图模型`
          : "渠道的模型列表里没有找到生图模型，可以直接输入中转站提供的模型名",
      );
    } catch (err) {
      setDiscoverMessage(`获取失败：${providerModelsErrorText(err)}`);
    } finally {
      setDiscovering(false);
    }
  };

  const save = async () => {
    setError("");
    setSavedHint(false);
    try {
      await saveConfig.mutateAsync(buildImageGenUpdate(config, form));
      setSavedHint(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err || "保存失败"));
    }
  };

  return (
    <div className={s.auxModels}>
      <div className={s.auxIntroCard}>
        <div>
          <div className={s.auxIntroTitle}>生图服务</div>
          <p>
            让 Agent 的「生成图片」工具使用哪个服务。选择「主模型」里添加的<b>自定义渠道（中转站）</b>时，会复用它的地址和 API Key，调用
            OpenAI 兼容的 <b>/v1/images/generations</b> 接口；模型名填中转站提供的生图模型，例如 gpt-image-2。
          </p>
          <p>保存后在新对话中生效。生图通常按张计费，请以服务商价格为准。</p>
        </div>
      </div>

      <div className={s.imageGenForm}>
        <Field label="生图服务" className={s.fieldRow}>
          <Select
            aria-label="生图服务"
            value={form.backend}
            onChange={(event) => changeBackend(event.target.value)}
          >
            <option value={IMAGE_GEN_OFF}>
              {falKeySet ? "默认 · 使用 FAL（已配置 FAL_KEY）" : "不启用"}
            </option>
            {customProviders.length > 0 && (
              <optgroup label="自定义渠道（中转站）">
                {customProviders.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                    {provider.baseUrl ? ` · ${provider.baseUrl}` : ""}
                  </option>
                ))}
              </optgroup>
            )}
            {missingCustom && (
              <option value={form.backend}>{form.backend.replace(/^custom:/, "")}（渠道已不存在）</option>
            )}
            <option value={IMAGE_GEN_OPENAI}>OpenAI 官方 API（OPENAI_API_KEY）</option>
            {isOther && (
              <option value={form.backend}>
                {otherBackendLabel(otherBackendName(form.backend))}（在 config.yaml 中配置）
              </option>
            )}
          </Select>
        </Field>

        {!isOther && form.backend !== IMAGE_GEN_OFF && (
          <Field label="生图模型" className={s.fieldRow}>
            <div className={s.imageGenModelRow}>
              <ModelCombobox
                label="生图模型"
                value={form.model}
                onChange={(model) => update({ model })}
                options={options}
                placeholder={form.backend === IMAGE_GEN_OPENAI ? "留空使用 gpt-image-2-medium" : "例如 gpt-image-2"}
              />
              {isCustom && selectedCustom && (
                <Button
                  type="button"
                  variant="outline"
                  loading={discovering}
                  onClick={() => void discoverModels()}
                >
                  从渠道获取模型
                </Button>
              )}
            </div>
          </Field>
        )}
        {discoverMessage && <div className={s.desc}>{discoverMessage}</div>}

        {customProviders.length === 0 && form.backend === IMAGE_GEN_OFF && (
          <div className={s.desc}>还没有自定义渠道。先在「主模型」里添加中转站，再回来选择它作为生图服务。</div>
        )}
        {isCustom && !form.model.trim() && (
          <Alert tone="warning" layout="inline">
            <p>中转站的模型名各不相同，请填写它提供的生图模型；留空时会发送 OpenAI 默认的 gpt-image-2。</p>
          </Alert>
        )}
        {anthropicRelay && (
          <Alert tone="warning" layout="inline">
            <p>这个渠道使用 Anthropic 协议，通常不提供 OpenAI 兼容的生图接口。</p>
          </Alert>
        )}
        {missingCustom && (
          <Alert tone="warning" layout="inline">
            <p>配置里引用的渠道已被删除，请重新选择。</p>
          </Alert>
        )}
        {form.backend === IMAGE_GEN_OPENAI && !openaiKeySet && (
          <Alert tone="warning" layout="inline">
            <p>还没有设置 OPENAI_API_KEY，可以在「主模型 → 高级环境变量」中添加。</p>
          </Alert>
        )}
        {isOther && (
          <div className={s.desc}>
            当前使用 {otherBackendLabel(otherBackendName(form.backend))}，由 config.yaml 的 image_gen 段管理；改选上面的选项后保存即可切换。
          </div>
        )}

        {error && <div className={s.modelPickerError}>保存失败：{error}</div>}
        {savedHint && <div className={s.auxSavedHint}>✓ 生图服务已保存，新对话生效</div>}

        <div className={s.providerActions}>
          <Button
            type="button"
            variant="solid"
            tone="accent"
            loading={saveConfig.isPending}
            disabled={!dirty || isOther || missingCustom}
            onClick={() => void save()}
          >
            保存生图服务
          </Button>
        </div>
      </div>
    </div>
  );
}
