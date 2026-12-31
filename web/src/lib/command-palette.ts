import { type KeyActionId } from "./keymap";
import type { ArtifactSummary, FsEntry, SessionSummary, SkillInfo } from "@hermes/protocol";
import {
  buildDemoModeCommand,
  CAPABILITY_PALETTE_COMMANDS,
  SYSTEM_PALETTE_COMMANDS,
} from "./command-palette-capability-commands";
import { resolveSkillOrigin } from "@/lib/skill-origin";
import { sessionDisplayTitle } from "@/lib/session-title";
import { stripMarkdownPreview } from "@/lib/strip-markdown-preview";
import { ARTIFACT_KIND_LABELS } from "@/components/artifacts/artifact-meta";
import { sessionRoute } from "@/lib/session-profile";
import { scopedSessionKey } from "@/lib/session-key";
import { MOBILE_ORIGIN_LABEL, getSourceMeta, isImSession, isMobileSession } from "@/lib/source-meta";
import { translateCategory, translateSkill } from "@/lib/skill-translations";
import { folderNewChatRoute, type SessionFolder } from "@/lib/session-folders";
import type { WorkspaceProject } from "@/lib/workspaces";

export type CommandPaletteGroupId =
  | "commands"
  | "artifacts"
  | "sessions"
  | "folders"
  | "projects"
  | "skills"
  | "files";

export type CommandPaletteIconKey =
  | "about"
  | "agents"
  | "analytics"
  | "artifact"
  | "background"
  | "backup"
  | "codingAgents"
  | "config"
  | "connection"
  | "console"
  | "cron"
  | "debug"
  | "demo"
  | "demoExit"
  | "env"
  | "externalMemory"
  | "file"
  | "folder"
  | "group"
  | "guide"
  | "health"
  | "history"
  | "kanban"
  | "kernel"
  | "logs"
  | "mcp"
  | "memory"
  | "migration"
  | "mobile"
  | "models"
  | "new"
  | "notifications"
  | "palette"
  | "plugins"
  | "profiles"
  | "project"
  | "restart"
  | "security"
  | "settings"
  | "skill"
  | "soul"
  | "subscriptions"
  | "updates"
  | "voice"
  | "wiki";

export type CommandPaletteAction =
  | { type: "navigate"; to: string }
  | { type: "open-path"; path: string; fallbackTo?: string }
  | { type: "action"; actionId: "show-shortcuts" | "restart-gateway" | "enter-demo-mode" | "exit-demo-mode" };

export interface CommandPaletteItem {
  shortcut?: KeyActionId;
  id: string;
  group: CommandPaletteGroupId;
  label: string;
  subtitle?: string;
  keywords?: string[];
  icon: CommandPaletteIconKey;
  action: CommandPaletteAction;
  /** Session ID when navigating to a conversation (syncs activeSessionIdAtom). */
  sessionId?: string;
  /** Owning profile slug for session items (prevents cross-profile same-ID collisions). */
  sessionProfile?: string;
  /** Backend FTS5 match metadata for highlighted snippets and in-page find deep-linking. */
  ftsHitSessionId?: string;
  isFtsHit?: boolean;
  ftsSnippet?: string;
  moreInChat?: number;
  matchQuery?: string;
  /** Empty-query entries. Static commands and recent dynamic entities use this. */
  defaultVisible?: boolean;
  /** Lower values sort first inside a group for empty-query and equal-score matches. */
  priority?: number;
}

export interface CommandPaletteGroup {
  id: CommandPaletteGroupId;
  label: string;
  items: CommandPaletteItem[];
}

export interface CommandPaletteFilterResult {
  groups: CommandPaletteGroup[];
  totalMatches: number;
}

export interface CommandPaletteFileCandidate {
  entry: FsEntry;
  projectPath: string;
  projectName: string;
}

