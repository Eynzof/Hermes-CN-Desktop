import type { CommandsCatalogResult } from "@hermes/protocol";
import {
  CORE_RESERVED_SLASH_TOKENS,
  parseLeadingSlashCommand,
  SKILL_NAMESPACE,
  type RegisteredSlashSkillEntry,
  type SlashSkillRegistry,
} from "./composer-skills";
import {
  GOAL_SLASH_TEMPLATES,
  LOOP_SLASH_TEMPLATES,
  type SlashCommandTemplate,
} from "./slash-control-templates";

export type { SlashCommandTemplate };
export type SlashCommandKind = "namespace" | "builtin" | "backend" | "quick" | "plugin";

export interface SlashCommandEntry {
  /** Bare command name without leading slash (e.g. "compress", "status"). */
  token: string;
  /** Display command with leading slash (e.g. "/compress"). */
  command: string;
  /** Localized Chinese title shown in the palette. */
  displayName: string;
  /** Localized Chinese description (or Core's custom description for user/plugin commands). */
  description: string;
  /** Localized category badge shown on the right of the palette option. */
  category: string;
  kind: SlashCommandKind;
  aliases: readonly string[];
  argsHint?: string;
  /** Optional palette group heading (e.g. "目标与循环"). */
  group?: string;
  /** Optional one-click quick-fill templates shown when this command is highlighted. */
  templates?: readonly SlashCommandTemplate[];
  /** True when the command only applies inside an existing conversation. */
  requiresSession?: boolean;
}

export type ClientSlashActionName =
  | "compress"
  | "new"
  | "branch"
  | "undo"
  | "retry"
  | "rollback"
  | "history"
  | "stop"
  | "memory_pending"
  | "unsupported_swarm";

export const UNSUPPORTED_SWARM_SLASH_NOTICE =
  "当前内核暂不支持蜂群模式，升级内核后可用。";

export type ParsedSlashExecution =
  | { mode: "client"; action: ClientSlashActionName; arg: string }
  | { mode: "backend"; command: string; name: string; arg: string };

const CATEGORY_ZH: Readonly<Record<string, string>> = {
  Session: "对话",
  Configuration: "配置",
  Info: "信息",
  "Tools & Skills": "工具与技能",
  Plugins: "插件",
  Context: "上下文",
  "Background & Automation": "自动化",
  "User commands": "快捷命令",
  "Plugin commands": "插件命令",
  TUI: "界面",
};

interface CoreCommandMetaZh {
  displayName: string;
  description: string;
  category: string;
  kind?: SlashCommandKind;
  aliases?: readonly string[];
  argsHint?: string;
  group?: string;
  templates?: readonly SlashCommandTemplate[];
  requiresSession?: boolean;
  priority?: number;
}

/**
 * Localized metadata for real Core `v1.0-stable` (`hermes_cli/commands.py`) desktop-eligible
 * slash commands. Used both to localize Core's `commands.catalog` entries and as the exact
 * fallback catalog when `commands.catalog` is unavailable (older Core / offline).
 */
