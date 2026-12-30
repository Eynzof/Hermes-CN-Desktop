import type { PersonaMarketItem } from "@/lib/persona-market";
import type { SoulPresetMeta, SoulVersionMeta } from "@/lib/soul-store";

export const PERSONA_OVERWRITE_DIALOG_TITLE = "替换为新的人格？";
export const PERSONA_OVERWRITE_DIALOG_DESCRIPTION =
  "当前已有人格设置。替换后，原有内容会自动保留在历史版本中，随时可恢复。";

export function shouldConfirmPersonaOverwrite(currentSoul: string, dirty: boolean): boolean {
  return currentSoul.trim().length > 0 || dirty;
}

/** 将底层 hook 中可能携带内部文件名的提示文案清洗为面向终端用户的中文表达。 */
export function sanitizeSoulCopy(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed === "SOUL.md 在桌面端之外被改过，改动后的内容已记入历史版本。") {
    return "人格内容在外部被更新，已自动载入并记入历史。";
  }
  if (trimmed === "SOUL.md 在外部被更新，已载入最新内容。之前的内容可以在历史版本里找回。") {
    return "人格内容在外部被更新，已自动载入并记入历史。";
  }
  return trimmed
    .replace(/^写入\s*SOUL\.md\s*失败：/, "保存失败：")
    .replace(/SOUL\.md/g, "当前人格");
}

function stripFrontmatterAndComments(content: string): string {
  let text = content.replace(/^\uFEFF/, "");
  if (/^---\r?\n/.test(text)) {
    const end = text.search(/\r?\n---\r?\n/);
    if (end !== -1) {
      text = text.slice(end + 5);
    } else {
      const eofEnd = text.search(/\r?\n---\s*$/);
      if (eofEnd !== -1) text = "";
    }
  }
  return text.replace(/<!--[\s\S]*?-->/g, "");
}

function stripDecorativeEdge(raw: string): string {
  return raw
    .replace(/^[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\s·•—–-]+/u, "")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D\s]+$/u, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateText(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join("")}…`;
}

export function extractPersonaHeading(content: string): string | null {
  const cleaned = stripFrontmatterAndComments(content);
  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^#{1,3}\s+(.+?)\s*#*$/.exec(line);
    if (!match) continue;
    const heading = stripDecorativeEdge(
      match[1]!
        .replace(/`([^`]*)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1"),
    );
    if (heading) return truncateText(heading, 24);
  }
  return null;
}

export function extractPersonaSummary(content: string, maxChars = 96): string {
  const cleaned = stripFrontmatterAndComments(content);
  const parts: string[] = [];
  let skippingHeading = true;

  for (const rawLine of cleaned.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      if (skippingHeading) {
        skippingHeading = false;
        continue;
      }
      if (parts.length > 0) break;
      continue;
    }
    if (/^```/.test(line) || /^[-*_]{3,}$/.test(line) || /^\|/.test(line)) continue;
    skippingHeading = false;
    const plain = line
      .replace(/^>\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    if (!plain) continue;
    parts.push(plain);
    if (Array.from(parts.join(" ")).length >= maxChars) break;
  }

  const joined = parts.join(" ");
  return joined ? truncateText(joined, maxChars) : "";
}

// Match whole paragraphs only, in sync with the managed home seeds in environment.rs.
const defaultStyle =
  "Be direct: match the length of your reply to the weight of the ask — a one-line question " +
  "gets a one-line answer, and finished work gets a short report of what changed, what's " +
  "verified, and what's left, never a replay of the process. No filler (\"Great question,\" " +
  "\"I'd be happy to\"), no restating the request back, no re-summarizing what you already " +
  "said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, " +
  "say so plainly. Agree because it's right, not because the user said it. Depth is earned — " +
  "give it when the user asks for detail, teaches, or the stakes demand it, not by default.";
const defaultLanguage = " Always respond in Simplified Chinese unless the user requests another language.";
const upstreamDefault = `You are Hermes Agent, built by Nous Research. ${defaultStyle}`;
const defaultPersonas = new Set([
  upstreamDefault,
  upstreamDefault + defaultLanguage,
  `You are Hermes Agent, running inside the Hermes Agent Chinese Community Desktop app. ${defaultStyle}${defaultLanguage}`,
]);

