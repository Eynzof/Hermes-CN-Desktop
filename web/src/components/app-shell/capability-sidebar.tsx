import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import {
  AiBackupIcon,
  AiCodingAgentIcon,
  AiContextIcon,
  AiCronIcon,
  AiDatabaseIcon,
  AiMcpIcon,
  AiMemoryExtIcon,
  AiMemoryIcon,
  AiMigrationIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSkillsIcon,
  AiSoulIcon,
  AiVoiceIcon,
  ChatImageAddIcon,
  DocBundleIcon,
  DocImageIcon,
  DocTreeIcon,
  ImChatMultiIcon,
  ImConnectIcon,
  ImDesktopIcon,
  ImMobileIcon,
  ImNetworkIcon,
  ImPlatformIcon,
  NavArtifactsIcon,
  NavDocsIcon,
  NavMarketplaceIcon,
  NavUserIcon,
  NavWorkbenchIcon,
  SysAnalyticsIcon,
  UiSlidersIcon,
  type HermesIconComponent,
  type ImPlatformBrandId,
} from "@hermes/icons";
import type { MessagingPlatformInfo, StatusResponse } from "@hermes/protocol";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import {
  useImPlatformCapabilities,
  useMessagingPlatforms,
} from "@/hooks/use-im-onboarding";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useSupportedMemoryProviders } from "@/hooks/use-memory-provider-support";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import { useStatus } from "@/hooks/use-status";
import { platformHealthTone } from "@/lib/background-service";
import { reconcileFeishuPlatformInfo } from "@/lib/im-onboarding-diagnostics";
import { runtime } from "@/lib/runtime";
import type { RailShortcutId } from "@/lib/rail-nav-order";
import { isModelsHubRoute } from "./config-hub-tabs";
import {
  SidebarPinButton,
  SidebarPinContextMenu,
  usePinnedRailShortcutSet,
  useSidebarPinContextMenu,
} from "./sidebar-pin-controls";
import { isImRoute, isMemorySystemRoute } from "./use-active-top-tab";
import s from "./debug-sidebar.module.css";

const isRoute = (path: string, route: string) =>
  path === route || path.startsWith(`${route}/`);

const VALID_SKILL_TABS = new Set(["builtin", "official", "market", "stats", "user"]);

function parseSkillTab(search: string): string | null {
  const raw = new URLSearchParams(search).get("tab");
  return raw && VALID_SKILL_TABS.has(raw) ? raw : null;
}

function parsePluginTab(search: string): "installed" | "catalog" {
  return new URLSearchParams(search).get("tab") === "catalog" ? "catalog" : "installed";
}

function prefetchPathOf(path: string): string {
  const qIndex = path.indexOf("?");
  return qIndex >= 0 ? path.slice(0, qIndex) : path;
}

export interface CapabilitySubItem {
  label: string;
  path: string;
  icon?: HermesIconComponent;
  imBrand?: ImPlatformBrandId;
  capabilityKey?: "dingtalk" | "wecom" | "qqbot" | "telegram";
  desktopOnly?: boolean;
  title?: string;
  provider?: "openviking" | "hindsight";
  matches?: (pathname: string, search: string) => boolean;
}

export interface CapabilityItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  /** Optional rail shortcut ID; omitted when the page already owns a permanent Level-1 rail slot. */
  shortcutId?: RailShortcutId;
  shortcut?: string;
  title?: string;
  /** Optional custom route matcher for expandable groups or channel families. */
  matches?: (pathname: string) => boolean;
  /** Optional auto-expanding sidebar subtree children. */
  children?: readonly CapabilitySubItem[];
}

export const MODEL_SUB_ITEMS: readonly CapabilitySubItem[] = [
  { label: "主模型", path: "/models", icon: AiModelIcon, title: "配置默认对话模型与服务商", matches: (p) => p === "/models" },
  { label: "账号订阅", path: "/subscriptions", icon: NavUserIcon, title: "管理 OAuth 与账号订阅登录", matches: (p) => isRoute(p, "/subscriptions") },
  { label: "辅助模型", path: "/models/auxiliary", icon: UiSlidersIcon, title: "配置后台辅助任务所用模型", matches: (p) => isRoute(p, "/models/auxiliary") },
  { label: "上下文", path: "/models/context", icon: AiContextIcon, title: "上下文窗口与自动压缩策略", matches: (p) => isRoute(p, "/models/context") },
  { label: "多模型协作", path: "/models/moa", icon: DocTreeIcon, title: "MoA 多模型协作编排", matches: (p) => isRoute(p, "/models/moa") },
];

