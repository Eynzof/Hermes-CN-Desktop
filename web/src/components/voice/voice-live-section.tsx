import { AiAudioIcon } from "@hermes/icons";
import { Alert, Button } from "@hermes/shared-ui";
import type {
  ConfigSchemaResponse,
  ElevenLabsVoicesResponse,
  EnvVarInfo,
} from "@hermes/protocol";
import type { AudioProbeResult } from "@/lib/voice";
import type { VoiceLiveStatusResponse } from "@/lib/voice-live-protocol";
import {
  AUTO_LIVE_PROVIDER_ID,
  CHAINED_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_PROVIDER_ID,
  ELEVENLABS_LIVE_PROVIDER_ID,
  GEMINI_LIVE_PROVIDER_ID,
  GPT_LIVE_PROVIDER_ID,
  GROK_LIVE_PROVIDER_ID,
  envConfigured,
  isLiveEngineAvailable,
  normalizeLiveProviderId,
  resolveAutoLiveTarget,
  voiceProviderAcceptedEnvKeys,
  voiceProviderEnvKey,
  voiceProviderLabel,
  voiceProviderRequiredEnvKeys,
  voiceProviderShortLabel,
  type VoiceConfigKind,
  type VoiceKernelCapabilities,
  type VoiceProviderMeta,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { DoubaoConfigDrawer } from "./doubao-config-drawer";
import {
  VoiceApiKeyField,
  VoiceEnvBadge,
  VoiceProviderFields,
  VoiceProviderPicker,
} from "./voice-provider-controls";
import s from "@/routes/voice.module.css";

export interface VoiceLiveSectionProps {
  draft: VoiceSettingsDraft;
  schema: ConfigSchemaResponse;
  envVars?: Record<string, EnvVarInfo>;
  voiceLiveStatus?: VoiceLiveStatusResponse | null;
  providers: VoiceProviderMeta[];
  kernelCapabilities: VoiceKernelCapabilities;
  liveStatusError?: boolean;
  onRetryLiveStatus?: () => void;
  elevenLabsVoices?: ElevenLabsVoicesResponse | null;
  saving: boolean;
  clearingEnvKey: string | null;
  probingLive: boolean;
  probeResult?: AudioProbeResult | null;
  doubaoExpanded: boolean;
  doubaoAuditioning: boolean;
  revealedEnvValues?: Record<string, string>;
  revealingEnvKey?: string | null;
  onDoubaoExpandedChange: (expanded: boolean) => void;
  onDraftChange?: (next: VoiceSettingsDraft) => void;
  onClearEnvKey?: (kind: VoiceConfigKind, envKey: string) => void;
  onRevealEnvKey?: (envKey: string) => void;
  onHideRevealedEnvKey?: (envKey: string) => void;
  onTestLiveConnection?: () => void;
  onAuditionDoubaoVoice?: () => void;
  onToggleUnified?: (enabled: boolean) => void;
  onOpenDoubaoConfig?: () => void;
}

function liveDrawerSubtitle(providerId: string): string {
  switch (providerId) {
    case GPT_LIVE_PROVIDER_ID:
      return "支持当前档案的 OpenAI 语音密钥或已登录的 ChatGPT 账号订阅，配置后可发起双向实时语音通话。";
    case GROK_LIVE_PROVIDER_ID:
      return "支持当前档案的 xAI 密钥或已登录的 SuperGrok 账号订阅，配置后可发起双向实时语音通话。";
    case GEMINI_LIVE_PROVIDER_ID:
      return "使用当前档案的 Gemini API Key（支持通用 Google 密钥）配置双向实时语音通道。";
    case ELEVENLABS_LIVE_PROVIDER_ID:
      return "使用当前档案的 ElevenLabs API Key 配置双向实时语音通道。";
    default:
      return "填写对应服务商密钥以配置双向实时语音通道。";
  }
}

function liveDrawerHeading(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "实时语音配置";
  return /[A-Za-z0-9]$/.test(trimmed) ? `${trimmed} 配置` : `${trimmed}配置`;
}

export function VoiceLiveSection({
  draft,
  schema,
  envVars,
  voiceLiveStatus,
  providers,
  kernelCapabilities,
  liveStatusError = false,
  onRetryLiveStatus,
  elevenLabsVoices,
  saving,
  clearingEnvKey,
  probingLive,
  probeResult = null,
  doubaoExpanded,
  doubaoAuditioning,
  revealedEnvValues,
  revealingEnvKey = null,
  onDoubaoExpandedChange,
  onDraftChange,
  onClearEnvKey,
  onRevealEnvKey,
  onHideRevealedEnvKey,
  onTestLiveConnection,
  onAuditionDoubaoVoice,
  onToggleUnified,
  onOpenDoubaoConfig,
}: VoiceLiveSectionProps) {
  const liveProviderId = normalizeLiveProviderId(draft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
  const liveProvider = providers.find((item) => item.id === liveProviderId);
  const liveEnvKey = voiceProviderEnvKey("live", liveProviderId);
  const liveRequiredKeys = voiceProviderRequiredEnvKeys("live", liveProviderId);
  const liveAcceptedKeys = voiceProviderAcceptedEnvKeys("live", liveProviderId);
  const autoResolvedTarget = resolveAutoLiveTarget(envVars, voiceLiveStatus);
  const liveEngineAvailable =
    voiceLiveStatus?.supported ? voiceLiveStatus.engines[liveProviderId]?.available : undefined;
  const fallbackCredReady =
    Boolean(liveEnvKey) &&
    !envConfigured(envVars, liveEnvKey) &&
    isLiveEngineAvailable(liveProviderId, envVars, voiceLiveStatus);
  const isClearing = Boolean(clearingEnvKey);

  return (
    <section className={s.card} id="voice-sec-live" data-tour="voice-doubao-live">
      <div className={s.cardHead}>
        <div>
          <div className={s.cardTitle}>
            <AiAudioIcon size={16} aria-hidden="true" />
            <h3>实时语音通话</h3>
          </div>
          <p className={s.cardDesc}>
            配置实时语音凭据、测试连通性与试听音色后，可直接在对话输入框旁发起双向实时语音通话；开启下方「同步用于语音识别与回复朗读」可同时使用豆包语音输入与回复播报。
          </p>
        </div>
        {liveProviderId === AUTO_LIVE_PROVIDER_ID ? (
          autoResolvedTarget === CHAINED_LIVE_PROVIDER_ID ? (
            <span className={s.badge} data-testid="voice-live-header-badge">
              自动回退：分段串联
            </span>
          ) : (
            <span className={s.badge} data-tone="ok" data-testid="voice-live-header-badge">
              {`当前自动匹配：${voiceProviderShortLabel("live", autoResolvedTarget)}`}
            </span>
          )
        ) : (
          <VoiceEnvBadge
            envVars={envVars}
            envKey={liveEnvKey}
            requiredEnvKeys={liveRequiredKeys}
            acceptedEnvKeys={liveAcceptedKeys}
            engineAvailable={liveEngineAvailable}
            localFreeLabel="复用识别与朗读"
            kernelUnsupported={liveProvider?.kernelUnsupported}
          />
        )}
      </div>

      <VoiceProviderPicker
        kind="live"
        value={liveProviderId}
        providers={providers}
        envVars={envVars}
        voiceLiveStatus={voiceLiveStatus}
        disabled={isClearing}
        onChange={(provider) => {
          if (isClearing) return;
          const nextEnv = voiceProviderEnvKey("live", provider);
          onDraftChange?.({
            ...draft,
            liveProvider: provider,
            ...(nextEnv !== liveEnvKey ? { liveApiKey: "" } : {}),
          });
        }}
      />

      {liveStatusError ? (
        <div className={s.sectionNotice} data-testid="voice-live-status-error">
          <Alert
            tone="warning"
            size="sm"
            actions={
              onRetryLiveStatus ? (
                <Button variant="outline" size="sm" onClick={onRetryLiveStatus}>
                  重试
                </Button>
              ) : undefined
            }
          >
            无法检测当前内核实时语音能力状态，请检查服务连接后重试。
          </Alert>
        </div>
      ) : null}

      {liveProviderId === DOUBAO_LIVE_PROVIDER_ID ? (
        <DoubaoConfigDrawer
          draft={draft}
          envVars={envVars}
          expanded={doubaoExpanded}
          kernelSupportsDoubao={kernelCapabilities.supportsDoubaoLive}
          doubaoLiveAvailable={kernelCapabilities.doubaoLiveAvailable}
          liveStatusError={liveStatusError}
          unifiedDisabled={!kernelCapabilities.supportsDoubaoStt && !kernelCapabilities.supportsDoubaoTts}
          busy={saving || isClearing}
          clearingEnvKey={clearingEnvKey}
          probing={probingLive}
          probeResult={probeResult}
          auditioning={doubaoAuditioning}
          revealedEnvValues={revealedEnvValues}
          revealingEnvKey={revealingEnvKey}
          onToggleExpanded={onDoubaoExpandedChange}
          onDraftChange={onDraftChange}
          onClearEnvKey={(envKey) => onClearEnvKey?.("live", envKey)}
          onRevealEnvKey={onRevealEnvKey}
          onHideRevealedEnvKey={onHideRevealedEnvKey}
          onTestConnection={onTestLiveConnection}
          onAuditionVoice={onAuditionDoubaoVoice}
          onToggleUnified={onToggleUnified}
        />
      ) : liveProviderId === AUTO_LIVE_PROVIDER_ID ? (
        <div className={s.liveSubDrawer} data-testid="auto-live-summary">
          <div className={s.liveSubHead}>
            <strong>自动选择说明</strong>
            <span>
              {autoResolvedTarget === CHAINED_LIVE_PROVIDER_ID
                ? "当前未检测到 OpenAI、Grok 或 Gemini 实时语音凭据，通话时将自动回退到「分段串联模式」（复用下方语音识别与回复朗读）。"
                : `当前档案已检测到可用凭据，发起通话时将自动使用「${voiceProviderLabel("live", autoResolvedTarget)}」。`}
            </span>
          </div>
          <div className={s.autoRules}>
            <div className={s.autoRuleRow}>
              <span className={s.autoRuleLabel}>匹配顺序</span>
              <span>OpenAI 实时语音 → Grok 实时语音 → Gemini 实时语音 → 分段串联模式</span>
            </div>
            <div className={s.autoRuleRow}>
              <span className={s.autoRuleLabel}>计费保护</span>
              <span>豆包语音与 ElevenLabs 不会在自动模式下隐式启用，避免复用识别或朗读密钥产生静默计费；如需使用请直接点选上方卡片。</span>
            </div>
          </div>
          <div className={s.inlineControls}>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isClearing}
              onClick={() => {
                if (onOpenDoubaoConfig) {
                  onOpenDoubaoConfig();
                } else {
                  onDraftChange?.({ ...draft, liveProvider: DOUBAO_LIVE_PROVIDER_ID });
                  onDoubaoExpandedChange(true);
                }
              }}
            >
              切换并配置豆包语音
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isClearing}
              onClick={() => onDraftChange?.({ ...draft, liveProvider: CHAINED_LIVE_PROVIDER_ID })}
            >
              固定使用分段串联
            </Button>
          </div>
        </div>
      ) : liveProviderId !== CHAINED_LIVE_PROVIDER_ID ? (
        <div className={s.liveSubDrawer} data-testid="other-live-drawer">
          <div className={s.liveSubHead}>
            <strong>{liveDrawerHeading(liveProvider?.label ?? liveProviderId)}</strong>
            <span>{liveDrawerSubtitle(liveProviderId)}</span>
          </div>
          {!liveStatusError && liveProvider?.kernelUnsupported ? (
            <Alert tone="info" size="sm">
              当前内核版本暂未开启该实时语音接口，升级内核后即可生效。
            </Alert>
          ) : null}
          {liveEnvKey ? (
            <VoiceApiKeyField
              kind="live"
              inputId="voice-live-api-key"
              envKey={liveEnvKey}
              value={draft.liveApiKey ?? ""}
              configured={envConfigured(envVars, liveEnvKey)}
              fallbackConfigured={fallbackCredReady}
              busy={saving || isClearing}
              clearing={clearingEnvKey === liveEnvKey}
              onChange={(next) => onDraftChange?.({ ...draft, liveApiKey: next })}
              onClear={() => onClearEnvKey?.("live", liveEnvKey)}
            />
          ) : null}
          <VoiceProviderFields
            provider={liveProvider}
            draft={draft}
            schema={schema}
            elevenLabsVoices={elevenLabsVoices}
            disabled={isClearing}
            onDraftChange={onDraftChange}
          />
          <span className={s.fieldSub}>保存凭据后可在对话页发起实时语音通话。</span>
        </div>
      ) : null}

      <div className={s.switchGroup}>
        <div className={s.switchRow}>
          <div className={s.switchText}>
            <strong>接通后主动问候</strong>
            <span>双向通话接通后，助手会先用简短口语向你打招呼。</span>
          </div>
          <button
            type="button"
            className={s.toggle}
            data-on={draft.liveGreeting !== false ? "true" : undefined}
            aria-label="接通后主动问候"
            disabled={isClearing}
            onClick={() => onDraftChange?.({ ...draft, liveGreeting: !(draft.liveGreeting !== false) })}
          />
        </div>
        <div className={s.switchRow}>
          <div className={s.switchText}>
            <strong>口语化简短回复</strong>
            <span>语音通话时自动减少列表与冗长格式，让播报更贴近日常对话。</span>
          </div>
          <button
            type="button"
            className={s.toggle}
            data-on={draft.liveConciseReply !== false ? "true" : undefined}
            aria-label="口语化简短回复"
            disabled={isClearing}
            onClick={() => onDraftChange?.({ ...draft, liveConciseReply: !(draft.liveConciseReply !== false) })}
          />
        </div>
      </div>
    </section>
  );
}
