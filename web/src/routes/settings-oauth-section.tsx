import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatOperationError } from "@/lib/error-normalizer";
import { useQueryClient } from "@tanstack/react-query";
import type { OAuthProvider, OAuthStartResponse } from "@hermes/protocol";
import { invalidateModelOptionsCache } from "@/lib/model-options-cache";
import {
  formatOAuthPollFailure,
  isFatalOAuthPollError,
  useOAuthProviders,
  useDisconnectOAuth,
  useStartOAuthLogin,
  useSubmitOAuthCode,
  usePollOAuthSession,
  useCancelOAuthSession,
} from "@/hooks/use-oauth-providers";
import { useConfirm } from "@/lib/use-confirm";
import { CopyButton } from "@/components/ui/copy-button";
import { openExternalUrl } from "@/lib/external-links";
import {
  buildOAuthDisconnectConfirm,
  formatOAuthDisconnectError,
  formatOAuthDisconnectFeedback,
  supportsSplitOAuthSignOut,
  type OAuthDisconnectFeedback,
  type OAuthDisconnectMode,
} from "@/lib/oauth-disconnect";
import { runtime } from "@/lib/runtime";
import {
  canDisconnectOAuthProvider,
  canStartInAppOAuth,
  isInheritedOAuth,
} from "@/lib/subscription-providers";
import { Alert, Badge, Button, ButtonGroup, Dialog, Input, LoadingState } from "@hermes/shared-ui";
import s from "./settings-oauth-section.module.css";

function formatExpiry(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const ms = typeof raw === "number"
    ? (raw > 1e12 ? raw : raw * 1000)
    : Date.parse(raw);
  if (Number.isNaN(ms)) return null;
  const diff = ms - Date.now();
  if (diff <= 0) return "已过期";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins} 分钟后过期`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时后过期`;
  return `${Math.floor(hours / 24)} 天后过期`;
}

function isExpired(raw: string | number | null | undefined): boolean {
  if (raw == null) return false;
  const ms = typeof raw === "number"
    ? (raw > 1e12 ? raw : raw * 1000)
    : Date.parse(raw);
  return !Number.isNaN(ms) && ms < Date.now();
}

function supportsAutoRefresh(provider: OAuthProvider): boolean {
  return (
    provider.id === "google-ai-ultra" ||
    provider.status.refresh_token_expires_at != null ||
    Boolean(provider.status.has_refresh_token && provider.flow === "pkce")
  );
}

export function isProviderExpired(provider: OAuthProvider): boolean {
  if (!provider.status.logged_in) return false;
  if (provider.status.expired === true) return true;
  if (supportsAutoRefresh(provider)) {
    return isExpired(provider.status.refresh_token_expires_at);
  }
  return isExpired(provider.status.expires_at);
}

export function formatProviderExpiry(provider: OAuthProvider): string | null {
  if (!provider.status.logged_in) return null;
  if (supportsAutoRefresh(provider)) {
    if (provider.status.expired === true || isExpired(provider.status.refresh_token_expires_at)) {
      return "已过期";
    }
    const refreshExpiry = formatExpiry(provider.status.refresh_token_expires_at);
    return refreshExpiry ? `自动续期 · ${refreshExpiry}` : "自动续期";
  }
  return formatExpiry(provider.status.expires_at);
}

export function badgeStatus(provider: OAuthProvider): "connected" | "expired" | "disconnected" | "error" {
  if (provider.status.error) return "error";
  if (isProviderExpired(provider)) return "expired";
  if (provider.status.logged_in) return "connected";
  return "disconnected";
}

export function badgeLabel(status: ReturnType<typeof badgeStatus>): string {
  switch (status) {
    case "connected": return "已连接";
    case "expired": return "已过期";
    case "error": return "出错";
    default: return "未连接";
  }
}

export function badgeTone(status: ReturnType<typeof badgeStatus>): "success" | "warning" | "danger" | "neutral" {
  switch (status) {
    case "connected": return "success";
    case "expired": return "warning";
    case "error": return "danger";
    default: return "neutral";
  }
}

export function flowLabel(flow: string | undefined): string {
  switch (flow) {
    case "pkce": return "浏览器授权";
    case "device_code": return "设备码登录";
    case "loopback": return "浏览器回调";
    case "external": return "由外部管理";
    default: return "";
  }
}

const OAUTH_CJK_RE = /[\u4e00-\u9fff]/;