export const MEMORY_SUB_ITEMS: readonly CapabilitySubItem[] = [
  { label: "内置记忆", path: "/memory", icon: AiMemoryIcon, title: "管理 MEMORY.md 与 USER.md 长期记忆", matches: (p) => p === "/memory" },
  { label: "外置记忆", path: "/memconfig", icon: UiSlidersIcon, title: "配置外置记忆后端与连接状态", matches: (p) => isRoute(p, "/memconfig") || isRoute(p, "/memory/providers") },
  { label: "跨工具记忆", path: "/memory/bridge", icon: ImConnectIcon, desktopOnly: true, title: "桥接本机 Claude Code / Codex / Gemini 等工具记忆", matches: (p) => isRoute(p, "/memory/bridge") },
  { label: "OpenViking", path: "/openviking", icon: AiDatabaseIcon, provider: "openviking", title: "OpenViking 外置记忆连接与监控", matches: (p) => isRoute(p, "/openviking") },
  { label: "Hindsight", path: "/hindsight", icon: AiMemoryExtIcon, provider: "hindsight", title: "Hindsight 外置记忆连接与监控", matches: (p) => isRoute(p, "/hindsight") },
];

export const SKILLS_SUB_ITEMS: readonly CapabilitySubItem[] = [
  {
    label: "内置技能",
    path: "/skills?tab=builtin",
    icon: NavArtifactsIcon,
    title: "管理 Hermes 内置技能的启停状态",
    matches: (p, search) => {
      if (!isRoute(p, "/skills")) return false;
      const tab = parseSkillTab(search);
      return tab === null || tab === "builtin";
    },
  },
  { label: "官方技能库", path: "/skills?tab=official", icon: DocBundleIcon, title: "浏览和安装官方精选技能包", matches: (p, search) => isRoute(p, "/skills") && parseSkillTab(search) === "official" },
  { label: "技能市场", path: "/skills?tab=market", icon: NavMarketplaceIcon, title: "探索社区技能生态与榜单", matches: (p, search) => isRoute(p, "/skills") && parseSkillTab(search) === "market" },
  { label: "统计", path: "/skills?tab=stats", icon: SysAnalyticsIcon, title: "查看技能调用与使用统计", matches: (p, search) => isRoute(p, "/skills") && parseSkillTab(search) === "stats" },
  { label: "我的技能", path: "/skills?tab=user", icon: NavUserIcon, title: "管理与编辑当前档案自建技能", matches: (p, search) => isRoute(p, "/skills") && parseSkillTab(search) === "user" },
];

export const PLUGINS_SUB_ITEMS: readonly CapabilitySubItem[] = [
  { label: "已安装", path: "/plugins?tab=installed", icon: DocBundleIcon, title: "管理当前档案已安装的插件", matches: (p, search) => isRoute(p, "/plugins") && parsePluginTab(search) === "installed" },
  { label: "插件目录", path: "/plugins?tab=catalog", icon: NavMarketplaceIcon, title: "浏览官方与社区插件目录", matches: (p, search) => isRoute(p, "/plugins") && parsePluginTab(search) === "catalog" },
];

