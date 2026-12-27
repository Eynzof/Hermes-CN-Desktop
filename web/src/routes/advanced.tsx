import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import {
  DiagnosticsTabs,
  EngineTabs,
  PreferencesTabs,
  UpdatesAboutTabs,
} from "@/components/app-shell/advanced-hub-tabs";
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

const PREFERENCES_SHELL = {
  title: "偏好设置",
  sub: "调整对话交互、界面外观、系统通知与安全边界。",
} as const;

const ENGINE_SHELL = {
  title: "引擎与连接",
  sub: "管理内核连接目标、后台服务、内核版本、高级参数与全量环境变量。",
} as const;

const DIAGNOSTICS_SHELL = {
  title: "诊断与日志",
  sub: "检查运行健康、本机依赖环境、实时日志、排障诊断与命令行。",
} as const;

const UPDATES_ABOUT_SHELL = {
  title: "更新与关于",
  sub: "Hermes Agent 中文社区桌面版",
} as const;

const SECTION_META: Record<AdvancedSection, { title: string; sub: string; tabs: ReactNode }> = {
  general: { ...PREFERENCES_SHELL, tabs: <PreferencesTabs active="common" /> },
  notifications: { ...PREFERENCES_SHELL, tabs: <PreferencesTabs active="notifications" /> },
  security: { ...PREFERENCES_SHELL, tabs: <PreferencesTabs active="security" /> },
  connection: { ...ENGINE_SHELL, tabs: <EngineTabs active="connection" /> },
  "webapp-access": { ...ENGINE_SHELL, tabs: <EngineTabs active="connection" /> },
  kernel: { ...ENGINE_SHELL, tabs: <EngineTabs active="kernel" /> },
  config: { ...ENGINE_SHELL, tabs: <EngineTabs active="config" /> },
  "env-vars": { ...ENGINE_SHELL, tabs: <EngineTabs active="env-vars" /> },
  env: { ...DIAGNOSTICS_SHELL, tabs: <DiagnosticsTabs active="env" /> },
  about: { ...UPDATES_ABOUT_SHELL, tabs: <UpdatesAboutTabs active="about" /> },
};

export function ThemeRoute() {
  return (
    <SectionShell
      title={PREFERENCES_SHELL.title}
      sub={PREFERENCES_SHELL.sub}
      tabs={<PreferencesTabs active="theme" />}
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
    <SectionShell title={meta.title} sub={meta.sub} tabs={meta.tabs}>
      {section === "general" && <GeneralSection showHeading={false} />}
      {section === "notifications" && <NotificationSection showHeading={false} />}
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
