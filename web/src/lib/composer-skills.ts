import type { SkillInfo } from "@hermes/protocol";
import {
  isUserSkill,
  resolveSkillOrigin,
  slashSkillNameMatchesSourcePath,
} from "@/lib/skill-origin";
import { translateCategory, translateSkill } from "@/lib/skill-translations";

/**
 * Skills are invoked through a dedicated `/skill <name>` namespace command
 * rather than a bare `/<name>` — this keeps the slash palette organised
 * (top-level commands like `/skill` and `/compress` first, the skill list one
 * level deeper) and stops arbitrary skill names from shadowing built-ins.
 */
export const SKILL_NAMESPACE = "skill";

/**
 * Complete Core built-in slash command names, aliases, and retired command names
 * (`hermes_cli/commands.py` + `tui_gateway/methods_tools.py:_SLASH_BUILTINS`).
 * Core `agent/skill_commands.py:skill_command_collision_note` skips auto-registration
 * for any skill whose slug lands in this set; Desktop must mirror that guard so
 * `/skill <token>` never accidentally invokes a built-in handler like `_cmd_queue`.
 */
export const CORE_RESERVED_SLASH_TOKENS: ReadonlySet<string> = new Set([
  SKILL_NAMESPACE,
  // CommandDef names (hermes_cli/commands.py)
  "agents", "approvals", "approve", "autoprune", "backup", "bg", "billing",
  "blueprint", "branch", "browser", "btw", "bundles", "busy", "clear",
  "compress", "config", "context", "copy", "cron", "curator", "debug", "deny",
  "diff", "discard", "fast", "footer", "goal", "handoff", "help", "history",
  "image", "init", "insights", "journey", "kanban", "learn", "login", "loop",
  "mcp", "memory", "moa", "model", "mute", "new", "palette", "paste", "pause",
  "personality", "pet", "plan", "platforms", "plugins", "profile", "prompt",
  "queue", "quit", "reasoning", "redraw", "refine", "reload", "restart",
  "resume", "retry", "review", "rewind", "rollback", "save", "sethome",
  "skills", "skin", "start", "status", "statusbar", "steer", "stop",
  "suggestions", "swarm", "timestamps", "title", "tools", "toolsets", "topic",
  "undo", "update", "usage", "verbose", "version", "voice", "wake", "whoami",
  "worktree", "yolo", "zerg",
  // Aliases
  "bp", "compact", "compose", "ctx", "exit", "fork", "learning",
  "memory-graph", "q", "reset", "s", "sb", "short", "suggest", "sw", "tasks",
  "ts", "v",
  // Retired reserved names
  "battery", "codex-runtime", "commands", "egress", "export", "focus",
  "gateway", "generate-pet", "hatch", "hb", "heartbeat", "import", "indicator",
  "platform", "proactive", "reload-mcp", "reload-skills", "session", "sessions",
  "set-home", "snap", "snapshot", "subgoal", "subscription", "switch", "topup",
  "upgrade",
]);

const SKILL_INVALID_CHARS_RE = /[^\p{L}\p{N}_-]/gu;
const SKILL_MULTI_HYPHEN_RE = /-{2,}/g;

/**
 * Exact mirror of Core `agent/skill_commands.py:slugify_skill_name`:
 * lower-cases, turns spaces/underscores into `-`, strips non-word/non-hyphen
 * characters (keeping Unicode letters/digits such as CJK), collapses repeated `-`,
 * and trims leading/trailing `-`.
 */
export function slugifySkillName(name: string): string {
  const cmd = name
    .toLowerCase()
    .replace(/[ _]/g, "-")
    .replace(SKILL_INVALID_CHARS_RE, "");
  return cmd.replace(SKILL_MULTI_HYPHEN_RE, "-").replace(/^-+|-+$/g, "");
}

export function isReservedSlashCommandToken(
  token: string,
  extraReserved?: ReadonlySet<string>,
): boolean {
  const normalized = token.replace(/^\/+/, "").trim().toLowerCase();
  if (!normalized) return true;
  if (CORE_RESERVED_SLASH_TOKENS.has(normalized)) return true;
  return Boolean(extraReserved?.has(normalized));
}

export interface LeadingSlashToken {
  start: number;
  end: number;
  token: string;
  query: string;
}

export interface SlashReplacement {
  text: string;
  cursor: number;
}

