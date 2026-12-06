import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Field, Input, LoadingState, Select } from "@hermes/shared-ui";
import type { MoaConfigResponse, MoaModelSlot, MoaPresetConfig } from "@hermes/protocol";
import { useMoaConfig, useMoaSource, useSaveMoaConfig } from "@/hooks/use-moa-config";
import { useModelOptions } from "@/hooks/use-model-options";
import { conflictsWithLegacy, type MoaConfigSource } from "@/lib/moa-config-source";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { ModelCombobox } from "@/components/settings/model-combobox";
import s from "./settings.module.css";

// MoA（Mixture of Agents）预设编辑器。功能范围与交互对齐官方桌面端
// （Core apps/desktop settings/model-settings.tsx 的 Mixture of Agents 区块）：
// - 预设新建 / 删除 / 设为默认立即保存；
// - 参考模型与聚合器槽位的编辑先落本地，点「保存」才 PUT；
// - 服务商选择排除 moa 自身（禁止递归 MoA，后端保存时也会拒绝）；
// - enabled / 温度 / max_tokens 等字段不提供控件，原样 round-trip（官方同样如此）。

const MOA_SLUG = "moa";

interface SlotProviderOption {
  slug: string;
  name: string;
  models: string[];
}

function cloneSlot(slot: MoaModelSlot): MoaModelSlot {
  return { ...slot };
}

function clonePreset(preset: MoaPresetConfig): MoaPresetConfig {
  return {
    ...preset,
    reference_models: preset.reference_models.map(cloneSlot),
    aggregator: cloneSlot(preset.aggregator),
  };
}

function SlotEditor({
  title,
  slot,
  providerOptions,
  onChange,
  action,
}: {
  title: string;
  slot: MoaModelSlot;
  providerOptions: SlotProviderOption[];
  onChange: (patch: Partial<MoaModelSlot>) => void;
  action?: React.ReactNode;
}) {
  const current = providerOptions.find((p) => p.slug === slot.provider);
  // 当前 provider 不在网关列表里（如手工编辑过 config.yaml）时补一个占位
  // 选项，避免 Select 显示成第一个 option 造成误保存。
  const options = current
    ? providerOptions
    : slot.provider
      ? [{ slug: slot.provider, name: slot.provider, models: [] }, ...providerOptions]
      : providerOptions;

  return (
    <div className={s.auxEditorPanel}>
      <div className={s.auxEditorHeader}>
        <div>
          <div className={s.auxEditorTitle}>{title}</div>
          <div className={s.auxEditorSubtitle}>
            <code>{slot.provider || "?"}</code> · <code>{slot.model || "未选择模型"}</code>
          </div>
        </div>
        {action}
      </div>
      <div className={s.providerFormGrid}>
        <Field label="服务商" className={s.fieldRow}>
          <Select
            aria-label="服务商"
            value={slot.provider}
            onChange={(event) => onChange({ provider: event.target.value, model: "" })}
          >
            {!slot.provider && <option value="">选择服务商</option>}
            {options.map((provider) => (
              <option key={provider.slug} value={provider.slug}>
                {provider.name} · {provider.slug}
              </option>
            ))}
          </Select>
        </Field>
        <div className={s.fieldRow}>
          <div className={s.fieldLabel}>模型</div>
          <ModelCombobox
            label="模型"
            value={slot.model}
            onChange={(next) => onChange({ model: next })}
            options={current?.models ?? []}
            placeholder="搜索或输入模型 ID"
          />
        </div>
      </div>
    </div>
  );
}

export function MoaPanel() {
  const profile = useActiveProfileName();
  return <MoaEditor key={profile} />;
}