interface BuildCommandPaletteItemsInput {
  sessions?: readonly SessionSummary[] | null;
  activeProfile?: string;
  resolveProfileLabel?: (profile: string) => string;
  folders?: readonly SessionFolder[] | null;
  projects?: readonly WorkspaceProject[] | null;
  skills?: readonly SkillInfo[] | null;
  files?: readonly CommandPaletteFileCandidate[] | null;
  artifacts?: readonly ArtifactSummary[] | null;
  demoActive?: boolean;
}

interface FilterOptions {
  maxPerGroup?: number;
}

const GROUP_ORDER: CommandPaletteGroupId[] = ["commands", "artifacts", "sessions", "folders", "projects", "skills", "files"];

export const COMMAND_PALETTE_GROUP_LABELS: Record<CommandPaletteGroupId, string> = {
  commands: "命令",
  artifacts: "产物库",
  sessions: "对话",
  folders: "文件夹",
  projects: "项目",
  skills: "技能",
  files: "文件",
};

export const COMMAND_PALETTE_COMMANDS: readonly CommandPaletteItem[] = [
  {
    id: "command-guide",
    group: "commands",
    label: "新手指南",
    subtitle: "了解 Hermes 的核心功能与上手步骤",
    keywords: ["/guide", "guide", "onboarding", "help", "新手", "引导", "教程", "怎么用", "上手"],
    icon: "guide",
    action: { type: "navigate", to: "/guide?replay=1" },
    defaultVisible: true,
    priority: 0,
  },
  buildDemoModeCommand(false),
  {
    id: "command-shortcuts",
    group: "commands",
    label: "打开快捷键速查表",
    keywords: ["快捷键", "速查表", "shortcut", "shortcuts", "keyboard"],
    icon: "settings",
    action: { type: "action", actionId: "show-shortcuts" },
    shortcut: "nav.shortcuts-cheatsheet",
    defaultVisible: true,
    priority: 4,
  },
  {
    id: "command-new-session",
    shortcut: "nav.new-chat",
    group: "commands",
    label: "新建对话",
    subtitle: "回到工作台，开始新对话",
    keywords: ["/", "new", "chat", "session", "task", "compose", "新任务", "新对话", "新会话"],
    icon: "new",
    action: { type: "navigate", to: "/" },
    defaultVisible: true,
    priority: 0,
  },
  {
    id: "command-history",
    group: "commands",
    label: "对话历史",
    subtitle: "搜索、筛选、归档和管理全部对话（含手机端与消息平台）",
    keywords: [
      "/history", "history", "sessions", "archive", "chat", "conversation", "历史", "会话", "对话",
      "手机", "手机端", "消息平台", "飞书", "微信", "QQ", "钉钉", "企业微信", "mobile", "im",
    ],
    icon: "history",
    action: { type: "navigate", to: "/history" },
    defaultVisible: true,
    priority: 1,
  },
  {
    id: "command-projects",
    group: "commands",
    label: "项目",
    subtitle: "查看和管理已添加的项目工作区",
    keywords: ["/projects", "project", "workspace", "folder", "cwd", "工作区", "目录"],
    icon: "project",
    action: { type: "navigate", to: "/projects" },
    defaultVisible: true,
    priority: 2,
  },
  {
    id: "command-kanban",
    shortcut: "nav.kanban",
    group: "commands",
    label: "看板",
    subtitle: "查看分配给智能体的任务进度",
    keywords: ["/kanban", "kanban", "board", "tasks", "agents", "看板", "任务板", "调度"],
    icon: "kanban",
    action: { type: "navigate", to: "/kanban" },
    defaultVisible: true,
    priority: 3,
  },
  {
    id: "command-artifacts",
    shortcut: "nav.artifacts",
    group: "commands",
    label: "产物库",
    subtitle: "浏览、搜索和预览网页、幻灯片、文档与代码产物",
    keywords: ["/artifacts", "artifacts", "artifact", "slides", "page", "svg", "report", "产物", "产物库", "幻灯片", "报告"],
    icon: "artifact",
    action: { type: "navigate", to: "/artifacts" },
    defaultVisible: true,
    priority: 3,
  },
  {
    id: "command-artifact-sandbox-offline",
    group: "commands",
    label: "HTML 预览禁止联网",
    subtitle: "安全与隐私 · 控制 HTML 预览是否禁止访问外部网络",
    keywords: [
      "/security#artifact-sandbox", "artifact", "sandbox", "offline", "csp", "security",
      "沙箱", "纯离线", "离线模式", "产物安全", "安全与隐私", "HTML 产物沙箱纯离线模式",
    ],
    icon: "security",
    action: { type: "navigate", to: "/security#artifact-sandbox" },
    priority: 13,
  },
  {
    id: "command-kanban-new-task",
    group: "commands",
    label: "看板：新建任务",
    subtitle: "看板 · 在分诊列新建一张任务卡片",
    keywords: ["/kanban", "kanban", "task", "new", "create", "triage", "看板", "新建任务"],
    icon: "kanban",
    action: { type: "navigate", to: "/kanban?new=triage" },
    priority: 3,
  },
  {
    id: "command-agents",
    shortcut: "nav.agents",
    group: "commands",
    label: "智能体",
    subtitle: "管理智能体名册、人格与常驻对话",
    keywords: ["/agents", "agents", "agent", "bot", "bots", "roster", "智能体", "机器人", "名册", "常驻对话"],
    icon: "agents",
    action: { type: "navigate", to: "/agents" },
    defaultVisible: true,
    priority: 3,
  },
  {
    id: "command-groups",
    shortcut: "nav.groups",
    group: "commands",
    label: "群聊",
    subtitle: "把多个智能体拉进群聊一起讨论",
    keywords: ["/groups", "group", "groups", "group chat", "room", "bot", "群聊", "群", "多人", "多智能体"],
    icon: "group",
    action: { type: "navigate", to: "/groups" },
    priority: 3,
  },
  {
    id: "command-skills",
    group: "commands",
    label: "技能",
    subtitle: "查看、启用或停用内置与自定义技能",
    keywords: ["/skills", "skills", "tools", "skill", "能力", "技能"],
    icon: "skill",
    action: { type: "navigate", to: "/skills" },
    defaultVisible: true,
    priority: 4,
  },
  ...CAPABILITY_PALETTE_COMMANDS,
  {
    id: "command-models",
    group: "commands",
    label: "主模型",
    subtitle: "模型 · API Key、自定义中转与本地部署模型",
    keywords: ["/models", "models", "provider", "llm", "ai", "api key", "模型", "主模型", "模型配置", "供应商", "服务商"],
    icon: "models",
    action: { type: "navigate", to: "/models" },
    defaultVisible: true,
    priority: 5,
  },
  {
    id: "command-subscriptions",
    group: "commands",
    label: "账号订阅",
    subtitle: "模型 · 管理 Google AI Ultra、ChatGPT / Codex、Grok、Nous 等订阅登录",
    keywords: ["/subscriptions", "subscriptions", "oauth", "chatgpt", "codex", "google", "ultra", "gemini", "grok", "nous", "订阅", "账号", "订阅账号", "账号订阅"],
    icon: "subscriptions",
    action: { type: "navigate", to: "/subscriptions" },
    defaultVisible: true,
    priority: 5,
  },
  {
    id: "command-mcp",
    group: "commands",
    label: "MCP 服务",
    subtitle: "添加和管理外部 MCP 工具服务",
    keywords: ["/mcp", "mcp", "server", "tool", "工具", "服务"],
    icon: "mcp",
    action: { type: "navigate", to: "/mcp" },
    defaultVisible: true,
    priority: 6,
  },
  {
    id: "command-profiles",
    group: "commands",
    label: "档案管理",
    subtitle: "档案与人格 · 管理和切换独立档案",
    keywords: ["/profiles", "profiles", "profile", "environment", "配置档", "档案", "档案管理"],
    icon: "profiles",
    action: { type: "navigate", to: "/profiles" },
    defaultVisible: true,
    priority: 7,
  },
  {
    id: "command-cron",
    group: "commands",
    label: "定时任务",
    subtitle: "查看和管理定时自动化任务",
    keywords: ["/cron", "cron", "schedule", "automation", "job", "定时", "自动化"],
    icon: "cron",
    action: { type: "navigate", to: "/cron" },
    defaultVisible: true,
    priority: 8,
  },
  {
    id: "command-health",
    group: "commands",
    label: "健康检查",
    subtitle: "观测与诊断 · 内核、模型、环境和扩展的运行状态",
    keywords: ["/health", "health", "status", "dashboard", "diagnostics", "检查", "状态", "观测与诊断"],
    icon: "health",
    action: { type: "navigate", to: "/health" },
    defaultVisible: true,
    priority: 9,
  },
  {
    id: "command-background",
    group: "commands",
    label: "后台服务",
    subtitle: "引擎与连接 · 后台常驻、消息网关保活、开机自启与防休眠",
    keywords: [
      "/background", "background", "daemon", "tray", "gateway", "im", "cron", "autostart",
      "sleep", "wake", "后台", "后台服务", "托盘", "常驻", "保活", "消息网关", "消息平台",
      "防休眠", "开机自启", "唤醒", "引擎与连接",
    ],
    icon: "background",
    action: { type: "navigate", to: "/background" },
    defaultVisible: true,
    priority: 9,
  },
  ...SYSTEM_PALETTE_COMMANDS,
];

