// Settings → 连接: choose between the desktop-managed runtime, a loopback
// Hermes Agent CLI dashboard, and a remote Hermes Agent. 本地连接自动从
// dashboard HTML 读取 session token；远程连接继续使用手动 session token。
import { useEffect, useRef, useState } from "react";
import {
  ImConnectIcon,
  ImDriveIcon,
  ImNetworkIcon,
  NavExternalIcon,
  SysFailIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import type {
  AuthIdentity,
  AuthProviderInfo,
  ConnectionConfigView,
  ConnectionMode,
  TestConnectionResult,
} from "@hermes/protocol";
import { Alert, Button, Input, LoadingIndicator } from "@hermes/shared-ui";
import { notifyConnectionAuthRestored } from "@/lib/connection-auth-events";
import { runVerifiedConnectionSwitch } from "@/lib/connection-fence";
import { runtime } from "@/lib/runtime";
import { SettingsHero } from "./settings-hero";
import { ManagedKernelStrip } from "./managed-kernel-strip";
import { WebappAccessSection } from "./settings-webapp-access-section";
import ks from "./managed-kernel-strip.module.css";
import s from "./settings.module.css";

interface SettingsSectionProps {
  showHeading?: boolean;
  externalOnly?: boolean;
  onApplied?: (mode: ConnectionMode) => Promise<void> | void;
}

type ProbeStatus = "idle" | "probing" | "reachable" | "unreachable" | "authRequired";
type ConnectionMessage = {
  tone: "ok" | "error";
  text: string;
  hint?: string;
  remoteLoginUrl?: string;
};

const PROBE_DEBOUNCE_MS = 500;
const DEFAULT_LOCAL_URL = "http://127.0.0.1:9119";
const LOCAL_DASHBOARD_RECOVERY_HINT =
  "如果本机已经装了 Hermes，请先运行 hermes dashboard 启动它，确认浏览器能打开 http://127.0.0.1:9119/ 后再试一次。";

function modeLabel(mode: ConnectionMode | undefined): string {
  if (mode === "remote") return "外部 Hermes · 远程服务器";
  if (mode === "local") return "外部 Hermes · 本机";
  return "内置内核";
}

function ModeCard({
  active,
  current,
  icon: Icon,
  title,
  description,
  disabled,
  onSelect,
}: {
  active: boolean;
  current: boolean;
  icon: typeof ImNetworkIcon;
  title: string;
  description: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={s.approvalModeOption}
      data-active={active ? "true" : undefined}
      role="radio"
      aria-checked={active}
      disabled={disabled}
      onClick={onSelect}
    >
      <span className={s.approvalModeOptionTitle}>
        <Icon size={16} aria-hidden="true" />
        {title}
        {current && <span className={s.approvalModeBadge}>当前目标</span>}
        {active && <SysSuccessIcon size={16} style={{ marginLeft: "auto" }} aria-hidden="true" />}
      </span>
      <span className={s.approvalModeOptionDesc}>{description}</span>
    </button>
  );
}

function testResultSummary(result: TestConnectionResult): ConnectionMessage {
  if (result.ok) {
    const version = result.version ? ` · Hermes ${result.version}` : "";
    return { tone: "ok", text: `连接正常（${result.baseUrl}${version}）` };
  }
  const detail = result.error ?? "连接失败";
  const parts = [
    `HTTP 接口 ${result.httpOk ? "✓" : `✗${result.httpStatus ? ` (${result.httpStatus})` : ""}`}`,
    `实时连接 ${result.wsOk ? "✓" : "✗"}`,
  ];
  return { tone: "error", text: `${detail}　[${parts.join("，")}]` };
}

function withLocalDashboardHint(message: ConnectionMessage, mode: ConnectionMode): ConnectionMessage {
  if (mode !== "local" || message.tone !== "error") return message;
  return { ...message, hint: LOCAL_DASHBOARD_RECOVERY_HINT };
}

export function ConnectionSection({
  showHeading = true,
  externalOnly = false,
  onApplied,
}: SettingsSectionProps) {
  const desktop = typeof window !== "undefined" ? window.hermesDesktop : undefined;
  const supported = Boolean(desktop?.getConnectionConfig);
  const browserCompanion = Boolean(window.__HERMES_RUNTIME__?.browserCompanion);
  const runtimeMode = runtime.getConnectionMode();
  const initialMode = externalOnly && runtimeMode === "managed" ? "local" : runtimeMode;

  const [config, setConfig] = useState<ConnectionConfigView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [mode, setMode] = useState<ConnectionMode>(initialMode);
  const [externalKind, setExternalKind] = useState<Exclude<ConnectionMode, "managed">>(
    initialMode === "remote" ? "remote" : "local",
  );
  const [localUrl, setLocalUrl] = useState(DEFAULT_LOCAL_URL);
  const [remoteUrl, setRemoteUrl] = useState("");
  // The saved token never round-trips; this holds only what the user types.
  const [tokenInput, setTokenInput] = useState("");
  const [probeStatus, setProbeStatus] = useState<ProbeStatus>("idle");
  const probeSeq = useRef(0);
  const authGenRef = useRef(0);
  // OAuth gate state (populated when a remote probe reports auth_required).
  const [authProviders, setAuthProviders] = useState<AuthProviderInfo[]>([]);
  const [identity, setIdentity] = useState<AuthIdentity | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [pwUser, setPwUser] = useState("");
  const [pwPass, setPwPass] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [browserMessage, setBrowserMessage] = useState<ConnectionMessage | null>(null);
  const [message, setMessage] = useState<ConnectionMessage | null>(null);

  useEffect(() => {
    if (!desktop?.getConnectionConfig) return;
    desktop
      .getConnectionConfig()
      .then((view) => {
        setConfig(view);
        setMode(externalOnly && view.mode === "managed" ? "local" : view.mode);
        if (view.mode !== "managed") setExternalKind(view.mode);
        setLocalUrl(view.localUrl || DEFAULT_LOCAL_URL);
        setRemoteUrl(view.remoteUrl);
      })
      .catch((error) => {
        setLoadError(error instanceof Error ? error.message : String(error));
      });
  }, [desktop, externalOnly]);

  const envOverride = config?.envOverride ?? false;
  const busy = saving || applying;
  const disabled = !supported || envOverride || busy || (externalOnly && !config);
  const trimmedLocalUrl = localUrl.trim() || DEFAULT_LOCAL_URL;
  const trimmedRemoteUrl = remoteUrl.trim();
  const effectiveMode = config?.effectiveMode ?? "managed";

  // Debounced as-you-type reachability probe for remote URLs, sequence-guarded
  // so a slow response for an old URL can't overwrite the current status.
  useEffect(() => {
    if (mode !== "remote" || envOverride || !/^https?:\/\//i.test(trimmedRemoteUrl)) {
      setProbeStatus("idle");
      return;
    }
    const seq = ++probeSeq.current;
    setProbeStatus("probing");
    const timer = window.setTimeout(() => {
      desktop
        ?.probeConnectionConfig?.(trimmedRemoteUrl)
        .then((result) => {
          if (seq !== probeSeq.current) return;
          if (!result.reachable) setProbeStatus("unreachable");
          else if (result.authRequired) {
            setProbeStatus("authRequired");
            setAuthProviders(result.authProviders ?? []);
          } else {
            setProbeStatus("reachable");
            setAuthProviders([]);
          }
        })
        .catch(() => {
          if (seq !== probeSeq.current) return;
          setProbeStatus("unreachable");
        });
    }, PROBE_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, trimmedRemoteUrl, envOverride]);

  // A remote that enforces a login gate uses OAuth/cookie auth, not a token.
  const gated = mode === "remote" && probeStatus === "authRequired";

  useEffect(() => {
    authGenRef.current += 1;
    setLoggingIn(false);
    setLoggingOut(false);
    setMessage((prev) => (prev?.remoteLoginUrl ? prev : null));
  }, [mode, trimmedRemoteUrl]);

  // When the URL changes, drop any shown identity (it belonged to the old
  // gateway); if the new gateway is gated and we have a saved session, restore.
  useEffect(() => {
    setIdentity(null);
    if (mode !== "remote" || !gated || !/^https?:\/\//i.test(trimmedRemoteUrl)) return;
    let cancelled = false;
    desktop
      ?.connectionAuthMe?.(trimmedRemoteUrl)
      .then((r) => {
        if (!cancelled && r.ok && r.identity) setIdentity(r.identity);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gated, trimmedRemoteUrl]);

  const runFencedLogin = async (
    login: () => Promise<{ ok: boolean; identity?: AuthIdentity | null; error?: string }>,
    onOk?: () => void,
  ): Promise<void> => {
    const gen = ++authGenRef.current;
    setLoggingIn(true);
    setMessage(null);
    try {
      const r = await login();
      if (authGenRef.current !== gen) return;
      if (r.ok) {
        setIdentity(r.identity ?? null);
        onOk?.();
        setMessage({ tone: "ok", text: "登录成功" });
        notifyConnectionAuthRestored();
      } else {
        setMessage({ tone: "error", text: r.error ?? "登录失败" });
      }
    } catch (error) {
      if (authGenRef.current !== gen) return;
      setMessage({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      if (authGenRef.current === gen) setLoggingIn(false);
    }
  };

  const handleOauthLogin = () =>
    desktop?.connectionOauthLogin ? runFencedLogin(() => desktop.connectionOauthLogin!(trimmedRemoteUrl)) : Promise.resolve();

  const handlePasswordLogin = (provider: string) =>
    desktop?.connectionPasswordLogin
      ? runFencedLogin(
          () => desktop.connectionPasswordLogin!({ remoteUrl: trimmedRemoteUrl, provider, username: pwUser, password: pwPass }),
          () => setPwPass(""),
        )
      : Promise.resolve();

  const handleLogout = async (): Promise<void> => {
    if (!desktop?.connectionOauthLogout || loggingOut) return;
    const gen = ++authGenRef.current;
    const targetUrl = trimmedRemoteUrl;
    setLoggingOut(true);
    setMessage(null);
    try {
      await desktop.connectionOauthLogout(targetUrl);
      if (authGenRef.current !== gen) return;
      setIdentity(null);
      setMessage({ tone: "ok", text: "已退出登录" });
    } catch (error) {
      if (authGenRef.current !== gen) return;
      setMessage({
        tone: "error",
        text: `退出登录失败：${error instanceof Error ? error.message : String(error || "未知错误")}`,
      });
    } finally {
      if (authGenRef.current === gen) setLoggingOut(false);
    }
  };

  const remoteReady = gated
    ? Boolean(identity) // oauth: must be logged in
    : Boolean(trimmedRemoteUrl && (tokenInput.trim() || config?.remoteTokenSet));
  const localReady = Boolean(trimmedLocalUrl);
  const canSubmit = mode === "managed" || (mode === "local" ? localReady : remoteReady);
  const identityLabel = identity
    ? identity.displayName || identity.email || identity.userId || "已登录"
    : null;

  const handleTest = async () => {
    if (!desktop?.testConnectionConfig || mode === "managed") return;
    setMessage(null);
    setTesting(true);
    try {
      const result = await desktop.testConnectionConfig({
        mode,
        localUrl: mode === "local" ? trimmedLocalUrl : undefined,
        remoteUrl: mode === "remote" ? trimmedRemoteUrl : undefined,
        remoteToken: mode === "remote" && !gated ? tokenInput || undefined : undefined,
        remoteAuthMode: mode === "remote" ? (gated ? "oauth" : "token") : undefined,
      });
      if (mode === "local" && result.needsOauthLogin) {
        setMessage({
          tone: "error",
          text: "这个 Hermes 需要登录，请改用「远程服务器上的 Hermes」连接同一地址。",
          remoteLoginUrl: trimmedLocalUrl,
        });
      } else {
        setMessage(withLocalDashboardHint(testResultSummary(result), mode));
      }
    } catch (error) {
      setMessage(withLocalDashboardHint({ tone: "error", text: error instanceof Error ? error.message : String(error) }, mode));
    } finally {
      setTesting(false);
    }
  };

  const submit = async (apply: boolean) => {
    if (!canSubmit) {
      setMessage({
        tone: "error",
        text: mode === "remote" ? "请先填写远程地址和访问令牌" : "请先填写本机连接地址",
      });
      return;
    }
    setMessage(null);
    const setBusy = apply ? setApplying : setSaving;
    setBusy(true);
    try {
      const payload = {
        mode,
        localUrl: mode === "local" ? trimmedLocalUrl : undefined,
        remoteUrl: mode === "remote" ? trimmedRemoteUrl : undefined,
        remoteToken: mode === "remote" && !gated ? tokenInput || undefined : undefined,
        remoteAuthMode: mode === "remote" ? (gated ? ("oauth" as const) : ("token" as const)) : undefined,
      };
      if (apply) {
        const targetUrl = mode === "remote" ? trimmedRemoteUrl : mode === "local" ? trimmedLocalUrl : undefined;
        const outcome = await runVerifiedConnectionSwitch({
          targetMode: mode,
          targetUrl,
          keepLockedOnSuccess: !onApplied,
          apply: () => desktop!.applyConnectionConfig!(payload),
          getConnectionConfig: desktop?.getConnectionConfig?.bind(desktop),
        });
        if (outcome.outcome === "switched") {
          setMessage({ tone: "ok", text: "已切换，正在重新加载界面…" });
          if (onApplied) { await onApplied(mode); return; }
          window.setTimeout(() => window.location.reload(), 600);
          return;
        }
        if (outcome.outcome === "ambiguous_reload") {
          const detail = outcome.error instanceof Error ? outcome.error.message : outcome.result?.error;
          setMessage({ tone: "error", text: detail ? `${detail}（底层连接可能已切换，正在重新加载…）` : "底层连接状态已变更，正在重新加载界面…" });
          window.setTimeout(() => window.location.reload(), 350);
          return;
        }
        if (outcome.error !== undefined) throw outcome.error;
        setMessage(withLocalDashboardHint({ tone: "error", text: outcome.result?.error ?? "切换失败" }, mode));
      } else {
        const view = await desktop!.saveConnectionConfig!(payload);
        setConfig(view);
        setTokenInput("");
        setMessage({ tone: "ok", text: "已保存，下次启动桌面端时生效" });
      }
    } catch (error) {
      setMessage(withLocalDashboardHint({ tone: "error", text: error instanceof Error ? error.message : String(error) }, mode));
    } finally {
      setBusy(false);
    }
  };

  const handleOpenBrowser = async () => {
    if (!desktop?.openBrowserCompanion) return;
    setOpeningBrowser(true);
    setBrowserMessage(null);
    try {
      await desktop.openBrowserCompanion();
      setBrowserMessage({ tone: "ok", text: "已在浏览器中打开社区桌面版" });
    } catch (error) {
      setBrowserMessage({
        tone: "error",
        text: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setOpeningBrowser(false);
    }
  };

  if (!supported) {
    if (browserCompanion) {
      return (
        <div>
          {showHeading && <h2 className={s.heading}>连接</h2>}
          <SettingsHero
            ok
            icon={<ImNetworkIcon size={24} />}
            eyebrow="浏览器模式"
            title="已通过社区桌面版连接"
            description="浏览器里的所有请求都经由桌面端安全转发，连接哪个 Hermes 也由桌面端决定。如需切换，请回到桌面端的“连接”页面操作。"
            badge={<span className={s.statusBadge} data-on="true">已连接</span>}
          />
        </div>
      );
    }
    return (
      <div>
        {showHeading && <h2 className={s.heading}>连接</h2>}
        <div className={s.rowSub}>连接设置只能在桌面端修改。</div>
      </div>
    );
  }

  const tokenPlaceholder = config?.remoteTokenSet
    ? `已保存（${config.remoteTokenPreview ?? "已设置"}），留空则不变`
    : "粘贴远程 Hermes 的访问令牌";
  const backendReady = runtime.isBackendReady();
  const canManageWebAccess = !externalOnly && backendReady && !browserCompanion;
  const managedTitle = backendReady ? "正在使用内置内核" : "当前配置为内置内核（未运行）";
  const connectionLoaded = Boolean(config) && !loadError;
  const connectionTitle = !connectionLoaded
    ? "正在读取连接状态…"
    : envOverride
      ? "连接方式由环境变量指定"
      : effectiveMode === "managed" ? managedTitle : `当前连接：${modeLabel(effectiveMode)}`;
  const connectionDescription = envOverride
    ? `环境变量指定了连接远程 Hermes（${config?.remoteUrl ?? "远程地址"}），要先取消这些环境变量，才能在这里修改。`
    : effectiveMode === "managed"
      ? "可以使用桌面端自带的内置内核，也可以连接本机或远程服务器上已有的 Hermes。"
      : "当前已配置外部 Hermes，点击「测试连接」可检查连通状态。";
  const connectionBadge = !connectionLoaded ? "读取中" : envOverride ? "环境变量" : modeLabel(effectiveMode);

  return (
    <div>
      {showHeading && <h2 className={s.heading}>连接</h2>}

      {!externalOnly && (
        <SettingsHero
          ok={connectionLoaded && backendReady}
          icon={effectiveMode === "remote" || envOverride ? <ImNetworkIcon size={24} /> : effectiveMode === "local" ? <ImConnectIcon size={24} /> : <ImDriveIcon size={24} />}
          eyebrow="Hermes Agent 连接"
          title={connectionTitle}
          description={connectionDescription}
          badge={<span className={s.statusBadge} data-on={connectionLoaded && backendReady}>{connectionBadge}</span>}
        />
      )}

      {loadError && <div className={s.connResult} data-tone="error">{loadError}</div>}

      {envOverride && (
        <div className={s.connEnvWarn}>
          <SysWarnIcon size={16} aria-hidden="true" />
          <div>
            <div style={{ fontWeight: 600 }}>环境变量指定了连接远程 Hermes（{config?.remoteUrl}）。</div>
            <div style={{ marginTop: 4 }}>
              取消设置 <code>HERMES_DESKTOP_REMOTE_URL</code> 和 <code>HERMES_DESKTOP_REMOTE_TOKEN</code>{" "}
              后，才能在这里修改连接。
            </div>
          </div>
        </div>
      )}

      {!externalOnly && (
        <div className={s.connModeGrid}>
          <ModeCard
            active={mode === "managed"}
            current={effectiveMode === "managed"}
            icon={ImDriveIcon}
            title="内置内核"
            description="由桌面端自动安装、启动和更新，数据与系统里的其他 Hermes 互不影响。"
            disabled={disabled}
            onSelect={() => setMode("managed")}
          />
          <ModeCard
            active={mode !== "managed"}
            current={effectiveMode !== "managed"}
            icon={ImNetworkIcon}
            title="外部 Hermes"
            description="连接本机上的另一个 Hermes，或远程服务器上的 Hermes。"
            disabled={disabled}
            onSelect={() => setMode(externalKind)}
          />
        </div>
      )}

      {mode !== "managed" && (
        <div className={s.connModeGrid} role="radiogroup" aria-label="外部 Hermes 位置" style={{ marginTop: 12 }}>
          <ModeCard
            active={mode === "local"}
            current={effectiveMode === "local"}
            icon={ImConnectIcon}
            title="本机其他 Hermes"
            description="连接本机已经在运行的 Hermes，默认地址 127.0.0.1:9119。"
            disabled={disabled}
            onSelect={() => { setExternalKind("local"); setMode("local"); }}
          />
          <ModeCard
            active={mode === "remote"}
            current={effectiveMode === "remote"}
            icon={ImNetworkIcon}
            title="远程服务器上的 Hermes"
            description="用地址加令牌或 OAuth 登录，连接另一台机器上的 Hermes。"
            disabled={disabled}
            onSelect={() => { setExternalKind("remote"); setMode("remote"); }}
          />
        </div>
      )}

      {!externalOnly && mode === "managed" && <ManagedKernelStrip />}

      {mode === "local" && (
        <div className={s.row}>
          <div className={s.rowLeft}>
            <div className={s.rowLabel}>本机连接地址</div>
            <div className={s.rowSub}>
              只能填 localhost、127.0.0.1 或 ::1。连接时会自动获取令牌，不用手动粘贴。
              如果本机已经装了 Hermes，请先运行 <code>hermes dashboard</code> 启动它，确认浏览器能打开 <code>http://127.0.0.1:9119/</code> 后再试一次。
            </div>
          </div>
          <div className={s.rowRight}>
            <Input
              mono
              style={{ minWidth: 280 }}
              value={localUrl}
              placeholder={DEFAULT_LOCAL_URL}
              disabled={disabled}
              onChange={(e) => setLocalUrl(e.target.value)}
              spellCheck={false}
            />
          </div>
        </div>
      )}

      {mode === "remote" && (
        <>
          <div className={s.row}>
            <div className={s.rowLeft}>
              <div className={s.rowLabel}>远程地址</div>
              <div className={s.rowSub}>
                远程 Hermes 的地址，可以带路径前缀，如 https://gateway.example.com/hermes。
              </div>
              {probeStatus !== "idle" && (
                <div
                  className={s.connProbe}
                  data-tone={probeStatus === "reachable" ? "ok" : probeStatus === "probing" ? undefined : "error"}
                  aria-live="polite"
                >
                  {probeStatus === "probing" && <LoadingIndicator size="xs" />}
                  {probeStatus === "reachable" && <SysSuccessIcon size={12} />}
                  {(probeStatus === "unreachable" || probeStatus === "authRequired") && <SysFailIcon size={12} />}
                  {probeStatus === "probing" && "正在检测连接方式…"}
                  {probeStatus === "reachable" && "可以连通"}
                  {probeStatus === "unreachable" && "暂时连不上，请检查地址和网络，稍后会自动重试"}
                  {probeStatus === "authRequired" && "这个 Hermes 需要登录，请先在下方登录再连接"}
                </div>
              )}
            </div>
            <div className={s.rowRight}>
              <Input
                mono
                style={{ minWidth: 280 }}
                value={remoteUrl}
                placeholder="https://gateway.example.com/hermes"
                disabled={disabled}
                onChange={(e) => setRemoteUrl(e.target.value)}
                spellCheck={false}
              />
            </div>
          </div>

          {!gated && (
            <div className={s.row}>
              <div className={s.rowLeft}>
                <div className={s.rowLabel}>访问令牌</div>
                <div className={s.rowSub}>
                  连接远程 Hermes 用的令牌，只保存在本机，留空则不变。
                </div>
              </div>
              <div className={s.rowRight}>
                <Input
                  type="password"
                  style={{ minWidth: 280 }}
                  value={tokenInput}
                  placeholder={tokenPlaceholder}
                  disabled={disabled}
                  onChange={(e) => setTokenInput(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
            </div>
          )}

          {gated && (
            <div className={s.row}>
              <div className={s.rowLeft}>
                <div className={s.rowLabel}>登录</div>
                <div className={s.rowSub}>
                  {identityLabel
                    ? `已登录：${identityLabel}`
                    : "需要先登录才能连接，请选择下面的一种方式登录。"}
                </div>
              </div>
              <div className={s.rowRight} style={{ display: "flex", flexDirection: "column", gap: 8, alignItems: "flex-end" }}>
                {identityLabel ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void handleLogout()}
                    disabled={disabled || loggingOut}
                    loading={loggingOut}
                  >
                    退出登录
                  </Button>
                ) : (
                  <>
                    {authProviders
                      .filter((p) => !p.supportsPassword)
                      .map((p) => (
                        <Button
                          key={p.name}
                          type="button"
                          variant="solid"
                          tone="accent"
                          onClick={() => void handleOauthLogin()}
                          disabled={disabled}
                          loading={loggingIn}
                        >
                          使用 {p.displayName} 登录
                        </Button>
                      ))}
                    {authProviders
                      .filter((p) => p.supportsPassword)
                      .map((p) => (
                        <div key={p.name} style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 280 }}>
                          <Input
                            style={{ minWidth: 280 }}
                            value={pwUser}
                            placeholder={`${p.displayName} 用户名`}
                            disabled={disabled || loggingIn}
                            onChange={(e) => setPwUser(e.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <Input
                            type="password"
                            style={{ minWidth: 280 }}
                            value={pwPass}
                            placeholder="密码"
                            disabled={disabled || loggingIn}
                            onChange={(e) => setPwPass(e.target.value)}
                            autoComplete="off"
                            spellCheck={false}
                          />
                          <Button
                            type="button"
                            variant="solid"
                            tone="accent"
                            onClick={() => void handlePasswordLogin(p.name)}
                            disabled={disabled || !pwUser || !pwPass}
                            loading={loggingIn}
                          >
                            登录
                          </Button>
                        </div>
                      ))}
                    {authProviders.length === 0 && (
                      <div className={s.rowSub}>这个 Hermes 没有提供任何登录方式，请检查它的配置。</div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <div className={s.connFooter}>
        {mode !== "managed" && (
          <Button
            type="button"
            className={s.connFooterSpacer}
            variant="outline"
            onClick={() => void handleTest()}
            disabled={disabled || (mode === "local" ? !trimmedLocalUrl : !trimmedRemoteUrl)}
            loading={testing}
            leadingIcon={<ImConnectIcon size={12} />}
          >
            测试连接
          </Button>
        )}
        {!externalOnly && (
          <Button
            type="button"
            className={mode === "managed" ? s.connFooterSpacer : undefined}
            variant="outline"
            onClick={() => void submit(false)}
            disabled={disabled || !canSubmit}
            aria-busy={saving}
          >
            只保存（下次启动生效）
          </Button>
        )}
        <Button
          type="button"
          variant="solid"
          tone="accent"
          onClick={() => void submit(true)}
          disabled={disabled || !canSubmit}
          loading={applying}
        >
          {externalOnly
            ? "连接并进入桌面端"
            : mode === "remote"
              ? "保存并连接远程 Hermes"
              : mode === "local"
                ? "保存并连接本机 Hermes"
                : "保存并切回内置内核"}
        </Button>
      </div>

      {message && (!message.remoteLoginUrl || (mode === "local" && message.remoteLoginUrl === trimmedLocalUrl)) && (
        <Alert className={s.connResult} tone={message.tone} size="sm">
          <div>{message.text}</div>
          {message.hint && <div className={s.connResultHint}>{message.hint}</div>}
          {message.remoteLoginUrl && (
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => {
                setRemoteUrl(trimmedLocalUrl);
                setExternalKind("remote");
                setMode("remote");
                setMessage(null);
              }}
            >
              改用远程服务器连接
            </Button>
          )}
        </Alert>
      )}

      {canManageWebAccess && runtime.platform === "tauri" && runtime.isNativeGateway() && !runtime.isGatewayWebapp() && (
        <div id="webapp-access">
          <WebappAccessSection />
        </div>
      )}

      {canManageWebAccess && desktop?.openBrowserCompanion && !runtime.isNativeGateway() && (
        <section className={ks.webAccessCard} aria-label="网页访问">
          <div className={ks.webAccessHeader}>
            <div>
              <h3>网页访问</h3>
              <p>在浏览器中安全访问当前 Hermes，无需手动粘贴令牌。</p>
            </div>
          </div>
          <div className={ks.webAccessRow}>
            <div className={ks.webAccessRowCopy}>
              <div className={ks.webAccessRowTitle}>在浏览器中使用社区桌面版</div>
              <div className={ks.webAccessRowSub}>
                由桌面端在本机安全转发请求，不需要在浏览器里手动填写令牌。
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => void handleOpenBrowser()}
              loading={openingBrowser}
              leadingIcon={<NavExternalIcon size={12} />}
            >
              在浏览器中打开社区桌面版
            </Button>
          </div>
        </section>
      )}

      {browserMessage && (
        <Alert className={s.connResult} tone={browserMessage.tone} size="sm">
          {browserMessage.text}
        </Alert>
      )}
    </div>
  );
}
