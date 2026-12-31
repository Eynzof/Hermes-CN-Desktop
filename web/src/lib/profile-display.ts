import { readUiValue, subscribeUiKey, writeUiValue } from "@/lib/ui-store";
import {
  ASSISTANT_AVATAR_KEY,
  ASSISTANT_DISPLAY_NAME_KEY,
  DEFAULT_ASSISTANT_DISPLAY_NAME,
  normalizeAssistantDisplayName,
  normalizeRasterImageDataUrl,
} from "@/stores/ui";
import type { Agent, RosterProfile } from "@/lib/bots/roster";

export const DEFAULT_PROFILE_SLUG = "default";
export const DEFAULT_PROFILE_LABEL = "默认档案";
export const PROFILE_CUSTOM_LABELS_KEY = "hermes.profile-display-labels";
const LOCAL_STORAGE_KEY = "hermes:profile-display-labels";

/** Core profile directory slug constraint: lowercase ASCII/digits/-/_ starting with alphanumeric, max 64 chars. */
export const PROFILE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export type ProfileLabelMap = Record<string, string>;

export interface ProfileBotMeta {
  /** Underlying profile directory slug (some callers pass `name`, others `profile`). */
  name?: string;
  profile?: string;
  label?: string;
  title?: string;
  displayName?: string;
  hasAvatar?: boolean;
  blob?: string;
}

export interface ProfileDisplayOptions {
  /** Configured agents or bot metadata linked to profiles. */
  bots?: ReadonlyArray<ProfileBotMeta | Agent | RosterProfile>;
  /** User-defined custom display names keyed by profile slug. */
  customLabels?: Readonly<ProfileLabelMap>;
  /** User-configured default assistant display name (from `assistantDisplayNameAtom`). */
  assistantDisplayName?: string | null;
  /** User-configured default assistant avatar Data URL (from `assistantAvatarDataUrlAtom`). */
  assistantAvatarDataUrl?: string | null;
}

export type ResolveProfileDisplayOptions = ProfileDisplayOptions;

export interface ProfileDisplayInfo {
  /** Underlying Core profile directory slug (never mutated). */
  slug: string;
  /** Primary user-facing name (Chinese or custom display label). */
  label: string;
  /** Original ASCII slug shown in light muted mono when different from `label`. */
  secondarySlug: string | null;
  /** Where `label` came from. */
  source: "custom" | "agent" | "assistant" | "default" | "slug";
  /** Linked agent or custom default assistant avatar metadata when available. */
  avatarAgent?: {
    name: string;
    label: string;
    hasAvatar: boolean;
    blob?: string;
    avatarDataUrl?: string | null;
  };
}

type Listener = () => void;
const listeners = new Set<Listener>();
let cachedLabels: ProfileLabelMap | null = null;
let uiStoreSubscriptionInstalled = false;

function normalizeText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function normalizeLabelMap(raw: unknown): ProfileLabelMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ProfileLabelMap = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const slug = key.trim();
    const label = normalizeText(value);
    if (slug && label) out[slug] = label;
  }
  return out;
}