export interface SlashCommandBody {
  text: string;
  cursor: number;
}

export interface RegisteredSlashSkillEntry {
  description: string;
  usage?: number;
  origin?: string;
}

export interface SlashSkillRegistry {
  /** True when populated from Core's live `commands.catalog` response. */
  loaded: boolean;
  /** Map from registered bare command token (no leading `/`) to Core metadata. */
  tokens: ReadonlyMap<string, RegisteredSlashSkillEntry>;
  /** Additional command/alias tokens from the active slash catalog. */
  reservedTokens?: ReadonlySet<string>;
}

export interface ComposerSkillCandidate {
  skill: SkillInfo;
  /** Canonical Core-registered slash token (no leading `/`, no whitespace). */
  commandToken: string;
  command: string;
  displayName: string;
  description: string;
  categoryLabel: string;
  originLabel: string;
}

export interface ParsedSlashCommand {
  name: string;
  arg: string;
}

function lower(value: string): string {
  return value.trim().toLowerCase();
}

function skillOriginLabel(skill: SkillInfo): string {
  const origin = resolveSkillOrigin(skill);
  if (origin === "external") return "外部";
  if (origin === "user") return "自建";
  return "内置";
}

function provenanceFromCatalogOrigin(origin?: string): SkillInfo["provenance"] {
  if (origin === "bundled" || origin === "hub" || origin === "external" || origin === "agent") {
    return origin;
  }
  return "agent";
}

function isSameTierPathDisambiguatedSkill(skill: SkillInfo): boolean {
  if (!skill.name.includes("/")) return false;
  if (!skill.source_path && !skill.skill_file) return true;
  return slashSkillNameMatchesSourcePath(skill.name, skill.source_path, skill.skill_file);
}

export function getLeadingSlashToken(
  text: string,
  selectionStart: number,
  selectionEnd = selectionStart,
): LeadingSlashToken | null {
  if (selectionStart !== selectionEnd) return null;
  const leadingWhitespace = text.match(/^\s*/)?.[0].length ?? 0;
  if (text[leadingWhitespace] !== "/") return null;

  let end = text.length;
  for (let i = leadingWhitespace; i < text.length; i += 1) {
    if (/\s/.test(text[i] ?? "")) {
      end = i;
      break;
    }
  }

  if (selectionStart < leadingWhitespace + 1 || selectionStart > end) return null;
  const token = text.slice(leadingWhitespace, end);
  return {
    start: leadingWhitespace,
    end,
    token,
    query: token.slice(1),
  };
}

export function replaceLeadingSlashToken(
  text: string,
  range: LeadingSlashToken,
  skillName: string,
): SlashReplacement {
  const prefix = text.slice(0, range.start);
  const suffix = text.slice(range.end).replace(/^\s+/, "");
  const insertion = `/${skillName} `;
  return {
    text: `${prefix}${insertion}${suffix}`,
    cursor: prefix.length + insertion.length,
  };
}

export function extractBodyAfterLeadingSlashToken(
  text: string,
  range: LeadingSlashToken,
): SlashCommandBody {
  const body = text.slice(range.end).replace(/^\s+/, "");
  return {
    text: body,
    cursor: 0,
  };
}

/**
 * Detect the skill-name sub-token while the caret is inside the `/skill <name>`
 * region (i.e. the leading command is exactly `/skill`, a space follows, and
 * the caret sits within the name word — not yet in the free-form body).
 */
export function getSkillNamespaceToken(
  text: string,
  selectionStart: number,
  selectionEnd = selectionStart,
): LeadingSlashToken | null {
  if (selectionStart !== selectionEnd) return null;
  const leadingWhitespace = text.match(/^\s*/)?.[0].length ?? 0;
  if (text[leadingWhitespace] !== "/") return null;

  let firstEnd = text.length;
  for (let i = leadingWhitespace; i < text.length; i += 1) {
    if (/\s/.test(text[i] ?? "")) {
      firstEnd = i;
      break;
    }
  }
  const firstToken = text.slice(leadingWhitespace, firstEnd).toLowerCase();
  if (firstToken !== `/${SKILL_NAMESPACE}` || firstEnd >= text.length) return null;

  let nameStart = firstEnd;
  while (nameStart < text.length && /\s/.test(text[nameStart] ?? "")) nameStart += 1;
  let nameEnd = text.length;
  for (let i = nameStart; i < text.length; i += 1) {
    if (/\s/.test(text[i] ?? "")) {
      nameEnd = i;
      break;
    }
  }

  if (selectionStart <= firstEnd || selectionStart > nameEnd) return null;

  return {
    start: leadingWhitespace,
    end: nameEnd,
    token: text.slice(leadingWhitespace, nameEnd),
    query: text.slice(nameStart, nameEnd),
  };
}