export const IM_SUB_ITEMS: readonly CapabilitySubItem[] = [
  { label: "飞书", path: "/im/feishu", imBrand: "feishu", title: "接入飞书机器人", matches: (p) => isRoute(p, "/im/feishu") },
  { label: "微信", path: "/im/weixin", imBrand: "weixin", title: "接入微信消息通道", matches: (p) => isRoute(p, "/im/weixin") },
  { label: "钉钉", path: "/im/dingtalk", imBrand: "dingtalk", capabilityKey: "dingtalk", title: "接入钉钉机器人", matches: (p) => isRoute(p, "/im/dingtalk") },
  { label: "企业微信", path: "/im/wecom", imBrand: "wecom", capabilityKey: "wecom", title: "接入企业微信应用", matches: (p) => isRoute(p, "/im/wecom") },
  { label: "QQ", path: "/im/qq", imBrand: "qq", capabilityKey: "qqbot", title: "接入 QQ 机器人", matches: (p) => isRoute(p, "/im/qq") },
  { label: "Telegram", path: "/im/telegram", imBrand: "telegram", capabilityKey: "telegram", title: "接入 Telegram 机器人", matches: (p) => isRoute(p, "/im/telegram") },
];

export const CORE_MODEL_ITEMS: readonly CapabilityItem[] = [
  { label: "能力总览", path: "/capabilities", icon: DocTreeIcon, shortcutId: "capabilities", title: "查看当前档案的核心能力就绪状态，点击直达对应配置页" },
  { label: "模型", path: "/models", icon: AiModelIcon, shortcutId: "models", title: "管理主模型、账号订阅、辅助模型、上下文压缩与多模型协作", matches: isModelsHubRoute, children: MODEL_SUB_ITEMS },
  { label: "记忆系统", path: "/memory", icon: AiMemoryIcon, shortcutId: "memory", title: "管理内置记忆、跨工具记忆与外置记忆后端", matches: isMemorySystemRoute, children: MEMORY_SUB_ITEMS },
  { label: "记忆星图", path: "/wiki", icon: NavDocsIcon, title: "个人记忆星图（Wander Memory）：星盘观测、文档阅读与待决定事项" },
];

export const WEB_MULTIMODAL_ITEMS: readonly CapabilityItem[] = [
  { label: "联网检索", path: "/web", icon: ImNetworkIcon, shortcutId: "web", title: "配置网页搜索与正文提取通道" },
  { label: "浏览器自动化", path: "/browser", icon: ImDesktopIcon, shortcutId: "browser", title: "配置本地浏览器或云端浏览器自动化引擎" },
  { label: "电脑操控", path: "/computer-use", icon: NavWorkbenchIcon, shortcutId: "computer-use", title: "配置桌面驱动、系统权限与安全护栏" },
  { label: "图片理解", path: "/vision", icon: DocImageIcon, shortcutId: "vision", title: "配置视觉分析模型与图片输入模式" },
  { label: "图片生成", path: "/image-gen", icon: ChatImageAddIcon, shortcutId: "image-gen", title: "配置图片生成服务通道与默认模型" },
  { label: "语音", path: "/voice", icon: AiVoiceIcon, shortcutId: "voice", title: "配置语音识别与回复朗读" },
];

export const EXTENSION_ITEMS: readonly CapabilityItem[] = [
  { label: "技能", path: "/skills", icon: AiSkillsIcon, shortcutId: "skills", title: "管理内置技能、官方技能库、技能市场、统计与自建技能", children: SKILLS_SUB_ITEMS },
  { label: "MCP", path: "/mcp", icon: AiMcpIcon, shortcutId: "mcp" },
  { label: "插件", path: "/plugins", icon: DocBundleIcon, shortcutId: "plugins", title: "管理已安装插件与浏览官方插件目录", children: PLUGINS_SUB_ITEMS },
  { label: "编程 Agent", path: "/coding-agents", icon: AiCodingAgentIcon, shortcutId: "coding-agents", title: "检测本机的 DeepSeek Harness (DSH)、Codex CLI、Antigravity CLI (AGY) 与 Claude Code，设置委派任务" },
  { label: "消息接入", path: "/im/feishu", icon: ImChatMultiIcon, shortcutId: "im", title: "接入飞书、微信、钉钉、企业微信、QQ 或 Telegram，在聊天工具里和 Hermes 对话", matches: isImRoute, children: IM_SUB_ITEMS },
  { label: "手机访问", path: "/mobile-access", icon: ImMobileIcon, shortcutId: "mobile-access", title: "连接官方 Hermes Agent 手机 App 或手机浏览器中文版" },
  { label: "定时任务", path: "/cron", icon: AiCronIcon, shortcutId: "cron" },
];

