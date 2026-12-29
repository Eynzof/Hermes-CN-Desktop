import type { ReactNode } from "react";
import s from "./hub-end-strip.module.css";
import {
  AiTerminalIcon,
  DocFileConfigIcon,
  ImConnectIcon,
  ImDriveIcon,
  ImGatewayIcon,
  SysDebugIcon,
  SysEnvIcon,
  SysHealthIcon,
  SysInfoIcon,
  SysKeyIcon,
  SysLogsIcon,
  SysShieldOkIcon,
  UiBellIcon,
  UiPaletteIcon,
  UiSlidersIcon,
  UiUpdateIcon,
  type HermesIconComponent,
} from "@hermes/icons";

const isRoute = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

export const PREFERENCES_ROUTES = [
  "/common",
  "/theme",
  "/notifications",
  "/security",
] as const;

export const ENGINE_ROUTES = [
  "/connection",
  "/webapp-access",
  "/mobile-access",
  "/background",
  "/kernel",
  "/config",
  "/env-vars",
] as const;

export const DIAGNOSTICS_ROUTES = [
  "/health",
  "/env",
  "/logs",
  "/debug",
  "/console",
] as const;

export const UPDATES_ABOUT_ROUTES = [
  "/updates",
  "/about",
] as const;

export function isPreferencesRoute(pathname: string): boolean {
  return PREFERENCES_ROUTES.some((route) => isRoute(pathname, route));
}

export function isEngineRoute(pathname: string): boolean {
  return ENGINE_ROUTES.some((route) => isRoute(pathname, route));
}

export function isDiagnosticsRoute(pathname: string): boolean {
  return DIAGNOSTICS_ROUTES.some((route) => isRoute(pathname, route));
}

export function isUpdatesAboutRoute(pathname: string): boolean {
  return UPDATES_ABOUT_ROUTES.some((route) => isRoute(pathname, route));
}

export interface AdvancedHubTabMeta<Value extends string> {
  value: Value;
  label: string;
  path: string;
  icon: HermesIconComponent;
}

export type PreferencesTabId = "common" | "theme" | "notifications" | "security";
export type EngineTabId = "connection" | "background" | "kernel" | "config" | "env-vars";
export type DiagnosticsTabId = "health" | "env" | "logs" | "debug" | "console";
export type UpdatesAboutTabId = "updates" | "about";

export const PREFERENCES_TABS: readonly AdvancedHubTabMeta<PreferencesTabId>[] = [
  { value: "common", label: "常规", path: "/common", icon: UiSlidersIcon },
  { value: "theme", label: "外观", path: "/theme", icon: UiPaletteIcon },
  { value: "notifications", label: "通知", path: "/notifications", icon: UiBellIcon },
  { value: "security", label: "安全与隐私", path: "/security", icon: SysShieldOkIcon },
];

export const ENGINE_TABS: readonly AdvancedHubTabMeta<EngineTabId>[] = [
  { value: "connection", label: "连接与访问", path: "/connection", icon: ImConnectIcon },
  { value: "background", label: "后台服务", path: "/background", icon: ImGatewayIcon },
  { value: "kernel", label: "内核管理", path: "/kernel", icon: ImDriveIcon },
  { value: "config", label: "高级参数", path: "/config", icon: DocFileConfigIcon },
  { value: "env-vars", label: "密钥与环境变量", path: "/env-vars", icon: SysKeyIcon },
];

export const DIAGNOSTICS_TABS: readonly AdvancedHubTabMeta<DiagnosticsTabId>[] = [
  { value: "health", label: "健康检查", path: "/health", icon: SysHealthIcon },
  { value: "env", label: "本机环境", path: "/env", icon: SysEnvIcon },
  { value: "logs", label: "运行日志", path: "/logs", icon: SysLogsIcon },
  { value: "debug", label: "调试与排障", path: "/debug", icon: SysDebugIcon },
  { value: "console", label: "命令行", path: "/console", icon: AiTerminalIcon },
];

export const UPDATES_ABOUT_TABS: readonly AdvancedHubTabMeta<UpdatesAboutTabId>[] = [
  { value: "updates", label: "软件更新", path: "/updates", icon: UiUpdateIcon },
  { value: "about", label: "关于", path: "/about", icon: SysInfoIcon },
];

function HubEndActionStrip({ end }: { end?: ReactNode }) {
  if (!end) return null;
  return (
    <div className={s.root} data-testid="hub-end-action-strip">
      <div className={s.inner}>{end}</div>
    </div>
  );
}

// H241: All 17 Advanced pages are now directly visible in AdvancedSidebar;
// retain these compatibility exports with right-aligned `end` strip support.
export function PreferencesTabs({ end }: { active: PreferencesTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}

export function EngineTabs({ end }: { active: EngineTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}

export function DiagnosticsTabs({ end }: { active: DiagnosticsTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}

export function UpdatesAboutTabs({ end }: { active: UpdatesAboutTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}