function readLocalStorageLabels(): ProfileLabelMap {
  if (typeof localStorage === "undefined") return {};
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return {};
    return normalizeLabelMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

function writeLocalStorageLabels(map: ProfileLabelMap): void {
  if (typeof localStorage === "undefined") return;
  try {
    if (Object.keys(map).length === 0) {
      localStorage.removeItem(LOCAL_STORAGE_KEY);
    } else {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

function ensureUiStoreSync(): void {
  if (uiStoreSubscriptionInstalled) return;
  uiStoreSubscriptionInstalled = true;
  subscribeUiKey(PROFILE_CUSTOM_LABELS_KEY, () => {
    cachedLabels = null;
    listeners.forEach((listener) => listener());
  });
}

function loadMergedLabels(): ProfileLabelMap {
  ensureUiStoreSync();
  // Merge localStorage (persists across profile switches, since ui_store is per-profile)
  // with current profile's ui_store KV (ui_store wins for same key if both present).
  const fromLocal = readLocalStorageLabels();
  const fromUiStore = normalizeLabelMap(readUiValue<unknown>(PROFILE_CUSTOM_LABELS_KEY, {}));
  return { ...fromLocal, ...fromUiStore };
}

/** Stable snapshot reference for `useSyncExternalStore`. */
export function readProfileCustomLabels(): ProfileLabelMap {
  if (!cachedLabels) {
    cachedLabels = loadMergedLabels();
  }
  return cachedLabels;
}

function persistLabels(next: ProfileLabelMap): void {
  const normalized = normalizeLabelMap(next);
  cachedLabels = normalized;
  writeLocalStorageLabels(normalized);
  writeUiValue(PROFILE_CUSTOM_LABELS_KEY, normalized);
  listeners.forEach((listener) => listener());
}

function resolveCustomAssistantName(explicit: string | null | undefined): string {
  const raw =
    explicit !== undefined
      ? explicit
      : readUiValue<string>(ASSISTANT_DISPLAY_NAME_KEY, "");
  const normalized = normalizeAssistantDisplayName(raw);
  return normalized && normalized !== DEFAULT_ASSISTANT_DISPLAY_NAME ? normalized : "";
}

function resolveCustomAssistantAvatar(explicit: string | null | undefined): string {
  const raw =
    explicit !== undefined
      ? explicit
      : readUiValue<string>(ASSISTANT_AVATAR_KEY, "");
  return normalizeRasterImageDataUrl(raw);
}

export function setProfileCustomLabel(slug: string, label: string): void {
  const cleanSlug = slug.trim();
  const cleanLabel = normalizeText(label);
  if (!cleanSlug) return;
  const current = { ...readProfileCustomLabels() };
  const hasCustomAssistantName =
    cleanSlug === DEFAULT_PROFILE_SLUG && Boolean(resolveCustomAssistantName(undefined));
  if (
    !cleanLabel ||
    (cleanSlug === DEFAULT_PROFILE_SLUG && cleanLabel === DEFAULT_PROFILE_LABEL && !hasCustomAssistantName) ||
    cleanLabel === cleanSlug
  ) {
    delete current[cleanSlug];
  } else {
    current[cleanSlug] = cleanLabel;
  }
  persistLabels(current);
}

export function removeProfileCustomLabel(slug: string): void {
  const cleanSlug = slug.trim();
  if (!cleanSlug) return;
  const current = { ...readProfileCustomLabels() };
  if (!(cleanSlug in current)) return;
  delete current[cleanSlug];
  persistLabels(current);
}

export function renameProfileCustomLabel(oldSlug: string, newSlug: string, explicitLabel?: string): void {
  const from = oldSlug.trim();
  const to = newSlug.trim();
  if (!from || !to) return;
  const current = { ...readProfileCustomLabels() };
  const inherited = explicitLabel !== undefined ? normalizeText(explicitLabel) : current[from];
  if (from !== to) delete current[from];
  if (inherited && inherited !== to && !(to === DEFAULT_PROFILE_SLUG && inherited === DEFAULT_PROFILE_LABEL)) {
    current[to] = inherited;
  } else {
    delete current[to];
  }
  persistLabels(current);
}

export function subscribeProfileCustomLabels(listener: Listener): () => void {
  ensureUiStoreSync();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function __resetProfileCustomLabelsForTests(): void {
  cachedLabels = null;
  writeLocalStorageLabels({});
  listeners.forEach((listener) => listener());
}

function botSlugOf(bot: ProfileBotMeta | Agent | RosterProfile): string {
  if ("profile" in bot && typeof bot.profile === "string" && bot.profile.trim()) {
    return bot.profile.trim();
  }
  if ("name" in bot && typeof bot.name === "string" && bot.name.trim()) {
    return bot.name.trim();
  }
  return "";
}

function botDisplayLabelOf(bot: ProfileBotMeta | Agent | RosterProfile, slug: string): string {
  if ("meta" in bot && bot.meta && typeof bot.meta.title === "string" && bot.meta.title.trim()) {
    return bot.meta.title.trim();
  }
  if ("title" in bot && typeof bot.title === "string" && bot.title.trim()) {
    return bot.title.trim();
  }
  if ("label" in bot && typeof bot.label === "string" && bot.label.trim()) {
    const label = bot.label.trim();
    // Ignore default fallback "Hermes" for `default` profile unless explicitly titled in meta/displayName.
    if (slug === DEFAULT_PROFILE_SLUG && label === DEFAULT_ASSISTANT_DISPLAY_NAME) {
      if ("displayName" in bot && typeof bot.displayName === "string" && bot.displayName.trim()) {
        const displayName = bot.displayName.trim();
        return displayName === DEFAULT_ASSISTANT_DISPLAY_NAME ? "" : displayName;
      }
      return "";
    }
    return label;
  }
  if ("displayName" in bot && typeof bot.displayName === "string" && bot.displayName.trim()) {
    const displayName = bot.displayName.trim();
    if (slug === DEFAULT_PROFILE_SLUG && displayName === DEFAULT_ASSISTANT_DISPLAY_NAME) {
      return "";
    }
    return displayName;
  }
  return "";
}

function toAvatarAgent(
  bot: ProfileBotMeta | Agent | RosterProfile | undefined,
  slug: string,
  resolvedLabel: string,
  assistantAvatarDataUrl: string,
): ProfileDisplayInfo["avatarAgent"] {
  const hasBotAvatar = Boolean(bot && "hasAvatar" in bot && bot.hasAvatar === true);
  const isAgent = Boolean(
    bot && ("meta" in bot || "blob" in bot || "title" in bot || "label" in bot),
  );
  if (bot && (isAgent || hasBotAvatar)) {
    return {
      name: slug,
      label: resolvedLabel,
      hasAvatar: hasBotAvatar,
      blob: "blob" in bot && typeof bot.blob === "string" ? bot.blob : undefined,
    };
  }
  if (slug === DEFAULT_PROFILE_SLUG && assistantAvatarDataUrl) {
    return {
      name: slug,
      label: resolvedLabel,
      hasAvatar: true,
      avatarDataUrl: assistantAvatarDataUrl,
    };
  }
  return undefined;
}

/**
 * Resolve a profile's human-friendly display name while preserving the underlying Core slug.
 *
 * Priority:
 * 1. User-defined custom display label (`customLabels[slug]`)
 * 2. Linked agent / bot Chinese title (matched via `bot.profile` or `bot.name`)
 * 3. `default` -> user custom assistant display name (when non-default) -> `默认档案`
 * 4. Raw profile slug fallback
 */
export function resolveProfileDisplay(
  profileName: string | null | undefined,
  options: ProfileDisplayOptions = {},
): ProfileDisplayInfo {
  const slug = (profileName ?? "").trim() || DEFAULT_PROFILE_SLUG;
  const customLabels = options.customLabels ?? readProfileCustomLabels();
  const matchedBot = options.bots?.find((bot) => botSlugOf(bot) === slug);
  const assistantAvatar =
    slug === DEFAULT_PROFILE_SLUG
      ? resolveCustomAssistantAvatar(options.assistantAvatarDataUrl)
      : "";

  const custom = normalizeText(customLabels[slug]);
  if (custom) {
    return {
      slug,
      label: custom,
      secondarySlug: custom === slug ? null : slug,
      source: "custom",
      avatarAgent: toAvatarAgent(matchedBot, slug, custom, assistantAvatar),
    };
  }

  if (matchedBot) {
    const botLabel = botDisplayLabelOf(matchedBot, slug);
    if (botLabel && botLabel !== slug) {
      return {
        slug,
        label: botLabel,
        secondarySlug: slug,
        source: "agent",
        avatarAgent: toAvatarAgent(matchedBot, slug, botLabel, assistantAvatar),
      };
    }
  }

  if (slug === DEFAULT_PROFILE_SLUG) {
    const assistantName = resolveCustomAssistantName(options.assistantDisplayName);
    if (assistantName && assistantName !== slug) {
      return {
        slug,
        label: assistantName,
        secondarySlug: DEFAULT_PROFILE_SLUG,
        source: "assistant",
        avatarAgent: toAvatarAgent(matchedBot, slug, assistantName, assistantAvatar),
      };
    }
    return {
      slug,
      label: DEFAULT_PROFILE_LABEL,
      secondarySlug: DEFAULT_PROFILE_SLUG,
      source: "default",
      avatarAgent: toAvatarAgent(matchedBot, slug, DEFAULT_PROFILE_LABEL, assistantAvatar),
    };
  }

  return {
    slug,
    label: slug,
    secondarySlug: null,
    source: "slug",
    avatarAgent: toAvatarAgent(matchedBot, slug, slug, assistantAvatar),
  };
}

/** Format profile display name for inline prose/banners (e.g., `默认档案 (default)`, `财务官 (cfo)`, or `work`). */
export function formatProfileDisplay(
  profileName: string | null | undefined,
  options: ProfileDisplayOptions = {},
): string {
  const info = resolveProfileDisplay(profileName, options);
  return info.secondarySlug ? `${info.label} (${info.secondarySlug})` : info.label;
}

export function isValidProfileSlug(value: string): boolean {
  return PROFILE_SLUG_RE.test(value.trim());
}

export function hasNonAsciiChars(value: string): boolean {
  return /[^\x00-\x7f]/.test(value);
}

/** Common Chinese role/domain terms mapped to readable ASCII tokens for clean Core directory names. */
const ZH_TERM_SLUGS: ReadonlyArray<readonly [string, string]> = [
  ["工作助手", "work-assistant"],
  ["代码审查", "code-review"],
  ["代码评审", "code-review"],
  ["智能助手", "ai-assistant"],
  ["个人助手", "personal-assistant"],
  ["产品经理", "product-manager"],
  ["项目经理", "project-manager"],
  ["前端开发", "frontend-dev"],
  ["后端开发", "backend-dev"],
  ["全栈开发", "fullstack-dev"],
  ["数据分析", "data-analyst"],
  ["测试工程师", "qa-engineer"],
  ["运维工程师", "ops-engineer"],
  ["调研专家", "researcher"],
  ["资料研究员", "researcher"],
  ["研究员", "researcher"],
  ["档案官", "archivist"],
  ["财务官", "cfo"],
  ["幕僚长", "chief"],
  ["备忘官", "memo"],
  ["总控", "chief"],
  ["助手", "assistant"],
  ["专员", "specialist"],
  ["专家", "expert"],
  ["顾问", "advisor"],
  ["工作", "work"],
  ["生活", "life"],
  ["个人", "personal"],
  ["团队", "team"],
  ["项目", "project"],
  ["代码", "code"],
  ["审查", "review"],
  ["开发", "dev"],
  ["研发", "dev"],
  ["设计", "design"],
  ["产品", "product"],
  ["运营", "ops"],
  ["运维", "ops"],
  ["测试", "qa"],
  ["数据", "data"],
  ["写作", "writer"],
  ["文案", "copywriter"],
  ["翻译", "translator"],
  ["调研", "research"],
  ["学习", "study"],
  ["财务", "finance"],
  ["法务", "legal"],
  ["法律", "legal"],
  ["客服", "support"],
  ["营销", "marketing"],
  ["销售", "sales"],
  ["档案", "archive"],
  ["备忘", "memo"],
  ["笔记", "notes"],
  ["默认", "default"],
  ["主", "main"],
  ["我的", "my"],
];

function shortStableHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(4, "0").slice(0, 6);
}

function sanitizeAsciiSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/[-_]{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 64);
}

function dedupeSlug(base: string, existingSlugs: Iterable<string>): string {
  const taken = new Set(Array.from(existingSlugs, (name) => name.trim().toLowerCase()).filter(Boolean));
  const root = base.slice(0, 64);
  if (!taken.has(root)) return root;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const tail = `-${suffix}`;
    const candidate = `${root.slice(0, Math.max(1, 64 - tail.length))}${tail}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `profile-${shortStableHash(`${root}-${Date.now()}`)}`;
}

/**
 * Convert an arbitrary Chinese or mixed display name into a guaranteed-safe Core profile slug
 * matching `/^[a-z0-9][a-z0-9_-]{0,63}$/`, resolving collisions against `existingSlugs`.
 */
export function slugifyProfileName(
  input: string,
  existingSlugs: Iterable<string> = [],
): string {
  const trimmed = normalizeText(input);
  if (!trimmed) return "";

  if (!hasNonAsciiChars(trimmed)) {
    const ascii = sanitizeAsciiSlug(trimmed);
    const base = ascii && PROFILE_SLUG_RE.test(ascii) ? ascii : `profile-${shortStableHash(trimmed)}`;
    return dedupeSlug(base, existingSlugs);
  }

  let cursor = trimmed;
  const tokens: string[] = [];
  for (const [term, mapped] of ZH_TERM_SLUGS) {
    if (cursor.includes(term)) {
      tokens.push(mapped);
      cursor = cursor.split(term).join(" ");
    }
  }
  // Preserve any inline ASCII words/numbers (e.g. "我的 GPT4 助手" -> "my-assistant-gpt4").
  const asciiParts = cursor.match(/[a-zA-Z0-9]+/g);
  if (asciiParts) {
    for (const part of asciiParts) {
      tokens.push(part.toLowerCase());
    }
  }

  // Deduplicate adjacent/repeated tokens while preserving order.
  const uniqueTokens: string[] = [];
  for (const token of tokens) {
    if (token && !uniqueTokens.includes(token)) uniqueTokens.push(token);
  }

  // Drop weak possessive "my" whenever more descriptive tokens exist (e.g. "我的工作助手" -> "work-assistant").
  const withoutMy = uniqueTokens.filter((token) => token !== "my");
  const meaningful = withoutMy.length > 0 ? withoutMy : uniqueTokens;

  let base = sanitizeAsciiSlug(meaningful.join("-"));
  // Avoid colliding with Core's reserved "default" name when user names something like "默认助手".
  if (!base || base === DEFAULT_PROFILE_SLUG || !PROFILE_SLUG_RE.test(base)) {
    base = `profile-${shortStableHash(trimmed)}`;
  }

  return dedupeSlug(base, existingSlugs);
}