export const CORE_SLASH_COMMANDS_ZH: Readonly<Record<string, CoreCommandMetaZh>> = {
  goal: {
    displayName: "长期目标",
    description: "设定跨轮次目标并自主推进，直到验证通过或主动暂停",
    category: "自动化",
    kind: "backend",
    argsHint: "<目标说明>",
    group: "目标与循环",
    templates: GOAL_SLASH_TEMPLATES,
    requiresSession: true,
    priority: 0.1,
  },
  loop: {
    displayName: "会话循环",
    description: "按固定间隔或自适应节奏在当前会话中循环检查与执行",
    category: "自动化",
    kind: "backend",
    argsHint: "[间隔] <任务>",
    group: "目标与循环",
    templates: LOOP_SLASH_TEMPLATES,
    requiresSession: true,
    priority: 0.2,
  },
  [SKILL_NAMESPACE]: {
    displayName: "调用技能",
    description: "选择并运行已启用的技能（如 /skill deep-research）",
    category: "命令组",
    kind: "namespace",
    argsHint: "<技能名>",
    priority: 1,
  },
  compress: {
    displayName: "压缩上下文",
    description: "总结并压缩当前对话历史，可附聚焦主题（如 /compress 保留鉴权讨论）",
    category: "对话",
    kind: "builtin",
    aliases: ["compact"],
    argsHint: "[聚焦主题]",
    requiresSession: true,
    priority: 2,
  },
  new: {
    displayName: "新建对话",
    description: "开启一条全新对话（独立上下文与历史）",
    category: "对话",
    kind: "builtin",
    aliases: ["reset"],
    priority: 3,
  },
  branch: {
    displayName: "分叉对话",
    description: "基于当前对话历史创建一条独立分支，原对话不受影响",
    category: "对话",
    kind: "builtin",
    argsHint: "[分支名称]",
    requiresSession: true,
    priority: 4,
  },
  undo: {
    displayName: "撤回上轮对话",
    description: "撤回最近一轮（或指定 N 轮）问答并恢复提问到输入框",
    category: "对话",
    kind: "builtin",
    argsHint: "[轮数]",
    requiresSession: true,
    priority: 5,
  },
  retry: {
    displayName: "重新生成回复",
    description: "丢弃上一条助手回复并用原提问重新生成",
    category: "对话",
    kind: "builtin",
    requiresSession: true,
    priority: 6,
  },
  status: {
    displayName: "会话状态",
    description: "查看当前会话的模型、工具、工作目录与运行状态",
    category: "信息",
    kind: "backend",
    requiresSession: true,
    priority: 10,
  },
  usage: {
    displayName: "Token 用量",
    description: "查看当前会话的输入/输出 Token 与缓存命中统计",
    category: "信息",
    kind: "backend",
    requiresSession: true,
    priority: 11,
  },
  diff: {
    displayName: "查看 Git 变更",
    description: "检查当前工作区的未暂存或已暂存 Git Diff",
    category: "信息",
    kind: "backend",
    argsHint: "[staged|all]",
    requiresSession: true,
    priority: 12,
  },
  model: {
    displayName: "切换模型",
    description: "查看当前模型或切换本会话使用的模型",
    category: "配置",
    kind: "backend",
    argsHint: "[模型名]",
    priority: 13,
  },
  reasoning: {
    displayName: "思考深度",
    description: "查看或调整思考强度（none / low / medium / high / xhigh）",
    category: "配置",
    kind: "backend",
    argsHint: "[low|medium|high|xhigh]",
    priority: 14,
  },
  personality: {
    displayName: "切换人设",
    description: "查看或切换预置的助手人格风格",
    category: "配置",
    kind: "backend",
    argsHint: "[名称]",
    priority: 15,
  },
  approvals: {
    displayName: "审批模式",
    description: "查看或设置危险命令审批模式（manual / smart / off）",
    category: "配置",
    kind: "backend",
    argsHint: "[manual|smart|off]",
    priority: 16,
  },
  yolo: {
    displayName: "YOLO 模式",
    description: "切换跳过危险命令确认提示的 YOLO 模式",
    category: "配置",
    kind: "backend",
    priority: 17,
  },
  swarm: {
    displayName: "蜂群模式",
    description: "开启或关闭蜂群并发委派模式，或直接下发单轮蜂群任务",
    category: "对话",
    kind: "backend",
    aliases: ["sw"],
    argsHint: "[on|off|zerg|<任务>]",
    priority: 17.5,
  },
  zerg: {
    displayName: "狂暴蜂群",
    description: "开启高并发多波次编队模式（Token 消耗较高），或下发单轮狂暴任务",
    category: "对话",
    kind: "backend",
    argsHint: "[on|off|<任务>]",
    priority: 17.6,
  },
  memory: {
    displayName: "记忆管理",
    description: "查看、检索或管理长期记忆；输入 /memory pending 审查待审记忆 Diff",
    category: "工具与技能",
    kind: "backend",
    argsHint: "[pending]",
    priority: 20,
  },
  "memory pending": {
    displayName: "待审记忆 Diff 审批",
    description: "打开待审记忆交互式 Diff 弹窗，逐条批准写入或丢弃",
    category: "工具与技能",
    kind: "builtin",
    aliases: ["pending", "memory-pending"],
    priority: 20.5,
  },
  skills: {
    displayName: "技能列表",
    description: "列出当前档案与工作区已安装的技能",
    category: "工具与技能",
    kind: "backend",
    priority: 21,
  },
  toolsets: {
    displayName: "工具集列表",
    description: "查看当前会话启用的工具集与能力范围",
    category: "工具与技能",
    kind: "backend",
    priority: 22,
  },
  cron: {
    displayName: "定时任务",
    description: "查看或管理后台定时任务列表",
    category: "自动化",
    kind: "backend",
    priority: 23,
  },
  insights: {
    displayName: "使用洞察",
    description: "汇总近期会话数、消息量与活跃统计",
    category: "信息",
    kind: "backend",
    argsHint: "[天数]",
    priority: 24,
  },
  save: {
    displayName: "导出对话",
    description: "将当前对话记录导出保存到会话归档目录",
    category: "对话",
    kind: "backend",
    requiresSession: true,
    priority: 25,
  },
  title: {
    displayName: "修改标题",
    description: "查看或重命名当前对话标题",
    category: "对话",
    kind: "backend",
    argsHint: "[新标题]",
    requiresSession: true,
    priority: 26,
  },
  rollback: {
    displayName: "文件检查点",
    description: "打开文件检查点抽屉，或查看 Diff / 恢复指定工作区快照",
    category: "对话",
    kind: "builtin",
    argsHint: "[list|diff|编号|hash] [文件] [--all]",
    requiresSession: true,
    priority: 7,
  },
  config: {
    displayName: "查看配置",
    description: "查看当前档案生效的运行时配置摘要",
    category: "配置",
    kind: "backend",
    priority: 28,
  },
  history: {
    displayName: "对话历史",
    description: "跳转到历史对话列表，浏览、搜索或管理全部会话",
    category: "对话",
    kind: "builtin",
    priority: 29,
  },
  stop: {
    displayName: "停止回复",
    description: "立即中断当前正在进行的回复或后台子任务",
    category: "对话",
    kind: "builtin",
    requiresSession: true,
    priority: 30,
  },
  help: {
    displayName: "命令帮助",
    description: "列出当前内核支持的斜杠命令与用法说明",
    category: "信息",
    kind: "backend",
    priority: 31,
  },
};

