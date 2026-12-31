import { canGiveFeedback } from "@/lib/feedback";
import { formatOperationError } from "@/lib/error-normalizer";
import { openFeedback } from "@/stores/feedback";
import { useState } from "react";
import { DebugRoute } from "./debug";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import {
  ImDriveIcon,
  ImMobileIcon,
  ImNetworkIcon,
  NavExternalIcon,
  NavGuideIcon,
  SysDebugIcon,
  SysOfflineIcon,
  UiPaletteIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import { openExternalUrl } from "@/lib/external-links";
import { enterDemoMode } from "@/demo/flag";
import { trackDemoModeEntryClick } from "@/lib/telemetry-hooks";
import { ThemeSection } from "./settings";
import { ConnectionSection } from "./settings-connection-section";
import { ManagedRuntimePanel } from "./managed-runtime-panel";
import { MobileAccessRoute } from "./mobile-access";
import s from "./offline-shell.module.css";
import { UpdatesRoute } from "./updates";
import { SoftwareUpdateStatus } from "@/components/app-shell/software-update-status";

function OfflinePage({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <main className={s.page}>
      <header data-window-drag onMouseDown={onWindowDragMouseDown}>
        <p>Hermes 桌面端 · PE 模式（内核未运行）</p>
        <h1>{title}</h1>
        <span>{sub}</span>
      </header>
      <div className={s.body}>{children}</div>
    </main>
  );
}

function DemoEntryAction({ label = "先进入演示模式体验" }: { label?: string }) {
  return (
    <Button
      variant="outline"
      data-testid="offline-enter-demo-btn"
      onClick={() => {
        trackDemoModeEntryClick();
        void enterDemoMode({
          returnPath: "/",
          enteredFromGuide: false,
          hadConfiguredModel: false,
        });
      }}
    >
      {label}
    </Button>
  );
}

function ManagedStartupRecovery() {
  const [restarting, setRestarting] = useState(false);
  const [error, setError] = useState("");
  const recoveryDetail = window.__HERMES_RUNTIME__?.backendRecoveryDetail;
  async function restart() {
    setRestarting(true);
    setError("");
    try {
      const result = await window.hermesDesktop!.startManagedRuntime!();
      if (!result.ok || !result.backendReady) setError(result.error || "内置内核还没准备好");
    } catch (cause) {
      setError(formatOperationError(cause, "启动内置内核", "connection"));
    } finally {
      setRestarting(false);
    }
  }
  return (
    <OfflinePage
      title="无法连接内置内核"
      sub={recoveryDetail || "可以重新启动内核，或查看诊断日志找找原因。"}
    >
      <div className={s.empty}>
        <ImDriveIcon size={32} />
        <div>
          <Button variant="solid" tone="accent" disabled={restarting} onClick={() => void restart()}>
            {restarting ? "正在启动内核…" : "重新启动内核"}
          </Button>
          {canGiveFeedback() && (
            <Button onClick={() => openFeedback({ category: "startup_failure", description: "应用启动时无法连接内置内核。" })}>一键反馈</Button>
          )}
          <DemoEntryAction />
          <Link to="/debug">查看诊断日志</Link>
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </OfflinePage>
  );
}

function OfflineHome() {
  const runtimeConfig = window.__HERMES_RUNTIME__;
  const recoveryReason = runtimeConfig?.backendRecoveryReason;
  const externalTarget = runtimeConfig?.dashboardApiBaseUrl
    ?? runtimeConfig?.apiBaseUrl
    ?? "已保存的外部 Hermes";

  if (recoveryReason === "managed-backend-unreachable") return <ManagedStartupRecovery />;

  if (recoveryReason === "external-backend-auth-required") {
    return (
      <OfflinePage title="外部 Hermes 需要重新登录" sub={`${externalTarget} 可以连通，但登录信息无效。`}>
        <div className={s.empty}>
          <ImNetworkIcon size={32} />
          <h2>地址没问题，需要重新登录</h2>
          <p>请重新登录或更新访问令牌。完成后，桌面端会检查对方的版本，然后进入工作台。</p>
          <div>
            <Button variant="solid" tone="accent" onClick={() => { window.location.hash = "#/connection"; }}><ImNetworkIcon size={12} />重新登录</Button>
            <DemoEntryAction />
          </div>
        </div>
      </OfflinePage>
    );
  }

  if (recoveryReason === "external-backend-unreachable") {
    return (
      <OfflinePage title="外部 Hermes 暂时无法连接" sub={`连不上 ${externalTarget}。`}>
        <div className={s.empty}>
          <SysOfflineIcon size={32} />
          <h2>对方没有响应</h2>
          <p>请检查那台 Hermes 是否在运行、网络是否通畅、地址是否正确。修好后到“连接”页重新测试。</p>
          <div>
            <Button variant="solid" tone="accent" onClick={() => { window.location.hash = "#/connection"; }}><ImNetworkIcon size={12} />检查连接</Button>
            <DemoEntryAction />
          </div>
        </div>
      </OfflinePage>
    );
  }

  if (recoveryReason === "external-backend-incompatible" || recoveryReason === "external-backend-version-unavailable") {
    const incompatible = recoveryReason === "external-backend-incompatible";
    return (
      <OfflinePage title={incompatible ? "外部 Hermes 的版本不兼容" : "无法确认外部 Hermes 的版本"} sub={externalTarget}>
        <div className={s.empty}>
          <ImNetworkIcon size={32} />
          <h2>{incompatible ? "请检查双方的版本" : "对方返回的版本信息无法识别"}</h2>
          <p>{runtimeConfig?.backendRecoveryDetail}</p>
          <p>可以检查连接、改用内置内核，或者更新桌面端后再试。</p>
          <div>
            <Button variant="solid" tone="accent" onClick={() => { window.location.hash = "#/connection"; }}>检查连接</Button>
            <Button variant="outline" onClick={() => { window.location.hash = "#/updates"; }}>软件更新</Button>
            <DemoEntryAction />
          </div>
        </div>
      </OfflinePage>
    );
  }

  return (
    <OfflinePage title="还没有可用的 Hermes" sub="当前处于 PE 模式（内置内核已停止或未安装）。你可以在此启停或重装内核、连接外部 Hermes，或导出诊断包。">
      <div className={s.empty}>
        <SysOfflineIcon size={32} />
        <h2>当前处于 PE 模式</h2>
        <p>对话、模型、技能、MCP 等页面都需要连上 Hermes 才能使用，连上后会自动恢复。</p>
        <div>
          <Button variant="solid" tone="accent" onClick={() => { window.location.hash = "#/guide?replay=1"; }}><NavGuideIcon size={12} />打开新手引导</Button>
          <DemoEntryAction label="先逛逛演示模式" />
        </div>
      </div>
    </OfflinePage>
  );
}

function OfflineAbout() {
  const navigate = useNavigate();
  const feedbackAvailable = canGiveFeedback();
  return (
    <OfflinePage
      title="关于与帮助"
      sub={feedbackAvailable
        ? "在 PE 模式下也可以提交反馈、导出诊断包或访问社区文档。"
        : "在 PE 模式下也可以导出诊断包或访问社区文档。"}
    >
      <div className={s.cards}>
        <article>
          <SysDebugIcon size={20} /><h2>反馈与诊断</h2>
          <p>{feedbackAvailable
            ? "内核未运行时也能直接提交反馈，或前往「调试与排障」导出脱敏诊断包。"
            : "在 PE 模式下，可前往「调试与排障」导出脱敏诊断包。"}</p>
          <div className={s.cardActions}>
            {feedbackAvailable && (
              <Button variant="solid" tone="accent" onClick={() => openFeedback({ category: "startup_failure" })}>一键反馈</Button>
            )}
            <Button variant="outline" onClick={() => navigate("/debug")}>前往调试与排障</Button>
          </div>
        </article>
        <article><ImNetworkIcon size={20} /><h2>中文社区官网</h2><p>查看最新文档、安装说明和社区联系方式。</p><Button variant="outline" onClick={() => void openExternalUrl("https://hermesagent.org.cn")}><NavExternalIcon size={12} />打开官网</Button></article>
        <article><NavGuideIcon size={20} /><h2>重新选择开始方式</h2><p>选择开箱即用，或者连接你已经部署好的 Hermes。</p><Button variant="outline" onClick={() => { window.location.hash = "#/guide?replay=1"; }}>打开引导</Button></article>
      </div>
    </OfflinePage>
  );
}

export function OfflineShell() {
  const { pathname } = useLocation();
  return (
    <div className={s.shell}>
      <aside>
        <div className={s.brand} data-window-drag onMouseDown={onWindowDragMouseDown}>
          <HermesLogoMark className={s.brandMark} size={32} />
          <div><strong>Hermes Agent</strong><small>PE 模式 · 离线维护</small></div>
        </div>
        <nav>
          <Link data-active={pathname === "/" ? "true" : undefined} to="/"><SysOfflineIcon size={16} />PE 状态</Link>
          <Link data-active={pathname === "/connection" ? "true" : undefined} to="/connection"><ImNetworkIcon size={16} />连接</Link>
          <Link data-active={pathname === "/kernel" ? "true" : undefined} to="/kernel"><ImDriveIcon size={16} />内核</Link>
          <Link data-active={pathname === "/theme" ? "true" : undefined} to="/theme"><UiPaletteIcon size={16} />主题</Link>
          <Link data-active={pathname === "/updates" ? "true" : undefined} to="/updates"><UiUpdateIcon size={16} />软件更新</Link>
          <Link data-active={pathname === "/mobile-access" ? "true" : undefined} to="/mobile-access"><ImMobileIcon size={16} />手机教程</Link>
          <Link data-active={pathname === "/debug" ? "true" : undefined} to="/debug"><SysDebugIcon size={16} />调试与排障</Link>
          <Link data-active={pathname === "/about" ? "true" : undefined} to="/about"><NavGuideIcon size={16} />关于</Link>
        </nav>
      </aside>
      <div className={s.main}>
        <div className={s.route}>
          <Routes>
            <Route path="/" element={<OfflineHome />} />
            <Route path="/connection" element={<OfflinePage title="连接外部 Hermes" sub="连接本机或远程服务器上的 Hermes。"><ConnectionSection showHeading={false} /></OfflinePage>} />
            <Route path="/kernel" element={<OfflinePage title="内置内核" sub="安装、启动、卸载或重装内置内核。"><ManagedRuntimePanel /></OfflinePage>} />
            <Route path="/theme" element={<OfflinePage title="主题" sub="调整整个界面的缩放、对话正文的字号和主题。"><ThemeSection showHeading={false} /></OfflinePage>} />
            <Route path="/updates" element={<UpdatesRoute showHubTabs={false} />} />
            <Route path="/mobile-access" element={<MobileAccessRoute offlineMode showHubTabs={false} />} />
            <Route path="/about" element={<OfflineAbout />} />
            <Route path="/debug" element={<DebugRoute showHubTabs={false} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
        <footer className={s.updateFooter}><SoftwareUpdateStatus /></footer>
      </div>
    </div>
  );
}