const ACCOUNT_TIER_MAP: Record<string, string> = {
  free: "免费版",
  "free tier": "免费版",
  trial: "试用版",
  basic: "基础版",
  starter: "入门版",
  personal: "个人版",
  hobby: "个人版",
  paid: "付费版",
  pro: "专业版",
  "pro plan": "专业版",
  team: "团队版",
  business: "商业版",
  enterprise: "企业版",
  developer: "开发者版",
  student: "教育版",
  education: "教育版",
};

/** 仅当后端按钮文案含中文时才允许覆盖默认中文按钮文本。 */
export function localizeOAuthButtonLabel(raw: string | null | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return trimmed && OAUTH_CJK_RE.test(trimmed) ? trimmed : fallback;
}

/** 将常见英文账号等级转为中文，保留 Ultra / Plus / Max 等专有等级名。 */
export function localizeAccountTier(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || OAUTH_CJK_RE.test(trimmed)) return trimmed;
  return ACCOUNT_TIER_MAP[trimmed.toLowerCase()] ?? trimmed;
}

/** 将常见英文套餐提示转为中文，未命中时返回安全的中文兜底说明。 */
export function localizePlanNotice(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed || OAUTH_CJK_RE.test(trimmed)) return trimmed;
  if (/extra usage/i.test(trimmed)) return "该订阅受 Extra Usage 额度策略限制，请查看服务商说明。";
  if (/free tier/i.test(trimmed)) return "当前使用免费层额度，可能存在频率或用量限制。";
  if (/rate limit|quota/i.test(trimmed)) return "当前账号受速率或额度限制，超出后需升级套餐。";
  if (/deprecated|no longer supported|retired/i.test(trimmed)) return "该订阅登录方式已逐步停用，请改用 API Key 或其他方式。";
  if (/expired|re-?auth/i.test(trimmed)) return "当前授权可能已过期，请重新登录以恢复使用。";
  if (/billing|subscription required/i.test(trimmed)) return "该功能需要有效订阅或已绑定计费方式。";
  return "当前订阅套餐存在额外使用说明，可前往服务商文档查看详情。";
}

/** 将英文退出限制提示转为中文，未命中时使用默认中文提示。 */
export function localizeDisconnectHint(raw: string | null | undefined, inherited: boolean): string {
  const fallback = inherited
    ? "当前订阅沿用自默认档案，请切换到默认档案管理退出登录。"
    : "当前订阅由外部环境托管，无法在桌面端直接退出。";
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return fallback;
  if (OAUTH_CJK_RE.test(trimmed)) return trimmed;
  if (/default profile|inherited/i.test(trimmed)) return "当前订阅沿用自默认档案，请切换到默认档案管理退出登录。";
  if (/env|environment|external|cli/i.test(trimmed)) return "当前订阅由外部环境或命令行托管，无法在桌面端直接退出。";
  return fallback;
}

/** 统一经由操作错误归一化器输出授权状态错误，避免裸英文报错直出界面。 */
export function localizeOAuthStatusError(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  return formatOperationError(trimmed, "授权状态");
}

