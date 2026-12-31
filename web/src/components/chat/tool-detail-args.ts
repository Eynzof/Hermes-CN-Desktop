import { localizeToolArgKey } from "./tool-catalog";
import type { ToolDetailBlock, ToolDetailMetaItem } from "./tool-detail";

export const MEMORY_ACTION_LABELS: Record<string, string> = {
  add: "新增",
  replace: "更新",
  remove: "删除",
  delete: "删除",
  read: "读取",
  list: "查看",
};

export const MEMORY_TARGET_LABELS: Record<string, string> = {
  memory: "长期记忆",
  user: "用户画像",
};

export const LEGACY_MEMORY_ARG_KEYS = new Set([
  "action",
  "op",
  "target",
  "store",
  "content",
  "text",
  "old_text",
]);

const WIKI_STRUCTURED_OUTPUT_KEYS = [
  "pageUid",
  "page_uid",
  "hits",
  "blocks",
  "createdPages",
  "page",
] as const;

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function firstString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = asString(record[key]);
    if (val) return val;
  }
  return undefined;
}

function collapseOneLine(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\s+/g, " ").trim();
}

export function formatMemoryRowSummary(
  args: Record<string, unknown> | undefined,
): string | undefined {
  const rawAction = firstString(args, ["action", "op"]);
  const rawTarget = firstString(args, ["target", "store"]);
  const action = rawAction ? (MEMORY_ACTION_LABELS[rawAction.toLowerCase()] ?? rawAction) : undefined;
  const target = rawTarget ? (MEMORY_TARGET_LABELS[rawTarget.toLowerCase()] ?? rawTarget) : undefined;
  const content = firstString(args, ["content", "text", "old_text"]);
  const head = [action, target].filter(Boolean).join(" · ");
  if (head && content) return `${head} · ${collapseOneLine(content)}`;
  if (content) return collapseOneLine(content);
  if (head) return head;

  const page = firstString(args, ["page", "title"]);
  const question = firstString(args, ["question"]);
  if (page && question) return `${collapseOneLine(page)} · ${collapseOneLine(question)}`;
  const fallback = firstString(args, ["query", "page", "title", "question"]);
  return fallback ? collapseOneLine(fallback) : undefined;
}

export function formatGenericToolArgs(
  args: Record<string, unknown>,
  normalizeText: (text: string) => string,
): { meta: ToolDetailMetaItem[]; input?: ToolDetailBlock } {
  const entries = Object.entries(args).filter(
    ([, value]) => value !== undefined && value !== null && value !== "",
  );
  const meta: ToolDetailMetaItem[] = [];
  const complexEntries: Record<string, unknown> = {};

  for (const [key, value] of entries) {
    const displayKey = localizeToolArgKey(key);
    if (typeof value === "string" && !value.includes("\n") && value.length <= 120) {
      meta.push({ label: displayKey, value });
    } else if (typeof value === "number" || typeof value === "boolean") {
      meta.push({ label: displayKey, value: String(value) });
    } else {
      complexEntries[key] = value;
    }
  }

  let input: ToolDetailBlock | undefined;
  const complexKeys = Object.keys(complexEntries);
  if (complexKeys.length === 1) {
    const key = complexKeys[0]!;
    const value = complexEntries[key];
    if (typeof value === "string") {
      const text = normalizeText(value);
      input = { label: localizeToolArgKey(key), text, copyText: text, mono: false };
    } else {
      const text = JSON.stringify(value, null, 2);
      input = { label: localizeToolArgKey(key), text, copyText: text, mono: true };
    }
  } else if (complexKeys.length > 1) {
    const localized = Object.fromEntries(
      complexKeys.map((key) => [localizeToolArgKey(key), complexEntries[key]]),
    );
    const text = JSON.stringify(localized, null, 2);
    input = { label: "参数", text, copyText: text, mono: true };
  }

  return { meta, input };
}

export function hasWikiStructuredFields(record: Record<string, unknown>): boolean {
  return WIKI_STRUCTURED_OUTPUT_KEYS.some((key) => {
    const value = record[key];
    if (value === undefined || value === null) return false;
    if (typeof value === "string") return value.trim().length > 0;
    return true;
  });
}

export function formatWikiHits(items: unknown[]): string | undefined {
  const lines: string[] = [];
  for (const item of items) {
    const rec = asRecord(item);
    if (!rec) continue;
    const title = asString(rec.pageTitle) ?? asString(rec.title);
    const pageUid = asString(rec.pageUid) ?? asString(rec.page_uid);
    const snippet = asString(rec.snippet) ?? asString(rec.content) ?? asString(rec.text);
    const header = [title, pageUid].filter(Boolean).join(" · ");
    if (header) {
      lines.push(snippet ? `${header}\n  ${collapseOneLine(snippet)}` : header);
    } else if (snippet) {
      lines.push(collapseOneLine(snippet));
    }
  }
  return lines.length > 0 ? lines.join("\n") : undefined;
}
