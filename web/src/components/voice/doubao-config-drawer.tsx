import { useEffect, useState } from "react";
import {
  ChatDeleteIcon,
  ChatPlayIcon,
  SysActivityIcon,
  SysInfoIcon,
  SysSuccessIcon,
  SysWarnIcon,
  UiEyeIcon,
  UiEyeOffIcon,
} from "@hermes/icons";
import { Alert, LoadingIndicator, Select } from "@hermes/shared-ui";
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
  VOLCENGINE_VOICE_APP_ID_ENV_KEY,
  doubaoLiveSpeakerShortLabel,
  doubaoResourceShortLabel,
  envConfigured,
  formatRedactedVoicePreview,
  type VoiceSettingsDraft,
} from "@/lib/voice-config";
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
  onNavigateToChat?: () => void;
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
  onNavigateToChat,
  onToggleUnified,
}: DoubaoConfigDrawerProps) {
  const [appIdVisible, setAppIdVisible] = useState(false);
  const [tokenVisible, setTokenVisible] = useState(false);

  // P1-7: reset local password visibility when drawer collapses or secret drafts clear after save/clear.
  useEffect(() => {
    if (!expanded) {
      setAppIdVisible(false);
      setTokenVisible(false);
    }
  }, [expanded]);

  useEffect(() => {
    if (!draft.doubaoAppId) setAppIdVisible(false);
  }, [draft.doubaoAppId]);

  useEffect(() => {
    if (!draft.doubaoAccessToken) setTokenVisible(false);
  }, [draft.doubaoAccessToken]);

  const appIdEnv = envVars?.[VOLCENGINE_VOICE_APP_ID_ENV_KEY];
  const tokenEnv = envVars?.[VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY];
  const appIdConfigured = envConfigured(envVars, VOLCENGINE_VOICE_APP_ID_ENV_KEY);
  const tokenConfigured = envConfigured(envVars, VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY);
  const appIdPreview = appIdConfigured
    ? formatRedactedVoicePreview(appIdEnv?.redacted_value, "")
    : "";
  const tokenPreview = tokenConfigured
    ? formatRedactedVoicePreview(tokenEnv?.redacted_value, "")
    : "";

  const appIdStatusLabel = appIdConfigured
    ? appIdPreview
      ? `已配置 · ${appIdPreview}`
      : "已加密保存于当前档案"
    : "火山引擎语音技术控制台获取";
  const tokenStatusLabel = tokenConfigured
    ? tokenPreview
      ? `已配置 · ${tokenPreview}`
      : "已加密保存于当前档案"
    : "未配置密钥";

  const revealedAppId = revealedEnvValues?.[VOLCENGINE_VOICE_APP_ID_ENV_KEY] ?? null;
  const revealedToken = revealedEnvValues?.[VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY] ?? null;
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
    (doubaoLiveAvailable === false || !appIdConfigured || !tokenConfigured);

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
      envKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY ? setAppIdVisible : setTokenVisible;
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
  const showingAppId = Boolean(draft.doubaoAppId ? appIdVisible : revealedAppId);
  const showingToken = Boolean(draft.doubaoAccessToken ? tokenVisible : revealedToken);

  return (
    <div className={s.drawer} data-testid="doubao-config-drawer">
      <div className={s.drawerHead}>
        <div className={s.drawerTitle}>
          <VoiceBrandIcon providerId="doubao-live" size={20} />
          <div className={s.drawerTitleText}>
            <strong>火山引擎 · 豆包实时语音配置</strong>
            <span>填写控制台 App ID 与 Access Token，即可在当前档案复用实时通话、流式识别与语音合成</span>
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
          豆包实时语音需要同时配置 App ID 与 Access Token，填写并保存后即可发起测试与通话。
        </Alert>
      ) : null}

      <div className={s.formGrid}>
        <div className={s.field}>
          <div className={s.fieldLabelRow}>
            <label htmlFor="voice-doubao-app-id">App ID</label>
            <span className={s.fieldSub} data-testid="doubao-app-id-status">
              {appIdStatusLabel}
            </span>
          </div>
          <div className={s.inputRow}>
            <div className={s.passwordWrap}>
              <input
                id="voice-doubao-app-id"
                className={`${s.input} ${s.inputMono}`}
                type={appIdVisible ? "text" : "password"}
                value={draft.doubaoAppId ?? ""}
                disabled={busy || clearingAppId}
                placeholder={appIdConfigured ? "已配置 App ID，留空保持不变" : "请输入火山引擎 App ID"}
                autoComplete="off"
                onChange={(event) => {
                  onHideRevealedEnvKey?.(VOLCENGINE_VOICE_APP_ID_ENV_KEY);
                  patchDoubaoDraft({ doubaoAppId: event.target.value });
                }}
              />
              <button
                type="button"
                className={s.eyeBtn}
                disabled={busy || clearingAppId || revealingEnvKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY}
                title={showingAppId ? "隐藏 App ID" : "显示 App ID"}
                aria-label="显示或隐藏 App ID"
                onClick={() =>
                  handleToggleEye(
                    VOLCENGINE_VOICE_APP_ID_ENV_KEY,
                    Boolean(draft.doubaoAppId),
                    Boolean(revealedAppId),
                    appIdConfigured,
                  )
                }
              >
                {revealingEnvKey === VOLCENGINE_VOICE_APP_ID_ENV_KEY ? (
                  <LoadingIndicator size="sm" />
                ) : showingAppId ? (
                  <UiEyeOffIcon size={16} aria-hidden="true" />
                ) : (
                  <UiEyeIcon size={16} aria-hidden="true" />
                )}
              </button>
            </div>
            {appIdConfigured ? (
              <button
                type="button"
                className={`${s.btnDanger} ${s.btnTall}`}
                data-testid="voice-clear-doubao-app-id"
                disabled={busy || clearingAppId}
                onClick={() => onClearEnvKey?.(VOLCENGINE_VOICE_APP_ID_ENV_KEY)}
              >
                {clearingAppId ? <LoadingIndicator size="sm" /> : <ChatDeleteIcon size={12} aria-hidden="true" />}
                <span>{clearingAppId ? "清除中…" : "清除"}</span>
              </button>
            ) : null}
          </div>
          {revealedAppId && !draft.doubaoAppId ? (
            <div className={s.revealedHint} data-testid="doubao-revealed-app-id">
              <span>{revealedAppId}</span>
            </div>
          ) : null}
        </div>

        <div className={s.field}>
          <div className={s.fieldLabelRow}>
            <label htmlFor="voice-doubao-access-token">Access Token</label>
            <span className={s.fieldSub} data-testid="doubao-token-status">
              {tokenStatusLabel}
            </span>
          </div>
          <div className={s.inputRow}>
            <div className={s.passwordWrap}>
              <input
                id="voice-doubao-access-token"
                className={`${s.input} ${s.inputMono}`}
                type={tokenVisible ? "text" : "password"}
                value={draft.doubaoAccessToken ?? ""}
                disabled={busy || clearingToken}
                placeholder={tokenConfigured ? "已配置密钥，留空保持不变" : "请输入火山引擎 Access Token"}
                autoComplete="off"
                onChange={(event) => {
                  onHideRevealedEnvKey?.(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY);
                  patchDoubaoDraft({ doubaoAccessToken: event.target.value });
                }}
              />
              <button
                type="button"
                className={s.eyeBtn}
                disabled={busy || clearingToken || revealingEnvKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY}
                title={showingToken ? "隐藏令牌" : "显示令牌"}
                aria-label="显示或隐藏令牌"
                onClick={() =>
                  handleToggleEye(
                    VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY,
                    Boolean(draft.doubaoAccessToken),
                    Boolean(revealedToken),
                    tokenConfigured,
                  )
                }
              >
                {revealingEnvKey === VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY ? (
                  <LoadingIndicator size="sm" />
                ) : showingToken ? (
                  <UiEyeOffIcon size={16} aria-hidden="true" />
                ) : (
                  <UiEyeIcon size={16} aria-hidden="true" />
                )}
              </button>
            </div>
            {tokenConfigured ? (
              <button
                type="button"
                className={`${s.btnDanger} ${s.btnTall}`}
                data-testid="voice-clear-doubao-key"
                disabled={busy || clearingToken}
                onClick={() => onClearEnvKey?.(VOLCENGINE_VOICE_ACCESS_TOKEN_ENV_KEY)}
              >
                {clearingToken ? <LoadingIndicator size="sm" /> : <ChatDeleteIcon size={12} aria-hidden="true" />}
                <span>{clearingToken ? "清除中…" : "清除密钥"}</span>
              </button>
            ) : null}
          </div>
          {revealedToken && !draft.doubaoAccessToken ? (
            <div className={s.revealedHint} data-testid="doubao-revealed-token">
              <span>{revealedToken}</span>
            </div>
          ) : null}
        </div>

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
          disabled={busy || probing}
          onClick={onTestConnection}
        >
          {probing ? <LoadingIndicator size="sm" /> : <SysActivityIcon size={16} aria-hidden="true" />}
          <span>{probing ? "正在测试连通性…" : "测试连通性与延迟"}</span>
        </button>
        {onNavigateToChat ? (
          <button type="button" className={s.btn} disabled={busy} onClick={onNavigateToChat}>
            前往对话发起通话
          </button>
        ) : null}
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
                <span>连接正常 · 豆包双向实时语音通道已就绪</span>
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
