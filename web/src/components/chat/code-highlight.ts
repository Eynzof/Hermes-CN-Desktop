import { highlightTree, tagHighlighter, tags as t } from "@lezer/highlight";
import type { Parser } from "@lezer/common";
import type { BundledLanguage, CodeHighlighterPlugin } from "streamdown";

/**
 * Maximum code block size (characters) eligible for syntax highlighting.
 * Blocks larger than 50 KB degrade immediately to plain monochrome lines so
 * streaming and large log pastes stay 60fps smooth without main-thread jank.
 */
export const MAX_HIGHLIGHT_CHARS = 50_000;

export type SyntaxRole =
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
  | "strong"
  | "emphasis"
  | "strikethrough"
  | "invalid";

export interface HighlightedSegment {
  content: string;
  role: SyntaxRole | null;
}

export type HighlightedLine = HighlightedSegment[];

export type CanonicalHighlightLanguage =
  | "javascript"
  | "jsx"
  | "typescript"
  | "tsx"
  | "python"
  | "rust"
  | "json"
  | "css"
  | "html"
  | "xml"
  | "markdown"
  | "sql"
  | "yaml"
  | "shell"
  | "go"
  | "c"
  | "cpp"
  | "java"
  | "kotlin"
  | "csharp"
  | "ruby"
  | "swift"
  | "toml"
  | "diff"
  | "dockerfile"
  | "properties";

const SYNTAX_COLOR_VAR: Record<SyntaxRole, string | undefined> = {
  keyword: "var(--cm-syn-keyword)",
  string: "var(--cm-syn-string)",
  regexp: "var(--cm-syn-regexp)",
  comment: "var(--cm-syn-comment)",
  function: "var(--cm-syn-function)",
  number: "var(--cm-syn-number)",
  constant: "var(--cm-syn-constant)",
  type: "var(--cm-syn-type)",
  tag: "var(--cm-syn-tag)",
  attr: "var(--cm-syn-attr)",
  operator: "var(--cm-syn-operator)",
  heading: "var(--cm-syn-heading)",
  link: "var(--cm-syn-link)",
  strong: undefined,
  emphasis: undefined,
  strikethrough: undefined,
  invalid: "var(--cm-syn-invalid)",
};

const LANGUAGE_ALIASES: Record<string, CanonicalHighlightLanguage> = {
  js: "javascript",
  javascript: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  typescript: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  py: "python",
  python: "python",
  python3: "python",
  py3: "python",
  pyi: "python",
  rs: "rust",
  rust: "rust",
  json: "json",
  jsonc: "json",
  json5: "json",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xhtml: "html",
  xml: "xml",
  svg: "xml",
  plist: "xml",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  sql: "sql",
  sqlite: "sql",
  postgres: "sql",
  postgresql: "sql",
  psql: "sql",
  mysql: "sql",
  yaml: "yaml",
  yml: "yaml",
  bash: "shell",
  sh: "shell",
  shell: "shell",
  shellscript: "shell",
  zsh: "shell",
  fish: "shell",
  ksh: "shell",
  console: "shell",
  env: "shell",
  dotenv: "shell",
  go: "go",
  golang: "go",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hh: "cpp",
  java: "java",
  kt: "kotlin",
  kotlin: "kotlin",
  cs: "csharp",
  csharp: "csharp",
  "c#": "csharp",
  rb: "ruby",
  ruby: "ruby",
  swift: "swift",
  toml: "toml",
  diff: "diff",
  patch: "diff",
  dockerfile: "dockerfile",
  docker: "dockerfile",
  ini: "properties",
  cfg: "properties",
  conf: "properties",
  properties: "properties",
};

const SUPPORTED_LANGUAGE_LIST = Object.keys(LANGUAGE_ALIASES) as BundledLanguage[];

/**
 * Matches `code-editor/theme.ts` (`TOKEN_HIGHLIGHT_STYLE`) so chat code blocks,
 * ApprovalCard previews, and the CodeMirror file editor share one visual grammar.
 */
