import { readUiValue, writeUiValue } from "@/lib/ui-store";

export type WrapCategory = "prose" | "code";

export interface WrapPreferenceMap {
  prose?: boolean;
  code?: boolean;
}

export const WRAP_PREF_UI_KEY = "hermes.preview-editor-wrap";

const PROSE_EXTENSIONS = new Set([
  "md",
  "markdown",
  "mdx",
  "mdc",
  "txt",
  "text",
  "log",
  "rst",
  "adoc",
  "asciidoc",
  "org",
  "tex",
  "csv",
  "tsv",
]);

const PROSE_BASENAMES = new Set([
  "readme",
  "license",
  "licence",
  "changelog",
  "changes",
  "notice",
  "authors",
  "contributors",
  "todo",
  "agents",
  "claude",
  "soul",
]);

function normalizedBasename(filePath: string): string {
  const cleaned = (filePath || "").replace(/[\\/]+$/, "");
  return (cleaned.split(/[\\/]/).pop() ?? "").toLowerCase();
}

function normalizedExtension(base: string): string {
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot + 1);
}

/**
 * Markdown and plain-text / prose documents default to soft-wrapping long lines;
 * source code defaults to horizontal scrolling unless the user toggles it.
 */
export function classifyWrapCategory(filePath: string): WrapCategory {
  const base = normalizedBasename(filePath);
  const ext = normalizedExtension(base);
  if (ext) {
    return PROSE_EXTENSIONS.has(ext) ? "prose" : "code";
  }
  return PROSE_BASENAMES.has(base) ? "prose" : "code";
}

export function defaultWrapForFile(filePath: string): boolean {
  return classifyWrapCategory(filePath) === "prose";
}

function normalizePrefMap(raw: unknown): WrapPreferenceMap {
  if (!raw || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const out: WrapPreferenceMap = {};
  if (typeof record.prose === "boolean") out.prose = record.prose;
  if (typeof record.code === "boolean") out.code = record.code;
  return out;
}

export function readWrapPreference(filePath: string): boolean {
  const category = classifyWrapCategory(filePath);
  const prefs = normalizePrefMap(readUiValue<unknown>(WRAP_PREF_UI_KEY, {}));
  const saved = prefs[category];
  return typeof saved === "boolean" ? saved : defaultWrapForFile(filePath);
}

export function writeWrapPreference(filePath: string, wrap: boolean): void {
  const category = classifyWrapCategory(filePath);
  const prefs = normalizePrefMap(readUiValue<unknown>(WRAP_PREF_UI_KEY, {}));
  writeUiValue(WRAP_PREF_UI_KEY, {
    ...prefs,
    [category]: wrap,
  });
}
