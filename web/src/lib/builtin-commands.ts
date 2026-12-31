import { parseLeadingSlashCommand, SKILL_NAMESPACE } from "./composer-skills";

// Desktop-native slash commands handled by the client itself — distinct from
// skill commands (which dispatch to the backend skill registry via
// `command.dispatch`). The list is intentionally small and explicit so a typo
// never silently becomes a prompt sent to the model.

export type BuiltinCommandName = "compress" | "btw";

export interface BuiltinCommandMatch {
  name: BuiltinCommandName;
  /** Free-form argument after the command — e.g. focus topic for /compress or question for /btw. */
  arg: string;
}

const BUILTIN_ALIASES: Readonly<Record<string, BuiltinCommandName>> = {
  compress: "compress",
  compact: "compress",
  btw: "btw",
};

function canonicalName(raw: string): BuiltinCommandName | null {
  return BUILTIN_ALIASES[raw.replace(/^\/+/, "").trim().toLowerCase()] ?? null;
}

/**
 * True when a leading slash token (e.g. "/compress", "/btw") is exactly a
 * built-in command. Used by the composer to suppress the skill picker so Enter
 * submits the command instead of selecting a fuzzy skill match. Partial input
 * like "/comp" or "/bt" returns false so suggestions still surface while typing.
 */
export function isBuiltinComposerCommandToken(token: string): boolean {
  return canonicalName(token) !== null;
}

/**
 * Parse composer input as a built-in command. Returns null unless the text
 * starts with a recognised command (optionally followed by an argument).
 */
export function parseBuiltinComposerCommand(text: string): BuiltinCommandMatch | null {
  const parsed = parseLeadingSlashCommand(text);
  if (!parsed) return null;
  const name = canonicalName(parsed.name);
  if (!name) return null;
  return { name, arg: parsed.arg };
}

// Top-level slash commands shown in the composer palette. A "namespace" command
// (e.g. /skill) only fills the input and opens a sub-picker; a "builtin" command
// (e.g. /compress, /btw) is handled client-side on submit. Shape mirrors
// `ComposerSkillCandidate` so the panel can render commands and skills in one
// list.
export type ComposerCommandKind = "namespace" | "builtin";

export interface ComposerCommandCandidate {
  /** Bare token (no leading slash) inserted to fill the input on selection. */
  token: string;
  command: string;
  displayName: string;
  description: string;
  kind: ComposerCommandKind;
}

interface CommandSpec extends ComposerCommandCandidate {
  /** Lower-cased tokens that match this command in the palette. */
  aliases: readonly string[];
}

// `/skill` is a namespace opener, NOT a built-in alias — keeping it out of
// BUILTIN_ALIASES means `isBuiltinComposerCommandToken("/skill")` stays false,
// so typing `/skill` keeps the palette open instead of being treated as a
// client-handled command.
const SKILL_NAMESPACE_COMMAND: CommandSpec = {
  token: SKILL_NAMESPACE,
  command: `/${SKILL_NAMESPACE}`,
  displayName: "调用技能",
  description: "在 /skill 后选择并调用一个技能（如 /skill deep-research）",
  kind: "namespace",
  aliases: [SKILL_NAMESPACE],
};

const COMPRESS_COMMAND_SPEC: CommandSpec = {
  token: "compress",
  command: "/compress",
  displayName: "压缩上下文",
  description: "压缩当前对话的上下文，可追加聚焦主题（如 /compress 保留鉴权讨论）",
  kind: "builtin",
  aliases: Object.entries(BUILTIN_ALIASES)
    .filter(([, name]) => name === "compress")
    .map(([alias]) => alias),
};

const BTW_COMMAND_SPEC: CommandSpec = {
  token: "btw",
  command: "/btw",
  displayName: "侧边快速提问",
  description: "不打断当前回复、不污染上下文的侧边快速提问",
  kind: "builtin",
  aliases: ["btw"],
};

export const BTW_COMMAND_CANDIDATE: ComposerCommandCandidate = {
  token: BTW_COMMAND_SPEC.token,
  command: BTW_COMMAND_SPEC.command,
  displayName: BTW_COMMAND_SPEC.displayName,
  description: BTW_COMMAND_SPEC.description,
  kind: BTW_COMMAND_SPEC.kind,
};