const LEZER_TAG_HIGHLIGHTER = tagHighlighter([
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
  {
    tag: [t.string, t.special(t.string), t.attributeValue, t.inserted],
    class: "string",
  },
  {
    tag: [t.regexp, t.escape],
    class: "regexp",
  },
  {
    tag: [
      t.comment,
      t.lineComment,
      t.blockComment,
      t.docComment,
      t.meta,
      t.processingInstruction,
    ],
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
  {
    tag: [t.number, t.integer, t.float, t.bool, t.atom],
    class: "number",
  },
  {
    tag: [t.constant(t.variableName), t.standard(t.variableName)],
    class: "constant",
  },
  {
    tag: [t.typeName, t.className, t.namespace, t.macroName],
    class: "type",
  },
  {
    tag: [t.tagName],
    class: "tag",
  },
  {
    tag: [t.attributeName, t.propertyName],
    class: "attr",
  },
  {
    tag: [
      t.operator,
      t.punctuation,
      t.separator,
      t.bracket,
      t.angleBracket,
      t.derefOperator,
    ],
    class: "operator",
  },
  {
    tag: [t.heading],
    class: "heading",
  },
  {
    tag: [t.link, t.url],
    class: "link",
  },
  {
    tag: [t.strong],
    class: "strong",
  },
  {
    tag: [t.emphasis],
    class: "emphasis",
  },
  {
    tag: [t.strikethrough],
    class: "strikethrough",
  },
  {
    tag: [t.deleted, t.invalid],
    class: "invalid",
  },
]);

const PARSER_LOADERS: Record<CanonicalHighlightLanguage, () => Promise<Parser>> = {
  javascript: async () => {
    const { javascriptLanguage } = await import("@codemirror/lang-javascript");
    return javascriptLanguage.parser;
  },
  jsx: async () => {
    const { jsxLanguage } = await import("@codemirror/lang-javascript");
    return jsxLanguage.parser;
  },
  typescript: async () => {
    const { typescriptLanguage } = await import("@codemirror/lang-javascript");
    return typescriptLanguage.parser;
  },
  tsx: async () => {
    const { tsxLanguage } = await import("@codemirror/lang-javascript");
    return tsxLanguage.parser;
  },
  python: async () => {
    const { pythonLanguage } = await import("@codemirror/lang-python");
    return pythonLanguage.parser;
  },
  rust: async () => {
    const { rustLanguage } = await import("@codemirror/lang-rust");
    return rustLanguage.parser;
  },
  json: async () => {
    const { jsonLanguage } = await import("@codemirror/lang-json");
    return jsonLanguage.parser;
  },
  css: async () => {
    const { cssLanguage } = await import("@codemirror/lang-css");
    return cssLanguage.parser;
  },
  html: async () => {
    const { htmlLanguage } = await import("@codemirror/lang-html");
    return htmlLanguage.parser;
  },
  xml: async () => {
    const { xmlLanguage } = await import("@codemirror/lang-xml");
    return xmlLanguage.parser;
  },
  markdown: async () => {
    const { markdownLanguage } = await import("@codemirror/lang-markdown");
    return markdownLanguage.parser;
  },
  sql: async () => {
    const { sql } = await import("@codemirror/lang-sql");
    return sql().language.parser;
  },
  yaml: async () => {
    const { yamlLanguage } = await import("@codemirror/lang-yaml");
    return yamlLanguage.parser;
  },
  shell: async () => {
    const [{ StreamLanguage }, { shell }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/shell"),
    ]);
    return StreamLanguage.define(shell).parser;
  },
  go: async () => {
    const [{ StreamLanguage }, { go }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/go"),
    ]);
    return StreamLanguage.define(go).parser;
  },
  c: async () => {
    const [{ StreamLanguage }, { c }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(c).parser;
  },
  cpp: async () => {
    const [{ StreamLanguage }, { cpp }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(cpp).parser;
  },
  java: async () => {
    const [{ StreamLanguage }, { java }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(java).parser;
  },
  kotlin: async () => {
    const [{ StreamLanguage }, { kotlin }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(kotlin).parser;
  },
  csharp: async () => {
    const [{ StreamLanguage }, { csharp }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/clike"),
    ]);
    return StreamLanguage.define(csharp).parser;
  },
  ruby: async () => {
    const [{ StreamLanguage }, { ruby }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/ruby"),
    ]);
    return StreamLanguage.define(ruby).parser;
  },
  swift: async () => {
    const [{ StreamLanguage }, { swift }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/swift"),
    ]);
    return StreamLanguage.define(swift).parser;
  },
  toml: async () => {
    const [{ StreamLanguage }, { toml }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/toml"),
    ]);
    return StreamLanguage.define(toml).parser;
  },
  diff: async () => {
    const [{ StreamLanguage }, { diff }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/diff"),
    ]);
    return StreamLanguage.define(diff).parser;
  },
  dockerfile: async () => {
    const [{ StreamLanguage }, { dockerFile }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/dockerfile"),
    ]);
    return StreamLanguage.define(dockerFile).parser;
  },
  properties: async () => {
    const [{ StreamLanguage }, { properties }] = await Promise.all([
      import("@codemirror/language"),
      import("@codemirror/legacy-modes/mode/properties"),
    ]);
    return StreamLanguage.define(properties).parser;
  },
};

