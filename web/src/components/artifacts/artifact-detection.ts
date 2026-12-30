import type { ArtifactKind } from "@hermes/protocol";

// Pure Markdown fenced-block artifact detector (Safari 15 safe: ZERO regex lookbehind).
//
// Thresholds match the frozen Desktop PR2 specification:
// - `html` / `htm`: full HTML document (`<!doctype html` or `<html`) >= 160 chars,
//   OR HTML fragment >= 1200 chars -> kind `"page"`
// - `svg` (or `xml` containing `<svg`): >= 1200 chars AND contains `<svg` -> kind `"svg"`
// - `slides` / `slide` / `deck` fence, OR `md`/`markdown` fence containing `<!-- aspect:` -> kind `"slides"`
// - Long code blocks: >= 48 lines OR >= 3000 chars, excluding `mermaid`, `diff`, `log`, `txt` -> kind `"code"`

export const HTML_DOC_MIN_CHARS = 160;
export const STREAMING_HTML_DOC_MIN_CHARS = 600;
export const HTML_FRAGMENT_MIN_CHARS = 1200;
export const JSX_COMPONENT_MIN_CHARS = 120;
export const SVG_MIN_CHARS = 1200;
export const CODE_MIN_LINES = 48;
export const CODE_MIN_CHARS = 3000;
export const MULTI_LANGUAGE_SHOWCASE_MIN_LANGS = 3;

const MERMAID_HEADER_RE =
  /^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|journey|gitGraph|mindmap|timeline|quadrantChart|xychart(?:-beta)?|sankey(?:-beta)?|block-beta|requirementDiagram|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|kanban|packet-beta|architecture-beta|radar-beta|zenuml)\b/;

const EXCLUDED_CODE_LANGS = new Set([
  "mermaid",
  "diff",
  "patch",
  "log",
  "logs",
  "txt",
  "text",
  "plaintext",
  "plain",
]);

const SLIDES_FENCE_LANGS = new Set(["slides", "slide", "deck", "marp"]);

const EXT_BY_LANGUAGE: Record<string, string> = {
  ts: "ts",
  typescript: "ts",
  tsx: "tsx",
  js: "js",
  javascript: "js",
  jsx: "jsx",
  mjs: "mjs",
  cjs: "cjs",
  py: "py",
  python: "py",
  rs: "rs",
  rust: "rs",
  go: "go",
  golang: "go",
  java: "java",
  kt: "kt",
  kotlin: "kt",
  c: "c",
  cpp: "cpp",
  cxx: "cpp",
  cs: "cs",
  csharp: "cs",
  rb: "rb",
  ruby: "rb",
  php: "php",
  swift: "swift",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  shell: "sh",
  sql: "sql",
  json: "json",
  yaml: "yaml",
  yml: "yml",
  toml: "toml",
  css: "css",
  scss: "scss",
  xml: "xml",
  html: "html",
  md: "md",
  markdown: "md",
  vue: "vue",
  svelte: "svelte",
  dockerfile: "dockerfile",
};

export interface DetectedArtifactBlock {
  kind: ArtifactKind;
  title: string;
  language: string;
  content: string;
  entryFile: string;
  lineCount: number;
  charCount: number;
  contentHash: string;
  /** True when the fence is still unclosed while streaming. */
  incomplete: boolean;
  /** Original raw fenced markdown (used for optional inline expand). */
  rawFence: string;
}

export type MarkdownArtifactSegment =
  | { type: "markdown"; text: string }
  | { type: "artifact"; artifact: DetectedArtifactBlock };