function rankCommandSpec(spec: CommandSpec, q: string): number | null {
  if (!q) return 0;
  if (spec.aliases.some((alias) => alias === q)) return 0;
  if (spec.aliases.some((alias) => alias.startsWith(q))) return 10;
  if (spec.displayName.toLowerCase().includes(q)) return 30;
  if (spec.description.toLowerCase().includes(q)) return 50;
  return null;
}

export interface ComposerCommandOptions {
  /** Include the `/skill` namespace command (only where a skill picker is wired). */
  skillsAvailable?: boolean;
  /** Include built-in context compression commands such as `/compress`. */
  includeCompress?: boolean;
  /** Include `/btw` side-question command (defaults to match `includeCompress`). */
  includeBtw?: boolean;
}

/**
 * Rank the composer's top-level slash commands against the typed query (the
 * text after "/"). `/skill` is included only when a skill picker is available,
 * and session-scoped commands (`/compress`, `/btw`) can be hidden in new-task
 * composers where no existing session exists yet.
 */
export function filterComposerCommands(
  query: string,
  options: ComposerCommandOptions = {},
): ComposerCommandCandidate[] {
  const q = query.trim().toLowerCase();
  const specs: CommandSpec[] = [];
  if (options.skillsAvailable) specs.push(SKILL_NAMESPACE_COMMAND);
  if (options.includeCompress !== false) specs.push(COMPRESS_COMMAND_SPEC);
  if (options.includeBtw ?? options.includeCompress !== false) specs.push(BTW_COMMAND_SPEC);

  const ranked: { spec: CommandSpec; rank: number }[] = [];
  for (const spec of specs) {
    const rank = rankCommandSpec(spec, q);
    if (rank !== null) ranked.push({ spec, rank });
  }

  return ranked
    .sort((a, b) => a.rank - b.rank)
    .map(({ spec }) => ({
      token: spec.token,
      command: spec.command,
      displayName: spec.displayName,
      description: spec.description,
      kind: spec.kind,
    }));
}

export interface MergedSlashCommand {
  token: string;
  command: string;
  displayName: string;
  description: string;
  category: string;
  kind: "namespace" | "builtin" | "backend" | "quick" | "plugin";
  aliases: readonly string[];
  argsHint?: string;
}

/** Merge `/btw` into slash candidates so it surfaces both in idle & busy loading states. */
export function resolveComposerSlashCandidates(params: {
  query: string;
  loading: boolean;
  showCompressCommand: boolean;
  skillsAvailable: boolean;
  catalogCommands?: readonly MergedSlashCommand[];
  filterCatalog?: (commands: readonly MergedSlashCommand[], query: string) => MergedSlashCommand[];
}): MergedSlashCommand[] {
  const btwEntry: MergedSlashCommand = {
    ...BTW_COMMAND_CANDIDATE,
    category: "内置命令",
    aliases: ["btw"],
    argsHint: "<问题>",
  };
  const q = params.query.trim().toLowerCase();
  const btwMatches =
    params.showCompressCommand &&
    (!q || "btw".startsWith(q) || btwEntry.displayName.includes(q) || btwEntry.description.includes(q));
  if (params.loading) return btwMatches ? [btwEntry] : [];
  if (params.catalogCommands && params.filterCatalog) {
    const base = params.filterCatalog(params.catalogCommands, params.query);
    if (!btwMatches || base.some((c) => c.token === "btw")) return base;
    const insertAt = base.findIndex((c) => c.token !== "goal" && c.token !== "loop");
    if (insertAt === -1) return [...base, btwEntry];
    if (insertAt === 0) return [btwEntry, ...base];
    return [...base.slice(0, insertAt), btwEntry, ...base.slice(insertAt)];
  }
  return filterComposerCommands(params.query, {
    skillsAvailable: params.skillsAvailable,
    includeCompress: params.showCompressCommand,
  }).map((item) => ({
    ...item,
    category: item.kind === "namespace" ? "命令组" : "内置命令",
    aliases: [item.token],
  }));
}
