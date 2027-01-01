import { useEffect } from "react";
import { canGiveFeedback } from "@/lib/feedback";
import { openFeedback } from "@/stores/feedback";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import {
  AiBackupIcon,
  ImDriveIcon,
  ImNetworkIcon,
  NavExternalIcon,
  NavGuideIcon,
  SysDebugIcon,
  SysInfoIcon,
  SysOfflineIcon,
  SysShieldOkIcon,
  UiCommunityIcon,
  UiUpdateIcon,
} from "@hermes/icons";
import { Button, CopyButton } from "@hermes/shared-ui";
import { HermesLogoMark } from "@/components/brand/hermes-logo-mark";
import { SoftwareUpdateStatus } from "@/components/app-shell/software-update-status";
import { PeBackupView } from "@/components/pe-rescue/pe-backup-view";
import { PeRescueHome } from "@/components/pe-rescue/pe-rescue-home";
import { useCommunityFeed } from "@/hooks/use-community-feed";
import { COMMUNITY_GROUPS_URL, selectPrimaryQqCommunityChannel } from "@/lib/community-feed";
import { startRemoteConfigPoller } from "@/lib/remote-config";
import { onWindowDragMouseDown } from "@/lib/window-drag";
import { openExternalUrl } from "@/lib/external-links";
import { enterDemoMode, isDemoMode, isWebDemoBuild } from "@/demo/flag";
import { trackDemoModeEntryClick } from "@/lib/telemetry-hooks";
import { DebugRoute } from "./debug";
import { ManagedRuntimePanel } from "./managed-runtime-panel";
import { MobileAccessRoute } from "./mobile-access";
import { ConnectionSection } from "./settings-connection-section";
import { UpdatesRoute } from "./updates";
import s from "./offline-shell.module.css";

const PE_LIGHT_THEME = "light-modern";

/**
 * Locks PE mode (including body-portaled dialogs like FeedbackModal) strictly to
 * the pure-white light theme without mutating the user's persisted theme preference.
 * Restores the previous document theme cleanly when PE mode unmounts.
 */
function usePeLightThemeLock() {
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    let savedTheme = root.getAttribute("data-theme");
    const savedColorScheme = root.style.colorScheme;

    const applyLight = () => {
      if (root.getAttribute("data-theme") !== PE_LIGHT_THEME) {
        root.setAttribute("data-theme", PE_LIGHT_THEME);
      }
      if (root.style.colorScheme !== "light") {
        root.style.colorScheme = "light";
      }
    };

    applyLight();

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        const currentTheme = root.getAttribute("data-theme");
        if (currentTheme !== PE_LIGHT_THEME) {
          savedTheme = currentTheme;
          applyLight();
        }
      });
      observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    }

    return () => {
      observer?.disconnect();
      if (savedTheme === null) {
        root.removeAttribute("data-theme");
      } else {
        root.setAttribute("data-theme", savedTheme);
      }
      if (savedColorScheme) {
        root.style.colorScheme = savedColorScheme;
      } else {
        root.style.removeProperty("color-scheme");
      }
    };
  }, []);
}