function MoaEditor() {
  const { data: moaData, isLoading, isError, refetch } = useMoaConfig();
  const source = useMoaSource();
  const [rebuild, setRebuild] = useState<Extract<MoaConfigSource, { kind: "legacy" }> | null>(null);
  const legacy = source.data?.kind === "legacy" && conflictsWithLegacy(source.data, moaData) ? source.data : null;
  const saveMoaConfig = useSaveMoaConfig();
  const { data: modelOptions } = useModelOptions();

  // 本地编辑副本。服务端数据（首次加载 / 保存回执）到达时整体覆盖，
  // 与官方桌面端 refresh → setMoa 的语义一致。
  const [moa, setMoa] = useState<MoaConfigResponse | null>(null);
  const [selectedPreset, setSelectedPreset] = useState("");
  const [newPresetName, setNewPresetName] = useState("");
  const [error, setError] = useState("");
  const [savedFlash, setSavedFlash] = useState(false);

  useEffect(() => {
    if (!moaData || rebuild) return;
    setMoa(moaData);
    setSelectedPreset((prev) => (prev && moaData.presets[prev] ? prev : moaData.default_preset));
  }, [moaData, rebuild]);

  useEffect(() => {
    if (!savedFlash) return;
    const handle = window.setTimeout(() => setSavedFlash(false), 2500);
    return () => window.clearTimeout(handle);
  }, [savedFlash]);

  // 槽位可选的服务商：网关 model.options 里的真实 provider，排除 moa 自身。
  const providerOptions = useMemo<SlotProviderOption[]>(() => {
    return (modelOptions?.providers ?? [])
      .filter((provider) => provider.slug.toLowerCase() !== MOA_SLUG)
      .map((provider) => ({
        slug: provider.slug,
        name: provider.name || provider.slug,
        models: provider.models ?? [],
      }));
  }, [modelOptions]);

  const presetName = useMemo(() => {
    if (!moa) return "";
    if (moa.presets[selectedPreset]) return selectedPreset;
    if (moa.presets[moa.default_preset]) return moa.default_preset;
    return Object.keys(moa.presets)[0] ?? "";
  }, [moa, selectedPreset]);
  const currentPreset = moa && presetName ? moa.presets[presetName] : null;
  const presetNames = useMemo(() => Object.keys(moa?.presets ?? {}), [moa]);

  const saveNow = async (next: MoaConfigResponse) => {
    setError("");
    setMoa(next);
    try {
      if (rebuild) {
        const latest = await source.refetch();
        if (latest.isError || JSON.stringify(latest.data) !== JSON.stringify(rebuild)) {
          throw new Error("旧配置有变化，或暂时无法核对。请返回后重新载入。");
        }
      }
      if (rebuild || JSON.stringify(next) !== JSON.stringify(moaData)) {
        await saveMoaConfig.mutateAsync(next);
      }
      setRebuild(null);
      setSavedFlash(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const updateCurrentPreset = (mutate: (preset: MoaPresetConfig) => MoaPresetConfig) => {
    setMoa((prev) => {
      if (!prev || !presetName) return prev;
      const preset = prev.presets[presetName];
      if (!preset) return prev;
      return { ...prev, presets: { ...prev.presets, [presetName]: mutate(preset) } };
    });
  };

  const setDefaultPreset = () => {
    if (!moa || !presetName) return;
    void saveNow({ ...moa, default_preset: presetName });
  };

  const deletePreset = () => {
    if (!moa || !presetName || presetNames.length <= 1) return;
    const remaining = Object.fromEntries(
      Object.entries(moa.presets).filter(([name]) => name !== presetName),
    );
    const names = Object.keys(remaining);
    const nextDefault = remaining[moa.default_preset] ? moa.default_preset : names[0];
    const nextActive = moa.active_preset && remaining[moa.active_preset] ? moa.active_preset : "";
    setSelectedPreset(nextDefault);
    void saveNow({ ...moa, presets: remaining, default_preset: nextDefault, active_preset: nextActive });
  };

  const addPreset = () => {
    const name = newPresetName.trim();
    if (!moa || !currentPreset || !name || moa.presets[name]) return;
    setSelectedPreset(name);
    setNewPresetName("");
    void saveNow({ ...moa, presets: { ...moa.presets, [name]: clonePreset(currentPreset) } });
  };

  const addReference = () => {
    updateCurrentPreset((preset) => ({
      ...preset,
      // 官方行为：新参考槽位从聚合器克隆，用户在此基础上改。
      reference_models: [...preset.reference_models.map(cloneSlot), cloneSlot(preset.aggregator)],
    }));
  };

  const removeReference = (index: number) => {
    updateCurrentPreset((preset) => {
      if (preset.reference_models.length <= 1) return preset;
      return {
        ...preset,
        reference_models: preset.reference_models.filter((_, i) => i !== index),
      };
    });
  };

  const updateReference = (index: number, patch: Partial<MoaModelSlot>) => {
    updateCurrentPreset((preset) => ({
      ...preset,
      reference_models: preset.reference_models.map((slot, i) =>
        i === index ? { ...slot, ...patch } : slot,
      ),
    }));
  };

  const updateAggregator = (patch: Partial<MoaModelSlot>) => {
    updateCurrentPreset((preset) => ({ ...preset, aggregator: { ...preset.aggregator, ...patch } }));
  };

  if (isLoading || source.isLoading) {
    return <LoadingState variant="block" label="正在加载 MoA 配置…" />;
  }
  if (isError || !moa || !currentPreset) {
    return (
      <Alert
        tone="warning"
        title="MoA 配置不可用"
        actions={<Button variant="outline" tone="warning" onClick={() => void refetch()}>重试</Button>}
      >
        <p>没能读取 MoA 配置（/api/model/moa）。可能是内核版本低于 0.18、还不支持 MoA，或者内核暂时连不上。</p>
      </Alert>
    );
  }

  if (legacy && !rebuild && moaData) {
    const acting = moaData.presets[moaData.default_preset].aggregator;
    return (
      <Alert tone="warning" title="检测到旧版 MoA 配置" actions={
        <Button variant="outline" onClick={() => {
          setRebuild(legacy);
          setSelectedPreset("default");
          setMoa({ default_preset: "default", active_preset: "", presets: { default: clonePreset(legacy.preset) } });
          setError("");
          setSavedFlash(false);
        }}>从旧配置重建</Button>
      }>
        <p>内核当前实际使用的组合与旧配置不一致，汇总模型是 <code>{acting.provider} / {acting.model}</code>。你可以从旧配置重建组合，或在对话中换一个模型。</p>
      </Alert>
    );
  }

  return (
    <div className={s.auxModels}>
      <div className={s.auxIntroCard}>
        <div>
          <div className={s.auxIntroTitle}>MoA 多模型协作（Mixture of Agents）</div>
          <p>
            在这里创建预设，预设会出现在模型选择器的“MoA”分组里，可以像普通模型一样选用。
            <b>汇总模型（aggregator）负责最终回答和调用工具</b>；参考模型先同时运行，从不同角度给汇总模型提供参考。
          </p>
          <p>
            默认预设：<code>{moa.default_preset}</code>
            {moa.active_preset && <> · 当前对话使用：<code>{moa.active_preset}</code></>}
          </p>
        </div>
      </div>

      {rebuild && (
        <Alert tone="warning" title="核对旧配置中的模型">
          <p>下面是当前档案里的旧配置，保存后会成为名为 default 的组合。</p>
          {rebuild.privacy && <p>当前正式版内核保存时会清空隐私过滤设置（privacy_filter）。如果需要保留，请取消并选择其他模型。</p>}
        </Alert>
      )}
      {!rebuild && <div className={s.auxToolbar}>
        <div className={s.providerFormGrid}>
          <Field label="预设" className={s.fieldRow}>
            <Select value={presetName} onChange={(event) => setSelectedPreset(event.target.value)}>
              {presetNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                  {name === moa.default_preset ? "（默认）" : ""}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="新预设名称" className={s.fieldRow}>
            <Input
              mono
              value={newPresetName}
              placeholder="例如 review、fast"
              onChange={(event) => setNewPresetName(event.target.value)}
            />
          </Field>
        </div>
        <div className={s.providerActions}>
          <Button
            type="button"
            variant="outline"
            disabled={saveMoaConfig.isPending || presetName === moa.default_preset}
            onClick={setDefaultPreset}
          >
            设为默认
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saveMoaConfig.isPending || presetNames.length <= 1}
            title={presetNames.length <= 1 ? "至少保留一个预设" : undefined}
            onClick={deletePreset}
          >
            删除这个预设
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={
              saveMoaConfig.isPending ||
              !newPresetName.trim() ||
              Boolean(moa.presets[newPresetName.trim()])
            }
            onClick={addPreset}
          >
            新建预设（复制当前）
          </Button>
        </div>
      </div>}

      {currentPreset.reference_models.map((slot, index) => (
        <SlotEditor
          key={`reference-${index}`}
          title={`参考模型 ${index + 1}`}
          slot={slot}
          providerOptions={providerOptions}
          onChange={(patch) => updateReference(index, patch)}
          action={
            <Button
              type="button"
              variant="outline"
              disabled={currentPreset.reference_models.length <= 1}
              title={currentPreset.reference_models.length <= 1 ? "至少保留一个参考模型" : undefined}
              onClick={() => removeReference(index)}
            >
              移除
            </Button>
          }
        />
      ))}

      <div className={s.providerActions}>
        <Button type="button" variant="outline" onClick={addReference}>
          + 添加参考模型
        </Button>
      </div>

      <SlotEditor
        title="汇总模型（负责最终回答）"
        slot={currentPreset.aggregator}
        providerOptions={providerOptions}
        onChange={updateAggregator}
      />

      {error && <div className={s.modelPickerError}>保存失败：{error}</div>}
      {savedFlash && <div className={s.auxSavedHint}>✓ MoA 配置已保存</div>}

      <div className={s.providerActions}>
        <Button
          type="button"
          variant="solid"
          tone="accent"
          loading={saveMoaConfig.isPending || Boolean(rebuild && source.isFetching)}
          onClick={() => void saveNow(moa)}
        >
          {rebuild ? "保存重建的组合" : "保存 MoA 配置"}
        </Button>
        {rebuild ? <Button variant="outline" disabled={saveMoaConfig.isPending || source.isFetching} onClick={() => {
          setError("");
          setRebuild(null);
        }}>取消重建</Button> : <div className={s.modelPickerHint}>
          新建、删除预设和设为默认会立即保存；修改参考模型和汇总模型后，需要点击“保存 MoA 配置”。
        </div>}
      </div>
    </div>
  );
}