export function buildSkillCommandText(commandToken: string, body: string): string {
  const trimmedBody = body.trim();
  const head = `/${SKILL_NAMESPACE} ${commandToken}`;
  return trimmedBody ? `${head} ${trimmedBody}` : head;
}

export function parseLeadingSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith("/")) return null;
  const match = trimmed.match(/^\/(\S+)(?:\s+([\s\S]*))?$/);
  if (!match?.[1]) return null;
  return {
    name: match[1],
    arg: match[2]?.trim() ?? "",
  };
}

/**
 * Resolve composer text of the form `/skill <token> [arg…]` into the canonical
 * dispatchable command token + argument, or null when it isn't a safe, known
 * skill invocation. Built-in/reserved command tokens (such as `queue`) are
 * always rejected so `/skill <token>` can never trigger built-in handlers.
 */
export function resolveComposerSkillCommand(
  text: string,
  skillNames: readonly string[] | null | undefined,
): ParsedSlashCommand | null {
  if (!skillNames?.length) return null;
  const match = text
    .trimStart()
    .match(new RegExp(`^/${SKILL_NAMESPACE}\\s+(\\S+)(?:\\s+([\\s\\S]*))?$`, "i"));
  if (!match?.[1]) return null;

  const canonicalByLower = new Map<string, string>();
  for (const raw of skillNames) {
    if (!raw || /\s/.test(raw)) continue;
    if (isReservedSlashCommandToken(raw)) continue;
    canonicalByLower.set(raw.toLowerCase(), raw);
  }
  const canonical = canonicalByLower.get(match[1].toLowerCase());
  if (!canonical) return null;
  return { name: canonical, arg: match[2]?.trim() ?? "" };
}

interface ResolvedSkillRecord {
  skill: SkillInfo;
  commandToken: string;
}

/**
 * Resolve the list of enabled skills that Core can actually dispatch via
 * `command.dispatch`. When Core's live `commands.catalog.skills` registry is
 * loaded, it is the single source of truth; otherwise fall back to Core's exact
 * `slugify_skill_name` + duplicate/built-in collision rules.
 */
export function resolveComposerSkillCandidates(
  skills: readonly SkillInfo[] | null | undefined,
  registry?: SlashSkillRegistry | null,
): ResolvedSkillRecord[] {
  const enabledSkills = (skills ?? []).filter((sk) => sk.enabled);

  if (registry?.loaded) {
    const out: ResolvedSkillRecord[] = [];
    const claimedTokens = new Set<string>();
    const validTokens = new Map<string, RegisteredSlashSkillEntry>();
    for (const [rawToken, entry] of registry.tokens.entries()) {
      const token = rawToken.replace(/^\/+/, "").trim().toLowerCase();
      if (!token || /\s/.test(token) || isReservedSlashCommandToken(token)) continue;
      validTokens.set(token, entry);
    }

    for (const sk of enabledSkills) {
      if (isSameTierPathDisambiguatedSkill(sk)) continue;
      const slug = slugifySkillName(sk.name);
      if (!slug || !validTokens.has(slug) || claimedTokens.has(slug)) continue;
      claimedTokens.add(slug);
      out.push({ skill: sk, commandToken: slug });
    }

    // Surface Core-registered skills absent from `/api/skills` (e.g., project-local `.hermes/skills/`).
    for (const [token, entry] of validTokens.entries()) {
      if (claimedTokens.has(token)) continue;
      claimedTokens.add(token);
      out.push({
        commandToken: token,
        skill: {
          name: token,
          description: entry.description || `Invoke the ${token} skill`,
          category: null,
          enabled: true,
          provenance: provenanceFromCatalogOrigin(entry.origin),
        },
      });
    }
    return out;
  }

  // Offline / older-Core fallback: mirror Core agent/skill_commands.py rules.
  const preliminary: Array<{ skill: SkillInfo; slug: string }> = [];
  const slugCounts = new Map<string, number>();
  for (const sk of enabledSkills) {
    if (isSameTierPathDisambiguatedSkill(sk)) continue;
    const slug = slugifySkillName(sk.name);
    if (!slug || /\s/.test(slug)) continue;
    if (isReservedSlashCommandToken(slug, registry?.reservedTokens)) continue;
    preliminary.push({ skill: sk, slug });
    slugCounts.set(slug, (slugCounts.get(slug) ?? 0) + 1);
  }

  return preliminary
    .filter(({ slug }) => slugCounts.get(slug) === 1)
    .map(({ skill, slug }) => ({ skill, commandToken: slug }));
}

