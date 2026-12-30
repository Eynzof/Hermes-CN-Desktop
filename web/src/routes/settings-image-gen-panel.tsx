import { useEffect, useMemo, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { Link, useInRouterContext } from "react-router-dom";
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
  const inRouter = useInRouterContext();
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
      if (!result.ok) throw new Error(result.error ?? "没能获取模型列表");
      const picked = pickImageModelIds(result.models);
      setDiscovered(picked);
      setDiscoverMessage(
        picked.length > 0
          ? `找到 ${picked.length} 个生图模型`
          : "模型列表里没有生图模型，可以直接填写中转站提供的模型名",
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
      setError(formatOperationError(err, "保存生图服务配置"));
    }
  };

  return (
    <div className={s.auxModels}>
      <div className={s.auxIntroCard}>
        <div>
          <div className={s.auxIntroTitle}>生图服务</div>
          <p>
            选择“生成图片”工具使用的服务。如果选择在“主模型”里添加的<b>自定义服务商（中转站）</b>，会沿用它的地址和 API Key，调用
            OpenAI 兼容的 <b>/v1/images/generations</b> 接口；模型名请填中转站提供的生图模型，例如 gpt-image-2。
          </p>
          <p>保存后在新对话中生效。生图一般按张收费，价格以服务商为准。</p>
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
              <optgroup label="自定义服务商（中转站）">
                {customProviders.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                    {provider.baseUrl ? ` · ${provider.baseUrl}` : ""}
                  </option>
                ))}
              </optgroup>
            )}
            {missingCustom && (
              <option value={form.backend}>{form.backend.replace(/^custom:/, "")}（服务商已删除）</option>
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
                  获取模型列表
                </Button>
              )}
            </div>
          </Field>
        )}
        {discoverMessage && <div className={s.desc}>{discoverMessage}</div>}

        {customProviders.length === 0 && form.backend === IMAGE_GEN_OFF && (
          <div className={s.desc}>还没有自定义服务商。请先在“主模型”里添加中转站，再回来选择它。</div>
        )}
        {isCustom && !form.model.trim() && (
          <Alert tone="warning" layout="inline">
            <p>各家中转站的模型名不一样，请填写它提供的生图模型；留空则使用 OpenAI 默认的 gpt-image-2。</p>
          </Alert>
        )}
        {anthropicRelay && (
          <Alert tone="warning" layout="inline">
            <p>这个服务商使用 Anthropic 格式，一般不提供 OpenAI 兼容的生图接口。</p>
          </Alert>
        )}
        {missingCustom && (
          <Alert tone="warning" layout="inline">
            <p>配置里用到的服务商已被删除，请重新选择。</p>
          </Alert>
        )}
        {form.backend === IMAGE_GEN_OPENAI && !openaiKeySet && (
          <Alert tone="warning" layout="inline">
            <p>
              还没有设置 OPENAI_API_KEY，可以在
              {inRouter ? (
                <Link to="/env-vars" className={s.link}>「密钥与环境变量」（/env-vars）</Link>
              ) : (
                "「密钥与环境变量」（/env-vars）"
              )}
              中添加。
            </p>
          </Alert>
        )}
        {isOther && (
          <div className={s.desc}>
            当前使用 {otherBackendLabel(otherBackendName(form.backend))}，它在 config.yaml 的 image_gen 部分配置。在上面改选其他服务并保存即可切换。
          </div>
        )}

        {error && <div className={s.modelPickerError}>保存失败：{error}</div>}
        {savedHint && <div className={s.auxSavedHint}>✓ 已保存，新对话中生效</div>}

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