export function OAuthProvidersSection({
  onlyProvider,
  excludeProvider,
  excludeProviders,
  reauthenticate = false,
}: {
  onlyProvider?: string;
  excludeProvider?: string;
  excludeProviders?: readonly string[];
  reauthenticate?: boolean;
} = {}) {
  const { data: accounts, isLoading, isError, error, refetch } = useOAuthProviders();
  const excludedSet = useMemo(() => {
    const set = new Set<string>(excludeProviders ?? []);
    if (excludeProvider) set.add(excludeProvider);
    return set;
  }, [excludeProvider, excludeProviders]);
  const providers = useMemo(
    () => accounts?.filter((p) => (!onlyProvider || p.id === onlyProvider) && !excludedSet.has(p.id)),
    [accounts, onlyProvider, excludedSet],
  );
  const disconnect = useDisconnectOAuth();
  const [loginProvider, setLoginProvider] = useState<OAuthProvider | null>(null);
  const [disconnectFeedback, setDisconnectFeedback] = useState<OAuthDisconnectFeedback | null>(null);
  const { confirm } = useConfirm();

  const connectedCount = useMemo(
    () => providers?.filter((p) => p.status.logged_in).length ?? 0,
    [providers],
  );

  const handleDisconnect = useCallback(
    async (provider: OAuthProvider, requestedMode?: OAuthDisconnectMode) => {
      const spec = buildOAuthDisconnectConfirm(provider, provider.name, requestedMode);
      const confirmed = await confirm({
        title: spec.title,
        body: spec.body,
        confirmLabel: spec.confirmLabel,
        danger: spec.danger,
      });
      if (!confirmed) return;
      setDisconnectFeedback(null);
      const payload = spec.mode ? { providerId: provider.id, mode: spec.mode } : provider.id;
      try {
        const res = typeof disconnect.mutateAsync === "function"
          ? await disconnect.mutateAsync(payload)
          : (disconnect.mutate(payload), undefined);
        const feedback = formatOAuthDisconnectFeedback(provider, provider.name, spec.mode, res);
        if (feedback) setDisconnectFeedback(feedback);
      } catch (cause) {
        setDisconnectFeedback(formatOAuthDisconnectError(provider.name, cause));
      }
    },
    [confirm, disconnect],
  );

  const handleModalClose = useCallback(() => {
    setLoginProvider(null);
    void refetch();
  }, [refetch]);

  if (isLoading) return <LoadingState variant="block" label="正在加载 OAuth 状态…" />;
  if (isError) {
    return (
      <div className={s.oauthBlock}>
        <div className={s.oauthHeader}>
          <div>
            <div className={s.oauthTitle}>OAuth 登录</div>
            <div className={s.oauthDesc}>{formatOperationError(error, "加载登录状态")}</div>
          </div>
          <ButtonGroup><Button variant="outline" onClick={() => void refetch()}>重试</Button></ButtonGroup>
        </div>
      </div>
    );
  }
  if (!providers || providers.length === 0) return null;

  return (
    <div className={s.oauthBlock}>
      {!onlyProvider && <div className={s.oauthHeader}>
        <div>
          <div className={s.oauthTitle}>OAuth 登录</div>
          <div className={s.oauthDesc}>
            已登录 {connectedCount} 个，共 {providers.length} 个
          </div>
        </div>
        <ButtonGroup><Button variant="outline" onClick={() => void refetch()}>刷新</Button></ButtonGroup>
      </div>}

      {disconnectFeedback && (
        <div className={s.feedbackBanner}>
          <Alert
            tone={disconnectFeedback.tone}
            size="sm"
            title={disconnectFeedback.title}
            actions={
              <ButtonGroup>
                {disconnectFeedback.connectionsUrl && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void openExternalUrl(disconnectFeedback.connectionsUrl!)}
                  >
                    {disconnectFeedback.connectionsLabel || "前往服务商后台"} ↗
                  </Button>
                )}
                <Button variant="plain" size="sm" onClick={() => setDisconnectFeedback(null)}>
                  知道了
                </Button>
              </ButtonGroup>
            }
          >
            <p className={s.feedbackText}>
              {disconnectFeedback.message}
              {disconnectFeedback.detail ? `（${disconnectFeedback.detail}）` : ""}
            </p>
          </Alert>
        </div>
      )}

      {providers.map((provider) => {
        const needsLogin = reauthenticate && provider.id === onlyProvider;
        const status = needsLogin ? "expired" : badgeStatus(provider);
        const canLogin = (needsLogin || !provider.status.logged_in) && canStartInAppOAuth(provider);
        const canDisconnect = canDisconnectOAuthProvider(provider);
        const splitSignOut = supportsSplitOAuthSignOut(provider);
        const inherited = isInheritedOAuth(provider);
        const expiry = formatProviderExpiry(provider);
        const accountEmail = provider.status.account_email || provider.status.email;

        return (
          <div key={provider.id} className={s.providerRow}>
            <div className={s.providerLeft}>
              <div className={s.providerName}>{provider.name}</div>
              <div className={s.providerMeta}>
                {flowLabel(provider.flow)}
                {provider.status.source_label && ` · ${provider.status.source_label}`}
                {accountEmail && accountEmail !== provider.status.source_label && ` · ${accountEmail}`}
                {inherited && " · 沿用默认档案"}
                {!onlyProvider && provider.status.token_preview && <> · <code>{provider.status.token_preview}</code></>}
                {expiry && ` · ${expiry}`}
                {provider.status.error && ` · ${localizeOAuthStatusError(provider.status.error)}`}
              </div>
            </div>
            <ButtonGroup className={s.providerRight}>
              <Badge tone={badgeTone(status)} size="lg">{needsLogin ? "需要重新登录" : badgeLabel(status)}</Badge>
              {canLogin && (
                <Button variant="solid" tone="accent" onClick={() => setLoginProvider(provider)}>
                  {needsLogin ? "重新登录" : "登录"}
                </Button>
              )}
              {!provider.status.logged_in && provider.flow === "external" && provider.cli_command && (
                <CopyButton variant="outline" size="md" text={provider.cli_command}>
                  复制命令
                </CopyButton>
              )}
              {canDisconnect && splitSignOut ? (
                <>
                  <Button
                    variant="outline"
                    disabled={disconnect.isPending}
                    onClick={() => void handleDisconnect(provider, "sign_out")}
                  >
                    {localizeOAuthButtonLabel(provider.sign_out_label, "退出登录")}
                  </Button>
                  <Button
                    variant="outline"
                    tone="danger"
                    disabled={disconnect.isPending}
                    onClick={() => void handleDisconnect(provider, "disconnect")}
                  >
                    {localizeOAuthButtonLabel(provider.disconnect_label, "撤销授权")}
                  </Button>
                </>
              ) : canDisconnect ? (
                <Button
                  variant="outline"
                  tone="danger"
                  disabled={disconnect.isPending}
                  onClick={() => void handleDisconnect(provider)}
                >
                  退出登录
                </Button>
              ) : null}
              {provider.docs_url && (
                <Button variant="outline" onClick={() => void openExternalUrl(provider.docs_url!)}>
                  文档 ↗
                </Button>
              )}
            </ButtonGroup>
          </div>
        );
      })}

      {loginProvider && (
        <OAuthLoginModal
          provider={loginProvider}
          onClose={handleModalClose}
        />
      )}
    </div>
  );
}

