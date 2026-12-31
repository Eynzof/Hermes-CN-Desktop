import { useCallback, useEffect, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import QRCode from "qrcode";
import { CtrlChevronRightIcon, ImMobileIcon, ImNetworkIcon, SysFailIcon, SysSuccessIcon } from "@hermes/icons";
import { Alert, Button, Input, LoadingIndicator } from "@hermes/shared-ui";
import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";
import { runtime } from "@/lib/runtime";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  extractApiErrorMessage,
  fetchWebappAccessStatus,
  resetWebappAccess,
  resolveShareableWebappUrl,
  setWebappAccessPassword,
  signOutWebappAccess,
  startWebappAccess,
  stopWebappAccess,
  verifyWebappServing,
  verifyWebappStopped,
  type WebappAccessMode,
  type WebappAccessStatus,
} from "@/lib/webapp-access-api";
import s from "./settings-webapp-access.module.css";

const VERIFY_POLL_INTERVAL_MS = 400;
const VERIFY_POLL_ATTEMPTS = 25;

const LAN_HTTP_CAVEAT =
  "局域网纯 HTTP 地址下，浏览器会限制麦克风录音、剪贴板读取与系统通知权限；手机开启代理或 VPN 时也可能中断局域网连接，建议改用自定义 HTTPS 反向代理或 Tailscale 地址。";

const SIGN_OUT_HONESTY_NOTE =
  "退出登录（强制全部设备下线）会立即结束网页端及 Password 密码直连的手机 App 会话，不会清除手机本地缓存的历史标题；浏览器授权登录需在对应设备单独退出。手机端 Choose Agents 关闭档案仅本地隐藏，不等于撤权。";

function MobileAccessButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      leadingIcon={<ImMobileIcon size={16} aria-hidden="true" />}
      trailingIcon={<CtrlChevronRightIcon size={16} aria-hidden="true" />}
      onClick={onClick}
    >
      连接官方手机 App（含中文图文教程）
    </Button>
  );
}

function MobileAccessRouterButton() {
  const navigate = useNavigate();
  return <MobileAccessButton onClick={() => navigate("/mobile-access")} />;
}

function MobileAccessEntryButton() {
  if (useInRouterContext()) return <MobileAccessRouterButton />;
  return <MobileAccessButton onClick={() => { window.location.hash = "#/mobile-access"; }} />;
}

function restartConfirmSpec(activeTurns: number | null): ConfirmDialogSpec {
  const body = activeTurns === null
    ? "无法确认是否有进行中的桌面、浏览器或消息平台对话，应用远程网页访问设置需要重启网关并可能中断当前回复。是否继续？"
    : `当前有 ${activeTurns} 个进行中的对话或消息平台任务，应用远程网页访问设置需要重启网关并会中断当前回复。是否继续？`;
  return { title: "确认重启网关", body, confirmLabel: "继续并重启", cancelLabel: "取消", danger: true };
}

interface Notice {
  id: number;
  tone: "info" | "success" | "warning" | "error";
  text: string;
  scope?: "top" | "form";
}

async function waitForStatus(
  predicate: (status: WebappAccessStatus) => boolean,
  pollDelayMs = VERIFY_POLL_INTERVAL_MS,
): Promise<WebappAccessStatus | null> {
  let latest: WebappAccessStatus | null = null;
  for (let i = 0; i < VERIFY_POLL_ATTEMPTS; i += 1) {
    try {
      latest = await fetchWebappAccessStatus();
      if (predicate(latest)) return latest;
      if (latest.gateway.state === "unavailable") return latest;
    } catch {
      // Managed gateway is restarting; keep polling within budget.
    }
    await new Promise((resolve) => setTimeout(resolve, pollDelayMs));
  }
  return latest;
}

export interface WebappAccessSectionProps {
  /** Test hook to shorten polling delay in unit tests. */
  pollDelayMs?: number;
}