const parserCache = new Map<CanonicalHighlightLanguage, Parser>();
const inFlightParsers = new Map<CanonicalHighlightLanguage, Promise<Parser | null>>();

const MAX_RESULT_CACHE = 96;
const streamdownResultCache = new Map<string, StreamdownHighlightResult>();

interface StreamdownHighlightToken {
  bgColor?: string;
  color?: string;
  content: string;
  htmlAttrs?: Record<string, string>;
  htmlStyle?: Record<string, string>;
  offset?: number;
}

interface StreamdownHighlightResult {
  bg?: string;
  fg?: string;
  rootStyle?: string | false;
  tokens: StreamdownHighlightToken[][];
}

export function resolveHighlightLanguage(language?: string | null): CanonicalHighlightLanguage | null {
  if (!language) return null;
  const cleaned = language.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (!cleaned) return null;
  return LANGUAGE_ALIASES[cleaned] ?? null;
}

export function loadHighlightParser(language: CanonicalHighlightLanguage): Promise<Parser | null> {
  const cached = parserCache.get(language);
  if (cached) return Promise.resolve(cached);

  let pending = inFlightParsers.get(language);
  if (!pending) {
    const loader = PARSER_LOADERS[language];
    pending = loader()
      .then((parser) => {
        parserCache.set(language, parser);
        return parser;
      })
      .catch(() => null)
      .finally(() => {
        inFlightParsers.delete(language);
      });
    inFlightParsers.set(language, pending);
  }
  return pending;
}

export function plainCodeToLines(code: string): HighlightedLine[] {
  return code.split("\n").map((line) => (line ? [{ content: line, role: null }] : []));
}

function appendRangeToLines(lines: HighlightedLine[], text: string, role: SyntaxRole | null): void {
  if (!text) return;
  const parts = text.split("\n");
  for (let i = 0; i < parts.length; i += 1) {
    if (i > 0) lines.push([]);
    const segment = parts[i];
    if (!segment) continue;
    const currentLine = lines[lines.length - 1];
    const prev = currentLine[currentLine.length - 1];
    if (prev && prev.role === role) {
      prev.content += segment;
    } else {
      currentLine.push({ content: segment, role });
    }
  }
}

function normalizeRole(classes: string): SyntaxRole | null {
  const first = classes.trim().split(/\s+/)[0] as SyntaxRole | undefined;
  return first && first in SYNTAX_COLOR_VAR ? first : null;
}

function tokenizeWithParser(code: string, parser: Parser): HighlightedLine[] {
  const tree = parser.parse(code);
  const lines: HighlightedLine[] = [[]];
  let cursor = 0;

  highlightTree(tree, LEZER_TAG_HIGHLIGHTER, (from, to, classes) => {
    if (from > cursor) {
      appendRangeToLines(lines, code.slice(cursor, from), null);
    }
    if (to > from) {
      const start = Math.max(from, cursor);
      if (to > start) {
        appendRangeToLines(lines, code.slice(start, to), normalizeRole(classes));
      }
      cursor = Math.max(cursor, to);
    }
  });

  if (cursor < code.length) {
    appendRangeToLines(lines, code.slice(cursor), null);
  }

  return lines;
}