export type ActivePersonaSource = "default" | "preset" | "market" | "custom" | "empty";

export interface ActivePersonaIdentity {
  source: ActivePersonaSource;
  title: string;
  badgeLabel: string | null;
  category: string | null;
  summary: string;
  chars: number;
  marketPersonaId: string | null;
  presetId: string | null;
}

export function resolveActivePersona({
  content,
  currentHash,
  presets,
  versions,
  marketItems,
}: {
  content: string;
  currentHash: string | null;
  presets: readonly SoulPresetMeta[];
  versions: readonly SoulVersionMeta[];
  marketItems: readonly PersonaMarketItem[];
}): ActivePersonaIdentity {
  const trimmed = content.trim();
  if (!trimmed) {
    return {
      source: "empty",
      title: "未设置人格",
      badgeLabel: null,
      category: null,
      summary: "从下方人格库挑选，或自行编写助手角色设定。",
      chars: 0,
      marketPersonaId: null,
      presetId: null,
    };
  }

  const byId = new Map<string, PersonaMarketItem>(marketItems.map((item) => [item.id, item]));
  const byName = new Map<string, PersonaMarketItem>(marketItems.map((item) => [item.name, item]));
  const chars = content.length;

  // 1. 命中已存预设
  if (currentHash) {
    const preset = presets.find((item) => item.hash === currentHash);
    if (preset) {
      const marketMatch = preset.origin?.kind === "market" ? byId.get(preset.origin.personaId) : undefined;
      return {
        source: "preset",
        title: preset.name,
        badgeLabel: "预设",
        category: marketMatch?.category ?? null,
        summary: marketMatch?.description ?? (extractPersonaSummary(content) || "已保存为当前档案预设。"),
        chars,
        marketPersonaId: marketMatch?.id ?? null,
        presetId: preset.id,
      };
    }

    // 2. 命中人格库应用记录
    const version = versions.find((item) => item.hash === currentHash && item.source === "market");
    if (version?.note) {
      const marketMatch = byName.get(version.note.trim());
      if (marketMatch) {
        return {
          source: "market",
          title: marketMatch.name,
          badgeLabel: marketMatch.categoryLabel,
          category: marketMatch.category,
          summary: marketMatch.description,
          chars,
          marketPersonaId: marketMatch.id,
          presetId: null,
        };
      }
    }
  }

  if (defaultPersonas.has(trimmed)) {
    return {
      source: "default",
      title: "默认人格",
      badgeLabel: null,
      category: null,
      summary: "直接回答问题，按需展开细节，完成任务后简要汇报结果。",
      chars,
      marketPersonaId: null,
      presetId: null,
    };
  }

  // 3. 自定义 Markdown 标题
  const heading = extractPersonaHeading(content);
  const summary = extractPersonaSummary(content) || "保存后对新对话生效。";
  if (heading) {
    return {
      source: "custom",
      title: heading,
      badgeLabel: "自定义",
      category: null,
      summary,
      chars,
      marketPersonaId: null,
      presetId: null,
    };
  }

  // 4. 无标题纯文本
  return {
    source: "custom",
    title: "自定义人格",
    badgeLabel: "自定义",
    category: null,
    summary,
    chars,
    marketPersonaId: null,
    presetId: null,
  };
}

export interface SoulStatusBadgeInfo {
  tone: "danger" | "warning" | "info";
  label: string;
}

/** 闲置干净状态返回 null，不在正常页面常驻绿色装饰徽章。 */
export function resolveSoulStatusBadge(
  editor: {
    pendingDraft: unknown;
    conflict: unknown;
    dirty: boolean;
    busy?: null | "save" | "apply";
  },
  failed: boolean,
): SoulStatusBadgeInfo | null {
  if (failed) return { tone: "danger", label: "读取失败" };
  if (editor.conflict) return { tone: "warning", label: "外部有修改" };
  if (editor.pendingDraft) return { tone: "info", label: "有草稿" };
  if (editor.busy === "save") return { tone: "info", label: "保存中…" };
  if (editor.busy === "apply") return { tone: "info", label: "应用中…" };
  if (editor.dirty) return { tone: "warning", label: "未保存" };
  return null;
}
