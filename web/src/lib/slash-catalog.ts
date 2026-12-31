import type { CommandsCatalogResult } from "@hermes/protocol";
import {
  CORE_RESERVED_SLASH_TOKENS,
  parseLeadingSlashCommand,
  SKILL_NAMESPACE,
  type RegisteredSlashSkillEntry,
  type SlashSkillRegistry,
} from "./composer-skills";
import type { SlashCommandTemplate } from "./slash-control-templates";
import {
  CATEGORY_ZH,
  CORE_SLASH_COMMANDS_ZH,
  HIDDEN_DESKTOP_TOKENS,
  type SlashCommandKind,
} from "./slash-catalog-zh";

export type { SlashCommandTemplate, SlashCommandKind };
export { CORE_SLASH_COMMANDS_ZH };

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