export function WebappAccessSection({ pollDelayMs = VERIFY_POLL_INTERVAL_MS }: WebappAccessSectionProps) {
  const isBrowserSurface =
    runtime.isGatewayWebapp() || Boolean(window.__HERMES_RUNTIME__?.browserCompanion);
  const canManage = !isBrowserSurface && runtime.isManaged() && runtime.isNativeGateway();

  const confirmApi = useOptionalConfirm();
  const [status, setStatus] = useState<WebappAccessStatus | null>(null);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [loading, setLoading] = useState(canManage);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeSeqRef = useRef(0);
  const noticeRef = useRef<HTMLDivElement | null>(null);

  const showNotice = useCallback(
    (tone: Notice["tone"], text: string, scope: "top" | "form" = "top") => {
      noticeSeqRef.current += 1;
      setNotice({ id: noticeSeqRef.current, tone, text, scope });
    },
    [],
  );

  useEffect(() => {
    if (!notice) return;
    noticeRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [notice]);

  const askConfirm = useCallback(
    async (spec: ConfirmDialogSpec): Promise<boolean> => {
      if (confirmApi) return confirmApi.confirm(spec);
      const fallbackText = typeof spec.body === "string" ? spec.body : spec.title;
      return typeof window.confirm === "function" ? window.confirm(fallbackText) : true;
    },
    [confirmApi],
  );

  const [mode, setMode] = useState<WebappAccessMode>("lan");
  const [publicUrl, setPublicUrl] = useState("");
  const [portInput, setPortInput] = useState("");
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);

  const applyStatus = useCallback((next: WebappAccessStatus) => {
    setFetchFailed(false);
    setStatus(next);
    if (next.mode === "public") setMode("public");
    else if (next.mode === "lan") setMode("lan");
    if (next.public_url) setPublicUrl(next.public_url);
    if (next.port && next.port !== 9120) {
      setPortInput(String(next.port));
    }
    if (next.basic_auth_username) {
      setUsername(next.basic_auth_username);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!canManage) return;
    setLoading(true);
    try {
      const next = await fetchWebappAccessStatus();
      applyStatus(next);
    } catch (error) {
      // Clear any previously cached live URL/QR and enter fail-closed
      // unverified recovery mode so stale endpoints are never displayed (#12).
      setStatus(null);
      setFetchFailed(true);
      showNotice("error", extractApiErrorMessage(error, "无法读取远程网页访问状态"));
    } finally {
      setLoading(false);
    }
  }, [applyStatus, canManage, showNotice]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const shareableAddress = resolveShareableWebappUrl(status, {
    fetchError: fetchFailed ? "fetch_failed" : null,
    expectedProvider: "basic",
  });
  const liveUrl = shareableAddress.url;

  useEffect(() => {
    let active = true;
    if (!liveUrl) {
      setQrDataUrl(null);
      return;
    }
    void QRCode.toDataURL(liveUrl, { width: 160, margin: 4 })
      .then((dataUrl) => {
        if (active) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });
    return () => {
      active = false;
    };
  }, [liveUrl]);

  const confirmActiveTurnsBeforeRestart = async (): Promise<boolean> => {
    if (typeof window.hermesDesktop?.backgroundStatus !== "function") {
      return true;
    }
    let activeTurns: number | null = null;
    try {
      const bg = await window.hermesDesktop.backgroundStatus();
      activeTurns =
        bg?.activeTurnsUnknown === true || typeof bg?.activeTurns !== "number"
          ? null
          : bg.activeTurns;
    } catch {
      activeTurns = null;
    }
    if (activeTurns === null || activeTurns > 0) {
      return askConfirm(restartConfirmSpec(activeTurns));
    }
    return true;
  };

  const restartManagedGateway = async (): Promise<void> => {
    const res = await window.hermesDesktop?.restartManagedRuntime?.();
    if (res && !res.ok) {
      throw new Error(res.error || "重启网关失败");
    }
  };

  const validatePort = (): number | undefined => {
    const trimmed = portInput.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      throw new Error("端口必须为 1–65535 之间的整数");
    }
    return parsed;
  };

  const validatePasswordFields = (requireNonEmpty: boolean): { user: string; pass?: string } => {
    const trimmedUser = username.trim() || "admin";
    if (/\s/.test(trimmedUser)) {
      throw new Error("用户名不能包含空格");
    }
    if (!password && !confirmPassword) {
      if (requireNonEmpty) {
        throw new Error("启用局域网或远程访问前必须先设置登录密码");
      }
      return { user: trimmedUser };
    }
    if (!password) {
      throw new Error("请输入登录密码");
    }
    if (password !== confirmPassword) {
      throw new Error("两次输入的密码不一致");
    }
    return { user: trimmedUser, pass: password };
  };

  const handleSavePasswordOnly = async () => {
    setNotice(null);
    let creds: { user: string; pass?: string };
    try {
      creds = validatePasswordFields(true);
    } catch (error) {
      showNotice("error", (error as Error).message, "form");
      return;
    }
    setBusyAction("password");
    try {
      const updated = await setWebappAccessPassword({
        username: creds.user,
        password: creds.pass!,
        rotateSessions: true,
      });
      setPassword("");
      setConfirmPassword("");
      applyStatus(updated);
      if (updated.enabled && updated.restart_required) {
        if (!(await confirmActiveTurnsBeforeRestart())) {
          showNotice(
            "warning",
            `已保存用户名 ${creds.user} 的新密码，但你取消了重启；当前仍按旧密码验证，请手动重启网关后生效。`,
            "form",
          );
          return;
        }
        await restartManagedGateway();
        const verified = await waitForStatus(
          (st) => verifyWebappServing(st, "basic"),
          pollDelayMs,
        );
        if (verified) applyStatus(verified);
        if (!verifyWebappServing(verified, "basic")) {
          showNotice(
            "warning",
            `已保存用户名 ${creds.user} 的新密码，但重启后尚未确认监听生效，请稍后重试重启或检查网关状态。`,
            "form",
          );
          return;
        }
      }
      showNotice("success", `已保存用户名 ${creds.user} 的访问密码，旧浏览器会话已吊销。`, "form");
    } catch (error) {
      showNotice("error", extractApiErrorMessage(error, "保存访问密码失败"), "form");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStart = async () => {
    setNotice(null);
    const needNewPassword = !status?.basic_auth_configured;
    let port: number | undefined;
    let creds: { user: string; pass?: string };
    try {
      port = validatePort();
      creds = validatePasswordFields(needNewPassword);
      if (mode === "public" && !publicUrl.trim().startsWith("https://")) {
        throw new Error("自定义公网/内网地址必须以 https:// 开头");
      }
    } catch (error) {
      showNotice("error", (error as Error).message, "form");
      return;
    }

    if (!(await confirmActiveTurnsBeforeRestart())) return;

    setBusyAction("start");
    try {
      const started = await startWebappAccess({
        mode,
        authMode: "basic",
        publicUrl: mode === "public" ? publicUrl.trim() : undefined,
        port,
        username: creds.pass ? creds.user : undefined,
        password: creds.pass,
        skipRestart: true,
      });
      setPassword("");
      setConfirmPassword("");
      applyStatus(started);

      if (started.restart_required !== false) {
        await restartManagedGateway();
      }
      const verified = await waitForStatus(
        (st) => verifyWebappServing(st, "basic"),
        pollDelayMs,
      );
      if (verified) applyStatus(verified);

      if (verifyWebappServing(verified, "basic")) {
        showNotice("success", "远程网页访问已启动，且已核验密码鉴权与监听地址生效。", "top");
      } else {
        const reason = verified?.gateway.reason || "网关未能在预期端口启用密码访问";
        showNotice("error", `启用后核验未通过：${reason}`, "form");
      }
    } catch (error) {
      showNotice("error", extractApiErrorMessage(error, "启用远程网页访问失败"), "form");
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    setNotice(null);
    if (!(await confirmActiveTurnsBeforeRestart())) return;
    setBusyAction("stop");
    try {
      const stopped = await stopWebappAccess({ skipRestart: true, revokeSessions: true });
      applyStatus(stopped);
      if (stopped.restart_required !== false) {
        await restartManagedGateway();
      }
      const verified = await waitForStatus((st) => verifyWebappStopped(st), pollDelayMs);
      if (verified) applyStatus(verified);
      if (verifyWebappStopped(verified)) {
        showNotice("success", "远程网页访问已停用，所有浏览器会话已吊销。");
      } else {
        showNotice("warning", "已写入停用配置，但网关监听状态尚未确认关闭，请刷新确认。");
      }
    } catch (error) {
      showNotice("error", extractApiErrorMessage(error, "停用远程网页访问失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSignOutAll = async () => {
    setNotice(null);
    setBusyAction("sign-out");
    try {
      const res = await signOutWebappAccess();
      applyStatus(res);
      const closed = res.revoked?.connections_closed ?? 0;
      showNotice(
        "success",
        `已结束网页端及密码直连手机会话并断开 ${closed} 条活动连接；不清除手机本地缓存标题，浏览器授权登录需在对应设备单独退出。`,
      );
    } catch (error) {
      showNotice("error", extractApiErrorMessage(error, "强制下线失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleReset = async () => {
    setNotice(null);
    const confirmedReset = await askConfirm({
      title: "重置密码并停用远程访问",
      body: "将停用远程网页访问、清除已保存密码并立即吊销所有浏览器登录态，是否继续？",
      confirmLabel: "确认重置",
      cancelLabel: "取消",
      danger: true,
    });
    if (!confirmedReset) {
      return;
    }
    if (!(await confirmActiveTurnsBeforeRestart())) return;
    setBusyAction("reset");
    try {
      const res = await resetWebappAccess({ skipRestart: true });
      setPassword("");
      setConfirmPassword("");
      applyStatus(res);
      if (res.restart_required !== false) {
        await restartManagedGateway();
      }
      const verified = await waitForStatus((st) => verifyWebappStopped(st), pollDelayMs);
      if (verified) applyStatus(verified);
      if (verifyWebappStopped(verified)) {
        showNotice("success", "已重置远程网页访问密码、停用监听并吊销所有浏览器会话。");
      } else {
        showNotice(
          "warning",
          "已写入重置配置并请求吊销，但网关监听状态尚未确认关闭，请刷新确认或重试。",
        );
      }
    } catch (error) {
      showNotice("error", extractApiErrorMessage(error, "重置远程网页访问失败"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyUrl = async () => {
    if (!liveUrl) return;
    try {
      await navigator.clipboard.writeText(liveUrl);
      showNotice("info", "访问地址已复制到剪贴板。");
    } catch {
      showNotice("warning", "当前环境无法自动复制，请手动选中地址复制。");
    }
  };

  if (isBrowserSurface) {
    return (
      <div className={s.stack}>
        <Alert tone="info" size="sm">
          远程网页访问配置涉及本机网络暴露与密码吊销，仅允许在本机原生桌面端中修改。
        </Alert>
      </div>
    );
  }

  if (!canManage) {
    return (
      <div className={s.stack}>
        <Alert tone="warning" size="sm">
          当前未运行内置内核，无法在此管理本机远程网页访问。请先在「连接」中切换到内置内核。
        </Alert>
      </div>
    );
  }

  if (loading && !status) {
    return (
      <div className={s.stack}>
        <div className={s.actions}>
          <LoadingIndicator size="sm" />
          <span className={s.hint}>正在读取远程网页访问状态...</span>
        </div>
      </div>
    );
  }

  const isLive = verifyWebappServing(status, "basic");
  const hasUnverifiedOrActiveListener =
    !isLive &&
    (fetchFailed ||
      Boolean(
        status &&
          (status.enabled ||
            (status.gateway.state !== "off" && status.gateway.state !== "stopped")),
      ));

  return (
    <div className={s.stack}>
      {notice && notice.scope !== "form" && (
        <div ref={noticeRef}>
          <Alert tone={notice.tone} size="sm">
            {notice.text}
          </Alert>
        </div>
      )}

      <section className={s.card}>
        <div className={s.cardHeader}>
          <div>
            <h3 className={s.cardTitle}>服务状态</h3>
            <p className={s.cardSub}>
              开启后，局域网或自定义 HTTPS 地址中的手机与电脑浏览器可通过用户名和密码访问当前内置内核。
            </p>
          </div>
          <span className={`${s.statusBadge} ${isLive ? s.statusOn : s.statusOff}`}>
            {isLive ? <SysSuccessIcon size={16} aria-hidden="true" /> : <SysFailIcon size={16} aria-hidden="true" />}
            {isLive
              ? "已启用 · 密码鉴权运行中"
              : hasUnverifiedOrActiveListener
                ? "状态未核验"
                : "未启用"}
          </span>
        </div>

        {hasUnverifiedOrActiveListener && (
          <div className={s.liveRow} data-testid="webapp-access-recovery-actions">
            <div className={s.liveInfo}>
              <div className={s.hint}>
                {fetchFailed
                  ? "当前无法核验远程网页访问运行状态，已隐藏访问地址与二维码；你仍可强制下线、停用或重置密码，或点击下方「刷新状态」重试。"
                  : `当前监听或鉴权状态尚未通过运行态核验（状态：${status?.gateway.state ?? "unknown"}），已隐藏访问地址与二维码；你仍可强制下线、停用或重置密码。`}
              </div>
              <div className={s.actions}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleSignOutAll()}
                >
                  强制全部设备下线
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleStop()}
                >
                  停用远程访问
                </Button>
                <Button
                  variant="outline"
                  tone="danger"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleReset()}
                >
                  重置密码并停用
                </Button>
              </div>
              <div className={s.hint} data-testid="webapp-access-signout-honesty">
                {SIGN_OUT_HONESTY_NOTE}
              </div>
            </div>
          </div>
        )}

        {isLive && (
          <div className={s.liveRow} data-testid="webapp-access-live-panel">
            <div className={s.liveInfo}>
              {liveUrl ? (
                <div className={s.urlBox} data-testid="webapp-access-live-url">
                  {liveUrl}
                </div>
              ) : (
                <Alert tone="warning" size="sm" data-testid="webapp-access-unshareable-hint">
                  {shareableAddress.issue === "public-non-https"
                    ? "当前自定义远程地址不是有效的非回环 https:// 地址，已隐藏复制地址与手机扫码二维码。请更正为受信任的 https:// 地址并保存生效。"
                    : "当前已启用局域网监听，但未检测到可用的局域网 IP 地址（本机回环地址 127.0.0.1 无法被其他手机访问），已隐藏复制地址与手机扫码二维码。请检查电脑网络后点击「刷新状态」，或切换为自定义 HTTPS 地址。"}
                </Alert>
              )}
              <div className={s.hint}>
                登录账号：{status?.basic_auth_username || username} · 监听端口：{status?.port}
              </div>
              <div className={s.actions}>
                {liveUrl && (
                  <Button variant="solid" tone="accent" size="sm" onClick={() => void handleCopyUrl()}>
                    复制地址
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleSignOutAll()}
                >
                  强制全部设备下线
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleStop()}
                >
                  停用远程访问
                </Button>
                <Button
                  variant="outline"
                  tone="danger"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleReset()}
                >
                  重置密码并停用
                </Button>
              </div>
              <div className={s.hint} data-testid="webapp-access-signout-honesty">
                {SIGN_OUT_HONESTY_NOTE}
              </div>
            </div>
            {liveUrl && qrDataUrl && (
              <div className={s.qrBox}>
                <img
                  className={s.qrImage}
                  src={qrDataUrl}
                  alt="远程网页访问二维码"
                  data-testid="webapp-access-qr"
                />
                <span className={s.qrCaption}>仅用于手机浏览器打开中文网页版（非 App 自动配对码）</span>
              </div>
            )}
          </div>
        )}
      </section>

      <section className={s.mobileGuideBanner} data-testid="webapp-access-mobile-entry">
        <div className={s.mobileGuideCopy}>
          <h3 className={s.cardTitle}>官方手机 App 接入与诊断</h3>
          <p className={s.cardSub}>
            复用此处已启用的地址与账号密码直连官方 Hermes Agent App，含实时环境诊断、代理 / VPN 排障与 4 步中文图文教程。
          </p>
        </div>
        <MobileAccessEntryButton />
      </section>

      <section className={s.card}>
        <div className={s.cardHeader}>
          <div>
            <h3 className={s.cardTitle}>访问方式与密码</h3>
            <p className={s.cardSub}>
              使用本地用户名和密码登录，不依赖外部账号。必须先设置密码才能启用网络访问。
            </p>
          </div>
        </div>

        <div className={s.modeGrid} role="radiogroup" aria-label="访问模式">
          <button
            type="button"
            className={s.modeOption}
            data-active={mode === "lan" ? "true" : undefined}
            role="radio"
            aria-checked={mode === "lan"}
            onClick={() => setMode("lan")}
          >
            <span className={s.modeOptionTitle}>
              <ImNetworkIcon size={16} aria-hidden="true" />
              局域网访问（HTTP + 密码）
            </span>
            <span className={s.modeOptionDesc}>
              同 Wi-Fi / 局域网内直接访问，无需配置 HTTPS 证书（本机地址：
              {status?.lan_address ?? "自动探测"}）。
            </span>
          </button>

          <button
            type="button"
            className={s.modeOption}
            data-active={mode === "public" ? "true" : undefined}
            role="radio"
            aria-checked={mode === "public"}
            onClick={() => setMode("public")}
          >
            <span className={s.modeOptionTitle}>
              <ImNetworkIcon size={16} aria-hidden="true" />
              自定义 HTTPS 地址
            </span>
            <span className={s.modeOptionDesc}>
              通过自有反向代理或 Tailscale HTTPS 转发至本机回环端口，保留完整浏览器安全上下文能力。
            </span>
          </button>
        </div>

        {mode === "lan" && (
          <Alert tone="info" size="sm" data-testid="webapp-lan-http-caveat">
            {LAN_HTTP_CAVEAT}
          </Alert>
        )}

        <div className={s.formGrid}>
          {mode === "public" && (
            <label className={s.field}>
              <span className={s.label}>HTTPS 访问地址</span>
              <Input
                value={publicUrl}
                onChange={(e) => setPublicUrl(e.target.value)}
                placeholder="https://hermes.example.com"
                disabled={busyAction !== null}
              />
            </label>
          )}
          <label className={s.field}>
            <span className={s.label}>监听端口（留空自动分配非 9120 空闲端口）</span>
            <Input
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              placeholder="例如 9121（留空自动探测）"
              disabled={busyAction !== null}
            />
          </label>
        </div>

        <div className={s.formGrid}>
          <label className={s.field}>
            <span className={s.label}>登录用户名</span>
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              disabled={busyAction !== null}
            />
          </label>
          <label className={s.field}>
            <span className={s.label}>
              {status?.basic_auth_configured ? "新密码（留空保持当前密码）" : "登录密码（必填）"}
            </span>
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={status?.basic_auth_configured ? "输入新密码以更新" : "设置访问密码"}
              disabled={busyAction !== null}
            />
          </label>
          <label className={s.field}>
            <span className={s.label}>确认密码</span>
            <Input
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="再次输入密码"
              disabled={busyAction !== null}
            />
          </label>
        </div>

        {notice && notice.scope === "form" && (
          <div ref={noticeRef}>
            <Alert tone={notice.tone} size="sm">
              {notice.text}
            </Alert>
          </div>
        )}

        <div className={s.actions}>
          <Button
            variant="solid"
            tone="accent"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => void handleStart()}
          >
            {busyAction === "start" ? "正在启动并核验..." : isLive ? "保存并重启生效" : "启用远程网页访问"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busyAction !== null || !password}
            onClick={() => void handleSavePasswordOnly()}
          >
            {busyAction === "password" ? "正在保存密码..." : "仅更新密码"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => void refresh()}
          >
            刷新状态
          </Button>
        </div>
      </section>
    </div>
  );
}