function cleanText(value: string | null | undefined): string {
  return (value ?? "").trim();
}

function normalizeSearch(value: string): string {
  return value.trim().toLowerCase();
}

function lastActivitySec(session: SessionSummary): number {
  return session.last_active ?? session.ended_at ?? session.started_at;
}

function searchHaystack(item: CommandPaletteItem): string[] {
  return [
    item.label,
    item.subtitle ?? "",
    item.id,
    ...(item.keywords ?? []),
  ].map((value) => value.toLowerCase());
}

function isSubsequence(query: string, value: string): boolean {
  if (!query) return true;
  let cursor = 0;
  for (const char of value) {
    if (char === query[cursor]) cursor += 1;
    if (cursor === query.length) return true;
  }
  return false;
}

export function commandPaletteItemScore(item: CommandPaletteItem, query: string): number | null {
  const q = normalizeSearch(query);
  if (!q) return item.defaultVisible ? item.priority ?? 0 : null;

  const haystack = searchHaystack(item);
  let best: number | null = null;
  for (const value of haystack) {
    let score: number | null = null;
    if (value === q) score = 0;
    else if (value.startsWith(q)) score = 10;
    else if (value.includes(q)) score = 20;
    else if (isSubsequence(q, value)) score = 80;
    if (score !== null) best = best === null ? score : Math.min(best, score);
  }
  return best;
}