export const BACKUP_ITEMS: readonly CapabilityItem[] = [
  { label: "档案管理", path: "/profiles", icon: AiProfilesIcon, shortcutId: "profiles", title: "管理多档案隔离配置与切换" },
  { label: "人格与 SOUL", path: "/soul", icon: AiSoulIcon, shortcutId: "soul", title: "从人格市场挑选或编辑 SOUL.md" },
  { label: "备份恢复", path: "/backup", icon: AiBackupIcon, shortcutId: "backup", title: "导出或恢复当前档案完整备份" },
  { label: "配置迁移", path: "/config-migration", icon: AiMigrationIcon, shortcutId: "config-migration", title: "从其他 Hermes 环境或 CLI 迁移配置" },
];

// Preserved legacy alias combining core & web/multimodal config items.
export const CONFIG_ITEMS: readonly CapabilityItem[] = [
  ...CORE_MODEL_ITEMS,
  ...WEB_MULTIMODAL_ITEMS,
];

export const CAPABILITY_SECTIONS: readonly {
  label: string;
  items: readonly CapabilityItem[];
}[] = [
  { label: "核心与模型", items: CORE_MODEL_ITEMS },
  { label: "联网与多模态", items: WEB_MULTIMODAL_ITEMS },
  { label: "扩展与自动化", items: EXTENSION_ITEMS },
  { label: "档案与数据", items: BACKUP_ITEMS },
];

const EXPANDABLE_CAPABILITY_ITEMS: readonly CapabilityItem[] = CAPABILITY_SECTIONS.flatMap((section) =>
  section.items.filter((item) => Boolean(item.children?.length)),
);

const IM_PLATFORM_PATH_BY_KEY: Readonly<Record<string, string>> = {
  feishu: "/im/feishu",
  lark: "/im/feishu",
  weixin: "/im/weixin",
  wechat: "/im/weixin",
  dingtalk: "/im/dingtalk",
  wecom: "/im/wecom",
  wework: "/im/wecom",
  qq: "/im/qq",
  qqbot: "/im/qq",
  telegram: "/im/telegram",
};

function isStaleStatusPlatformRecord(
  statusPlatform: unknown,
  statusData: StatusResponse | undefined,
): boolean {
  if (!statusPlatform || typeof statusPlatform !== "object") return true;
  const writerPid = (statusPlatform as { writer_pid?: unknown }).writer_pid;
  if (
    typeof writerPid === "number" &&
    typeof statusData?.gateway_pid === "number" &&
    writerPid !== statusData.gateway_pid
  ) {
    return true;
  }
  return false;
}

function isImPlatformConnected(input: {
  status: StatusResponse | undefined;
  platforms: readonly MessagingPlatformInfo[] | undefined;
  platformsQueryIsError: boolean;
  subPath: string;
  activeProfile: string;
  isRemote: boolean;
}): boolean {
  const { status, platforms, platformsQueryIsError, subPath, activeProfile, isRemote } = input;
  // Hard short-circuit: when the gateway is stopped, extinguish every IM green dot at once.
  if (status?.gateway_running === false) return false;

  const normalizedProfile = activeProfile.trim().toLowerCase() || "default";

  // Authoritative per-profile source (`["messaging-platforms", activeProfile]`):
  // never fall back to unscoped `/api/status` once the platforms list is available.
  if (Array.isArray(platforms)) {
    const matched = platforms.find(
      (item) => IM_PLATFORM_PATH_BY_KEY[item.id.trim().toLowerCase()] === subPath,
    );
    const effective =
      subPath === "/im/feishu"
        ? reconcileFeishuPlatformInfo({
            platform: "feishu",
            currentProfile: isRemote ? undefined : activeProfile,
            statusData: status,
            platformInfo: matched,
          })
        : matched;
    if (!effective) return false;
    if (effective.state === "gateway_stopped" || effective.gateway_running === false) return false;
    if (effective.enabled === false || effective.configured === false) return false;
    return platformHealthTone(effective.state) === "ok";
  }

  // Legacy-kernel fallback ONLY when `/api/messaging/platforms` errored,
  // strictly scoped to local default profile with a live running gateway.
  if (
    isRemote ||
    normalizedProfile !== "default" ||
    !platformsQueryIsError ||
    status?.gateway_running !== true
  ) {
    return false;
  }
  const gatewayState = status.gateway_state?.trim().toLowerCase();
  if (gatewayState && gatewayState !== "running") return false;

  const gatewayPlatforms = status.gateway_platforms;
  if (!gatewayPlatforms) return false;
  for (const [rawKey, info] of Object.entries(gatewayPlatforms)) {
    const trimmed = rawKey.trim().toLowerCase();
    const colonIdx = trimmed.lastIndexOf(":");
    let bareKey: string;
    if (colonIdx >= 0) {
      if (trimmed.slice(0, colonIdx) !== normalizedProfile) continue;
      bareKey = trimmed.slice(colonIdx + 1).trim();
    } else {
      bareKey = trimmed;
    }
    const mappedPath = IM_PLATFORM_PATH_BY_KEY[bareKey];
    if (!mappedPath || mappedPath !== subPath) continue;
    if (isStaleStatusPlatformRecord(info, status)) continue;
    if (platformHealthTone(info?.state) === "ok") return true;
  }
  return false;
}