export function defaultEntryFileForArtifact(kind: ArtifactKind, language?: string): string {
  const normalized = (language ?? "").trim().toLowerCase();
  switch (kind) {
    case "page":
      if (normalized === "tsx") return "component.tsx";
      if (normalized === "jsx") return "component.jsx";
      return "index.html";
    case "slides":
      return "slides.md";
    case "svg":
      return "graphic.svg";
    case "markdown":
      if (normalized === "mermaid" || normalized === "mmd") return "diagram.mmd";
      return "doc.md";
    case "files":
      return "asset.json";
    case "code": {
      const ext = EXT_BY_LANGUAGE[normalized] ?? "txt";
      return ext === "dockerfile" ? "Dockerfile" : `snippet.${ext}`;
    }
    default:
      return "artifact.txt";
  }
}

export function isMermaidDiagramSource(content: string): boolean {
  const lines = content.split(/\r?\n/);
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) continue;
    if (i === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---") inFrontmatter = false;
      continue;
    }
    if (trimmed.startsWith("%%")) continue;
    return MERMAID_HEADER_RE.test(trimmed);
  }
  return false;
}

export function isRenderableJsxComponent(content: string): boolean {
  const trimmed = content.trim();
  if (trimmed.length < JSX_COMPONENT_MIN_CHARS) return false;
  const hasJsxMarkup = /<[A-Za-z][A-Za-z0-9._-]*(?:\s[^<>]*?)?\/?>|<>/.test(trimmed);
  if (!hasJsxMarkup) return false;
  return /\bexport\s+default\b|\bexport\s+(?:function|const)\s+[A-Z]|\bfunction\s+[A-Z][A-Za-z0-9_]*\s*\(|\bconst\s+[A-Z][A-Za-z0-9_]*\s*=|createRoot\s*\(/.test(
    trimmed,
  );
}

/**
 * Only final renderable page/diagram artifacts qualify for optional right-rail
 * auto-open. Regular long code snippets never auto-open the canvas.
 */
export function isAutoOpenRenderableArtifact(
  artifact: Pick<DetectedArtifactBlock, "kind" | "language">,
): boolean {
  if (artifact.kind === "page" || artifact.kind === "svg" || artifact.kind === "slides") {
    return true;
  }
  return artifact.kind === "markdown" && artifact.language === "mermaid";
}

/**
 * Deterministic 64-bit FNV-1a hex hash (16 hex chars) for idempotent
 * `(session_id, content_hash)` auto-persistence without async WebCrypto.
 */
export function computeArtifactContentHash(kind: ArtifactKind, content: string): string {
  const input = `${kind}\0${content}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x01000193);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${part1}${part2}`;
}

function countLines(content: string): number {
  if (!content) return 0;
  let lines = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === "\n") lines += 1;
  }
  return lines;
}