/* ── Login Modal ───────────────────────────────────────────────────── */

type LoginPhase = "starting" | "awaiting_user" | "submitting" | "polling" | "approved" | "error";

export function OAuthLoginModal({ provider, onClose }: { provider: OAuthProvider; onClose: () => void }) {
  const queryClient = useQueryClient();
  const startLogin = useStartOAuthLogin();
  const submitCode = useSubmitOAuthCode();
  const cancelSession = useCancelOAuthSession();
  const isRemoteMode = runtime.getConnectionMode() === "remote";

  const invalidateAfterApproval = useCallback(() => {
    invalidateModelOptionsCache();
    void queryClient.invalidateQueries({ queryKey: ["oauth-providers"] });
    void queryClient.invalidateQueries({ queryKey: ["model-info"] });
    void queryClient.invalidateQueries({ queryKey: ["model-options"] });
  }, [queryClient]);

  const [phase, setPhase] = useState<LoginPhase>("starting");
  const [startResult, setStartResult] = useState<OAuthStartResponse | null>(null);
  const [code, setCode] = useState("");
  const [manualOpen, setManualOpen] = useState(isRemoteMode);
  const [errorMsg, setErrorMsg] = useState("");
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  const sessionIdRef = useRef<string | null>(null);
  const approvedRef = useRef(false);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, []);

  const clearAutoClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleAutoClose = useCallback(() => {
    if (closeTimerRef.current !== null) return;
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (mountedRef.current) onCloseRef.current();
    }, 1500);
  }, []);

  const pollSessionId =
    startResult && (
      startResult.flow === "pkce" ||
      startResult.flow === "device_code" ||
      startResult.flow === "loopback"
    )
      ? startResult.session_id
      : null;
  const pollIntervalSeconds =
    startResult && "poll_interval" in startResult
      ? startResult.poll_interval
      : undefined;
  const pollEnabled =
    !!pollSessionId &&
    (phase === "polling" || (phase === "awaiting_user" && startResult?.flow === "pkce"));

  const polling = usePollOAuthSession(
    provider.id,
    pollSessionId,
    pollEnabled,
    pollIntervalSeconds,
  );

  useEffect(() => {
    let disposed = false;
    startLogin.mutateAsync(provider.id).then((result) => {
      if (disposed) {
        cancelSession.mutate(result.session_id);
        return;
      }
      setStartResult(result);
      sessionIdRef.current = result.session_id;
      setCountdown(result.expires_in > 0 ? result.expires_in : null);

      if (result.flow === "pkce") {
        void openExternalUrl(result.auth_url);
        setPhase("awaiting_user");
      } else if (result.flow === "loopback") {
        void openExternalUrl(result.auth_url);
        setPhase("polling");
      } else {
        void openExternalUrl(result.verification_url);
        setPhase("polling");
      }
    }).catch((err) => {
      if (disposed) return;
      setErrorMsg(formatOperationError(err, "开始登录"));
      setPhase("error");
    });
    return () => { disposed = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, provider.id]);

  const countdownRunning = countdown !== null && countdown > 0;
  useEffect(() => {
    if (!countdownRunning) return;
    if (phase !== "awaiting_user" && phase !== "polling") return;
    const timer = setInterval(() => {
      setCountdown((prev) => (prev !== null && prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [countdownRunning, phase]);

  useEffect(() => {
    if (countdown !== 0) return;
    if (phase !== "awaiting_user" && phase !== "polling") return;
    setPhase("error");
    setErrorMsg("授权已超时，请重新登录");
  }, [countdown, phase]);

  useEffect(() => {
    if (!polling.data || !startResult || polling.data.session_id !== startResult.session_id) return;
    if (approvedRef.current || submittingRef.current) return;
    if (phase !== "awaiting_user" && phase !== "polling") return;

    if (polling.data.status === "approved") {
      approvedRef.current = true;
      setAccountEmail(polling.data.account_email ?? null);
      setPhase("approved");
      invalidateAfterApproval();
      scheduleAutoClose();
    } else if (polling.data.status !== "pending") {
      setPhase("error");
      setErrorMsg(formatOAuthPollFailure(polling.data.status, polling.data.error_message));
    }
  }, [invalidateAfterApproval, phase, polling.data, scheduleAutoClose, startResult]);

  useEffect(() => {
    if (!polling.isError || !polling.error) return;
    if (approvedRef.current || submittingRef.current) return;
    if (phase !== "awaiting_user" && phase !== "polling") return;
    if (!isFatalOAuthPollError(polling.error) && polling.errorUpdateCount < 3) return;

    setPhase("error");
    setErrorMsg(
      isFatalOAuthPollError(polling.error)
        ? "授权会话已失效或已过期，请重新登录"
        : formatOperationError(polling.error, "查询授权状态"),
    );
  }, [phase, polling.error, polling.errorUpdateCount, polling.isError]);

  const handleSubmitCode = useCallback(async () => {
    if (!startResult || startResult.flow !== "pkce" || !code.trim()) return;
    if (approvedRef.current || submittingRef.current || phase !== "awaiting_user") return;

    submittingRef.current = true;
    setPhase("submitting");
    try {
      const res = await submitCode.mutateAsync({
        providerId: provider.id,
        sessionId: startResult.session_id,
        code: code.trim(),
      });
      if (!mountedRef.current) return;
      if (res.status === "approved") {
        approvedRef.current = true;
        setAccountEmail(res.account_email ?? null);
        setPhase("approved");
        invalidateAfterApproval();
        scheduleAutoClose();
      } else {
        setPhase("error");
        setErrorMsg(res.message?.trim() || "授权码不正确或授权未完成，请检查后重试");
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setPhase("error");
      setErrorMsg(formatOperationError(err, "提交授权码"));
    } finally {
      submittingRef.current = false;
    }
  }, [code, invalidateAfterApproval, phase, provider.id, scheduleAutoClose, startResult, submitCode]);

  const handleRetry = useCallback(() => {
    clearAutoClose();
    if (sessionIdRef.current && !approvedRef.current) {
      cancelSession.mutate(sessionIdRef.current);
      sessionIdRef.current = null;
    }
    approvedRef.current = false;
    submittingRef.current = false;
    setStartResult(null);
    setCode("");
    setManualOpen(false);
    setErrorMsg("");
    setAccountEmail(null);
    setCountdown(null);
    setPhase("starting");
    setAttempt((prev) => prev + 1);
  }, [cancelSession, clearAutoClose]);

  const handleClose = useCallback(() => {
    clearAutoClose();
    if (sessionIdRef.current && !approvedRef.current && phase !== "approved") {
      cancelSession.mutate(sessionIdRef.current);
      sessionIdRef.current = null;
    }
    onCloseRef.current();
  }, [cancelSession, clearAutoClose, phase]);

  const formatCountdown = (secs: number) => {
    const m = Math.floor(secs / 60);
    const sec = secs % 60;
    return `${m}:${sec.toString().padStart(2, "0")}`;
  };

  const isPkceActive = (phase === "awaiting_user" || phase === "submitting") && startResult?.flow === "pkce";
  const isSubmitting = phase === "submitting" || submitCode.isPending;

  return (
    <Dialog.Root open onOpenChange={(next) => { if (!next) handleClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.modalBackdrop} />
        <Dialog.Content
          className={s.modal}
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (event.isComposing || event.keyCode === 229) event.preventDefault();
          }}
        >
          <div className={s.modalHeader}>
            <Dialog.Title className={s.modalTitle}>登录 {provider.name}</Dialog.Title>
            <Button variant="plain" size="xs" className={s.modalClose} onClick={handleClose} aria-label="关闭">✕</Button>
          </div>

        {phase === "starting" && (
          <div className={s.statusMessage} data-type="pending">正在启动授权流程…</div>
        )}

        {isPkceActive && (
          <>
            <p className={s.guideText}>
              已在浏览器中打开授权页面，请完成登录。授权完成后会自动完成登录，无需手动复制授权码。
            </p>
            <div className={s.modalActions}>
              <button
                type="button"
                className={s.linkBtn}
                disabled={isSubmitting}
                onClick={() => void openExternalUrl(startResult.auth_url)}
              >
                重新打开授权页
              </button>
            </div>
            <div className={s.statusMessage} data-type="pending">
              {isSubmitting ? "正在验证授权码…" : "等待浏览器完成授权…"}
            </div>
            <div className={s.manualFallback}>
              <button
                type="button"
                className={s.manualToggle}
                aria-expanded={manualOpen}
                disabled={isSubmitting}
                onClick={() => setManualOpen((prev) => !prev)}
              >
                <span className={s.manualToggleArrow} aria-hidden="true">{manualOpen ? "▾" : "▸"}</span>
                <span>无法自动回调？手动粘贴授权码或回调链接</span>
              </button>
              {manualOpen && (
                <div className={s.manualBody}>
                  <p className={s.manualHint}>
                    若浏览器未能自动跳回（如远程连接或无本地回调），请粘贴回调页地址栏中的完整链接或授权码：
                  </p>
                  <Input
                    className={s.codeInput}
                    mono
                    value={code}
                    disabled={isSubmitting}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="粘贴授权码或回调链接…"
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        void handleSubmitCode();
                      }
                    }}
                  />
                  <div className={s.manualActions}>
                    <Button
                      variant="solid"
                      tone="accent"
                      loading={isSubmitting}
                      disabled={!code.trim() || isSubmitting}
                      onClick={() => void handleSubmitCode()}
                    >
                      提交授权码
                    </Button>
                  </div>
                </div>
              )}
            </div>
            {countdown !== null && countdown > 0 && (
              <div className={s.countdown}>剩余时间：{formatCountdown(countdown)}</div>
            )}
          </>
        )}

        {phase === "polling" && startResult?.flow === "device_code" && (
          <>
            <p className={s.guideText}>
              请在打开的页面中输入下面的验证码：
            </p>
            <div className={s.userCode}>{startResult.user_code}</div>
            <div className={s.modalActions}>
              <CopyButton variant="outline" size="md" text={startResult.user_code}>
                复制验证码
              </CopyButton>
              <button
                type="button"
                className={s.linkBtn}
                onClick={() => void openExternalUrl(startResult.verification_url)}
              >
                重新打开验证页
              </button>
            </div>
            <div className={s.statusMessage} data-type="pending">等待授权中…</div>
            {countdown !== null && countdown > 0 && (
              <div className={s.countdown}>剩余时间：{formatCountdown(countdown)}</div>
            )}
          </>
        )}

        {phase === "polling" && startResult?.flow === "loopback" && (
          <>
            <p className={s.guideText}>
              已在浏览器中打开授权页面，授权后会自动完成登录，不用复制验证码。
            </p>
            <div className={s.modalActions}>
              <button
                type="button"
                className={s.linkBtn}
                onClick={() => void openExternalUrl(startResult.auth_url)}
              >
                重新打开授权页
              </button>
            </div>
            <div className={s.statusMessage} data-type="pending">等待浏览器完成授权…</div>
            {countdown !== null && countdown > 0 && (
              <div className={s.countdown}>剩余时间：{formatCountdown(countdown)}</div>
            )}
          </>
        )}

        {phase === "approved" && (
          <div className={s.statusMessage} data-type="success">
            {accountEmail ? `登录成功（${accountEmail}），正在关闭…` : "登录成功，正在关闭…"}
          </div>
        )}

        {phase === "error" && (
          <>
            <div className={s.statusMessage} data-type="error">{errorMsg}</div>
            <div className={s.modalActions}>
              <Button variant="solid" tone="accent" onClick={handleRetry}>重新登录</Button>
              <Button variant="outline" onClick={handleClose}>关闭</Button>
            </div>
          </>
        )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