const CLIENT_NATIVE_TOKENS = new Set<string>([
  "compress",
  "compact",
  "new",
  "reset",
  "branch",
  "undo",
  "retry",
  "rollback",
  "history",
  "stop",
]);

/** Commands that only work in an interactive terminal TUI or external IM bot and should stay hidden in Desktop. */
const HIDDEN_DESKTOP_TOKENS = new Set<string>([
  "clear",
  "redraw",
  "statusbar",
  "sb",
  "timestamps",
  "ts",
  "mouse",
  "logs",
  "exit",
  "quit",
  "q",
  "start",
  "topic",
  "mute",
  "sethome",
  "set-home",
  "approve",
  "deny",
  "footer",
  "busy",
  "skin",
  "wake",
  "voice",
  "verbose",
  "tools",
  "mcp",
]);

export interface BuildSlashCatalogOptions {
  skillsAvailable?: boolean;
  includeSessionCommands?: boolean;
}

function localizeCategory(raw: string): string {
  return CATEGORY_ZH[raw] ?? raw;
}

function toEntry(
  token: string,
  fallbackDesc: string,
  fallbackCategory: string,
  aliases: readonly string[] = [],
  kindOverride?: SlashCommandKind,
): SlashCommandEntry {
  const cleanToken = token.replace(/^\/+/, "").trim().toLowerCase();
  const zh = CORE_SLASH_COMMANDS_ZH[cleanToken];
  const mergedAliases = Array.from(
    new Set([cleanToken, ...(zh?.aliases ?? []), ...aliases.map((a) => a.replace(/^\/+/, "").toLowerCase())]),
  );
  return {
    token: cleanToken,
    command: `/${cleanToken}`,
    displayName: zh?.displayName ?? `/${cleanToken}`,
    description: zh?.description ?? (fallbackDesc.trim() || `执行 /${cleanToken} 命令`),
    category: zh?.category ?? localizeCategory(fallbackCategory),
    kind: kindOverride ?? zh?.kind ?? "backend",
    aliases: mergedAliases,
    ...(zh?.argsHint ? { argsHint: zh.argsHint } : {}),
    ...(zh?.group ? { group: zh.group } : {}),
    ...(zh?.templates?.length ? { templates: zh.templates } : {}),
    ...(zh?.requiresSession ? { requiresSession: true } : {}),
  };
}

const skillRegistryByCatalog = new WeakMap<readonly SlashCommandEntry[], SlashSkillRegistry>();

