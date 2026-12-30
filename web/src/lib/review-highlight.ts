// Strictly lazy-loaded syntax highlighter for the Git review diff pane (H284b).
// Zero static runtime imports of `@lezer/*` or `@codemirror/*` so the main entry
// bundle stays free of grammar and highlight engine code.

import type { Parser } from "@lezer/common";
import type { Highlighter } from "@lezer/highlight";
import { fileExtension } from "./preview-rail";

export type ReviewHighlightLanguage =
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "python"
  | "rust"
  | "json"
  | "yaml"
  | "css"
  | "html"
  | "markdown"
  | "sql"
  | "xml";

export type ReviewSyntaxRole =
  | "keyword"
  | "string"
  | "regexp"
  | "comment"
  | "function"
  | "number"
  | "constant"
  | "type"
  | "tag"
  | "attr"
  | "operator"
  | "heading"
  | "link"
  | "invalid";

export interface ReviewHighlightSegment {
  text: string;
  role: ReviewSyntaxRole | null;
}

export type ReviewHighlightedLine = ReviewHighlightSegment[];

/** Skip full AST parse on huge patches to keep UI interaction responsive. */
export const MAX_REVIEW_HIGHLIGHT_CHARS = 120_000;

const EXT_TO_LANG: Record<string, ReviewHighlightLanguage> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  py: "python",
  pyi: "python",
  rs: "rust",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  sql: "sql",
  xml: "xml",
  svg: "xml",
  plist: "xml",
};

const LANG_DISPLAY_LABEL: Record<ReviewHighlightLanguage, string> = {
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  jsx: "JSX",
  python: "Python",
  rust: "Rust",
  json: "JSON",
  yaml: "YAML",
  css: "CSS",
  html: "HTML",
  markdown: "Markdown",
  sql: "SQL",
  xml: "XML",
};

const VALID_ROLES = new Set<ReviewSyntaxRole>([
  "keyword",
  "string",
  "regexp",
  "comment",
  "function",
  "number",
  "constant",
  "type",
  "tag",
  "attr",
  "operator",
  "heading",
  "link",
  "invalid",
]);

interface LezerEngine {
  highlightTree: typeof import("@lezer/highlight").highlightTree;
  highlighter: Highlighter;
}

let engineCache: LezerEngine | null = null;
let enginePromise: Promise<LezerEngine | null> | null = null;
const parserCache = new Map<ReviewHighlightLanguage, Parser>();
const parserPromises = new Map<ReviewHighlightLanguage, Promise<Parser | null>>();

const PARSER_LOADERS: Record<ReviewHighlightLanguage, () => Promise<Parser>> = {
  typescript: async () => (await import("@codemirror/lang-javascript")).typescriptLanguage.parser,
  tsx: async () => (await import("@codemirror/lang-javascript")).tsxLanguage.parser,
  javascript: async () => (await import("@codemirror/lang-javascript")).javascriptLanguage.parser,
  jsx: async () => (await import("@codemirror/lang-javascript")).jsxLanguage.parser,
  python: async () => (await import("@codemirror/lang-python")).pythonLanguage.parser,
  rust: async () => (await import("@codemirror/lang-rust")).rustLanguage.parser,
  json: async () => (await import("@codemirror/lang-json")).jsonLanguage.parser,
  yaml: async () => (await import("@codemirror/lang-yaml")).yamlLanguage.parser,
  css: async () => (await import("@codemirror/lang-css")).cssLanguage.parser,
  html: async () => (await import("@codemirror/lang-html")).htmlLanguage.parser,
  markdown: async () => (await import("@codemirror/lang-markdown")).markdownLanguage.parser,
  sql: async () => (await import("@codemirror/lang-sql")).sql().language.parser,
  xml: async () => (await import("@codemirror/lang-xml")).xmlLanguage.parser,
};

export function detectReviewLanguage(filePath: string): ReviewHighlightLanguage | null {
  const ext = fileExtension(filePath);
  return ext ? (EXT_TO_LANG[ext] ?? null) : null;
}

export function reviewLanguageLabel(filePath: string): string | null {
  const lang = detectReviewLanguage(filePath);
  return lang ? LANG_DISPLAY_LABEL[lang] : null;
}

export function plainHighlightLines(lines: readonly string[]): ReviewHighlightedLine[] {
  return lines.map((line) => (line ? [{ text: line, role: null }] : []));
}

