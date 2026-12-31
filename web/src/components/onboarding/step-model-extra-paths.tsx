import {
  CtrlCheckIcon,
  SysActivityIcon,
  SysWarnIcon,
  UiEyeIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import type { ProviderProbeResult } from "@hermes/protocol";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { ErrorHintsCard } from "@/components/remote-config/error-hints-card";
import { PlacementSlot } from "@/components/remote-config/placement-slot";
import { translateOnboardingProbeError } from "@/lib/onboarding-state";
import { apiModeDisplayName, chatEndpointPreviewUrl, type ProviderApiMode } from "@/lib/provider-catalog";
import { ONBOARDING_LOCAL_PRESETS, type OnboardingLocalPreset } from "./onboarding-presets";
import s from "./onboarding-steps.module.css";
import extra from "./step-model-extra-paths.module.css";

export interface ProbeFeedback {
  status: "idle" | "pending" | "ok" | "error";
  modelLabel?: string;
  latencyMs?: number;
  message?: string;
  /** Preserved numeric HTTP status from provider probe for ErrorHintsCard matching. */
  statusCode?: number | null;
  /** Preserved sanitized raw diagnostic text from provider probe for ErrorHintsCard matching. */
  diagnostic?: string | null;
}

export function buildOnboardingProbeErrorFeedback(
  result?: ProviderProbeResult | null,
  sanitizedError?: unknown,
): ProbeFeedback {
  const rawDiagnostic = (
    result?.error ??
    (sanitizedError instanceof Error
      ? sanitizedError.message
      : typeof sanitizedError === "string"
        ? sanitizedError
        : "")
  ).trim();
  return {
    status: "error",
    message: translateOnboardingProbeError(result, sanitizedError),
    statusCode: result?.status_code ?? null,
    diagnostic: rawDiagnostic || null,
  };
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
        <>
          <div className={s.probeBanner} data-tone="error" role="alert">
            <SysWarnIcon size={16} aria-hidden="true" />
            <span>{probe.message}</span>
          </div>
          <ErrorHintsCard
            source="provider"
            statusCode={probe.statusCode}
            message={
              probe.diagnostic
                ? `${probe.diagnostic}\n${probe.message ?? ""}`
                : probe.message
            }
          />
          <PlacementSlot slot="error.recovery" variant="compact" requireVerified />
        </>
      )}
    </div>
  );
}

export function CustomEndpointForm({
  baseUrl,
  apiKey,
  model,
  showKey,
  apiMode,
  apiModeTouched,
  probe,
  saving,
  onBaseUrlChange,
  onApiModeChange,
  onApiKeyChange,
  onModelChange,
  onToggleShowKey,
  onProbe,
}: {
  baseUrl: string;
  apiKey: string;
  model: string;
  showKey: boolean;
  apiMode: ProviderApiMode;
  apiModeTouched: boolean;
  probe: ProbeFeedback;
  saving: boolean;
  onBaseUrlChange: (value: string) => void;
  onApiModeChange: (value: ProviderApiMode) => void;
  onApiKeyChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onToggleShowKey: () => void;
  onProbe: () => void;
}) {
  const endpointPreview = /^https?:\/\//i.test(baseUrl.trim())
    ? chatEndpointPreviewUrl(apiMode, baseUrl)
    : "";

  return (
    <div className={s.formStack}>
      <div className={s.fieldBlock}>
        <div className={s.fieldHeader}>
          <label className={s.fieldLabel} htmlFor="onboarding-custom-url">1. 接口地址</label>
          <span className={s.modelTag}>
            {apiModeTouched ? "已选格式" : "自动识别"}：{apiModeDisplayName(apiMode)}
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
        {endpointPreview && (
          <p className={s.fieldHint}>
            请求地址：<code>{endpointPreview}</code>
          </p>
        )}
      </div>

      <div className={s.fieldBlock}>
        <label className={s.fieldLabel}>接口格式</label>
        <div className={extra.apiModeGrid} role="radiogroup" aria-label="接口格式">
          {(
            [
              ["chat_completions", "OpenAI 兼容"],
              ["anthropic_messages", "Anthropic (Claude Code)"],
              ["codex_responses", "OpenAI Responses"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={apiMode === mode}
              className={extra.apiModeBtn}
              data-active={apiMode === mode ? "true" : undefined}
              onClick={() => onApiModeChange(mode)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className={s.fieldBlock}>
        <label className={s.fieldLabel} htmlFor="onboarding-custom-key">2. 填写 API Key</label>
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