function collectReservedTokens(
  entries?: readonly SlashCommandEntry[],
  remoteCatalog?: CommandsCatalogResult | null,
): Set<string> {
  const reserved = new Set<string>(CORE_RESERVED_SLASH_TOKENS);
  for (const entry of entries ?? []) {
    if (entry.token) reserved.add(entry.token.toLowerCase());
    for (const alias of entry.aliases) {
      if (alias) reserved.add(alias.toLowerCase());
    }
  }
  for (const key of Object.keys(remoteCatalog?.canon ?? {})) {
    const clean = key.replace(/^\/+/, "").trim().toLowerCase();
    if (clean) reserved.add(clean);
  }
  for (const key of Object.keys(remoteCatalog?.retired ?? {})) {
    const clean = key.replace(/^\/+/, "").trim().toLowerCase();
    if (clean) reserved.add(clean);
  }
  for (const key of Object.keys(remoteCatalog?.plugin_commands ?? {})) {
    const clean = key.replace(/^\/+/, "").trim().toLowerCase();
    if (clean) reserved.add(clean);
  }
  return reserved;
}

export function buildSlashSkillRegistry(
  remoteCatalog: CommandsCatalogResult | null | undefined,
  entries?: readonly SlashCommandEntry[],
): SlashSkillRegistry {
  const reservedTokens = collectReservedTokens(entries, remoteCatalog);
  if (!remoteCatalog) {
    return { loaded: false, tokens: new Map(), reservedTokens };
  }
  const descByKey = new Map<string, string>();
  for (const pair of remoteCatalog.pairs ?? []) {
    const key = (pair[0] ?? "").replace(/^\/+/, "").trim().toLowerCase();
    if (key && !descByKey.has(key)) {
      descByKey.set(key, pair[1] ?? "");
    }
  }
  const tokens = new Map<string, RegisteredSlashSkillEntry>();
  for (const [rawKey, meta] of Object.entries(remoteCatalog.skills ?? {})) {
    const key = rawKey.replace(/^\/+/, "").trim().toLowerCase();
    if (!key) continue;
    tokens.set(key, {
      description: descByKey.get(key) ?? "",
      usage: meta?.usage,
      origin: meta?.origin,
    });
  }
  return { loaded: true, tokens, reservedTokens };
}

export function getSlashCatalogSkillRegistry(
  commands?: readonly SlashCommandEntry[],
  rawCatalog?: CommandsCatalogResult | null,
): SlashSkillRegistry | null {
  if (rawCatalog !== undefined) {
    return buildSlashSkillRegistry(rawCatalog, commands);
  }
  if (!commands) return null;
  return (
    skillRegistryByCatalog.get(commands) ?? {
      loaded: false,
      tokens: new Map(),
      reservedTokens: collectReservedTokens(commands),
    }
  );
}

/**
 * Build the complete localized slash command catalog from Core's `commands.catalog`
 * response (falling back to the verified Core `v1.0-stable` built-in list when the
 * gateway catalog is unavailable or offline).
 */
