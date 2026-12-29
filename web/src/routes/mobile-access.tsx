import { useCallback, useEffect, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import QRCode from "qrcode";
import {
  ChatCopyIcon,
  ImMobileIcon,
  ImNetworkIcon,
  ImQrScanIcon,
  ImRefreshIcon,
  NavExternalIcon,
  SysFailIcon,
  SysInfoIcon,
  SysLockIcon,
  SysShieldOkIcon,
  SysSuccessIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Alert, Badge, Button, CopyButton, LoadingIndicator } from "@hermes/shared-ui";
import { EngineTabs } from "@/components/app-shell/advanced-hub-tabs";
import { openExternalUrl } from "@/lib/external-links";
import { runtime } from "@/lib/runtime";
import { SectionShell } from "./section-shell";
import {
  fetchMobileAccessDiagnostics,
  type DiagnosticLevel,
  type MobileAccessDiagnosticsReport,
} from "@/components/mobile-access/mobile-access-diagnostics";
import { MobileGuideViewer } from "@/components/mobile-access/mobile-guide-viewer";
import s from "@/components/mobile-access/mobile-access.module.css";

function badgeToneFor(level: DiagnosticLevel): "success" | "warning" | "danger" | "info" {
  if (level === "pass") return "success";
  if (level === "warn") return "warning";
  if (level === "fail") return "danger";
  return "info";
}

function DiagnosticStatusIcon({ level }: { level: DiagnosticLevel }) {
  if (level === "pass") return <SysSuccessIcon size={16} aria-hidden="true" />;
  if (level === "warn") return <SysWarnIcon size={16} aria-hidden="true" />;
  if (level === "fail") return <SysFailIcon size={16} aria-hidden="true" />;
  return <SysInfoIcon size={16} aria-hidden="true" />;
}

function RouterNavigateButton({
  to,
  label,
  variant = "outline",
  tone = "neutral",
}: {
  to: string;
  label: string;
  variant?: "solid" | "outline" | "plain";
  tone?: "accent" | "neutral";
}) {
  const navigate = useNavigate();
  return (
    <Button variant={variant} tone={tone} size="sm" onClick={() => navigate(to)}>
      {label}
    </Button>
  );
}

function SafeNavigateButton(props: {
  to: string;
  label: string;
  variant?: "solid" | "outline" | "plain";
  tone?: "accent" | "neutral";
}) {
  const inRouter = useInRouterContext();
  if (inRouter) return <RouterNavigateButton {...props} />;
  return (
    <Button
      variant={props.variant ?? "outline"}
      tone={props.tone ?? "neutral"}
      size="sm"
      onClick={() => {
        window.location.hash = `#${props.to}`;
      }}
    >
      {props.label}
    </Button>
  );
}

export function MobileAccessRoute() {
  const inRouter = useInRouterContext();
  const isBrowserSurface =
    runtime.isGatewayWebapp() || Boolean(window.__HERMES_RUNTIME__?.browserCompanion);
  const canQueryWebappAccess =
    !isBrowserSurface && runtime.isManaged() && runtime.isNativeGateway();

  const [report, setReport] = useState<MobileAccessDiagnosticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showBrowserQr, setShowBrowserQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: "info" | "warning"; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const webappFallbackRef = useRef<HTMLDivElement | null>(null);

  const runDiagnostics = useCallback(
    async (isManual = false) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      if (isManual) setRefreshing(true);
      else setLoading(true);
      try {
        const next = await fetchMobileAccessDiagnostics({
          signal: controller.signal,
          canFetchWebappAccess: canQueryWebappAccess,
        });
        if (!controller.signal.aborted) {
          setReport(next);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [canQueryWebappAccess],
  );

  useEffect(() => {
    void runDiagnostics(false);
    return () => {
      abortRef.current?.abort();
    };
  }, [runDiagnostics]);

  const liveUrl = report?.liveUrl ?? null;

  useEffect(() => {
    let active = true;
    if (!showBrowserQr || !liveUrl) {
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
  }, [liveUrl, showBrowserQr]);

  const handleOpenWebappFallback = () => {
    if (!liveUrl) {
      setFeedback({
        tone: "info",
        text: "请先在「远程网页访问」启用访问地址与密码，完成后即可在手机浏览器打开中文网页版。",
      });
      webappFallbackRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
      return;
    }
    setShowBrowserQr(true);
    webappFallbackRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  const handleOpenExternalWebapp = () => {
    if (!liveUrl) return;
    void openExternalUrl(liveUrl);
  };

  return (
    <SectionShell
      title="手机 App 与移动访问"
      sub="复用本机「远程网页访问」配置连接官方 Hermes Agent 手机 App，或直接在手机浏览器使用中文网页版。"
      tabs={inRouter ? <EngineTabs active="connection" /> : undefined}
    >
      <div className={s.stack} data-testid="mobile-access-page">
        {feedback ? (
          <Alert tone={feedback.tone} size="sm">
            {feedback.text}
          </Alert>
        ) : null}

        <section className={s.card} aria-labelledby="mobile-connection-heading">
          <div className={s.cardHeader}>
            <div className={s.cardTitleGroup}>
              <h2 id="mobile-connection-heading" className={s.cardTitle}>
                <ImNetworkIcon size={16} aria-hidden="true" />
                连接状态与地址
              </h2>
              <p className={s.cardSub}>
                本页只读复用现有远程网页访问状态，不会自动开放公网端口，也不会修改消息 Relay 配置或展示可复用认证票据。
              </p>
            </div>
            <div className={s.actions}>
              <Button
                variant="outline"
                size="sm"
                leadingIcon={<ImRefreshIcon size={16} aria-hidden="true" />}
                disabled={loading || refreshing}
                onClick={() => void runDiagnostics(true)}
              >
                {refreshing ? "正在检测..." : "重新检测"}
              </Button>
              <SafeNavigateButton to="/webapp-access" label="前往远程网页访问设置" />
            </div>
          </div>

          {loading && !report ? (
            <div className={s.actions} data-testid="mobile-diagnostics-loading">
              <LoadingIndicator size="sm" />
              <span className={s.metaText}>正在检查内核版本、密码鉴权、地址与插件状态...</span>
            </div>
          ) : (
            <div className={s.heroGrid}>
              <div className={s.heroPanel} data-testid="mobile-address-panel">
                <div className={s.heroLabelRow}>
                  <span className={s.heroLabel}>
                    {report?.isHttpsUrl
                      ? "推荐的 HTTPS 地址"
                      : report?.isLanHttpUrl
                        ? "当前局域网地址（纯 HTTP）"
                        : "连接地址"}
                  </span>
                  <Badge
                    tone={
                      report?.isHttpsUrl
                        ? "success"
                        : report?.isLanHttpUrl
                          ? "warning"
                          : "neutral"
                    }
                    size="sm"
                  >
                    {report?.isHttpsUrl
                      ? "HTTPS 已核验（电脑端）"
                      : report?.isLanHttpUrl
                        ? "局域网 HTTP"
                        : "未配置或未核验"}
                  </Badge>
                </div>

                {liveUrl ? (
                  <>
                    <div className={s.urlBox} data-testid="mobile-access-live-url">
                      {liveUrl}
                    </div>
                    <p className={s.subtleText}>
                      登录用户名：{report?.username || "以远程网页访问配置为准"} · 仅确认电脑端监听已核验，请在手机实测收发消息。
                    </p>
                    <div className={s.actions}>
                      <CopyButton
                        text={liveUrl}
                        variant="solid"
                        tone="accent"
                        size="sm"
                        statusIconSize={12}
                        leadingIcon={<ChatCopyIcon size={16} aria-hidden="true" />}
                        copiedLabel="已复制地址"
                      >
                        复制地址
                      </CopyButton>
                      <SafeNavigateButton to="/webapp-access" label="修改地址或密码" />
                    </div>
                  </>
                ) : (
                  <>
                    <p className={s.metaText}>
                      尚未检测到已核验的远程访问地址。请先前往「远程网页访问」设置用户名、密码与地址（优先推荐 Tailscale Serve 或受信任的 HTTPS 反向代理）。
                    </p>
                    <div className={s.actions}>
                      <SafeNavigateButton
                        to="/webapp-access"
                        label="配置远程网页访问"
                        variant="solid"
                        tone="accent"
                      />
                    </div>
                  </>
                )}
              </div>

              <div
                className={s.heroPanel}
                ref={webappFallbackRef}
                data-testid="mobile-webapp-fallback-panel"
              >
                <div className={s.heroLabelRow}>
                  <span className={s.heroLabel}>中国大陆推荐 · 零商店门槛</span>
                  <Badge tone="info" size="sm">
                    全中文界面
                  </Badge>
                </div>
                <p className={s.metaText}>
                  如果没有美区 App Store 或 Google Play 账号，或更习惯中文界面，可直接在手机浏览器打开同一地址使用中文网页版。
                </p>
                <div className={s.actions}>
                  {liveUrl ? (
                    <>
                      <Button
                        variant="solid"
                        tone="accent"
                        size="sm"
                        leadingIcon={<ImQrScanIcon size={16} aria-hidden="true" />}
                        onClick={() => setShowBrowserQr((prev) => !prev)}
                      >
                        {showBrowserQr ? "收起中文网页版二维码" : "在手机浏览器打开中文网页版"}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        leadingIcon={<NavExternalIcon size={16} aria-hidden="true" />}
                        onClick={handleOpenExternalWebapp}
                      >
                        本机浏览器打开
                      </Button>
                    </>
                  ) : (
                    <SafeNavigateButton
                      to="/webapp-access"
                      label="在手机浏览器打开中文网页版（先启用访问）"
                      variant="outline"
                    />
                  )}
                </div>

                {showBrowserQr && liveUrl ? (
                  <div className={s.qrPopoverBox} data-testid="mobile-webapp-browser-qr">
                    {qrDataUrl ? (
                      <div className={s.qrFrame}>
                        <img
                          className={s.qrImage}
                          src={qrDataUrl}
                          alt="手机浏览器打开中文网页版二维码"
                        />
                      </div>
                    ) : null}
                    <div className={s.qrNote}>
                      <span className={s.heroLabel}>仅用于手机浏览器打开中文网页版</span>
                      <p className={s.subtleText}>
                        此二维码只包含网页访问地址，不是官方手机 App 的自动配对码。扫码后在手机浏览器输入远程访问用户名和密码即可使用。
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </section>

        <section className={s.card} aria-labelledby="mobile-diagnostics-heading">
          <div className={s.cardHeader}>
            <div className={s.cardTitleGroup}>
              <h3 id="mobile-diagnostics-heading" className={s.cardTitle}>
                <SysShieldOkIcon size={16} aria-hidden="true" />
                实时只读诊断清单
              </h3>
              <p className={s.cardSub}>
                以下检测读取本机 Core 实时接口，用于确认电脑侧前提是否就绪；通过本机检测不等于手机网络一定可达。
              </p>
            </div>
          </div>

          {report ? (
            <div className={s.diagnosticList} data-testid="mobile-diagnostics-list">
              {report.items.map((item) => (
                <div
                  key={item.id}
                  className={s.diagnosticRow}
                  data-testid={`mobile-diagnostic-${item.id}`}
                >
                  <div className={s.diagnosticMain}>
                    <span className={s.diagnosticIcon} data-level={item.level}>
                      <DiagnosticStatusIcon level={item.level} />
                    </span>
                    <div className={s.diagnosticCopy}>
                      <div className={s.diagnosticTitleRow}>
                        <span className={s.diagnosticTitle}>{item.title}</span>
                        <Badge tone={badgeToneFor(item.level)} size="sm">
                          {item.badge}
                        </Badge>
                      </div>
                      <p className={s.diagnosticSummary}>{item.summary}</p>
                      <p className={s.diagnosticDetail}>{item.detail}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <MobileGuideViewer
          liveUrl={liveUrl}
          onOpenWebappFallback={handleOpenWebappFallback}
        />

        <section
          className={s.card}
          aria-labelledby="mobile-security-heading"
          data-testid="mobile-security-notes"
        >
          <div className={s.cardHeader}>
            <div className={s.cardTitleGroup}>
              <h3 id="mobile-security-heading" className={s.cardTitle}>
                <SysLockIcon size={16} aria-hidden="true" />
                退出登录与安全边界说明
              </h3>
              <p className={s.cardSub}>
                以下边界均经真机实测确认，避免误把界面开关当成权限撤销或远程擦除。
              </p>
            </div>
          </div>

          <div className={s.boundaryGrid}>
            <div className={s.boundaryCard}>
              <h4 className={s.boundaryTitle}>
                <SysLockIcon size={16} aria-hidden="true" />
                退出登录的实际作用范围
              </h4>
              <p className={s.metaText}>
                在「远程网页访问」点击退出登录 / 强制全部设备下线，会立即结束网页浏览器会话以及使用 Password 直连的官方手机 App 会话；但不会清除手机本地已缓存的历史标题。若设备曾通过原生浏览器 PKCE 方式登录，其令牌与网页退出相互独立，仍可能继续有效。
              </p>
            </div>

            <div className={s.boundaryCard}>
              <h4 className={s.boundaryTitle}>
                <ImMobileIcon size={16} aria-hidden="true" />
                关闭档案不等于撤权
              </h4>
              <p className={s.metaText}>
                在手机端 Choose Agents 关闭某个档案，只会让这台手机停止显示对应对话、通知与快捷方式，不会撤销账号访问权限，也不会删除服务器上的档案数据。
              </p>
            </div>

            <div className={s.boundaryCard}>
              <h4 className={s.boundaryTitle}>
                <SysInfoIcon size={16} aria-hidden="true" />
                推送、代理与二维码说明
              </h4>
              <p className={s.metaText}>
                网页访问二维码仅用于手机浏览器打开中文网页版，不是 App 自动配对码；手机开启代理或 VPN（tun0）时可能阻断局域网 HTTP，优先使用 Tailscale Serve 或受信任的 HTTPS 反向代理。
              </p>
            </div>
          </div>
        </section>
      </div>
    </SectionShell>
  );
}
