import { useMemo, type ReactNode } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import {
  AiBackupIcon,
  AiContextIcon,
  AiMigrationIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSoulIcon,
  AiVoiceIcon,
  ChatImageAddIcon,
  DocImageIcon,
  DocTreeIcon,
  ImDesktopIcon,
  ImNetworkIcon,
  NavUserIcon,
  UiSlidersIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { PageTabs, type PageTabItem } from "@hermes/shared-ui";
import s from "./hub-end-strip.module.css";

const isRoute = (path: string, route: string) => path === route || path.startsWith(`${route}/`);

export const MODELS_HUB_ROUTES = [
  "/models",
  "/subscriptions",
] as const;

export const WEB_BROWSER_ROUTES = [
  "/web",
  "/browser",
] as const;

export const MEDIA_ROUTES = [
  "/vision",
  "/image-gen",
  "/voice",
] as const;

export const PROFILES_PERSONA_ROUTES = [
  "/profiles",
  "/soul",
] as const;

export const BACKUP_MIGRATION_ROUTES = [
  "/backup",
  "/config-migration",
] as const;

export function isModelsHubRoute(pathname: string): boolean {
  return MODELS_HUB_ROUTES.some((route) => isRoute(pathname, route));
}

export function isWebBrowserRoute(pathname: string): boolean {
  return WEB_BROWSER_ROUTES.some((route) => isRoute(pathname, route));
}

export function isMediaRoute(pathname: string): boolean {
  return MEDIA_ROUTES.some((route) => isRoute(pathname, route));
}

export function isProfilesPersonaRoute(pathname: string): boolean {
  return PROFILES_PERSONA_ROUTES.some((route) => isRoute(pathname, route));
}

export function isBackupMigrationRoute(pathname: string): boolean {
  return BACKUP_MIGRATION_ROUTES.some((route) => isRoute(pathname, route));
}

export interface ConfigHubTabMeta<Value extends string> {
  value: Value;
  label: string;
  path: string;
  icon: HermesIconComponent;
}

export type ModelsHubTabId = "main" | "subscriptions" | "auxiliary" | "context" | "moa";
export type WebBrowserTabId = "web" | "browser";
export type MediaTabId = "vision" | "image-gen" | "voice";
export type ProfilesPersonaTabId = "profiles" | "soul";
export type BackupMigrationTabId = "backup" | "migration";

export const MODELS_HUB_TABS: readonly ConfigHubTabMeta<ModelsHubTabId>[] = [
  { value: "main", label: "主模型", path: "/models", icon: AiModelIcon },
  { value: "subscriptions", label: "账号订阅", path: "/subscriptions", icon: NavUserIcon },
  { value: "auxiliary", label: "辅助模型", path: "/models/auxiliary", icon: UiSlidersIcon },
  { value: "context", label: "上下文", path: "/models/context", icon: AiContextIcon },
  { value: "moa", label: "多模型协作", path: "/models/moa", icon: DocTreeIcon },
];

export const WEB_BROWSER_TABS: readonly ConfigHubTabMeta<WebBrowserTabId>[] = [
  { value: "web", label: "联网检索", path: "/web", icon: ImNetworkIcon },
  { value: "browser", label: "浏览器自动化", path: "/browser", icon: ImDesktopIcon },
];

export const MEDIA_TABS: readonly ConfigHubTabMeta<MediaTabId>[] = [
  { value: "vision", label: "图片理解", path: "/vision", icon: DocImageIcon },
  { value: "image-gen", label: "图片生成", path: "/image-gen", icon: ChatImageAddIcon },
  { value: "voice", label: "语音", path: "/voice", icon: AiVoiceIcon },
];

export const PROFILES_PERSONA_TABS: readonly ConfigHubTabMeta<ProfilesPersonaTabId>[] = [
  { value: "profiles", label: "档案管理", path: "/profiles", icon: AiProfilesIcon },
  { value: "soul", label: "人格与 SOUL", path: "/soul", icon: AiSoulIcon },
];

export const BACKUP_MIGRATION_TABS: readonly ConfigHubTabMeta<BackupMigrationTabId>[] = [
  { value: "backup", label: "备份恢复", path: "/backup", icon: AiBackupIcon },
  { value: "migration", label: "配置迁移", path: "/config-migration", icon: AiMigrationIcon },
];

interface ConfigHubTabsInnerProps<Value extends string> {
  ariaLabel: string;
  tabs: readonly ConfigHubTabMeta<Value>[];
  active: Value;
  counts?: Partial<Record<Value, number | string>>;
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

function ConfigHubTabsInner<Value extends string>({
  ariaLabel,
  tabs,
  active,
  counts,
  end,
}: ConfigHubTabsInnerProps<Value>) {
  const navigate = useNavigate();

  const items = useMemo<readonly PageTabItem<Value>[]>(
    () =>
      tabs.map((tab) => {
        const Icon = tab.icon;
        const count = counts?.[tab.value];
        return {
          value: tab.value,
          label: tab.label,
          icon: <Icon size={16} />,
          count: count === 0 || count === undefined ? undefined : count,
        };
      }),
    [counts, tabs],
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

function ConfigHubTabs<Value extends string>(props: ConfigHubTabsInnerProps<Value>) {
  const inRouter = useInRouterContext();
  if (!inRouter) return <HubEndActionStrip end={props.end} />;
  return <ConfigHubTabsInner {...props} />;
}

export function ModelsHubTabs({
  active,
  counts,
  end,
}: {
  active: ModelsHubTabId;
  counts?: Partial<Record<ModelsHubTabId, number | string>>;
  end?: ReactNode;
}) {
  return <ConfigHubTabs ariaLabel="模型配置" tabs={MODELS_HUB_TABS} active={active} counts={counts} end={end} />;
}

export function WebBrowserHubTabs({ active, end }: { active: WebBrowserTabId; end?: ReactNode }) {
  return <ConfigHubTabs ariaLabel="联网与浏览器" tabs={WEB_BROWSER_TABS} active={active} end={end} />;
}

export function MediaHubTabs({ active, end }: { active: MediaTabId; end?: ReactNode }) {
  return <ConfigHubTabs ariaLabel="图像与语音" tabs={MEDIA_TABS} active={active} end={end} />;
}

export function ProfilesPersonaHubTabs({ active, end }: { active: ProfilesPersonaTabId; end?: ReactNode }) {
  return <ConfigHubTabs ariaLabel="档案与人格" tabs={PROFILES_PERSONA_TABS} active={active} end={end} />;
}

export function BackupMigrationHubTabs({ active, end }: { active: BackupMigrationTabId; end?: ReactNode }) {
  return <ConfigHubTabs ariaLabel="备份与迁移" tabs={BACKUP_MIGRATION_TABS} active={active} end={end} />;
}