function MemoryPendingBadgeFromQuery({ testId }: { testId: string }) {
  const pendingMemorySummary = useMemoryPendingSummary();
  const count = pendingMemorySummary.data?.pendingCount ?? 0;
  if (count <= 0) return null;
  return (
    <span className={s.itemBadge} data-testid={testId} aria-label={`${count} 条待审记忆`}>
      {count > 99 ? "99+" : count}
    </span>
  );
}

function SubItemLink({
  sub,
  active,
  getPrefetchHandlers,
  titleOverride,
  trailing,
}: {
  sub: CapabilitySubItem;
  active: boolean;
  getPrefetchHandlers: ReturnType<typeof useRoutePrefetchHandlers>;
  titleOverride?: string;
  trailing?: ReactNode;
}) {
  const SubIcon = sub.icon;
  return (
    <Link
      to={sub.path}
      className={s.subItem}
      data-active={active ? "true" : undefined}
      aria-current={active ? "page" : undefined}
      title={titleOverride ?? sub.title ?? sub.label}
      {...getPrefetchHandlers(prefetchPathOf(sub.path))}
    >
      <span
        className={s.subItemIcon}
        data-brand-icon={sub.imBrand ? "true" : undefined}
        aria-hidden="true"
      >
        {sub.imBrand ? (
          <ImPlatformIcon platform={sub.imBrand} size={16} aria-hidden="true" />
        ) : SubIcon ? (
          <SubIcon size={16} aria-hidden="true" />
        ) : null}
      </span>
      <span className={s.subItemLabel}>{sub.label}</span>
      {trailing}
    </Link>
  );
}

function SupportedMemorySubtree({
  items,
  pathname,
  search,
  getPrefetchHandlers,
}: {
  items: readonly CapabilitySubItem[];
  pathname: string;
  search: string;
  getPrefetchHandlers: ReturnType<typeof useRoutePrefetchHandlers>;
}) {
  const supported = useSupportedMemoryProviders();
  const isDesktop = runtime.platform === "tauri";
  const visible = items.filter(
    (sub) =>
      (!sub.desktopOnly || isDesktop) &&
      (!sub.provider || supported.includes(sub.provider)),
  );
  return (
    <div className={s.subList} data-testid="sidebar-subtree-memory">
      {visible.map((sub) => {
        const active = sub.matches ? sub.matches(pathname, search) : isRoute(pathname, sub.path);
        return (
          <SubItemLink
            key={sub.path}
            sub={sub}
            active={active}
            getPrefetchHandlers={getPrefetchHandlers}
            trailing={
              sub.path === "/memory" ? (
                <MemoryPendingBadgeFromQuery testId="sidebar-memory-sub-pending-badge" />
              ) : null
            }
          />
        );
      })}
    </div>
  );
}

