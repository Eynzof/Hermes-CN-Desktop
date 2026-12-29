import type { ArtifactSummary, FsEntry, SessionSummary, SkillInfo } from "@hermes/protocol";
import { CAPABILITY_PALETTE_COMMANDS } from "./command-palette-capability-commands";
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
  | "wanderMemory"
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
  | "models"
  | "new"
  | "notifications"
  | "palette"
  | "profiles"
  | "project"
  | "security"
  | "settings"
  | "skill"
  | "soul"
  | "subscriptions"
  | "updates"
  | "voice"
  | "wanderMemory";

export type CommandPaletteAction =
  | { type: "navigate"; to: string }
  | { type: "open-path"; path: string; fallbackTo?: string };

export interface CommandPaletteItem {
  id: string;
  group: CommandPaletteGroupId;
  label: string;
  subtitle?: string;
  keywords?: string[];
  icon: CommandPaletteIconKey;
  action: CommandPaletteAction;
  /** Session ID when navigating to a conversation (syncs activeSessionIdAtom). */
  sessionId?: string;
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
}

interface FilterOptions {
  maxPerGroup?: number;
}

const GROUP_ORDER: CommandPaletteGroupId[] = ["commands", "artifacts", "wanderMemory", "sessions", "folders", "projects", "skills", "files"];