function stripHtmlTags(raw: string): string {
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function inferArtifactTitle(kind: ArtifactKind, language: string, content: string): string {
  if (kind === "page") {
    if (language === "jsx" || language === "tsx") {
      const compMatch = content.match(
        /(?:export\s+default\s+)?(?:function|const)\s+([A-Z][A-Za-z0-9_]{1,48})\b/,
      );
      if (compMatch?.[1]) {
        return `${compMatch[1]} · ${language.toUpperCase()}`;
      }
      const h1Match = content.match(/<h1[^>]*>([\s\S]{1,120}?)<\/h1>/i);
      if (h1Match) {
        const cleaned = stripHtmlTags(h1Match[1]);
        if (cleaned) return cleaned;
      }
      return `${language.toUpperCase()} 交互组件`;
    }
    const titleMatch = content.match(/<title[^>]*>([\s\S]{1,120}?)<\/title>/i);
    if (titleMatch) {
      const cleaned = stripHtmlTags(titleMatch[1]);
      if (cleaned) return cleaned;
    }
    const h1Match = content.match(/<h1[^>]*>([\s\S]{1,120}?)<\/h1>/i);
    if (h1Match) {
      const cleaned = stripHtmlTags(h1Match[1]);
      if (cleaned) return cleaned;
    }
    return "交互页面";
  }

  if (kind === "markdown" && language === "mermaid") {
    const titleMatch = content.match(/^\s*(?:title\s+|%%\s*title\s*:\s*)(.+)$/im);
    if (titleMatch?.[1]?.trim()) {
      return titleMatch[1].trim().slice(0, 80);
    }
    if (/^\s*sequenceDiagram\b/m.test(content)) return "时序图 · Mermaid";
    if (/^\s*(?:graph|flowchart)\b/m.test(content)) return "流程图 · Mermaid";
    if (/^\s*stateDiagram\b/m.test(content)) return "状态图 · Mermaid";
    if (/^\s*classDiagram\b/m.test(content)) return "类图 · Mermaid";
    if (/^\s*erDiagram\b/m.test(content)) return "实体关系图 · Mermaid";
    if (/^\s*gantt\b/m.test(content)) return "甘特图 · Mermaid";
    return "图表 · Mermaid";
  }

  if (kind === "svg") {
    const titleMatch = content.match(/<title[^>]*>([\s\S]{1,120}?)<\/title>/i);
    if (titleMatch) {
      const cleaned = stripHtmlTags(titleMatch[1]);
      if (cleaned) return cleaned;
    }
    return "SVG 矢量图";
  }

  if (kind === "slides") {
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("<!--")) continue;
      if (trimmed.startsWith("# ")) {
        const heading = trimmed.slice(2).trim();
        if (heading) return heading.slice(0, 80);
      }
      break;
    }
    return "演示文稿";
  }

  if (kind === "code") {
    const symMatch = content.match(
      /(?:export\s+)?(?:async\s+)?(?:function|class|interface|type|def|fn|struct|enum)\s+([A-Za-z_][A-Za-z0-9_]{1,48})/,
    );
    const langTag = language ? language.toUpperCase() : "代码";
    if (symMatch?.[1]) {
      return `${symMatch[1]} · ${langTag}`;
    }
    return language ? `${langTag} 代码片段` : "长代码片段";
  }

  return "产物";
}

function normalizeFenceLanguage(infoString: string): string {
  const token = infoString.trim().split(/\s+/)[0] ?? "";
  return token.toLowerCase();
}

/**
 * Decide whether a fenced code block qualifies as an inline `ArtifactCard`.
 */
