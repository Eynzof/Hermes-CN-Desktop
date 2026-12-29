import { Navigate, useLocation } from "react-router-dom";
import { NotificationEnhancedSettings } from "@/components/notifications/notification-enhanced-settings";
import { SectionShell } from "./section-shell";
import {
  AboutSection,
  ConfigSection,
  GeneralSection,
  KernelSection,
  NotificationSection,
  SecuritySection,
  ThemeSection,
} from "./settings";
import { ConnectionSection } from "./settings-connection-section";
import { WebappAccessSection } from "./settings-webapp-access-section";
import { EnvironmentSection } from "./environment";
import { EnvVarsSection } from "./env-vars";
import { ExperimentalSection } from "./settings-sections/experimental-section";

type AdvancedSection =
  | "general"
  | "notifications"
  | "security"
  | "config"
  | "connection"
  | "webapp-access"
  | "kernel"
  | "env"
  | "env-vars"
  | "about";

const SECTION_PATHS: Record<AdvancedSection, string> = {
  general: "/common",
  notifications: "/notifications",
  security: "/security",
  config: "/config",
  connection: "/connection",
  "webapp-access": "/webapp-access",
  kernel: "/kernel",
  env: "/env",
  "env-vars": "/env-vars",
  about: "/about",
};

const LEGACY_SECTION_PATHS: Record<string, AdvancedSection> = {
  "/advanced": "general",
  "/advanced/notifications": "notifications",
  "/advanced/security": "security",
  "/advanced/config": "config",
  "/advanced/connection": "connection",
  "/advanced/webapp-access": "webapp-access",
  "/advanced/kernel": "kernel",
  "/advanced/env": "env",
  "/advanced/env-vars": "env-vars",
  "/advanced/about": "about",
};

const SECURITY_MIGRATED_HASHES = new Set(["#approval-mode", "#artifact-sandbox"]);

const SECTION_META: Record<AdvancedSection, { title: string; sub: string }> = {
  general: {
    title: "常规",
    sub: "默认工作目录、对话偏好与常规选项。",
  },
  notifications: {
    title: "通知",
    sub: "管理系统通知提醒与声音反馈。",
  },
  security: {
    title: "安全与隐私",
    sub: "配置危险命令审批、产物沙箱与隐私边界。",
  },
  connection: {
    title: "连接与访问",
    sub: "管理内核连接目标、远程网页访问与手机 App 接入。",
  },
  "webapp-access": {
    title: "远程网页访问",
    sub: "配置本机与远程浏览器访问地址、账号密码与会话控制。",
  },
  kernel: {
    title: "内核管理",
    sub: "内置内核启停、版本切换、重装与路径诊断。",
  },
  config: {
    title: "高级参数",
    sub: "查看与编辑底层 config.yaml 配置项。",
  },
  "env-vars": {
    title: "密钥与环境变量",
    sub: "管理模型 API Key 与全量环境变量。",
  },
  env: {
    title: "本机环境",
    sub: "检测 Python、Node、Git 等本机运行依赖。",
  },
  about: {
    title: "关于",
    sub: "Hermes Agent 中文社区桌面版",
  },
};

export function ThemeRoute() {
  return (
    <SectionShell
      title="外观"
      sub="调整界面主题、字号排版与助手形象动效。"
    >
      <ThemeSection showHeading={false} />
    </SectionShell>
  );
}

function sectionFromPath(pathname: string): AdvancedSection | null {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const canonicalSection = Object.entries(SECTION_PATHS).find(([, path]) => path === normalized)?.[0];
  return (canonicalSection as AdvancedSection | undefined) ?? LEGACY_SECTION_PATHS[normalized] ?? null;
}

export function AdvancedRoute() {
  const { hash, pathname, search } = useLocation();
  const section = sectionFromPath(pathname);

  if (!section) return <Navigate to="/common" replace />;

  if (section === "general" && SECURITY_MIGRATED_HASHES.has(hash)) {
    return <Navigate to={`/security${hash}`} replace />;
  }

  if (section === "config") {
    const query = new URLSearchParams(search).get("q")?.trim().toLowerCase() ?? "";
    if (query === "web.") return <Navigate to="/web" replace />;
    if (query === "browser.") return <Navigate to="/browser" replace />;
  }

  const canonicalPath = SECTION_PATHS[section];
  const normalizedPathname = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (normalizedPathname !== canonicalPath) return <Navigate to={`${canonicalPath}${hash}`} replace />;

  const meta = SECTION_META[section];
  return (
    <SectionShell title={meta.title} sub={meta.sub}>
      {section === "general" && (
        <>
          <GeneralSection showHeading={false} />
          <ExperimentalSection />
        </>
      )}
      {section === "notifications" && (
        <NotificationEnhancedSettings>
          <NotificationSection showHeading={false} />
        </NotificationEnhancedSettings>
      )}
      {section === "security" && <SecuritySection showHeading={false} />}
      {section === "config" && <ConfigSection showHeading={false} />}
      {section === "connection" && <ConnectionSection showHeading={false} />}
      {section === "webapp-access" && <WebappAccessSection />}
      {section === "kernel" && <KernelSection showHeading={false} />}
      {section === "env" && <EnvironmentSection showHeading={false} />}
      {section === "env-vars" && <EnvVarsSection />}
      {section === "about" && <AboutSection showHeading={false} />}
    </SectionShell>
  );
}