function candidateRank(record: ResolvedSkillRecord, query: string, index: number): number | null {
  const { skill, commandToken } = record;
  if (!skill.enabled) return null;
  const q = lower(query);
  const translated = translateSkill(skill.name, skill.description);
  const categoryLabel = translateCategory(skill.category);
  if (!q) return 1000 + index;

  const command = `/${commandToken}`.toLowerCase();
  const tokenLower = commandToken.toLowerCase();
  const rawName = skill.name.toLowerCase();
  const displayName = translated.displayName.toLowerCase();
  const description = translated.description.toLowerCase();
  const rawDescription = skill.description.toLowerCase();
  const category = `${skill.category ?? ""} ${categoryLabel}`.toLowerCase();

  if (tokenLower === q || rawName === q || command === `/${q}`) return 0;
  if (tokenLower.startsWith(q) || rawName.startsWith(q) || command.startsWith(`/${q}`)) return 10;
  if (displayName === q) return 20;
  if (displayName.includes(q)) return 30;
  if (tokenLower.includes(q) || rawName.includes(q) || command.includes(q)) return 40;
  if (category.includes(q)) return 60;
  if (description.includes(q) || rawDescription.includes(q)) return 80;
  return null;
}

function toCandidate(record: ResolvedSkillRecord): ComposerSkillCandidate {
  const { skill, commandToken } = record;
  const translated = translateSkill(skill.name, skill.description);
  return {
    skill,
    commandToken,
    command: `/${SKILL_NAMESPACE} ${commandToken}`,
    displayName: translated.displayName,
    description: translated.description,
    categoryLabel: translateCategory(skill.category),
    originLabel: skillOriginLabel(skill),
  };
}

export function filterComposerSkills(
  skills: readonly SkillInfo[] | null | undefined,
  query: string,
  limit = 30,
  registry?: SlashSkillRegistry | null,
): ComposerSkillCandidate[] {
  const resolved = resolveComposerSkillCandidates(skills, registry);
  const ranked = resolved
    .map((record, index) => {
      const rank = candidateRank(record, query, index);
      return rank === null ? null : { record, index, rank };
    })
    .filter((item): item is { record: ResolvedSkillRecord; index: number; rank: number } => Boolean(item))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit);

  return ranked.map(({ record }) => toCandidate(record));
}

/**
 * Filter enabled skills for top-level `/` slash discovery (#770).
 * On an empty `/` query, prioritize user/hub-installed skills first and cap the
 * preview list so newly imported custom skills are immediately discoverable
 * without flooding the slash command menu.
 */
export function filterTopLevelSlashSkills(
  skills: readonly SkillInfo[] | null | undefined,
  query: string,
  limit = 12,
  registry?: SlashSkillRegistry | null,
): ComposerSkillCandidate[] {
  const resolved = resolveComposerSkillCandidates(skills, registry);
  if (!resolved.length) return [];
  const trimmed = query.trim();
  if (trimmed) {
    return resolved
      .map((record, index) => {
        const rank = candidateRank(record, trimmed, index);
        return rank === null ? null : { record, index, rank };
      })
      .filter((item): item is { record: ResolvedSkillRecord; index: number; rank: number } => Boolean(item))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .slice(0, Math.max(limit, 20))
      .map(({ record }) => toCandidate(record));
  }
  const prioritized = [...resolved].sort((a, b) => {
    const aUser = isUserSkill(a.skill) ? 0 : 1;
    const bUser = isUserSkill(b.skill) ? 0 : 1;
    return aUser - bUser;
  });
  return prioritized.slice(0, limit).map(toCandidate);
}
