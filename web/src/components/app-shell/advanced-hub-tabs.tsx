import { useMemo, type ReactNode } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import {
  AiTerminalIcon,
  DocFileConfigIcon,
  ImConnectIcon,
  ImDriveIcon,
  ImGatewayIcon,
  ImNetworkIcon,
  NavExternalIcon,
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
import { PageTabs, type PageTabItem } from "@hermes/shared-ui";
import s from "./hub-end-strip.module.css";

const isRoute = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

export const PREFERENCES_ROUTES = [
  "/common",
  "/theme",
  "/notifications",
  "/security",
] as const;

export const CONNECTION_ACCESS_ROUTES = [
  "/connection",
  "/webapp-access",
  "/external-access",
] as const;

export const ENGINE_ROUTES = [
  "/connection",
  "/webapp-access",
  "/external-access",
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

export function isConnectionAccessRoute(pathname: string): boolean {
  return CONNECTION_ACCESS_ROUTES.some((route) => isRoute(pathname, route));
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
export type ConnectionAccessTabId = "connection" | "webapp-access" | "external-access";
export type EngineTabId = "connection" | "background" | "kernel" | "config" | "env-vars";
export type DiagnosticsTabId = "health" | "env" | "logs" | "debug" | "console";
export type UpdatesAboutTabId = "updates" | "about";

export const PREFERENCES_TABS: readonly AdvancedHubTabMeta<PreferencesTabId>[] = [
  { value: "common", label: "常规", path: "/common", icon: UiSlidersIcon },
  { value: "theme", label: "外观", path: "/theme", icon: UiPaletteIcon },
  { value: "notifications", label: "通知", path: "/notifications", icon: UiBellIcon },
  { value: "security", label: "安全与隐私", path: "/security", icon: SysShieldOkIcon },
];

export const CONNECTION_ACCESS_TABS: readonly AdvancedHubTabMeta<ConnectionAccessTabId>[] = [
  { value: "connection", label: "连接目标", path: "/connection", icon: ImConnectIcon },
  { value: "webapp-access", label: "远程网页访问", path: "/webapp-access", icon: ImNetworkIcon },
  { value: "external-access", label: "外部工具接入", path: "/external-access", icon: NavExternalIcon },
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

interface HubTabsInnerProps<Value extends string> {
  ariaLabel: string;
  tabs: readonly AdvancedHubTabMeta<Value>[];
  active: Value;
  end?: ReactNode;
}

function HubEndActionStrip({ end }: { end?: ReactNode }) {
  if (!end) return null;
  return (
    <div className={s.root} data-testid="hub-end-action-strip">
      <div className={s.inner}>{end}</div>
    </div>
  );
}

function HubTabsInner<Value extends string>({
  ariaLabel,
  tabs,
  active,
  end,
}: HubTabsInnerProps<Value>) {
  const navigate = useNavigate();

  const items = useMemo<readonly PageTabItem<Value>[]>(
    () =>
      tabs.map((tab) => {
        const Icon = tab.icon;
        return {
          value: tab.value,
          label: tab.label,
          icon: <Icon size={16} />,
        };
      }),
    [tabs],
  );

  const pathByValue = useMemo(() => {
    const map = new Map<Value, string>();
    for (const tab of tabs) map.set(tab.value, tab.path);
    return map;
  }, [tabs]);

  return (
    <PageTabs
      aria-label={ariaLabel}
      items={items}
      value={active}
      onValueChange={(next) => {
        if (next === active) return;
        const target = pathByValue.get(next);
        if (target) navigate(target);
      }}
      end={end}
    />
  );
}

function HubTabs<Value extends string>(props: HubTabsInnerProps<Value>) {
  const inRouter = useInRouterContext();
  if (!inRouter) return <HubEndActionStrip end={props.end} />;
  return <HubTabsInner {...props} />;
}

export function PreferencesTabs({ active, end }: { active: PreferencesTabId; end?: ReactNode }) {
  return <HubTabs ariaLabel="偏好设置" tabs={PREFERENCES_TABS} active={active} end={end} />;
}

export function ConnectionAccessTabs({
  active,
  end,
}: {
  active: ConnectionAccessTabId;
  end?: ReactNode;
}) {
  return <HubTabs ariaLabel="连接与访问" tabs={CONNECTION_ACCESS_TABS} active={active} end={end} />;
}

export function EngineTabs({ active, end }: { active: EngineTabId; end?: ReactNode }) {
  return <HubTabs ariaLabel="引擎与连接" tabs={ENGINE_TABS} active={active} end={end} />;
}

export function DiagnosticsTabs({ active, end }: { active: DiagnosticsTabId; end?: ReactNode }) {
  return <HubTabs ariaLabel="诊断与日志" tabs={DIAGNOSTICS_TABS} active={active} end={end} />;
}

export function UpdatesAboutTabs({ active, end }: { active: UpdatesAboutTabId; end?: ReactNode }) {
  return <HubTabs ariaLabel="更新与关于" tabs={UPDATES_ABOUT_TABS} active={active} end={end} />;
}
