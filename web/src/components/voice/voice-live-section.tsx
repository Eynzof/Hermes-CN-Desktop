import { AiAudioIcon, SysActivityIcon } from "@hermes/icons";
import { Alert, LoadingIndicator } from "@hermes/shared-ui";
import type {
  ConfigSchemaResponse,
  ElevenLabsVoicesResponse,
  EnvVarInfo,
} from "@hermes/protocol";
import type { AudioProbeResult } from "@/lib/voice";
import {
  DOUBAO_LIVE_PROVIDER_ID,
  envConfigured,
  normalizeLiveProviderId,
  voiceProviderEnvKey,
  voiceProviderRequiredEnvKeys,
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
  providers: VoiceProviderMeta[];
  kernelCapabilities: VoiceKernelCapabilities;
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
  onNavigateToChat?: () => void;
  onToggleUnified?: (enabled: boolean) => void;
}

export function VoiceLiveSection({
  draft,
  schema,
  envVars,
  providers,
  kernelCapabilities,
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
  onNavigateToChat,
  onToggleUnified,
}: VoiceLiveSectionProps) {
  const liveProviderId = normalizeLiveProviderId(draft.liveProvider ?? DOUBAO_LIVE_PROVIDER_ID);
  const liveProvider = providers.find((item) => item.id === liveProviderId);
  const liveEnvKey = voiceProviderEnvKey("live", liveProviderId);
  const liveRequiredKeys = voiceProviderRequiredEnvKeys("live", liveProviderId);
  const isClearing = Boolean(clearingEnvKey);

  return (
    <section className={s.card} id="voice-sec-live">
      <div className={s.cardHead}>
        <div>
          <div className={s.cardTitle}>
            <AiAudioIcon size={16} aria-hidden="true" />
            <h3>实时语音通话</h3>
          </div>
          <p className={s.cardDesc}>
            在对话页一键发起双向语音对话，支持自然停顿检测与随时打断；需执行工具任务时可切换「分段串联模式」。
          </p>
        </div>
        <VoiceEnvBadge
          envVars={envVars}
          envKey={liveEnvKey}
          requiredEnvKeys={liveRequiredKeys}
          localFreeLabel="复用识别与朗读"
          kernelUnsupported={liveProvider?.kernelUnsupported}
        />
      </div>

      <VoiceProviderPicker
        kind="live"
        value={liveProviderId}
        providers={providers}
        envVars={envVars}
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

      {liveProviderId === DOUBAO_LIVE_PROVIDER_ID ? (
        <DoubaoConfigDrawer
          draft={draft}
          envVars={envVars}
          expanded={doubaoExpanded}
          kernelSupportsDoubao={kernelCapabilities.supportsDoubaoLive}
          doubaoLiveAvailable={kernelCapabilities.doubaoLiveAvailable}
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
          onNavigateToChat={onNavigateToChat}
          onToggleUnified={onToggleUnified}
        />
      ) : liveProviderId !== "chained" ? (
        <div className={s.liveSubDrawer} data-testid="other-live-drawer">
          <div className={s.liveSubHead}>
            <strong>{liveProvider?.label ?? liveProviderId}配置</strong>
            <span>
              {liveProviderId === "openai"
                ? "使用当前档案的 OpenAI 语音密钥建立双向实时语音连接。"
                : "填写对应服务商密钥即可启用双向实时语音通道。"}
            </span>
          </div>
          {liveProvider?.kernelUnsupported ? (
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
          <div className={s.cardActions}>
            <button
              type="button"
              className={s.button}
              disabled={saving || isClearing || probingLive}
              onClick={onTestLiveConnection}
            >
              {probingLive ? <LoadingIndicator size="sm" /> : <SysActivityIcon size={16} aria-hidden="true" />}
              {probingLive ? "测试中…" : "测试连接"}
            </button>
          </div>
          {probeResult && probeResult.provider === liveProviderId ? (
            <Alert
              tone={probeResult.ok ? "success" : probeResult.supported ? "danger" : "info"}
              size="sm"
            >
              {probeResult.ok
                ? `连接正常${probeResult.latencyMs !== null ? ` · 往返延迟 ${probeResult.latencyMs} ms` : ""}`
                : probeResult.message || "连接测试失败"}
            </Alert>
          ) : null}
        </div>
      ) : null}

      <div className={s.switchGroup}>
        <div className={s.switchRow}>
          <div className={s.switchText}>
            <strong>接通后主动问候</strong>
            <span>点击发起通话并连接成功后，助手会先用简短口语向你打招呼。</span>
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