export function buildSlashCatalog(
  remoteCatalog: CommandsCatalogResult | null | undefined,
  options: BuildSlashCatalogOptions = {},
): SlashCommandEntry[] {
  const includeSession = options.includeSessionCommands !== false;
  const entries = new Map<string, SlashCommandEntry>();

  const register = (entry: SlashCommandEntry) => {
    if (!includeSession && entry.requiresSession) return;
    if (!entries.has(entry.token)) {
      entries.set(entry.token, entry);
    }
  };

  if (options.skillsAvailable) {
    register(toEntry(SKILL_NAMESPACE, "", "命令组", [], "namespace"));
  }

  // Always seed client-native commands first so /compress, /new, /branch, /undo, /retry, /rollback, /memory pending stay predictable.
  for (const token of ["compress", "new", "branch", "undo", "retry", "rollback", "history", "stop", "memory pending"] as const) {
    register(toEntry(token, "", "对话"));
  }

  if (remoteCatalog && (remoteCatalog.categories.length > 0 || remoteCatalog.pairs.length > 0)) {
    // Invert canon map so aliases attach cleanly to their canonical entry.
    const aliasesByCanon = new Map<string, string[]>();
    for (const [aliasKey, canonKey] of Object.entries(remoteCatalog.canon ?? {})) {
      const alias = aliasKey.replace(/^\/+/, "").toLowerCase();
      const canon = canonKey.replace(/^\/+/, "").toLowerCase();
      if (alias && canon && alias !== canon) {
        aliasesByCanon.set(canon, [...(aliasesByCanon.get(canon) ?? []), alias]);
      }
    }

    let remoteCommandCount = 0;
    const registerRemotePair = (
      rawKey: string,
      rawDesc: string,
      groupName: string,
      kindOverride?: SlashCommandKind,
    ) => {
      const token = rawKey.replace(/^\/+/, "").trim().toLowerCase();
      if (!token || HIDDEN_DESKTOP_TOKENS.has(token)) return;

      const meta = remoteCatalog.commands?.[rawKey] ?? remoteCatalog.commands?.[`/${token}`];
      const desktopFlag = meta?.desktop ?? null;
      const isClientNative = CLIENT_NATIVE_TOKENS.has(token);
      if (
        !isClientNative &&
        kindOverride !== "quick" &&
        kindOverride !== "plugin" &&
        (desktopFlag === "terminal" ||
          desktopFlag === "messaging" ||
          desktopFlag === "composer-voice" ||
          meta?.slash_exec === false)
      ) {
        return;
      }
      // Core marks /model desktop="hidden" in some builds because desktop has a picker;
      // keep known desktop-useful commands while respecting terminal/messaging exclusions.
      register(toEntry(token, rawDesc, groupName, aliasesByCanon.get(token) ?? [], kindOverride));
      remoteCommandCount += 1;
    };

    for (const group of remoteCatalog.categories) {
      const isQuick = group.name === "User commands";
      const isPlugin = group.name === "Plugin commands";
      const kind: SlashCommandKind | undefined = isQuick
        ? "quick"
        : isPlugin
          ? "plugin"
          : undefined;
      // Core's `tui_gateway/command_discovery.py` emits `categories[].pairs`;
      // keep `group.commands` as a compatibility fallback.
      const groupPairs =
        (group.pairs?.length ?? 0) > 0 ? (group.pairs ?? []) : (group.commands ?? []);
      for (const pair of groupPairs) {
        registerRemotePair(pair[0] ?? "", pair[1] ?? "", group.name, kind);
      }
    }

    // Fallback to top-level `pairs` (excluding registered skills) if categories yielded no commands.
    if (remoteCommandCount === 0 && remoteCatalog.pairs.length > 0) {
      const skillTokens = new Set(
        Object.keys(remoteCatalog.skills ?? {}).map((key) =>
          key.replace(/^\/+/, "").trim().toLowerCase(),
        ),
      );
      for (const pair of remoteCatalog.pairs) {
        const rawKey = pair[0] ?? "";
        const token = rawKey.replace(/^\/+/, "").trim().toLowerCase();
        if (!token || skillTokens.has(token)) continue;
        registerRemotePair(rawKey, pair[1] ?? "", "Session");
      }
    }

    // Also include any plugin commands exposed directly on `plugin_commands`.
    for (const [pname, pdesc] of Object.entries(remoteCatalog.plugin_commands ?? {})) {
      const token = pname.replace(/^\/+/, "").trim().toLowerCase();
      if (!token || entries.has(token)) continue;
      register(toEntry(token, pdesc, "Plugin commands", [], "plugin"));
      remoteCommandCount += 1;
    }

    // If a remote payload had empty categories/pairs, keep the built-in desktop fallback.
    if (remoteCommandCount === 0) {
      for (const token of Object.keys(CORE_SLASH_COMMANDS_ZH)) {
        if (token === SKILL_NAMESPACE) continue;
        register(toEntry(token, "", "对话"));
      }
    }
  } else {
    // Fallback: Core `v1.0-stable` built-in desktop-supported commands.
    for (const token of Object.keys(CORE_SLASH_COMMANDS_ZH)) {
      if (token === SKILL_NAMESPACE) continue;
      register(toEntry(token, "", "对话"));
    }
  }

  const result = Array.from(entries.values()).sort((a, b) => {
    const pa = CORE_SLASH_COMMANDS_ZH[a.token]?.priority ?? (a.kind === "quick" ? 80 : a.kind === "plugin" ? 90 : 60);
    const pb = CORE_SLASH_COMMANDS_ZH[b.token]?.priority ?? (b.kind === "quick" ? 80 : b.kind === "plugin" ? 90 : 60);
    if (pa !== pb) return pa - pb;
    return a.token.localeCompare(b.token);
  });
  skillRegistryByCatalog.set(result, buildSlashSkillRegistry(remoteCatalog, result));
  return result;
}