function OfflinePage({ title, sub, children }: { title: string; sub: string; children: React.ReactNode }) {
  return (
    <main className={s.page}>
      <header data-window-drag onMouseDown={onWindowDragMouseDown}>
        <p>Hermes 桌面端 · PE 模式</p>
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

function OfflineHome() {
  const runtimeConfig = window.__HERMES_RUNTIME__;
  const recoveryReason = runtimeConfig?.backendRecoveryReason;
  const externalTarget = runtimeConfig?.dashboardApiBaseUrl
    ?? runtimeConfig?.apiBaseUrl
    ?? "已保存的外部 Hermes";

  if (recoveryReason === "managed-backend-unreachable") {
    return <PeRescueHome mode="failure" />;
  }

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
          <p>请检查那台 Hermes 是否在运行、网络是否通畅、地址是否正确。修好后到“连接方式”页重新测试。</p>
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

  return <PeRescueHome mode="offline" />;
}

function OfflineCommunity() {
  const feed = useCommunityFeed();
  const channel = selectPrimaryQqCommunityChannel(feed);
  const groupsPageUrl = feed.groupsPageUrl || COMMUNITY_GROUPS_URL;

  return (
    <OfflinePage
      title="社区交流群"
      sub="扫码加入官方社区交流群，遇到安装、启动或使用问题可直接在群里联系管理员。"
    >
      <section className={s.communityCard} aria-label={channel.label}>
        {channel.image && (
          <div className={s.communityQrFrame}>
            <img
              className={s.communityQrImg}
              src={channel.image}
              alt={`Hermes Agent 中文社区${channel.label}二维码`}
            />
          </div>
        )}
        <div className={s.communityBody}>
          <div className={s.communityHeader}>
            <h2>{channel.label}</h2>
            {channel.meta && <span className={s.communityMeta}>{channel.meta}</span>}
          </div>
          {channel.groupNumber && (
            <div className={s.communityNumberRow}>
              <span className={s.communityNumberBadge}>
                <span className={s.communityNumberLabel}>群号</span>
                <span className={s.communityNumberValue}>{channel.groupNumber}</span>
              </span>
              <CopyButton
                variant="outline"
                tone="neutral"
                size="sm"
                text={channel.groupNumber}
                copiedLabel="已复制群号"
              >
                复制群号
              </CopyButton>
            </div>
          )}
          <p className={s.communityGuide}>
            遇到安装、启动或使用问题，可以直接扫码加入社区交流群，在群里发报错或截图并 @ 管理员，我们会第一时间协助排查。
          </p>
          <div className={s.communityActions}>
            <Button
              variant="outline"
              tone="neutral"
              size="sm"
              onClick={() => void openExternalUrl(groupsPageUrl)}
            >
              <NavExternalIcon size={12} aria-hidden="true" />
              查看全部社群入口
            </Button>
          </div>
        </div>
      </section>
    </OfflinePage>
  );
}

function OfflineAbout() {
  const navigate = useNavigate();
  const feedbackAvailable = canGiveFeedback();
  return (
    <OfflinePage
      title="关于与支持"
      sub={feedbackAvailable
        ? "在 PE 模式下也可以提交反馈、导出诊断文件或查看内核管理。"
        : "在 PE 模式下也可以导出诊断文件或查看内核管理。"}
    >
      <div className={s.cards}>
        <article>
          <SysDebugIcon size={20} />
          <h2>反馈与诊断</h2>
          <p>
            {feedbackAvailable
              ? "内核未运行时也能直接提交反馈，或前往「高级排障」导出脱敏诊断文件。"
              : "在 PE 模式下，可前往「高级排障」导出脱敏诊断文件。"}
          </p>
          <div className={s.cardActions}>
            {feedbackAvailable && (
              <Button variant="solid" tone="accent" onClick={() => openFeedback({ category: "startup_failure" })}>一键反馈</Button>
            )}
            <Button variant="outline" onClick={() => navigate("/debug")}>前往调试与排障</Button>
          </div>
        </article>
        <article>
          <ImDriveIcon size={20} />
          <h2>运行组件管理</h2>
          <p>手动启停、回退或重新安装本地内置内核，并查看数据与内核目录。</p>
          <Button variant="outline" onClick={() => navigate("/kernel")}>管理内置内核</Button>
        </article>
        <article>
          <ImNetworkIcon size={20} />
          <h2>中文社区官网</h2>
          <p>查看最新文档、安装说明和社区联系方式。</p>
          <Button variant="outline" onClick={() => void openExternalUrl("https://hermesagent.org.cn")}>
            <NavExternalIcon size={12} />打开官网
          </Button>
        </article>
        <article>
          <NavGuideIcon size={20} />
          <h2>重新选择开始方式</h2>
          <p>选择开箱即用，或者连接你已经部署好的 Hermes。</p>
          <Button variant="outline" onClick={() => { window.location.hash = "#/guide?replay=1"; }}>打开引导</Button>
        </article>
      </div>
    </OfflinePage>
  );
}

export function OfflineShell() {
  usePeLightThemeLock();
  useEffect(() => {
    if (isWebDemoBuild() || isDemoMode()) return;
    return startRemoteConfigPoller();
  }, []);

  const { pathname } = useLocation();
  const aboutActive = pathname === "/about" || pathname === "/kernel" || pathname === "/mobile-access";
  return (
    <div className={s.shell} data-theme={PE_LIGHT_THEME}>
      <aside aria-label="PE 模式导航">
        <div className={s.brand} data-window-drag onMouseDown={onWindowDragMouseDown}>
          <HermesLogoMark className={s.brandMark} size={32} />
          <div>
            <strong>Hermes Agent</strong>
            <small>PE 修复模式</small>
          </div>
        </div>

        <nav className={s.navPrimary} aria-label="常用修复">
          <Link data-active={pathname === "/" ? "true" : undefined} to="/">
            <SysShieldOkIcon size={16} aria-hidden="true" />
            <span>快速修复</span>
          </Link>
          <Link data-active={pathname === "/updates" ? "true" : undefined} to="/updates">
            <UiUpdateIcon size={16} aria-hidden="true" />
            <span>版本与更新</span>
          </Link>
          <Link data-active={pathname === "/backup" ? "true" : undefined} to="/backup">
            <AiBackupIcon size={16} aria-hidden="true" />
            <span>数据备份</span>
          </Link>
          <Link data-active={pathname === "/community" ? "true" : undefined} to="/community">
            <UiCommunityIcon size={16} aria-hidden="true" />
            <span>社区交流群</span>
          </Link>
        </nav>

        <nav className={s.navSecondary} aria-label="其他选项">
          <span className={s.navGroupLabel}>其他选项</span>
          <Link data-active={pathname === "/connection" ? "true" : undefined} to="/connection">
            <ImNetworkIcon size={16} aria-hidden="true" />
            <span>连接方式</span>
          </Link>
          <Link data-active={pathname === "/debug" ? "true" : undefined} to="/debug">
            <SysDebugIcon size={16} aria-hidden="true" />
            <span>高级排障</span>
          </Link>
          <Link data-active={aboutActive ? "true" : undefined} to="/about">
            <SysInfoIcon size={16} aria-hidden="true" />
            <span>关于与支持</span>
          </Link>
        </nav>
      </aside>

      <div className={s.main}>
        <div className={s.route}>
          <Routes>
            <Route path="/" element={<OfflineHome />} />
            <Route path="/updates" element={<UpdatesRoute showHubTabs={false} />} />
            <Route path="/backup" element={<PeBackupView />} />
            <Route path="/community" element={<OfflineCommunity />} />
            <Route path="/connection" element={<OfflinePage title="连接方式" sub="连接本机或远程服务器上的 Hermes。"><ConnectionSection showHeading={false} /></OfflinePage>} />
            <Route path="/kernel" element={<OfflinePage title="内置内核" sub="安装、启动、卸载或重装内置内核。"><ManagedRuntimePanel /></OfflinePage>} />
            <Route path="/mobile-access" element={<MobileAccessRoute offlineMode showHubTabs={false} />} />
            <Route path="/about" element={<OfflineAbout />} />
            <Route path="/debug" element={<DebugRoute showHubTabs={false} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
        <footer className={s.updateFooter}>
          <div className={s.footerLeft}>
            <span className={s.footerDot} aria-hidden="true" />
            <span>你的聊天记录与记忆已安全保留</span>
          </div>
          <div className={s.footerRight}>
            <SoftwareUpdateStatus />
          </div>
        </footer>
      </div>
    </div>
  );
}