export function classifyArtifactFence(
  infoString: string,
  content: string,
  options?: { incomplete?: boolean },
): Omit<DetectedArtifactBlock, "rawFence"> | null {
  const language = normalizeFenceLanguage(infoString);
  const trimmed = content.trim();
  const charCount = trimmed.length;
  const lineCount = countLines(content);

  if (charCount === 0) return null;

  // 1. Slides: explicit `slides` fence OR `md`/`markdown` fence declaring `<!-- aspect: ... -->`
  if (
    SLIDES_FENCE_LANGS.has(language) ||
    ((language === "md" || language === "markdown" || language === "") &&
      /<!--\s*aspect\s*:/i.test(content))
  ) {
    if (charCount < 16 && !options?.incomplete) return null;
    const kind: ArtifactKind = "slides";
    return {
      kind,
      title: inferArtifactTitle(kind, language, content),
      language: language || "slides",
      content,
      entryFile: defaultEntryFileForArtifact(kind),
      lineCount,
      charCount,
      contentHash: computeArtifactContentHash(kind, content),
      incomplete: Boolean(options?.incomplete),
    };
  }

  // 2. HTML page: full document >= 160 chars OR fragment >= 1200 chars
  if (language === "html" || language === "htm") {
    const isFullDoc = /<!doctype\s+html\b|<html[\s>]/i.test(trimmed);
    const meetsThreshold = isFullDoc
      ? charCount >= HTML_DOC_MIN_CHARS
      : charCount >= HTML_FRAGMENT_MIN_CHARS;
    if (!meetsThreshold) return null;
    const kind: ArtifactKind = "page";
    return {
      kind,
      title: inferArtifactTitle(kind, language, content),
      language,
      content,
      entryFile: defaultEntryFileForArtifact(kind),
      lineCount,
      charCount,
      contentHash: computeArtifactContentHash(kind, content),
      incomplete: Boolean(options?.incomplete),
    };
  }

  // 2b. Renderable JSX / TSX component -> kind "page" compiled offline via sucrase
  if ((language === "jsx" || language === "tsx") && isRenderableJsxComponent(trimmed)) {
    const kind: ArtifactKind = "page";
    return {
      kind,
      title: inferArtifactTitle(kind, language, content),
      language,
      content,
      entryFile: defaultEntryFileForArtifact(kind, language),
      lineCount,
      charCount,
      contentHash: computeArtifactContentHash(kind, content),
      incomplete: Boolean(options?.incomplete),
    };
  }

  // 2c. Valid Mermaid diagram -> kind "markdown" (language "mermaid") for one-click canvas zoom
  if ((language === "mermaid" || language === "mmd") && isMermaidDiagramSource(trimmed)) {
    const kind: ArtifactKind = "markdown";
    return {
      kind,
      title: inferArtifactTitle(kind, "mermaid", content),
      language: "mermaid",
      content,
      entryFile: defaultEntryFileForArtifact(kind, "mermaid"),
      lineCount,
      charCount,
      contentHash: computeArtifactContentHash(kind, content),
      incomplete: Boolean(options?.incomplete),
    };
  }

  // 3. SVG: >= 1200 chars AND contains `<svg`
  if ((language === "svg" || language === "xml") && /<svg[\s>]/i.test(trimmed)) {
    if (charCount < SVG_MIN_CHARS) return null;
    const kind: ArtifactKind = "svg";
    return {
      kind,
      title: inferArtifactTitle(kind, language, content),
      language: "svg",
      content,
      entryFile: defaultEntryFileForArtifact(kind),
      lineCount,
      charCount,
      contentHash: computeArtifactContentHash(kind, content),
      incomplete: Boolean(options?.incomplete),
    };
  }

  // 4. Long code blocks: >= 48 lines OR >= 3000 chars, excluding mermaid/diff/log/txt
  if (EXCLUDED_CODE_LANGS.has(language)) return null;
  if (lineCount >= CODE_MIN_LINES || charCount >= CODE_MIN_CHARS) {
    const kind: ArtifactKind = "code";
    return {
      kind,
      title: inferArtifactTitle(kind, language, content),
      language,
      content,
      entryFile: defaultEntryFileForArtifact(kind, language),
      lineCount,
      charCount,
      contentHash: computeArtifactContentHash(kind, content),
      incomplete: Boolean(options?.incomplete),
    };
  }

  return null;
}

interface ParsedFenceOpen {
  marker: "`" | "~";
  length: number;
  info: string;
}

function matchOpeningFence(line: string): ParsedFenceOpen | null {
  const match = line.match(/^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)$/);
  if (!match) return null;
  const marker = match[1][0] as "`" | "~";
  const info = match[2] ?? "";
  // CommonMark: backtick info strings cannot contain backticks.
  if (marker === "`" && info.includes("`")) return null;
  return { marker, length: match[1].length, info };
}

function isClosingFence(line: string, open: ParsedFenceOpen): boolean {
  const match = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!match) return false;
  return match[1][0] === open.marker && match[1].length >= open.length;
}

interface ParsedMarkdownPart {
  type: "text" | "fence";
  lines: string[];
  open?: ParsedFenceOpen;
  body?: string;
  closed?: boolean;
}

function canonicalShowcaseLanguage(infoString: string): string {
  const normalized = normalizeFenceLanguage(infoString);
  if (!normalized) return "";
  if (normalized === "htm" || normalized === "xhtml") return "html";
  return EXT_BY_LANGUAGE[normalized] ?? normalized;
}