function SupportedImSubtree({
  items,
  pathname,
  search,
  getPrefetchHandlers,
}: {
  items: readonly CapabilitySubItem[];
  pathname: string;
  search: string;
  getPrefetchHandlers: ReturnType<typeof useRoutePrefetchHandlers>;
}) {
  const capabilities = useImPlatformCapabilities();
  const activeProfile = useActiveProfileName();
  const { data: status } = useStatus();
  const platformsQuery = useMessagingPlatforms();
  const isRemote = runtime.isRemote();
  const visible = items.filter((sub) => !sub.capabilityKey || Boolean(capabilities?.[sub.capabilityKey]));
  return (
    <div className={s.subList} data-testid="sidebar-subtree-im">
      {visible.map((sub) => {
        const active = sub.matches ? sub.matches(pathname, search) : isRoute(pathname, sub.path);
        const connected = isImPlatformConnected({
          status,
          platforms: platformsQuery.data,
          platformsQueryIsError: platformsQuery.isError,
          subPath: sub.path,
          activeProfile,
          isRemote,
        });
        return (
          <SubItemLink
            key={sub.path}
            sub={sub}
            active={active}
            getPrefetchHandlers={getPrefetchHandlers}
            titleOverride={connected ? `${sub.title ?? sub.label} · 已连接` : undefined}
            trailing={
              connected && sub.imBrand ? (
                <span
                  className={s.subItemOnlineDot}
                  data-testid={`sidebar-im-online-dot-${sub.imBrand}`}
                  data-connected="true"
                  aria-hidden="true"
                  title={`${sub.label}已连接`}
                />
              ) : null
            }
          />
        );
      })}
    </div>
  );
}

