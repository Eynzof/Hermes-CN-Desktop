import { Link, useLocation } from "react-router-dom";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  AiBackupIcon,
  AiCodingAgentIcon,
  AiCronIcon,
  AiMcpIcon,
  AiMemoryIcon,
  AiMigrationIcon,
  AiModelIcon,
  AiProfilesIcon,
  AiSkillsIcon,
  AiSoulIcon,
  AiTerminalIcon,
  AiVoiceIcon,
  ImChatMultiIcon,
  ImGatewayIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useMemoryPendingSummary } from "@/hooks/use-memory-pending";
import { prefetchSoul } from "@/hooks/use-soul";
import { isImRoute, isMemorySystemRoute } from "./use-active-top-tab";
import s from "./debug-sidebar.module.css";

interface CapabilityItem {
  label: string;
  path: string;
  icon: HermesIconComponent;
  shortcut?: string;
  title?: string;
  /** Optional custom route matcher for multi-tab hubs (IM / Memory). */
  matches?: (pathname: string) => boolean;
  // hover/聚焦时预取页面数据，点进去时已在缓存或在途
  prefetch?: (qc: QueryClient, profile: string) => void;
}

export const CONFIG_ITEMS: readonly CapabilityItem[] = [
  { label: "模型", path: "/models", icon: AiModelIcon },
  { label: "语音", path: "/voice", icon: AiVoiceIcon },
  {
    label: "档案",
    path: "/profiles",
    icon: AiProfilesIcon,
    title: "档案：每个档案有各自的配置、密钥、对话和技能",
  },
  { label: "技能", path: "/skills", icon: AiSkillsIcon },
  { label: "MCP", path: "/mcp", icon: AiMcpIcon },
  {
    label: "消息接入",
    path: "/im/feishu",
    icon: ImChatMultiIcon,
    title: "接入飞书、微信、钉钉、企业微信或 QQ，在聊天工具里和 Hermes 对话",
    matches: isImRoute,
  },
  {
    label: "后台服务",
    path: "/background",
    icon: ImGatewayIcon,
    title: "后台任务、IM 网关保活、开机自启与防休眠设置",
  },
  {
    label: "记忆系统",
    path: "/memory",
    icon: AiMemoryIcon,
    title: "管理内置记忆（MEMORY.md / USER.md）与外置记忆后端",
    matches: isMemorySystemRoute,
  },
  { label: "终端", path: "/console", icon: AiTerminalIcon, title: "终端：直接运行 Hermes 命令" },
  {
    label: "人格",
    path: "/soul",
    icon: AiSoulIcon,
    title: "从人格市场挑选人格，或自己编辑 SOUL.md",
    prefetch: prefetchSoul,
  },
  {
    label: "编程 Agent",
    path: "/coding-agents",
    icon: AiCodingAgentIcon,
    title: "检测本机的 Claude Code、Codex CLI，设置委派任务",
  },
];

export const BACKUP_ITEMS: readonly CapabilityItem[] = [
  { label: "备份恢复", path: "/backup", icon: AiBackupIcon },
  { label: "配置迁移", path: "/config-migration", icon: AiMigrationIcon, shortcut: "/migration" },
];

const AUTOMATION_ITEMS: readonly CapabilityItem[] = [
  { label: "定时任务", path: "/cron", icon: AiCronIcon },
];

export const CAPABILITY_SECTIONS: readonly {
  label: string;
  items: readonly CapabilityItem[];
}[] = [
  { label: "§021 · 配置", items: CONFIG_ITEMS },
  { label: "§022 · 自动化", items: AUTOMATION_ITEMS },
  { label: "§023 · 备份与恢复", items: BACKUP_ITEMS },
];

export function CapabilitySidebar() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const profile = useActiveProfileName();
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
              const onPrefetch = item.prefetch
                ? () => item.prefetch!(queryClient, profile)
                : undefined;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={s.item}
                  data-active={isActive(item) ? "true" : undefined}
                  title={item.title ?? item.label}
                  onMouseEnter={onPrefetch}
                  onFocus={onPrefetch}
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