/**
 * Split Markdown text into alternating regular Markdown segments and
 * threshold-matching artifact cards. If no fenced block meets any threshold,
 * returns a single `{ type: "markdown", text }` segment.
 *
 * Streaming & multi-language showcase guards:
 * - Unclosed fences while `streaming === true` remain regular highlighted code
 *   blocks so code never vanishes mid-stream into a collapsed card.
 * - While `streaming === true`, short HTML docs (< 600 chars) and `code` blocks
 *   defer extraction until streaming finishes to prevent premature hijacking.
 * - Messages containing >= 3 distinct fenced code languages are treated as
 *   multi-language code explanations/showcases, suppressing heuristic `page`
 *   and `code` extraction while preserving explicit `slides` / `svg` and native
 *   `publish_artifact` cards.
 */
export function splitMarkdownWithArtifacts(
  text: string,
  streaming = false,
): MarkdownArtifactSegment[] {
  if (!text || (!text.includes("```") && !text.includes("~~~"))) {
    return [{ type: "markdown", text }];
  }

  const lines = text.split("\n");
  const parsed: ParsedMarkdownPart[] = [];
  const distinctLanguages = new Set<string>();

  let i = 0;
  while (i < lines.length) {
    const open = matchOpeningFence(lines[i] ?? "");
    if (!open) {
      const prev = parsed[parsed.length - 1];
      if (prev && prev.type === "text") {
        prev.lines.push(lines[i] ?? "");
      } else {
        parsed.push({ type: "text", lines: [lines[i] ?? ""] });
      }
      i += 1;
      continue;
    }

    const fenceStart = i;
    const bodyLines: string[] = [];
    let closedAt = -1;
    i += 1;
    while (i < lines.length) {
      if (isClosingFence(lines[i] ?? "", open)) {
        closedAt = i;
        i += 1;
        break;
      }
      bodyLines.push(lines[i] ?? "");
      i += 1;
    }

    const rawLines = lines.slice(fenceStart, closedAt >= 0 ? closedAt + 1 : lines.length);
    const canonicalLang = canonicalShowcaseLanguage(open.info);
    if (canonicalLang) {
      distinctLanguages.add(canonicalLang);
    }
    parsed.push({
      type: "fence",
      lines: rawLines,
      open,
      body: bodyLines.join("\n"),
      closed: closedAt >= 0,
    });
  }

  const isMultiLanguageShowcase =
    distinctLanguages.size >= MULTI_LANGUAGE_SHOWCASE_MIN_LANGS;

  const segments: MarkdownArtifactSegment[] = [];
  let markdownBuf: string[] = [];
  let foundArtifact = false;

  const flushMarkdown = () => {
    if (markdownBuf.length === 0) return;
    const chunk = markdownBuf.join("\n");
    markdownBuf = [];
    if (chunk.length > 0) {
      segments.push({ type: "markdown", text: chunk });
    }
  };

  for (const part of parsed) {
    if (part.type === "text") {
      markdownBuf.push(...part.lines);
      continue;
    }

    const closed = Boolean(part.closed);
    if (streaming && !closed) {
      markdownBuf.push(...part.lines);
      continue;
    }

    const detected = classifyArtifactFence(part.open?.info ?? "", part.body ?? "", {
      incomplete: !closed && streaming,
    });

    const suppressedByShowcase =
      isMultiLanguageShowcase &&
      detected !== null &&
      (detected.kind === "page" || detected.kind === "code");

    const suppressedDuringStreaming =
      streaming &&
      detected !== null &&
      (detected.kind === "code" ||
        (detected.kind === "page" && detected.charCount < STREAMING_HTML_DOC_MIN_CHARS));

    if (detected && !suppressedByShowcase && !suppressedDuringStreaming) {
      flushMarkdown();
      foundArtifact = true;
      segments.push({
        type: "artifact",
        artifact: {
          ...detected,
          rawFence: part.lines.join("\n"),
        },
      });
    } else {
      markdownBuf.push(...part.lines);
    }
  }

  if (!foundArtifact) {
    return [{ type: "markdown", text }];
  }

  flushMarkdown();
  return segments;
}
