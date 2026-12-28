import { Link, useLocation } from "react-router-dom";
import {
  AiBackupIcon,
  AiCodingAgentIcon,
  AiCronIcon,
  AiMcpIcon,
  AiMemoryIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSkillsIcon,
  DocImageIcon,
  DocTreeIcon,
  ImChatMultiIcon,
  ImNetworkIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { useRoutePrefetchHandlers } from "@/hooks/use-route-prefetch";
import {
  isBackupMigrationRoute,
  isMediaRoute,
  isModelsHubRoute,
  isProfilesPersonaRoute,
  isWebBrowserRoute,
} from "./config-hub-tabs";
import { isImRoute, isMemorySystemRoute } from "./use-active-top-tab";
import s from "./debug-sidebar.module.css";

interface CapabilityItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  shortcut?: string;
  title?: string;
  /** Optional custom route matcher for multi-tab hubs. */
  matches?: (pathname: string) => boolean;
}

export const CONFIG_ITEMS: readonly CapabilityItem[] = [
  {
    label: "能力总览",
    path: "/capabilities",
    icon: DocTreeIcon,
    title: "查看当前档案的核心能力就绪状态，点击直达对应配置页",
  },
  {
    label: "模型",
    path: "/models",
    icon: AiModelIcon,
    title: "管理主模型、账号订阅、辅助模型、上下文压缩与 MoA 多模型协作",
    matches: isModelsHubRoute,
  },
  {
    label: "联网与浏览器",
    path: "/web",
    icon: ImNetworkIcon,
    title: "配置网页搜索、正文提取后端与本地/云端浏览器自动化",
    matches: isWebBrowserRoute,
  },
  {
    label: "图像与语音",
    path: "/vision",
    icon: DocImageIcon,
    title: "配置图片理解（视觉分析）、图片生成服务与语音识别/朗读",
    matches: isMediaRoute,
  },
  {
    label: "记忆系统",
    path: "/memory",
    icon: AiMemoryIcon,
    title: "管理内置记忆（MEMORY.md / USER.md）与外置记忆后端",
    matches: isMemorySystemRoute,
  },
];

export const EXTENSION_ITEMS: readonly CapabilityItem[] = [
  { label: "技能", path: "/skills", icon: AiSkillsIcon },
  { label: "MCP", path: "/mcp", icon: AiMcpIcon },
  {
    label: "编程 Agent",
    path: "/coding-agents",
    icon: AiCodingAgentIcon,
    title: "检测本机的 Claude Code、Codex CLI，设置委派任务",
  },
  {
    label: "消息接入",
    path: "/im/feishu",
    icon: ImChatMultiIcon,
    title: "接入飞书、微信、钉钉、企业微信或 QQ，在聊天工具里和 Hermes 对话",
    matches: isImRoute,
  },
  { label: "定时任务", path: "/cron", icon: AiCronIcon },
];

export const BACKUP_ITEMS: readonly CapabilityItem[] = [
  {
    label: "档案与人格",
    path: "/profiles",
    icon: AiProfilesIcon,
    title: "管理多档案隔离配置，或从人格市场挑选与编辑 SOUL.md",
    matches: isProfilesPersonaRoute,
  },
  {
    label: "备份与迁移",
    path: "/backup",
    icon: AiBackupIcon,
    title: "导出/恢复当前档案备份，或从其他 Hermes 环境迁移配置",
    matches: isBackupMigrationRoute,
  },
];

export const CAPABILITY_SECTIONS: readonly {
  label: string;
  items: readonly CapabilityItem[];
}[] = [
  { label: "§021 · 模型与能力", items: CONFIG_ITEMS },
  { label: "§022 · 扩展与自动化", items: EXTENSION_ITEMS },
  { label: "§023 · 档案与数据", items: BACKUP_ITEMS },
];

export function CapabilitySidebar() {
  const location = useLocation();
  const getPrefetchHandlers = useRoutePrefetchHandlers();
  const pendingMemorySummary = useMemoryPendingSummary();
  const pendingMemoryCount = pendingMemorySummary.data?.pendingCount ?? 0;

  const isActive = (item: CapabilityItem) =>
    item.matches
      ? item.matches(location.pathname)
      : location.pathname === item.path || location.pathname.startsWith(item.path + "/");

  return (
    <aside className={s.sidebar} aria-label="配置侧栏">
      <div className={s.scrollY}>
        {CAPABILITY_SECTIONS.map((section) => (
          <section key={section.label} className={s.section}>
            <div className={s.label}>
              <span>{section.label.replace(/^§\d+ · /, "")}</span>
            </div>
            {section.items.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={s.item}
                  data-active={isActive(item) ? "true" : undefined}
                  title={item.title ?? item.label}
                  {...getPrefetchHandlers(item.path)}
                >
                  <span className={s.itemIcon}>
                    <Icon size={16} />
                  </span>
                  <span className={s.itemLabel}>{item.label}</span>
                  {item.path === "/memory" && pendingMemoryCount > 0 ? (
                    <span
                      className={s.itemBadge}
                      data-testid="sidebar-memory-pending-badge"
                      aria-label={`${pendingMemoryCount} 条待审记忆`}
                    >
                      {pendingMemoryCount > 99 ? "99+" : pendingMemoryCount}
                    </span>
                  ) : null}
                </Link>
              );
            })}
          </section>
        ))}
      </div>
    </aside>
  );
}
