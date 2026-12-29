import type { ReactNode } from "react";
import s from "./hub-end-strip.module.css";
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

function HubEndActionStrip({ end }: { end?: ReactNode }) {
  if (!end) return null;
  return (
    <div className={s.root} data-testid="hub-end-action-strip">
      <div className={s.inner}>{end}</div>
    </div>
  );
}

// H241: Config hub pages are now directly visible in CapabilitySidebar (with
// auto-expanding subtrees for Models & Memory). Keep compatibility exports as
// lightweight wrappers so external callers (e.g. `soul.tsx` passing `end`) keep
// right-aligned action bar geometry without rendering redundant Level-3 tabs.
export function ModelsHubTabs({
  end,
}: {
  active: ModelsHubTabId;
  counts?: Partial<Record<ModelsHubTabId, number | string>>;
  end?: ReactNode;
}) {
  return <HubEndActionStrip end={end} />;
}

export function WebBrowserHubTabs({ end }: { active: WebBrowserTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}

export function MediaHubTabs({ end }: { active: MediaTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}

export function ProfilesPersonaHubTabs({ end }: { active: ProfilesPersonaTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}

export function BackupMigrationHubTabs({ end }: { active: BackupMigrationTabId; end?: ReactNode }) {
  return <HubEndActionStrip end={end} />;
}
