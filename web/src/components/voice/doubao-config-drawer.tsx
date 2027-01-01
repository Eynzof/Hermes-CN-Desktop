import { useEffect, useState } from "react";
import {
  ChatPlayIcon,
  CtrlChevronRightIcon,
  SysActivityIcon,
  SysInfoIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Alert, Button, LoadingIndicator, Select } from "@hermes/shared-ui";
import type { EnvVarInfo } from "@hermes/protocol";
import { DOUBAO_KERNEL_UPGRADE_NOTICE, type AudioProbeResult } from "@/lib/voice";
import {
  DOUBAO_LIVE_DEFAULT_MODEL,
  DOUBAO_LIVE_DEFAULT_RESOURCE_ID,
  DOUBAO_LIVE_DEFAULT_SPEAKER,
  DOUBAO_LIVE_PROVIDER_ID,
  DOUBAO_LIVE_RESOURCE_OPTIONS,
  DOUBAO_LIVE_SPEAKER_OPTIONS,
  DOUBAO_PROVIDER_ID,
  VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
  VOLCENGINE_VOICE_API_KEY_ENV_KEY,
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  doubaoAnyLegacyCredentialConfigured,
  doubaoApiKeyConfigured,
  doubaoCredentialsConfigured,
  doubaoLegacyCredentialsConfigured,
  doubaoLiveSpeakerShortLabel,
  doubaoResourceShortLabel,
  envConfigured,
  formatRedactedVoicePreview,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
import { DoubaoCredentialField } from "./doubao-credential-field";
import { VoiceBrandIcon } from "./voice-brand-icon";
import s from "./doubao-config-drawer.module.css";

export interface DoubaoConfigDrawerProps {
  draft: VoiceSettingsDraft;
  envVars?: Record<string, EnvVarInfo>;
  expanded: boolean;
  kernelSupportsDoubao: boolean;
  doubaoLiveAvailable?: boolean;
  liveStatusError?: boolean;
  unifiedDisabled?: boolean;
  busy?: boolean;
  clearingEnvKey?: string | null;
  probing?: boolean;
  probeResult?: AudioProbeResult | null;
  auditioning?: boolean;
  revealedEnvValues?: Record<string, string>;
  revealingEnvKey?: string | null;
  onToggleExpanded: (expanded: boolean) => void;
  onDraftChange?: (next: VoiceSettingsDraft) => void;
  onClearEnvKey?: (envKey: string) => void;
  onRevealEnvKey?: (envKey: string) => void;
  onHideRevealedEnvKey?: (envKey: string) => void;
  onTestConnection?: () => void;
  onAuditionVoice?: () => void;
  onToggleUnified?: (enabled: boolean) => void;
}

export function DoubaoConfigDrawer({
  draft,
  envVars,
  expanded,
  kernelSupportsDoubao,
  doubaoLiveAvailable,
  liveStatusError = false,
  unifiedDisabled = false,
  busy = false,
  clearingEnvKey = null,
  probing = false,
  probeResult = null,
  auditioning = false,
  revealedEnvValues,
  revealingEnvKey = null,
  onToggleExpanded,
  onDraftChange,
  onClearEnvKey,
  onRevealEnvKey,
  onHideRevealedEnvKey,
  onTestConnection,
  onAuditionVoice,
  onToggleUnified,
}: DoubaoConfigDrawerProps) {
  const [apiKeyVisible, setApiKeyVisible] = useState(false);
  const [appIdVisible, setAppIdVisible] = useState(false);
  const [tokenVisible, setTokenVisible] = useState(false);
  const [legacyOverride, setLegacyOverride] = useState<boolean | null>(null);

  // P1-7: reset local password visibility when drawer collapses or secret drafts clear after save/clear.
  useEffect(() => {
    if (!expanded) {
      setApiKeyVisible(false);
      setAppIdVisible(false);
      setTokenVisible(false);
    }
  }, [expanded]);

  useEffect(() => {
    if (!draft.doubaoApiKey) setApiKeyVisible(false);
  }, [draft.doubaoApiKey]);

  useEffect(() => {
    if (!draft.doubaoAppId) setAppIdVisible(false);
  }, [draft.doubaoAppId]);

  useEffect(() => {
    if (!draft.doubaoAccessToken) setTokenVisible(false);
  }, [draft.doubaoAccessToken]);

  const apiKeyEnv = envVars?.[VOLCENGINE_VOICE_API_KEY_ENV_KEY];
  const appIdEnv = envVars?.[VOLCENGINE_VOICE_APP_ID_ENV_KEY];
  const tokenEnv = envVars?.[VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY];
  const apiKeyConfigured = doubaoApiKeyConfigured(envVars);
  const appIdConfigured = envConfigured(envVars, VOLCENGINE_VOICE_APP_ID_ENV_KEY);
  const tokenConfigured = envConfigured(envVars, VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY);
  const legacyPairConfigured = doubaoLegacyCredentialsConfigured(envVars);
  const anyLegacyConfigured = doubaoAnyLegacyCredentialConfigured(envVars);
  const credentialsReady = doubaoCredentialsConfigured(envVars);
  const legacyExpanded = legacyOverride ?? (!apiKeyConfigured && anyLegacyConfigured);

  const apiKeyPreview = apiKeyConfigured
    ? formatRedactedVoicePreview(apiKeyEnv?.redacted_value, "")
    : "";
  const appIdPreview = appIdConfigured
    ? formatRedactedVoicePreview(appIdEnv?.redacted_value, "")
    : "";
  const tokenPreview = tokenConfigured
    ? formatRedactedVoicePreview(tokenEnv?.redacted_value, "")
    : "";

  const apiKeyStatusLabel = apiKeyConfigured
    ? apiKeyPreview
      ? `已配置 · ${apiKeyPreview}`
      : "已加密保存于当前档案"
    : "火山引擎语音控制台获取（免 App ID）";
  const appIdStatusLabel = appIdConfigured
    ? appIdPreview
      ? `已配置 · ${appIdPreview}`
      : "已加密保存于当前档案"
    : "旧版控制台获取";
  const tokenStatusLabel = tokenConfigured
    ? tokenPreview
      ? `已配置 · ${tokenPreview}`
      : "已加密保存于当前档案"
    : "未配置密钥";

  const revealedApiKey = revealedEnvValues?.[VOLCENGINE_VOICE_API_KEY_ENV_KEY] ?? null;
  const revealedAppId = revealedEnvValues?.[VOLCENGINE_VOICE_APP_ID_ENV_KEY] ?? null;
  const revealedToken = revealedEnvValues?.[VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY] ?? null;
  const clearingApiKey = clearingEnvKey === VOLCENGINE_VOICE_API_KEY_ENV_KEY;
  const clearingAppId = clearingEnvKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY;
  const clearingToken = clearingEnvKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY;

  const resourceId = draft.doubaoLiveResourceId || DOUBAO_LIVE_DEFAULT_RESOURCE_ID;
  const speakerId = draft.doubaoLiveSpeaker || DOUBAO_LIVE_DEFAULT_SPEAKER;
  // P2-9: preserve empty string so the user can clear and retype; placeholder displays default.
  const modelVersion = draft.doubaoLiveModel ?? "";
  const speakerShort = doubaoLiveSpeakerShortLabel(speakerId);
  const resourceShort = doubaoResourceShortLabel(resourceId);

  const isDoubaoProbe = probeResult?.provider === DOUBAO_PROVIDER_ID;
  const receiptResourceId = probeResult?.resourceId || resourceId;
  const receiptSpeakerShort = doubaoLiveSpeakerShortLabel(probeResult?.speaker || speakerId);
  const showKernelDowngrade =
    !liveStatusError &&
    (!kernelSupportsDoubao || Boolean(isDoubaoProbe && probeResult?.supported === false));
  const showMissingCredsHint =
    !liveStatusError &&
    kernelSupportsDoubao &&
    !showKernelDowngrade &&
    (doubaoLiveAvailable === false || !credentialsReady);

  const patchDoubaoDraft = (patch: Partial<VoiceSettingsDraft>) => {
    onDraftChange?.({
      ...draft,
      ...(kernelSupportsDoubao && !liveStatusError && draft.liveProvider === undefined
        ? { liveProvider: DOUBAO_LIVE_PROVIDER_ID }
        : {}),
      ...patch,
    });
  };

  const handleToggleEye = (envKey: string, hasDraftValue: boolean, isRevealed: boolean, isConfigured: boolean) => {
    const setLocalVisible =
      envKey === VOLCENGINE_VOICE_API_KEY_ENV_KEY
        ? setApiKeyVisible
        : envKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY
          ? setAppIdVisible
          : setTokenVisible;
    if (hasDraftValue) {
      setLocalVisible((prev) => !prev);
      return;
    }
    if (isRevealed) {
      onHideRevealedEnvKey?.(envKey);
      return;
    }
    if (isConfigured && onRevealEnvKey) {
      onRevealEnvKey(envKey);
      return;
    }
    setLocalVisible((prev) => !prev);
  };

  if (!expanded) {
    const latencyNode =
      isDoubaoProbe && probeResult?.ok && probeResult.latencyMs !== null ? (
        <strong className={s.compactLatencyOk}>{probeResult.latencyMs} ms</strong>
      ) : showKernelDowngrade ? (
        <strong className={s.compactLatencyMuted}>需升级内核</strong>
      ) : showMissingCredsHint ? (
        <strong className={s.compactLatencyMuted}>凭据不齐</strong>
      ) : (
        <strong className={s.compactLatencyMuted}>尚未测试</strong>
      );

    return (
      <div className={s.compactRow} data-testid="doubao-compact-summary">
        <div className={s.compactInfo}>
          <span className={s.compactKV}>
            实时音色：<strong>{speakerShort}</strong>
          </span>
          <span className={s.compactKV}>
            资源集群：<strong>{resourceShort}</strong>
          </span>
          <span className={s.compactKV}>
            实测延迟：{latencyNode}
          </span>
        </div>
        <div className={s.actionRow}>
          <button
            type="button"
            className={s.btn}
            disabled={busy || auditioning}
            onClick={onAuditionVoice}
          >
            {auditioning ? (
              <span className={s.miniWave} aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
            ) : (
              <ChatPlayIcon size={12} aria-hidden="true" />
            )}
            <span>{auditioning ? "试听中…" : "试听音色"}</span>
          </button>
          <button
            type="button"
            className={s.btn}
            data-tour="voice-probe-action"
            disabled={busy || probing}
            onClick={() => {
              onToggleExpanded(true);
              onTestConnection?.();
            }}
          >
            <SysActivityIcon size={12} aria-hidden="true" />
            <span>测试连接</span>
          </button>
          <button
            type="button"
            className={s.btnPrimary}
            disabled={busy}
            onClick={() => onToggleExpanded(true)}
          >
            展开详细配置
          </button>
        </div>
      </div>
    );
  }

  const hasCustomResource = !DOUBAO_LIVE_RESOURCE_OPTIONS.some((item) => item.value === resourceId);
  const hasCustomSpeaker = !DOUBAO_LIVE_SPEAKER_OPTIONS.some((item) => item.value === speakerId);
  const legacyStatusTag = legacyPairConfigured
    ? "已配置"
    : anyLegacyConfigured
      ? "配置不完整"
      : "兼容旧版";

  return (
    <div className={s.drawer} data-testid="doubao-config-drawer">
      <div className={s.drawerHead}>
        <div className={s.drawerTitle}>
          <VoiceBrandIcon providerId="doubao-live" size={20} />
          <div className={s.drawerTitleText}>
            <strong>火山引擎 · 豆包实时语音配置</strong>
            <span>默认只需填写控制台新版 API Key（免 App ID），即可测试连通性、试听音色并在对话页发起实时语音通话</span>
          </div>
        </div>
        <button
          type="button"
          className={s.btnSoft}
          disabled={busy}
          onClick={() => onToggleExpanded(false)}
        >
          收起配置
        </button>
      </div>

      {showKernelDowngrade ? (
        <Alert tone="info" size="sm" data-testid="doubao-kernel-downgrade-notice">
          {DOUBAO_KERNEL_UPGRADE_NOTICE}
        </Alert>
      ) : showMissingCredsHint ? (
        <Alert tone="warning" size="sm" data-testid="doubao-missing-credentials-notice">
          尚未配置豆包语音凭据。填写新版 API Key（或展开下方旧版凭据）并保存后，即可测试连通性、试听音色并在对话页发起实时语音通话。
        </Alert>
      ) : null}

      <div className={s.credentialBlock}>
        <DoubaoCredentialField
          id="voice-doubao-api-key"
          label="新版 API Key（推荐，免 App ID）"
          statusLabel={apiKeyStatusLabel}
          statusTestId="doubao-api-key-status"
          value={draft.doubaoApiKey ?? ""}
          placeholder={apiKeyConfigured ? "已配置 API Key，留空保持不变" : "请输入火山引擎新版 API Key"}
          configured={apiKeyConfigured}
          localVisible={apiKeyVisible}
          revealedValue={revealedApiKey}
          revealedTestId="doubao-revealed-api-key"
          revealing={revealingEnvKey === VOLCENGINE_VOICE_API_KEY_ENV_KEY}
          clearing={clearingApiKey}
          busy={busy}
          eyeAriaLabel="显示或隐藏 API Key"
          eyeTitleShow="显示 API Key"
          eyeTitleHide="隐藏 API Key"
          clearLabel="清除密钥"
          clearTestId="voice-clear-doubao-api-key"
          onChange={(nextValue) => {
            onHideRevealedEnvKey?.(VOLCENGINE_VOICE_API_KEY_ENV_KEY);
            patchDoubaoDraft({ doubaoApiKey: nextValue });
          }}
          onToggleEye={() =>
            handleToggleEye(
              VOLCENGINE_VOICE_API_KEY_ENV_KEY,
              Boolean(draft.doubaoApiKey),
              Boolean(revealedApiKey),
              apiKeyConfigured,
            )
          }
          onClear={() => onClearEnvKey?.(VOLCENGINE_VOICE_API_KEY_ENV_KEY)}
        />

        {apiKeyConfigured && anyLegacyConfigured ? (
          <div className={s.priorityNote} data-testid="doubao-api-key-priority-note">
            已同时配置新版 API Key 与旧版凭据，当前优先使用新版 API Key。
          </div>
        ) : null}

        <div className={s.legacyDisclosure} data-open={legacyExpanded ? "true" : "false"}>
          <Button
            variant="plain"
            size="sm"
            className={s.legacyToggle}
            data-testid="doubao-legacy-creds-toggle"
            aria-expanded={legacyExpanded}
            disabled={busy}
            onClick={() => setLegacyOverride(!legacyExpanded)}
          >
            <CtrlChevronRightIcon
              size={12}
              className={s.legacyChevron}
              data-open={legacyExpanded ? "true" : undefined}
              aria-hidden="true"
            />
            <span>旧版控制台凭据（App ID + Access Token）</span>
            <span className={s.legacyTag} data-configured={legacyPairConfigured ? "true" : undefined}>
              {legacyStatusTag}
            </span>
          </Button>

          {legacyExpanded ? (
            <div className={s.legacyBody} data-testid="doubao-legacy-creds-body">
              <div className={s.formGrid}>
                <DoubaoCredentialField
                  id="voice-doubao-app-id"
                  label="App ID"
                  statusLabel={appIdStatusLabel}
                  statusTestId="doubao-app-id-status"
                  value={draft.doubaoAppId ?? ""}
                  placeholder={appIdConfigured ? "已配置 App ID，留空保持不变" : "请输入火山引擎 App ID"}
                  configured={appIdConfigured}
                  localVisible={appIdVisible}
                  revealedValue={revealedAppId}
                  revealedTestId="doubao-revealed-app-id"
                  revealing={revealingEnvKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY}
                  clearing={clearingAppId}
                  busy={busy}
                  eyeAriaLabel="显示或隐藏 App ID"
                  eyeTitleShow="显示 App ID"
                  eyeTitleHide="隐藏 App ID"
                  clearLabel="清除"
                  clearTestId="voice-clear-doubao-app-id"
                  onChange={(nextValue) => {
                    onHideRevealedEnvKey?.(VOLCENGINE_VOICE_APP_ID_ENV_KEY);
                    patchDoubaoDraft({ doubaoAppId: nextValue });
                  }}
                  onToggleEye={() =>
                    handleToggleEye(
                      VOLCENGINE_VOICE_APP_ID_ENV_KEY,
                      Boolean(draft.doubaoAppId),
                      Boolean(revealedAppId),
                      appIdConfigured,
                    )
                  }
                  onClear={() => onClearEnvKey?.(VOLCENGINE_VOICE_APP_ID_ENV_KEY)}
                />

                <DoubaoCredentialField
                  id="voice-doubao-access-token"
                  label="Access Token"
                  statusLabel={tokenStatusLabel}
                  statusTestId="doubao-token-status"
                  value={draft.doubaoAccessToken ?? ""}
                  placeholder={tokenConfigured ? "已配置密钥，留空保持不变" : "请输入火山引擎 Access Token"}
                  configured={tokenConfigured}
                  localVisible={tokenVisible}
                  revealedValue={revealedToken}
                  revealedTestId="doubao-revealed-token"
                  revealing={revealingEnvKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY}
                  clearing={clearingToken}
                  busy={busy}
                  eyeAriaLabel="显示或隐藏令牌"
                  eyeTitleShow="显示令牌"
                  eyeTitleHide="隐藏令牌"
                  clearLabel="清除密钥"
                  clearTestId="voice-clear-doubao-key"
                  onChange={(nextValue) => {
                    onHideRevealedEnvKey?.(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY);
                    patchDoubaoDraft({ doubaoAccessToken: nextValue });
                  }}
                  onToggleEye={() =>
                    handleToggleEye(
                      VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
                      Boolean(draft.doubaoAccessToken),
                      Boolean(revealedToken),
                      tokenConfigured,
                    )
                  }
                  onClear={() => onClearEnvKey?.(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY)}
                />
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className={s.formGrid}>

        <div className={s.field}>
          <div className={s.fieldLabelRow}>
            <label htmlFor="voice-doubao-resource">实时对话资源 ID</label>
            <span className={s.fieldSub}>按控制台已开通服务选择</span>
          </div>
          <Select
            id="voice-doubao-resource"
            className={s.select}
            value={resourceId}
            disabled={busy}
            onChange={(event) => patchDoubaoDraft({ doubaoLiveResourceId: event.target.value })}
          >
            {hasCustomResource ? <option value={resourceId}>{resourceId}</option> : null}
            {DOUBAO_LIVE_RESOURCE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>

        <div className={s.field}>
          <div className={s.fieldLabelRow}>
            <label htmlFor="voice-doubao-speaker">实时通话音色</label>
            <span className={s.fieldSub}>端到端实时音色（与下方朗读音色独立）</span>
          </div>
          <div className={s.inputRow}>
            <Select
              id="voice-doubao-speaker"
              className={s.select}
              value={speakerId}
              disabled={busy}
              onChange={(event) => patchDoubaoDraft({ doubaoLiveSpeaker: event.target.value })}
            >
              {hasCustomSpeaker ? <option value={speakerId}>{speakerId}</option> : null}
              {DOUBAO_LIVE_SPEAKER_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
            <button
              type="button"
              className={`${s.btn} ${s.btnTall}`}
              disabled={busy || auditioning}
              onClick={onAuditionVoice}
            >
              {auditioning ? (
                <span className={s.miniWave} aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <i />
                </span>
              ) : (
                <ChatPlayIcon size={12} aria-hidden="true" />
              )}
              <span>{auditioning ? "试听中…" : "试听音色"}</span>
            </button>
          </div>
        </div>

        <div className={s.field}>
          <div className={s.fieldLabelRow}>
            <label htmlFor="voice-doubao-model">实时模型版本</label>
            <span className={s.fieldSub}>默认 1.2.1.1</span>
          </div>
          <input
            id="voice-doubao-model"
            className={`${s.input} ${s.inputMono}`}
            type="text"
            value={modelVersion}
            disabled={busy}
            placeholder={DOUBAO_LIVE_DEFAULT_MODEL}
            onChange={(event) => patchDoubaoDraft({ doubaoLiveModel: event.target.value })}
          />
        </div>

        <div className={s.field}>
          <div className={s.fieldLabelRow}>
            <label htmlFor="voice-doubao-instructions">实时对话提示词（可选）</label>
            <span className={s.fieldSub}>留空使用默认助手风格</span>
          </div>
          <input
            id="voice-doubao-instructions"
            className={s.input}
            type="text"
            value={draft.doubaoLiveInstructions ?? ""}
            disabled={busy}
            placeholder="例如：回复保持口语化，每次不超过三句话"
            onChange={(event) => patchDoubaoDraft({ doubaoLiveInstructions: event.target.value })}
          />
        </div>
      </div>

      <div className={s.switchGroup}>
        <div className={s.switchRow}>
          <div className={s.switchText}>
            <strong>同步用于语音识别与回复朗读</strong>
            <span>复用当前豆包凭据，同时启用豆包流式识别与豆包语音合成（关闭后可分别选择其他服务）。</span>
          </div>
          <button
            type="button"
            className={s.toggle}
            data-on={!unifiedDisabled && draft.doubaoUnifiedCredentials ? "true" : undefined}
            aria-label="同步用于语音识别与回复朗读"
            disabled={busy || unifiedDisabled}
            onClick={() => {
              if (unifiedDisabled) return;
              const nextUnified = !draft.doubaoUnifiedCredentials;
              if (onToggleUnified) {
                onToggleUnified(nextUnified);
              } else {
                onDraftChange?.({ ...draft, doubaoUnifiedCredentials: nextUnified });
              }
            }}
          />
        </div>
        <div className={s.switchRow}>
          <div className={s.switchText}>
            <strong>说话时随时打断</strong>
            <span>助手正在播报时，直接开口即可打断并切回聆听；需执行工具任务时请切至「分段串联模式」。</span>
          </div>
          <button
            type="button"
            className={s.toggle}
            data-on={draft.liveBargeIn !== false ? "true" : undefined}
            aria-label="说话时随时打断"
            disabled={busy}
            onClick={() =>
              onDraftChange?.({
                ...draft,
                liveBargeIn: !(draft.liveBargeIn !== false),
              })
            }
          />
        </div>
      </div>

      <div className={s.actionRow}>
        <button
          type="button"
          className={s.btnPrimary}
          data-tour="voice-probe-action"
          disabled={busy || probing}
          onClick={onTestConnection}
        >
          {probing ? <LoadingIndicator size="sm" /> : <SysActivityIcon size={16} aria-hidden="true" />}
          <span>{probing ? "正在测试连通性…" : "测试连通性与延迟"}</span>
        </button>
      </div>

      {probing ? (
        <div className={s.receiptCard} data-state="testing" data-testid="doubao-probe-receipt" role="status">
          <div className={s.receiptHead}>
            <span className={s.receiptTitle}>
              <LoadingIndicator size="sm" />
              <span>正在校验火山引擎凭据并测量往返延迟…</span>
            </span>
            <span className={s.receiptTime}>测试中</span>
          </div>
        </div>
      ) : isDoubaoProbe && probeResult ? (
        probeResult.ok ? (
          <div className={s.receiptCard} data-state="ok" data-testid="doubao-probe-receipt" role="status">
            <div className={s.receiptHead}>
              <span className={s.receiptTitle}>
                <SysSuccessIcon size={16} aria-hidden="true" />
                <span>连接正常 · 豆包实时语音凭据与通道校验通过</span>
              </span>
              <span className={s.receiptTime}>刚刚校验</span>
            </div>
            <div className={s.receiptMetrics}>
              <div className={s.receiptMetric}>
                <span>实测往返延迟</span>
                <strong>{probeResult.latencyMs !== null ? `${probeResult.latencyMs} ms` : "已测通"}</strong>
              </div>
              <div className={s.receiptMetric}>
                <span>接入资源</span>
                <strong>{receiptResourceId}</strong>
              </div>
              <div className={s.receiptMetric}>
                <span>实时音色与状态</span>
                <strong>{`${receiptSpeakerShort} · ${probeResult.detail === "ok" ? "可用" : probeResult.detail}`}</strong>
              </div>
            </div>
          </div>
        ) : !probeResult.supported ? (
          <div className={s.receiptCard} data-state="unsupported" data-testid="doubao-probe-receipt" role="status">
            <div className={s.receiptHead}>
              <span className={s.receiptTitle}>
                <SysInfoIcon size={16} aria-hidden="true" />
                <span>{probeResult.message || DOUBAO_KERNEL_UPGRADE_NOTICE}</span>
              </span>
              <span className={s.receiptTime}>待内核升级</span>
            </div>
          </div>
        ) : probeResult.detail === "resource_not_granted" ? (
          <div
            className={s.receiptCard}
            data-state="warning"
            data-detail="resource_not_granted"
            data-testid="doubao-probe-receipt"
            role="status"
          >
            <div className={s.receiptHead}>
              <span className={s.receiptTitle}>
                <SysWarnIcon size={16} aria-hidden="true" />
                <span>API Key 校验通过，但对应语音模型资源尚未开通</span>
              </span>
              <span className={s.receiptTime}>资源未开通</span>
            </div>
            <p className={s.receiptDetail}>
              {probeResult.message}
            </p>
            <div className={s.receiptMetaRow}>
              <span>检测资源：{receiptResourceId}</span>
              {probeResult.latencyMs !== null ? <span>响应耗时：{probeResult.latencyMs} ms</span> : null}
            </div>
          </div>
        ) : (
          <div className={s.receiptCard} data-state="error" data-testid="doubao-probe-receipt" role="status">
            <div className={s.receiptHead}>
              <span className={s.receiptTitle}>
                <SysWarnIcon size={16} aria-hidden="true" />
                <span>{probeResult.message || "豆包实时语音连接校验失败"}</span>
              </span>
              <span className={s.receiptTime}>校验失败</span>
            </div>
          </div>
        )
      ) : null}
    </div>
  );
}