async function loadEngine(): Promise<LezerEngine | null> {
  if (engineCache) return engineCache;
  if (!enginePromise) {
    enginePromise = import("@lezer/highlight")
      .then(({ highlightTree, tagHighlighter, tags: t }) => {
        const highlighter = tagHighlighter([
          {
            tag: [
              t.keyword,
              t.modifier,
              t.controlKeyword,
              t.operatorKeyword,
              t.moduleKeyword,
              t.definitionKeyword,
            ],
            class: "keyword",
          },
          { tag: [t.string, t.special(t.string), t.attributeValue, t.inserted], class: "string" },
          { tag: [t.regexp, t.escape], class: "regexp" },
          {
            tag: [t.comment, t.lineComment, t.blockComment, t.docComment, t.meta, t.processingInstruction],
            class: "comment",
          },
          {
            tag: [
              t.function(t.variableName),
              t.function(t.propertyName),
              t.definition(t.function(t.variableName)),
              t.labelName,
            ],
            class: "function",
          },
          { tag: [t.number, t.integer, t.float, t.bool, t.atom], class: "number" },
          { tag: [t.constant(t.variableName), t.standard(t.variableName)], class: "constant" },
          { tag: [t.typeName, t.className, t.namespace, t.macroName], class: "type" },
          { tag: [t.tagName], class: "tag" },
          { tag: [t.attributeName, t.propertyName], class: "attr" },
          {
            tag: [t.operator, t.punctuation, t.separator, t.bracket, t.angleBracket, t.derefOperator],
            class: "operator",
          },
          { tag: [t.heading], class: "heading" },
          { tag: [t.link, t.url], class: "link" },
          { tag: [t.deleted, t.invalid], class: "invalid" },
        ]);
        engineCache = { highlightTree, highlighter };
        return engineCache;
      })
      .catch(() => null)
      .finally(() => {
        enginePromise = null;
      });
  }
  return enginePromise;
}

async function loadParser(language: ReviewHighlightLanguage): Promise<Parser | null> {
  const cached = parserCache.get(language);
  if (cached) return cached;
  let pending = parserPromises.get(language);
  if (!pending) {
    pending = PARSER_LOADERS[language]()
      .then((parser) => {
        parserCache.set(language, parser);
        return parser;
      })
      .catch(() => null)
      .finally(() => {
        parserPromises.delete(language);
      });
    parserPromises.set(language, pending);
  }
  return pending;
}

function normalizeRole(classes: string): ReviewSyntaxRole | null {
  const first = classes.trim().split(/\s+/)[0] as ReviewSyntaxRole | undefined;
  return first && VALID_ROLES.has(first) ? first : null;
}

function appendRange(lines: ReviewHighlightedLine[], text: string, role: ReviewSyntaxRole | null): void {
  if (!text) return;
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) lines.push([]);
    const chunk = parts[i];
    if (!chunk) continue;
    const target = lines[lines.length - 1]!;
    const prev = target[target.length - 1];
    if (prev && prev.role === role) {
      prev.text += chunk;
    } else {
      target.push({ text: chunk, role });
    }
  }
}

function tokenizeCodeLines(
  rawLines: readonly string[],
  engine: LezerEngine,
  parser: Parser,
): ReviewHighlightedLine[] {
  if (rawLines.length === 0) return [];
  const source = rawLines.join("\n");
  if (source.length > MAX_REVIEW_HIGHLIGHT_CHARS) {
    return plainHighlightLines(rawLines);
  }

  const tree = parser.parse(source);
  const out: ReviewHighlightedLine[] = [[]];
  let cursor = 0;

  engine.highlightTree(tree, engine.highlighter, (from, to, classes) => {
    if (from > cursor) {
      appendRange(out, source.slice(cursor, from), null);
    }
    if (to > from) {
      const start = Math.max(from, cursor);
      if (to > start) {
        appendRange(out, source.slice(start, to), normalizeRole(classes));
      }
      cursor = Math.max(cursor, to);
    }
  });

  if (cursor < source.length) {
    appendRange(out, source.slice(cursor), null);
  }

  while (out.length < rawLines.length) out.push([]);
  return out.slice(0, rawLines.length);
}

/**
 * Synchronously highlight code lines when the language parser & engine are
 * already cached; returns `null` when async loading is still required.
 */
export function highlightReviewLinesSync(
  rawLines: readonly string[],
  filePath: string,
): ReviewHighlightedLine[] | null {
  if (rawLines.length === 0) return [];
  const lang = detectReviewLanguage(filePath);
  if (!lang) return plainHighlightLines(rawLines);
  const totalChars = rawLines.reduce((sum, l) => sum + l.length + 1, 0);
  if (totalChars > MAX_REVIEW_HIGHLIGHT_CHARS) return plainHighlightLines(rawLines);
  if (!engineCache) return null;
  const parser = parserCache.get(lang);
  if (!parser) return null;
  try {
    return tokenizeCodeLines(rawLines, engineCache, parser);
  } catch {
    return plainHighlightLines(rawLines);
  }
}

/**
 * Lazily load `@lezer/highlight` and the matching `@codemirror/lang-*` grammar
 * chunk on demand, then tokenize `rawLines`. Falls back to plain text on
 * unsupported extensions, oversized input, or loader failures.
 */
export async function highlightReviewLinesAsync(
  rawLines: readonly string[],
  filePath: string,
): Promise<ReviewHighlightedLine[]> {
  const sync = highlightReviewLinesSync(rawLines, filePath);
  if (sync) return sync;
  const lang = detectReviewLanguage(filePath);
  if (!lang) return plainHighlightLines(rawLines);
  const [engine, parser] = await Promise.all([loadEngine(), loadParser(lang)]);
  if (!engine || !parser) return plainHighlightLines(rawLines);
  try {
    return tokenizeCodeLines(rawLines, engine, parser);
  } catch {
    return plainHighlightLines(rawLines);
  }
}

export function __resetReviewHighlightCacheForTests(): void {
  engineCache = null;
  enginePromise = null;
  parserCache.clear();
  parserPromises.clear();
}