function makeNavigateItem(
  item: Omit<CommandPaletteItem, "action"> & { to: string },
): CommandPaletteItem {
  const { to, ...rest } = item;
  return { ...rest, action: { type: "navigate", to } };
}

function buildSessionItems(
  sessions: readonly SessionSummary[],
  activeProfile?: string,
  resolveProfileLabel?: (profile: string) => string,
): CommandPaletteItem[] {
  return [...sessions]
    .sort((a, b) => lastActivitySec(b) - lastActivitySec(a))
    .slice(0, 200)
    .map((session, index) => {
      const title = sessionDisplayTitle(session);
      const model = cleanText(session.model);
      const preview = stripMarkdownPreview(session.preview) || cleanText(session.preview);
      const owner = session.profile?.trim() || activeProfile || "";
      const crossProfile = Boolean(owner && activeProfile && owner !== activeProfile);
      const profileLabel = crossProfile ? (resolveProfileLabel ? resolveProfileLabel(owner) : owner) : "";
      const sourceMeta = getSourceMeta(session.source);
      const channelLabel = isImSession(session) ? sourceMeta.label : "";
      const mobileLabel = isMobileSession(session) ? MOBILE_ORIGIN_LABEL : "";
      const key = scopedSessionKey({ id: session.id, profile: owner || undefined });
      return makeNavigateItem({
        id: `session-${key}`,
        sessionId: session.id,
        sessionProfile: owner || undefined,
        group: "sessions",
        label: title,
        subtitle: [
          profileLabel,
          channelLabel,
          mobileLabel,
          model || (!profileLabel && !channelLabel && !mobileLabel ? "对话" : ""),
          preview,
        ].filter(Boolean).join(" · "),
        keywords: [
          session.id, owner, profileLabel, sourceMeta.label, session.source ?? "", mobileLabel,
          title, preview, model, "session", "chat", "conversation", "会话", "对话",
        ].filter(Boolean),
        icon: "history",
        to: sessionRoute(session.id, session.profile),
        defaultVisible: index < 5,
        priority: index,
      });
    });
}

