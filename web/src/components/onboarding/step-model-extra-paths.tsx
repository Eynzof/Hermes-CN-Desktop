import {
  CtrlCheckIcon,
  SysActivityIcon,
  SysWarnIcon,
  UiEyeIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { apiModeDisplayName, type ProviderApiMode } from "@/lib/provider-catalog";
import { ONBOARDING_LOCAL_PRESETS, type OnboardingLocalPreset } from "./onboarding-presets";
import s from "./onboarding-steps.module.css";

export interface ProbeFeedback {
  status: "idle" | "pending" | "ok" | "error";
  modelLabel?: string;
  latencyMs?: number;
  message?: string;
}

export function ModelProbeRow({
  probe,
  disabled,
  onProbe,
}: {
  probe: ProbeFeedback;
  disabled: boolean;
  onProbe: () => void;
}) {
  return (
    <div className={s.probeRow}>
      <Button
        variant="outline"
        size="md"
        leadingIcon={probe.status === "pending" ? <LoadingIndicator size="xs" /> : <SysActivityIcon size={16} />}
        disabled={disabled || probe.status === "pending"}
        onClick={onProbe}
      >
        {probe.status === "pending" ? "正在测试…" : "测试连通"}
      </Button>

      {probe.status === "ok" && (
        <div className={s.probeBanner} data-tone="ok" role="status">
          <CtrlCheckIcon size={16} aria-hidden="true" />
          <span>
            已连通 · {probe.modelLabel}
            {typeof probe.latencyMs === "number" ? ` · 响应 ${probe.latencyMs}ms` : ""}
          </span>
        </div>
      )}

      {probe.status === "error" && (
        <div className={s.probeBanner} data-tone="error" role="alert">
          <SysWarnIcon size={16} aria-hidden="true" />
          <span>{probe.message}</span>
        </div>
      )}
    </div>
  );
}

export function CustomEndpointForm({
  baseUrl,
  apiKey,
  model,
  showKey,
  detectedApiMode,
  probe,
  saving,
  onBaseUrlChange,
  onApiKeyChange,
  onModelChange,
  onToggleShowKey,
  onProbe,
}: {
  baseUrl: string;
  apiKey: string;
  model: string;
  showKey: boolean;
  detectedApiMode: ProviderApiMode;
  probe: ProbeFeedback;
  saving: boolean;
  onBaseUrlChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onToggleShowKey: () => void;
  onProbe: () => void;
}) {
  return (
    <div className={s.formStack}>
      <div className={s.fieldBlock}>
        <div className={s.fieldHeader}>
          <label className={s.fieldLabel} htmlFor="onboarding-custom-url">1. 接口地址</label>
          <span className={s.modelTag}>
            自动识别：{apiModeDisplayName(detectedApiMode)}
          </span>
        </div>
        <input
          id="onboarding-custom-url"
          className={s.input}
          type="url"
          value={baseUrl}
          autoComplete="off"
          spellCheck={false}
          placeholder="https://api.example.com/v1"
          onChange={(event) => onBaseUrlChange(event.target.value)}
        />
      </div>

      <div className={s.fieldBlock}>
        <label className={s.fieldLabel} htmlFor="onboarding-custom-key">2. API Key</label>
        <div className={s.secretField}>
          <input
            id="onboarding-custom-key"
            className={s.input}
            type={showKey ? "text" : "password"}
            value={apiKey}
            autoComplete="off"
            spellCheck={false}
            placeholder="粘贴你的访问密钥（sk-...）"
            onChange={(event) => onApiKeyChange(event.target.value)}
          />
          <button
            type="button"
            className={s.eyeBtn}
            aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
            onClick={onToggleShowKey}
          >
            {showKey ? <UiEyeOffIcon size={16} /> : <UiEyeIcon size={16} />}
          </button>
        </div>
      </div>

      <div className={s.fieldBlock}>
        <label className={s.fieldLabel} htmlFor="onboarding-custom-model">3. 模型名称</label>
        <input
          id="onboarding-custom-model"
          className={s.input}
          type="text"
          value={model}
          autoComplete="off"
          spellCheck={false}
          placeholder="例如 deepseek-v4-flash / claude-sonnet-5 / gpt-5.5"
          onChange={(event) => onModelChange(event.target.value)}
        />
      </div>

      <ModelProbeRow probe={probe} disabled={saving} onProbe={onProbe} />
    </div>
  );
}

export function LocalModelForm({
  presetId,
  activePreset,
  baseUrl,
  model,
  contextWindow,
  apiKey,
  probe,
  saving,
  onSelectPreset,
  onBaseUrlChange,
  onModelChange,
  onContextWindowChange,
  onApiKeyChange,
  onProbe,
}: {
  presetId: string;
  activePreset: OnboardingLocalPreset;
  baseUrl: string;
  model: string;
  contextWindow: string;
  apiKey: string;
  probe: ProbeFeedback;
  saving: boolean;
  onSelectPreset: (id: string) => void;
  onBaseUrlChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onContextWindowChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onProbe: () => void;
}) {
  return (
    <div className={s.formStack}>
      <div className={s.fieldBlock}>
        <div className={s.fieldHeader}>
          <label className={s.fieldLabel}>1. 选择本机运行工具</label>
          <span className={s.fieldHint}>一键填入常用本机地址，数据完全不出电脑</span>
        </div>
        <div className={s.providerPills}>
          {ONBOARDING_LOCAL_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className={s.providerPill}
              data-active={presetId === preset.id ? "true" : undefined}
              onClick={() => onSelectPreset(preset.id)}
            >
              <span>{preset.name}</span>
            </button>
          ))}
        </div>
        <p className={s.localHint}>{activePreset.hint}</p>
      </div>

      <div className={s.twoColFields}>
        <div className={s.fieldBlock}>
          <label className={s.fieldLabel} htmlFor="onboarding-local-url">2. 接口地址</label>
          <input
            id="onboarding-local-url"
            className={s.input}
            type="url"
            value={baseUrl}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onBaseUrlChange(event.target.value)}
          />
        </div>
        <div className={s.fieldBlock}>
          <label className={s.fieldLabel} htmlFor="onboarding-local-model">3. 模型名称</label>
          <input
            id="onboarding-local-model"
            className={s.input}
            type="text"
            value={model}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => onModelChange(event.target.value)}
          />
        </div>
      </div>

      <div className={s.twoColFields}>
        <div className={s.fieldBlock}>
          <label className={s.fieldLabel} htmlFor="onboarding-local-ctx">
            上下文长度（建议 65536）
          </label>
          <input
            id="onboarding-local-ctx"
            className={s.input}
            type="text"
            inputMode="numeric"
            value={contextWindow}
            onChange={(event) => onContextWindowChange(event.target.value)}
          />
        </div>
        <div className={s.fieldBlock}>
          <label className={s.fieldLabel} htmlFor="onboarding-local-key">
            API Key（可选，本机通常留空）
          </label>
          <input
            id="onboarding-local-key"
            className={s.input}
            type="password"
            value={apiKey}
            autoComplete="off"
            spellCheck={false}
            placeholder="未开鉴权可留空"
            onChange={(event) => onApiKeyChange(event.target.value)}
          />
        </div>
      </div>

      <ModelProbeRow probe={probe} disabled={saving} onProbe={onProbe} />
    </div>
  );
}