export const COMMAND_PALETTE_GROUP_LABELS: Record<CommandPaletteGroupId, string> = {
  commands: "命令",
  artifacts: "产物库",
  wanderMemory: "Wander 记忆",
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
    subtitle: "3 步了解 Hermes 是什么以及怎么使用",
    keywords: ["guide", "onboarding", "help", "新手", "引导", "教程", "怎么用", "上手"],
    icon: "guide",
    action: { type: "navigate", to: "/guide?replay=1" },
    defaultVisible: true,
    priority: 0,
  },
  {
    id: "command-new-session",
    group: "commands",
    label: "新建对话",
    subtitle: "回到工作台，开始新对话",
    keywords: ["new", "chat", "session", "task", "compose", "新任务", "新会话"],
    icon: "new",
    action: { type: "navigate", to: "/" },
    defaultVisible: true,
    priority: 0,
  },
  {
    id: "command-history",
    group: "commands",
    label: "对话历史",
    subtitle: "/history · 搜索、归档和管理对话",
    keywords: ["history", "sessions", "archive", "chat", "conversation", "历史", "会话"],
    icon: "history",
    action: { type: "navigate", to: "/history" },
    defaultVisible: true,
    priority: 1,
  },
  {
    id: "command-projects",
    group: "commands",
    label: "项目",
    subtitle: "/projects · 查看已添加的项目",
    keywords: ["project", "workspace", "folder", "cwd", "工作区", "目录"],
    icon: "project",
    action: { type: "navigate", to: "/projects" },
    defaultVisible: true,
    priority: 2,
  },
  {
    id: "command-kanban",
    group: "commands",
    label: "看板",
    subtitle: "/kanban · 看哪些任务交给了哪个智能体、进行到哪一步",
    keywords: ["kanban", "board", "tasks", "agents", "看板", "任务板", "调度"],
    icon: "kanban",
    action: { type: "navigate", to: "/kanban" },
    defaultVisible: true,
    priority: 3,
  },
  {
    id: "command-artifacts",
    group: "commands",
    label: "产物库",
    subtitle: "/artifacts · 浏览、搜索和预览页面、幻灯片、文档与代码产物",
    keywords: ["artifacts", "artifact", "slides", "page", "svg", "report", "产物", "产物库", "幻灯片", "报告"],
    icon: "artifact",
    action: { type: "navigate", to: "/artifacts" },
    defaultVisible: true,
    priority: 3,
  },
  {
    id: "command-artifact-sandbox-offline",
    group: "commands",
    label: "HTML 产物沙箱纯离线模式",
    subtitle: "/security#artifact-sandbox · 切换 HTML 产物沙箱是否禁止外链 CDN",
    keywords: ["artifact", "sandbox", "offline", "csp", "security", "沙箱", "纯离线", "离线模式", "产物安全", "安全与隐私"],
    icon: "security",
    action: { type: "navigate", to: "/security#artifact-sandbox" },
    priority: 13,
  },
  {
    id: "command-kanban-new-task",
    group: "commands",
    label: "看板：新建任务",
    subtitle: "/kanban · 在分诊列新建一张卡片",
    keywords: ["kanban", "task", "new", "create", "triage", "看板", "新建任务"],
    icon: "kanban",
    action: { type: "navigate", to: "/kanban?new=triage" },
    priority: 3,
  },
  {
    id: "command-agents",
    group: "commands",
    label: "智能体",
    subtitle: "/agents · 管理智能体名册、人设与常驻对话",
    keywords: ["agents", "agent", "bot", "bots", "roster", "智能体", "机器人", "名册", "常驻对话"],
    icon: "agents",
    action: { type: "navigate", to: "/agents" },
    defaultVisible: true,
    priority: 3,
  },
  {
    id: "command-groups",
    group: "commands",
    label: "群聊",
    subtitle: "/groups · 把几个身份拉进一个群一起讨论",
    keywords: ["group", "groups", "group chat", "room", "bot", "群聊", "群", "多人", "多身份"],
    icon: "group",
    action: { type: "navigate", to: "/groups" },
    priority: 3,
  },
  {
    id: "command-skills",
    group: "commands",
    label: "技能",
    subtitle: "/skills · 查看、启用或停用技能",
    keywords: ["skills", "tools", "skill", "能力", "技能"],
    icon: "skill",
    action: { type: "navigate", to: "/skills" },
    defaultVisible: true,
    priority: 4,
  },
  ...CAPABILITY_PALETTE_COMMANDS,
  {
    id: "command-models",
    group: "commands",
    label: "模型配置",
    subtitle: "/models · API Key、自定义中转与本地部署模型",
    keywords: ["models", "provider", "llm", "ai", "api key", "模型", "供应商"],
    icon: "models",
    action: { type: "navigate", to: "/models" },
    defaultVisible: true,
    priority: 5,
  },
  {
    id: "command-subscriptions",
    group: "commands",
    label: "订阅账号",
    subtitle: "/subscriptions · 管理 Google AI Ultra、ChatGPT / Codex、Grok、Nous 等账号订阅",
    keywords: ["subscriptions", "oauth", "chatgpt", "codex", "google", "ultra", "gemini", "grok", "nous", "订阅", "账号"],
    icon: "subscriptions",
    action: { type: "navigate", to: "/subscriptions" },
    defaultVisible: true,
    priority: 5,
  },
  {
    id: "command-mcp",
    group: "commands",
    label: "MCP 服务",
    subtitle: "/mcp · 添加和管理 MCP 服务",
    keywords: ["mcp", "server", "tool", "工具", "服务"],
    icon: "mcp",
    action: { type: "navigate", to: "/mcp" },
    defaultVisible: true,
    priority: 6,
  },
  {
    id: "command-profiles",
    group: "commands",
    label: "档案",
    subtitle: "/profiles · 管理和切换档案",
    keywords: ["profiles", "profile", "environment", "配置档", "档案"],
    icon: "profiles",
    action: { type: "navigate", to: "/profiles" },
    defaultVisible: true,
    priority: 7,
  },
  {
    id: "command-cron",
    group: "commands",
    label: "定时任务",
    subtitle: "/cron · 查看和管理定时任务",
    keywords: ["cron", "schedule", "automation", "job", "定时", "自动化"],
    icon: "cron",
    action: { type: "navigate", to: "/cron" },
    defaultVisible: true,
    priority: 8,
  },
  {
    id: "command-health",
    group: "commands",
    label: "健康检查",
    subtitle: "/health · 诊断与日志 · 内核、模型、环境和扩展的运行状态",
    keywords: ["health", "status", "dashboard", "diagnostics", "检查", "状态", "诊断与日志"],
    icon: "health",
    action: { type: "navigate", to: "/health" },
    defaultVisible: true,
    priority: 9,
  },
  {
    id: "command-background",
    group: "commands",
    label: "后台服务",
    subtitle: "/background · 引擎与连接 · 后台任务、IM 网关保活、开机自启与防休眠设置",
    keywords: ["background", "daemon", "tray", "gateway", "cron", "autostart", "sleep", "wake", "后台", "后台服务", "托盘", "常驻", "保活", "防休眠", "开机自启", "唤醒", "引擎与连接"],
    icon: "background",
    action: { type: "navigate", to: "/background" },
    defaultVisible: true,
    priority: 9,
  },
  {
    id: "command-analytics",
    group: "commands",
    label: "数据分析",
    subtitle: "/analytics · Token 用量、模型和对话统计",
    keywords: ["analytics", "usage", "tokens", "cost", "statistics", "performance", "统计", "用量", "性能指标"],
    icon: "analytics",
    action: { type: "navigate", to: "/analytics" },
    priority: 10,
  },
  {
    id: "command-logs",
    group: "commands",
    label: "运行日志",
    subtitle: "/logs · 诊断与日志 · 查看运行日志并复制导出",
    keywords: ["logs", "log", "journal", "日志", "运行日志", "诊断与日志"],
    icon: "logs",
    action: { type: "navigate", to: "/logs" },
    priority: 11,
  },
  {
    id: "command-debug",
    group: "commands",
    label: "诊断与日志 · 调试与排障",
    subtitle: "/debug · 导出诊断包，排查问题",
    keywords: ["debug", "diagnostics", "bundle", "troubleshoot", "调试", "调试与排障", "排障", "诊断包"],
    icon: "debug",
    action: { type: "navigate", to: "/debug" },
    priority: 12,
  },
  {
    id: "command-env",
    group: "commands",
    label: "本机环境检查",
    subtitle: "/env · 诊断与日志 · 检查核心依赖与可选工具能力",
    keywords: ["env", "environment", "dependencies", "环境", "本机环境", "依赖检查", "诊断与日志"],
    icon: "env",
    action: { type: "navigate", to: "/env" },
    priority: 12,
  },
  {
    id: "command-settings",
    group: "commands",
    label: "偏好设置 · 常规",
    subtitle: "/common · 对话显示、发送快捷键与输入偏好",
    keywords: ["settings", "preferences", "common", "常规", "常规设置", "偏好设置", "设置"],
    icon: "settings",
    action: { type: "navigate", to: "/common" },
    priority: 13,
  },
  {
    id: "command-interface-scale",
    group: "commands",
    label: "偏好设置 · 外观与主题",
    subtitle: "/theme · 主题皮肤、界面缩放、字号、助手形象与小团子动效",
    keywords: ["字体大小", "字号", "缩放", "放大", "缩小", "主题", "外观", "助手头像", "小团子动效", "appearance", "theme", "motion", "font size", "zoom", "scale", "bigger", "smaller"],
    icon: "palette",
    action: { type: "navigate", to: "/theme" },
    priority: 13,
  },
  {
    id: "command-notifications",
    group: "commands",
    label: "通知设置",
    subtitle: "/notifications · 偏好设置 · 系统通知、提示音与后台提醒",
    keywords: ["notifications", "notify", "sound", "bell", "通知", "提示音", "系统通知", "偏好设置"],
    icon: "notifications",
    action: { type: "navigate", to: "/notifications" },
    priority: 13,
  },
  {
    id: "command-security",
    group: "commands",
    label: "安全与隐私",
    subtitle: "/security · 偏好设置 · 危险命令审批模式、产物沙箱与使用统计",
    keywords: ["security", "privacy", "approval", "yolo", "sandbox", "telemetry", "安全", "隐私", "安全与隐私", "审批模式", "危险命令", "产物沙箱"],
    icon: "security",
    action: { type: "navigate", to: "/security" },
    priority: 13,
  },
  {
    id: "command-connection",
    group: "commands",
    label: "连接与访问",
    subtitle: "/connection · 引擎与连接 · 内核目标、外部连接与网页访问",
    keywords: ["connection", "remote", "browser", "web access", "remote web", "连接", "连接与访问", "网页访问", "远程网页访问", "浏览器伴侣", "引擎与连接"],
    icon: "connection",
    action: { type: "navigate", to: "/connection" },
    priority: 13,
  },
  {
    id: "command-kernel",
    group: "commands",
    label: "内核管理",
    subtitle: "/kernel · 引擎与连接 · 内置内核启停、版本与路径诊断",
    keywords: ["kernel", "runtime", "managed", "内核", "内核管理", "内置内核", "引擎与连接"],
    icon: "kernel",
    action: { type: "navigate", to: "/kernel" },
    priority: 13,
  },
  {
    id: "command-config-yaml",
    group: "commands",
    label: "高级参数（config.yaml）",
    subtitle: "/config · 引擎与连接 · 编辑当前档案底层 config.yaml 参数",
    keywords: ["config", "config.yaml", "yaml", "advanced config", "高级参数", "高级配置", "底层参数", "引擎与连接"],
    icon: "config",
    action: { type: "navigate", to: "/config" },
    priority: 13,
  },
  {
    id: "command-updates",
    group: "commands",
    label: "软件更新",
    subtitle: "/updates · 更新与关于 · 检查更新与近期更新日志",
    keywords: ["updates", "update", "upgrade", "version", "changelog", "更新", "软件更新", "检查更新", "更新日志"],
    icon: "updates",
    action: { type: "navigate", to: "/updates" },
    priority: 13,
  },
  {
    id: "command-about",
    group: "commands",
    label: "关于 Hermes",
    subtitle: "/about · 更新与关于 · 社区入口、致谢、开发者工具与条款",
    keywords: ["about", "community", "license", "version", "关于", "社群", "许可", "更新与关于"],
    icon: "about",
    action: { type: "navigate", to: "/about" },
    priority: 13,
  },
  {
    id: "command-backup",
    group: "commands",
    label: "备份与恢复",
    subtitle: "/backup · 导出或导入档案",
    keywords: ["backup", "restore", "export", "import", "备份", "恢复"],
    icon: "backup",
    action: { type: "navigate", to: "/backup" },
    priority: 14,
  },
  {
    id: "command-im",
    group: "commands",
    label: "消息接入",
    subtitle: "/im/feishu · 接入飞书、微信、钉钉、企业微信或 QQ",
    keywords: ["im", "gateway", "feishu", "weixin", "dingtalk", "wecom", "qq", "消息接入", "飞书", "微信", "钉钉", "企业微信"],
    icon: "background",
    action: { type: "navigate", to: "/im/feishu" },
    priority: 15,
  },
  {
    id: "command-memory",
    group: "commands",
    label: "内置记忆",
    subtitle: "/memory · 管理 MEMORY.md 和 USER.md",
    keywords: ["memory", "profile", "remember", "内置记忆", "用户画像", "MEMORY.md", "USER.md"],
    icon: "memory",
    action: { type: "navigate", to: "/memory" },
    priority: 15,
  },
  {
    id: "command-external-memory",
    group: "commands",
    label: "外置记忆",
    subtitle: "/memconfig · 配置和监控 OpenViking",
    keywords: ["external memory", "memory backend", "provider", "外置记忆", "记忆后端", "OpenViking"],
    icon: "externalMemory",
    action: { type: "navigate", to: "/memconfig" },
    priority: 16,
  },
  {
    id: "command-soul",
    group: "commands",
    label: "人格市场与 SOUL.md",
    subtitle: "/soul · 选择或编辑 Agent 的人格",
    keywords: ["soul", "prompt", "persona", "system prompt", "灵魂", "人格"],
    icon: "soul",
    action: { type: "navigate", to: "/soul" },
    priority: 17,
  },
  {
    id: "command-console",
    group: "commands",
    label: "Hermes Console",
    subtitle: "/console · 运行 Hermes 命令",
    keywords: ["console", "terminal", "command", "shell", "终端", "命令行"],
    icon: "console",
    action: { type: "navigate", to: "/console" },
    priority: 18,
  },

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
          ? `虚拟文件夹 · ${folder.defaultCwd}`
          : "虚拟文件夹 · 在此新建对话",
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
}: BuildCommandPaletteItemsInput): CommandPaletteItem[] {
  return [
    ...COMMAND_PALETTE_COMMANDS,
    ...buildArtifactItems(artifacts ?? []),
    ...buildSessionItems(sessions ?? [], activeProfile, resolveProfileLabel),
    ...buildFolderItems(folders ?? []),
    ...buildProjectItems(projects ?? []),
    ...buildSkillItems(skills ?? []),
    ...buildFileItems(files ?? []),
  ];
}

export function filterCommandPaletteGroups(
  items: readonly CommandPaletteItem[],
  query: string,
  options: FilterOptions = {},
): CommandPaletteGroup[] {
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

  return GROUP_ORDER.flatMap((id) => {
    const group = byGroup.get(id);
    if (!group?.length) return [];
    const itemsForGroup = group
      .sort((a, b) => a.score - b.score || (a.item.priority ?? a.index) - (b.item.priority ?? b.index))
      .slice(0, maxPerGroup)
      .map((entry) => entry.item);
    return [{ id, label: COMMAND_PALETTE_GROUP_LABELS[id], items: itemsForGroup }];
  });
}

export function shouldLoadCommandPaletteFiles(query: string): boolean {
  return normalizeSearch(query).length >= 2;
}