function buildFolderItems(folders: readonly SessionFolder[]): CommandPaletteItem[] {
  return [...folders]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 100)
    .map((folder, index) =>
      makeNavigateItem({
        id: `folder-${folder.id}`,
        group: "folders",
        label: folder.name,
        subtitle: folder.defaultCwd
          ? `文件夹 · ${folder.defaultCwd}`
          : "文件夹 · 在此新建对话",
        keywords: [
          folder.name,
          folder.defaultCwd ?? "",
          "folder",
          "virtual folder",
          "文件夹",
          "虚拟文件夹",
        ].filter(Boolean),
        icon: "folder",
        to: folderNewChatRoute(folder),
        defaultVisible: index < 5,
        priority: index,
      }),
    );
}

function buildProjectItems(projects: readonly WorkspaceProject[]): CommandPaletteItem[] {
  return [...projects]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 100)
    .map((project, index) => makeNavigateItem({
      id: `project-${project.id}`,
      group: "projects",
      label: project.name,
      subtitle: project.path || "还没有文件夹",
      keywords: [project.name, ...project.folders, "project", "workspace", "folder", "项目", "工作区"],
      icon: "project",
      to: `/projects/${encodeURIComponent(project.id)}`,
      defaultVisible: index < 5,
      priority: index,
    }));
}

function buildSkillItems(skills: readonly SkillInfo[]): CommandPaletteItem[] {
  return [...skills]
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name))
    .map((skill, index) => {
      const translated = translateSkill(skill.name, skill.description);
      const category = translateCategory(skill.category);
      const origin = resolveSkillOrigin(skill);
      return makeNavigateItem({
        id: `skill-${skill.name}`,
        group: "skills",
        label: translated.displayName,
        subtitle: `${skill.enabled ? "已启用" : "未启用"} · ${category} · /${skill.name}`,
        keywords: [
          skill.name,
          `/${skill.name}`,
          skill.description,
          translated.displayName,
          translated.description,
          category,
          origin,
          "skill",
          "skills",
          "工具",
          "技能",
        ].filter(Boolean),
        icon: "skill",
        to: `/skills?skill=${encodeURIComponent(skill.name)}`,
        priority: index,
      });
    });
}

export function buildFileItems(files: readonly CommandPaletteFileCandidate[]): CommandPaletteItem[] {
  return files.map(({ entry, projectPath, projectName }, index) => ({
    id: `file-${entry.path}`,
    group: "files",
    label: entry.name,
    subtitle: `${projectName} · ${entry.path}`,
    keywords: [entry.name, entry.path, projectName, projectPath, entry.is_dir ? "directory folder 目录 文件夹" : "file 文件"],
    icon: entry.is_dir ? "folder" : "file",
    action: {
      type: "open-path",
      path: entry.path,
      fallbackTo: `/projects/${encodeURIComponent(projectPath)}`,
    },
    priority: index,
  }));
}