function rankSlashEntry(entry: SlashCommandEntry, q: string): number | null {
  if (!q) return 0;
  if (entry.token === q || entry.aliases.some((alias) => alias === q)) return 0;
  if (entry.token.startsWith(q) || entry.aliases.some((alias) => alias.startsWith(q))) return 10;
  if (entry.displayName.toLowerCase().includes(q)) return 25;
  if (entry.token.includes(q) || entry.aliases.some((alias) => alias.includes(q))) return 35;
  if (entry.category.toLowerCase().includes(q)) return 50;
  if (entry.description.toLowerCase().includes(q)) return 70;
  return null;
}

/** Filter and rank slash catalog entries by typed query (text after `/`). */
export function filterSlashCatalog(
  entries: readonly SlashCommandEntry[],
  query: string,
  limit = 40,
): SlashCommandEntry[] {
  const q = query.trim().toLowerCase();
  const ranked: Array<{ entry: SlashCommandEntry; rank: number; index: number }> = [];
  entries.forEach((entry, index) => {
    const rank = rankSlashEntry(entry, q);
    if (rank !== null) ranked.push({ entry, rank, index });
  });
  return ranked
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map((item) => item.entry);
}

const CLIENT_ACTION_ALIASES: Readonly<Record<string, ClientSlashActionName>> = {
  compress: "compress",
  compact: "compress",
  new: "new",
  reset: "new",
  branch: "branch",
  undo: "undo",
  retry: "retry",
  rollback: "rollback",
  history: "history",
  stop: "stop",
};

const UNSUPPORTED_SWARM_TOKENS = new Set<string>(["swarm", "zerg", "sw"]);

/**
 * Check whether input begins with a strict-word-boundary swarm reserved slash
 * command (`/swarm`, `/zerg`, `/sw`), without matching prefix-similar tokens
 * such as `/swap`, `/switch`, `/swift`, `/swagger`, `/swarm-it`, or paths.
 */
export function isReservedSwarmSlashCommand(text: string): boolean {
  const parsed = parseLeadingSlashCommand(text);
  if (!parsed) return false;
  return UNSUPPORTED_SWARM_TOKENS.has(parsed.name.toLowerCase());
}

export interface ParseSlashExecutionOptions {
  /**
   * Whether `catalog` came from a confirmed remote `commands.catalog` response.
   * When `false`, swarm reserved tokens (`/swarm`, `/zerg`, `/sw`) are never
   * trusted from the static built-in fallback catalog and conservatively resolve
   * to client `unsupported_swarm`. Defaults to `true`.
   */
  remoteCatalogLoaded?: boolean;
}

/**
 * Determine whether submitted composer text is a recognized slash command
 * (either handled natively by Desktop or routed to Core's `slash.exec`).
 * Returns `null` for plain text, `/skill ...` (handled by skill dispatch), or
 * unrecognized leading-slash strings (e.g. file paths `/Users/...`).
 */
export function parseSlashExecution(
  text: string,
  catalog: readonly SlashCommandEntry[],
  options?: ParseSlashExecutionOptions,
): ParsedSlashExecution | null {
  const parsed = parseLeadingSlashCommand(text);
  if (!parsed) return null;
  const lowerName = parsed.name.toLowerCase();
  if (lowerName === SKILL_NAMESPACE) return null;

  // P0-4: `/memory pending` opens the interactive pending-memory diff dialog in-place.
  if (
    (lowerName === "memory" && parsed.arg.trim().toLowerCase() === "pending") ||
    lowerName === "memory-pending"
  ) {
    return { mode: "client", action: "memory_pending", arg: "" };
  }

  const clientAction = CLIENT_ACTION_ALIASES[lowerName];
  if (clientAction) {
    return { mode: "client", action: clientAction, arg: parsed.arg };
  }

  const remoteCatalogLoaded = options?.remoteCatalogLoaded ?? true;
  if (!remoteCatalogLoaded && UNSUPPORTED_SWARM_TOKENS.has(lowerName)) {
    return { mode: "client", action: "unsupported_swarm", arg: parsed.arg };
  }

  const matched = catalog.find(
    (entry) => entry.token === lowerName || entry.aliases.includes(lowerName),
  );
  if (matched) {
    return {
      mode: "backend",
      command: parsed.arg ? `/${matched.token} ${parsed.arg}` : `/${matched.token}`,
      name: matched.token,
      arg: parsed.arg,
    };
  }

  if (UNSUPPORTED_SWARM_TOKENS.has(lowerName)) {
    return { mode: "client", action: "unsupported_swarm", arg: parsed.arg };
  }
  return null;
}