/**
 * Synchronously highlight `code` when its parser is already loaded in memory.
 * Returns plain lines immediately for unsupported languages or blocks > 50 KB,
 * or `null` when a supported language parser still needs to be loaded.
 */
export function highlightCodeLinesSync(
  code: string,
  language?: string | null,
): HighlightedLine[] | null {
  if (!code) return [[]];
  if (code.length > MAX_HIGHLIGHT_CHARS) return plainCodeToLines(code);
  const canonical = resolveHighlightLanguage(language);
  if (!canonical) return plainCodeToLines(code);
  const parser = parserCache.get(canonical);
  if (!parser) return null;

  try {
    return tokenizeWithParser(code, parser);
  } catch {
    return plainCodeToLines(code);
  }
}

export async function highlightCodeLinesAsync(
  code: string,
  language?: string | null,
): Promise<HighlightedLine[]> {
  const sync = highlightCodeLinesSync(code, language);
  if (sync) return sync;
  const canonical = resolveHighlightLanguage(language);
  if (!canonical) return plainCodeToLines(code);
  const parser = await loadHighlightParser(canonical);
  if (!parser) return plainCodeToLines(code);
  try {
    return tokenizeWithParser(code, parser);
  } catch {
    return plainCodeToLines(code);
  }
}

interface EmbeddedHeredocMatch {
  bodyLanguage: CanonicalHighlightLanguage;
  headerLineEnd: number;
  bodyStart: number;
  bodyEnd: number;
}

const HEREDOC_LANG_RE = /\b(python3?|node|ruby|bash|sh|zsh)\b[^\n]*<<-?\s*(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))/;

/**
 * Detect a single embedded heredoc body inside a shell command (e.g.
 * `python3 - <<'EOF'\n...\nEOF`) so ApprovalCard previews highlight Python /
 * Node heredoc scripts in their native language instead of a single green string.
 */
export function detectEmbeddedHeredoc(code: string): EmbeddedHeredocMatch | null {
  const firstNewline = code.indexOf("\n");
  if (firstNewline === -1) return null;
  const match = code.slice(0, firstNewline).match(HEREDOC_LANG_RE);
  if (!match) return null;

  const interpreter = match[1];
  const delimiter = match[2] ?? match[3] ?? match[4];
  if (!delimiter) return null;

  const bodyLanguage: CanonicalHighlightLanguage | null =
    interpreter === "python" || interpreter === "python3"
      ? "python"
      : interpreter === "node"
        ? "javascript"
        : interpreter === "ruby"
          ? "ruby"
          : null;
  if (!bodyLanguage) return null;

  const bodyStart = firstNewline + 1;
  const rest = code.slice(bodyStart);
  const restLines = rest.split("\n");
  let offset = bodyStart;
  for (let i = 0; i < restLines.length; i += 1) {
    if (restLines[i].trim() === delimiter) {
      return {
        bodyLanguage,
        headerLineEnd: firstNewline,
        bodyStart,
        bodyEnd: i === 0 ? bodyStart : offset - 1,
      };
    }
    offset += restLines[i].length + 1;
  }

  // Unterminated heredoc (e.g. truncated preview): highlight the remaining body.
  return {
    bodyLanguage,
    headerLineEnd: firstNewline,
    bodyStart,
    bodyEnd: code.length,
  };
}

export function highlightShellCommandSync(code: string): HighlightedLine[] | null {
  if (!code) return [[]];
  if (code.length > MAX_HIGHLIGHT_CHARS) return plainCodeToLines(code);

  const heredoc = detectEmbeddedHeredoc(code);
  if (!heredoc) {
    return highlightCodeLinesSync(code, "shell");
  }

  const shellParser = parserCache.get("shell");
  const bodyParser = parserCache.get(heredoc.bodyLanguage);
  if (!shellParser || !bodyParser) return null;

  try {
    const headerLines = tokenizeWithParser(code.slice(0, heredoc.headerLineEnd), shellParser);
    const bodyText = code.slice(heredoc.bodyStart, heredoc.bodyEnd);
    const bodyLines = bodyText ? tokenizeWithParser(bodyText, bodyParser) : [];
    const hasTrailing = heredoc.bodyEnd < code.length;
    const trailingLines = hasTrailing
      ? tokenizeWithParser(code.slice(heredoc.bodyEnd + 1), shellParser)
      : [];
    return [...headerLines, ...bodyLines, ...trailingLines];
  } catch {
    return plainCodeToLines(code);
  }
}