export function buildArtifactItems(artifacts: readonly ArtifactSummary[]): CommandPaletteItem[] {
  return [...artifacts]
    .slice(0, 50)
    .map((artifact, index) =>
      makeNavigateItem({
        id: `artifact-${artifact.slug}`,
        group: "artifacts",
        label: artifact.title,
        subtitle: [
          ARTIFACT_KIND_LABELS[artifact.kind] ?? artifact.kind,
          `v${artifact.current_version}`,
          artifact.project || artifact.entry_file,
          artifact.summary ? stripMarkdownPreview(artifact.summary, 48) : "",
        ]
          .filter(Boolean)
          .join(" · "),
        keywords: [
          artifact.slug,
          artifact.title,
          artifact.kind,
          artifact.entry_file,
          artifact.project ?? "",
          artifact.summary ?? "",
          artifact.session_title ?? "",
          "artifact",
          "产物",
        ].filter(Boolean),
        icon: "artifact",
        to: `/artifacts?slug=${encodeURIComponent(artifact.slug)}`,
        defaultVisible: index < 4,
        priority: index,
      }),
    );
}

export function buildCommandPaletteItems({
  sessions,
  activeProfile,
  resolveProfileLabel,
  folders,
  projects,
  skills,
  files,
  artifacts,
  demoActive,
}: BuildCommandPaletteItemsInput): CommandPaletteItem[] {
  const commands = demoActive
    ? COMMAND_PALETTE_COMMANDS.map((item) =>
        item.id === "command-demo-mode" ? buildDemoModeCommand(true) : item,
      )
    : COMMAND_PALETTE_COMMANDS;
  return [
    ...commands,
    ...buildArtifactItems(artifacts ?? []),
    ...buildSessionItems(sessions ?? [], activeProfile, resolveProfileLabel),
    ...buildFolderItems(folders ?? []),
    ...buildProjectItems(projects ?? []),
    ...buildSkillItems(skills ?? []),
    ...buildFileItems(files ?? []),
  ];
}

export function filterCommandPaletteResult(
  items: readonly CommandPaletteItem[],
  query: string,
  options: FilterOptions = {},
): CommandPaletteFilterResult {
  const maxPerGroup = options.maxPerGroup ?? 8;
  const scored = items.flatMap((item, index) => {
    const score = commandPaletteItemScore(item, query);
    return score === null ? [] : [{ item, index, score }];
  });

  const byGroup = new Map<CommandPaletteGroupId, typeof scored>();
  for (const entry of scored) {
    const group = byGroup.get(entry.item.group) ?? [];
    group.push(entry);
    byGroup.set(entry.item.group, group);
  }

  let totalMatches = 0;
  const groups = GROUP_ORDER.flatMap((id) => {
    const group = byGroup.get(id);
    if (!group?.length) return [];
    totalMatches += group.length;
    const itemsForGroup = group
      .sort((a, b) => a.score - b.score || (a.item.priority ?? a.index) - (b.item.priority ?? b.index))
      .slice(0, maxPerGroup)
      .map((entry) => entry.item);
    return [{ id, label: COMMAND_PALETTE_GROUP_LABELS[id], items: itemsForGroup }];
  });

  return { groups, totalMatches };
}

export function filterCommandPaletteGroups(
  items: readonly CommandPaletteItem[],
  query: string,
  options: FilterOptions = {},
): CommandPaletteGroup[] {
  return filterCommandPaletteResult(items, query, options).groups;
}

export function shouldLoadCommandPaletteFiles(query: string): boolean {
  return normalizeSearch(query).length >= 2;
}