function CapabilityNavItemRow({
  item,
  active,
  expanded,
  pinned,
  pathname,
  search,
  hasQueryClient,
  getPrefetchHandlers,
  onToggleSubtree,
  onContextMenu,
}: {
  item: CapabilityItem;
  active: boolean;
  expanded: boolean;
  pinned: boolean;
  pathname: string;
  search: string;
  hasQueryClient: boolean;
  getPrefetchHandlers: ReturnType<typeof useRoutePrefetchHandlers>;
  onToggleSubtree: (item: CapabilityItem, currentlyExpanded: boolean) => void;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const Icon = item.icon;
  const hasChildren = Boolean(item.children?.length);

  return (
    <div ref={groupRef} className={s.treeGroup}>
      <div
        ref={rowRef}
        className={s.itemRow}
        data-active={active ? "true" : undefined}
        data-branch-expanded={expanded ? "true" : undefined}
        onContextMenu={onContextMenu}
      >
        <Link
          to={item.path}
          className={s.item}
          data-sidebar-nav-item={item.path}
          data-active={active ? "true" : undefined}
          data-branch-expanded={expanded ? "true" : undefined}
          title={item.title ?? item.label}
          {...getPrefetchHandlers(item.path)}
        >
          <span className={s.itemIcon}>
            <Icon size={16} />
          </span>
          <span className={s.itemLabel}>{item.label}</span>
          {item.path === "/memory" && !expanded && hasQueryClient ? (
            <MemoryPendingBadgeFromQuery testId="sidebar-memory-pending-badge" />
          ) : null}
        </Link>

        {hasChildren ? (
          <button
            type="button"
            className={s.expandBtn}
            data-testid={item.shortcutId ? `sidebar-expand-${item.shortcutId}` : undefined}
            aria-label={expanded ? `收起${item.label}子菜单` : `展开${item.label}子菜单`}
            aria-expanded={expanded}
            onClick={() => onToggleSubtree(item, expanded)}
          >
            <CollapsibleChevron open={expanded} lockstep size={12} />
          </button>
        ) : null}

        {item.shortcutId ? (
          <SidebarPinButton shortcutId={item.shortcutId} label={item.label} pinned={pinned} />
        ) : null}
      </div>

      {hasChildren && item.children ? (
        <Collapsible open={expanded} mode="fold" progressTargetRef={groupRef} anchorRef={rowRef}>
          {item.path === "/memory" && hasQueryClient ? (
            <SupportedMemorySubtree
              items={item.children}
              pathname={pathname}
              search={search}
              getPrefetchHandlers={getPrefetchHandlers}
            />
          ) : item.shortcutId === "im" && hasQueryClient ? (
            <SupportedImSubtree
              items={item.children}
              pathname={pathname}
              search={search}
              getPrefetchHandlers={getPrefetchHandlers}
            />
          ) : (
            <div className={s.subList} data-testid={`sidebar-subtree-${item.shortcutId}`}>
              {item.children
                .filter(
                  (sub) =>
                    !sub.provider &&
                    !sub.capabilityKey &&
                    (!sub.desktopOnly || runtime.platform === "tauri"),
                )
                .map((sub) => {
                  const subActive = sub.matches
                    ? sub.matches(pathname, search)
                    : isRoute(pathname, sub.path);
                  return (
                    <SubItemLink
                      key={sub.path}
                      sub={sub}
                      active={subActive}
                      getPrefetchHandlers={getPrefetchHandlers}
                    />
                  );
                })}
            </div>
          )}
        </Collapsible>
      ) : null}
    </div>
  );
}

export function CapabilitySidebar() {
  const location = useLocation();
  const queryClient = useContext(QueryClientContext);
  const getPrefetchHandlers = useRoutePrefetchHandlers();
  const pinnedSet = usePinnedRailShortcutSet();
  const pinMenu = useSidebarPinContextMenu();
  const [manualExpanded, setManualExpanded] = useState<Partial<Record<string, boolean>>>({});

  const isActive = (item: CapabilityItem) =>
    item.matches ? item.matches(location.pathname) : isRoute(location.pathname, item.path);

  const prevBranchesRef = useRef<Record<string, boolean>>({});
  const activeBranchSignature = EXPANDABLE_CAPABILITY_ITEMS.map(
    (item) => `${item.path}:${isActive(item) ? "1" : "0"}`,
  ).join("|");

  // Auto-expand subtree whenever navigation enters any expandable branch.
  useEffect(() => {
    const prev = prevBranchesRef.current;
    const entering: string[] = [];
    const nextSnapshot: Record<string, boolean> = {};
    for (const item of EXPANDABLE_CAPABILITY_ITEMS) {
      const nowActive = item.matches
        ? item.matches(location.pathname)
        : isRoute(location.pathname, item.path);
      nextSnapshot[item.path] = nowActive;
      if (nowActive && prev[item.path] === false) entering.push(item.path);
    }
    prevBranchesRef.current = nextSnapshot;
    if (entering.length === 0) return;
    setManualExpanded((current) => {
      let changed = false;
      const next = { ...current };
      for (const path of entering) {
        if (path in next) {
          delete next[path];
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [activeBranchSignature, location.pathname]);

  const isSubtreeExpanded = (item: CapabilityItem, branchActive: boolean) =>
    item.children?.length ? (manualExpanded[item.path] ?? branchActive) : false;

  const toggleSubtree = (item: CapabilityItem, currentlyExpanded: boolean) => {
    setManualExpanded((prev) => ({ ...prev, [item.path]: !currentlyExpanded }));
  };

  return (
    <aside className={s.sidebar} aria-label="配置侧栏">
      <div className={s.scrollY}>
        {CAPABILITY_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label}</span>
            </div>
            {section.items.map((item) => {
              const active = isActive(item);
              const shortcutId = item.shortcutId;
              return (
                <CapabilityNavItemRow
                  key={item.path}
                  item={item}
                  active={active}
                  expanded={isSubtreeExpanded(item, active)}
                  pinned={shortcutId ? pinnedSet.has(shortcutId) : false}
                  pathname={location.pathname}
                  search={location.search}
                  hasQueryClient={Boolean(queryClient)}
                  getPrefetchHandlers={getPrefetchHandlers}
                  onToggleSubtree={toggleSubtree}
                  onContextMenu={
                    shortcutId
                      ? (event) => pinMenu.openMenu(shortcutId, item.label, event)
                      : undefined
                  }
                />
              );
            })}
          </section>
        ))}
      </div>
      <SidebarPinContextMenu menu={pinMenu.menu} pinnedSet={pinnedSet} onClose={pinMenu.closeMenu} />
    </aside>
  );
}