export async function loadShellCommandParsers(code: string): Promise<void> {
  const heredoc = detectEmbeddedHeredoc(code);
  if (heredoc) {
    await Promise.all([
      loadHighlightParser("shell"),
      loadHighlightParser(heredoc.bodyLanguage),
    ]);
  } else {
    await loadHighlightParser("shell");
  }
}

function toStreamdownResult(lines: HighlightedLine[]): StreamdownHighlightResult {
  const tokens: StreamdownHighlightToken[][] = lines.map((line) => {
    if (line.length === 0) {
      return [{ content: "", offset: 0 }];
    }
    let offset = 0;
    return line.map((seg) => {
      const tokenOffset = offset;
      offset += seg.content.length;
      if (!seg.role) {
        return { content: seg.content, offset: tokenOffset };
      }
      const color = SYNTAX_COLOR_VAR[seg.role];
      return {
        content: seg.content,
        color,
        htmlAttrs: { "data-syn": seg.role },
        offset: tokenOffset,
      };
    });
  });

  return {
    bg: "transparent",
    fg: "inherit",
    tokens,
  };
}

function cacheStreamdownResult(key: string, result: StreamdownHighlightResult): void {
  if (streamdownResultCache.size >= MAX_RESULT_CACHE) {
    const oldestKey = streamdownResultCache.keys().next().value;
    if (oldestKey !== undefined) streamdownResultCache.delete(oldestKey);
  }
  streamdownResultCache.set(key, result);
}

/**
 * Streamdown `CodeHighlighterPlugin` backed by the repo's already-installed
 * `@lezer/highlight`, `@codemirror/lang-*`, and `@codemirror/legacy-modes`.
 *
 * - First occurrence of a language dynamically loads its Lezer grammar chunk
 *   and invokes Streamdown's async `callback`.
 * - Every subsequent highlight (including streaming token updates) hits the
 *   synchronous parser cache + LRU cache for 60fps zero-jank rendering.
 * - Blocks > 50 KB or unknown/plain languages return plain monochrome lines.
 */
export const lezerCodeHighlighterPlugin: CodeHighlighterPlugin = {
  // Streamdown's plugin type constrains `name` to `"shiki"` even for custom adapters.
  name: "shiki",
  type: "code-highlighter",
  getSupportedLanguages() {
    return SUPPORTED_LANGUAGE_LIST;
  },
  getThemes() {
    return ["github-light", "github-dark"];
  },
  supportsLanguage(language: BundledLanguage) {
    return resolveHighlightLanguage(language) !== null;
  },
  highlight(options, callback) {
    const { code, language } = options;
    if (!code) return toStreamdownResult([[]]);
    if (code.length > MAX_HIGHLIGHT_CHARS) {
      return toStreamdownResult(plainCodeToLines(code));
    }

    const canonical = resolveHighlightLanguage(language);
    if (!canonical) {
      return toStreamdownResult(plainCodeToLines(code));
    }

    const cacheKey = `${canonical}\0${code}`;
    const cachedResult = streamdownResultCache.get(cacheKey);
    if (cachedResult) return cachedResult;

    const syncLines = highlightCodeLinesSync(code, canonical);
    if (syncLines) {
      const result = toStreamdownResult(syncLines);
      cacheStreamdownResult(cacheKey, result);
      return result;
    }

    if (callback) {
      void loadHighlightParser(canonical).then((parser) => {
        const lines = parser
          ? (() => {
              try {
                return tokenizeWithParser(code, parser);
              } catch {
                return plainCodeToLines(code);
              }
            })()
          : plainCodeToLines(code);
        const result = toStreamdownResult(lines);
        cacheStreamdownResult(cacheKey, result);
        callback(result);
      });
    }

    return null;
  },
};

/** Clear parser/result caches (tests only). */
export function __resetCodeHighlightCacheForTests(): void {
  parserCache.clear();
  inFlightParsers.clear();
  streamdownResultCache.clear();
}
