import type { ArtifactFileEntry, ArtifactSummary } from "@hermes/protocol";
import { formatBytes } from "@/lib/preview-rail";
import { formatArtifactTime } from "./artifact-meta";
import { parseSlidesMarkdown, type SlideAspect } from "./slides-parser";

// ── Thumbnail Fetch Concurrency Limiter ───────────────────────────────

const DEFAULT_THUMBNAIL_CONCURRENCY = 4;

interface QueueEntry {
  run: () => void;
  cancel: () => void;
}

let activeThumbnailTasks = 0;
const pendingThumbnailQueue: QueueEntry[] = [];

export function resetThumbnailConcurrencyForTests(): void {
  activeThumbnailTasks = 0;
  pendingThumbnailQueue.length = 0;
}

function drainThumbnailQueue(maxConcurrent: number): void {
  while (activeThumbnailTasks < maxConcurrent && pendingThumbnailQueue.length > 0) {
    const next = pendingThumbnailQueue.shift();
    if (!next) break;
    activeThumbnailTasks += 1;
    next.run();
  }
}

/**
 * Limits concurrent background content fetches for gallery thumbnails so large
 * libraries never trigger a thundering herd on mount or fast scroll.
 */
export function runWithThumbnailConcurrency<T>(
  task: () => Promise<T>,
  signal?: AbortSignal,
  maxConcurrent = DEFAULT_THUMBNAIL_CONCURRENCY,
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;

    const execute = () => {
      if (signal?.aborted) {
        activeThumbnailTasks = Math.max(0, activeThumbnailTasks - 1);
        drainThumbnailQueue(maxConcurrent);
        if (!settled) {
          settled = true;
          reject(new DOMException("Aborted", "AbortError"));
        }
        return;
      }

      let taskPromise: Promise<T>;
      try {
        taskPromise = Promise.resolve(task());
      } catch (error) {
        taskPromise = Promise.reject(error);
      }

      taskPromise
        .then(
          (value) => {
            if (!settled) {
              settled = true;
              resolve(value);
            }
          },
          (error) => {
            if (!settled) {
              settled = true;
              reject(error);
            }
          },
        )
        .finally(() => {
          signal?.removeEventListener("abort", onAbort);
          activeThumbnailTasks = Math.max(0, activeThumbnailTasks - 1);
          drainThumbnailQueue(maxConcurrent);
        });
    };

    const entry: QueueEntry = {
      run: execute,
      cancel: () => {
        if (!settled) {
          settled = true;
          reject(new DOMException("Aborted", "AbortError"));
        }
      },
    };

    const onAbort = () => {
      const idx = pendingThumbnailQueue.indexOf(entry);
      if (idx >= 0) {
        pendingThumbnailQueue.splice(idx, 1);
        entry.cancel();
      }
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    pendingThumbnailQueue.push(entry);
    drainThumbnailQueue(maxConcurrent);
  });
}

// ── Markdown Miniature Document Parser ────────────────────────────────

export type MarkdownPreviewBlockKind = "h1" | "h2" | "h3" | "bullet" | "quote" | "code" | "paragraph";

export interface MarkdownPreviewBlock {
  kind: MarkdownPreviewBlockKind;
  text: string;
}

export function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseMarkdownPreviewBlocks(
  markdown: string,
  maxBlocks = 10,
): MarkdownPreviewBlock[] {
  const normalized = markdown.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks: MarkdownPreviewBlock[] = [];
  let i = 0;

  // Skip leading YAML frontmatter if present.
  if (lines[0]?.trim() === "---") {
    let endIdx = -1;
    for (let j = 1; j < Math.min(lines.length, 40); j += 1) {
      if (lines[j]?.trim() === "---") {
        endIdx = j;
        break;
      }
    }
    if (endIdx > 0) i = endIdx + 1;
  }

  let inFence = false;
  let fenceLines: string[] = [];

  for (; i < lines.length && blocks.length < maxBlocks; i += 1) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();

    if (/^[`~]{3,}/.test(trimmed)) {
      if (inFence) {
        const snippet = fenceLines.filter((l) => l.trim().length > 0).slice(0, 2).join("\n");
        if (snippet) {
          blocks.push({ kind: "code", text: snippet });
        }
        fenceLines = [];
        inFence = false;
      } else {
        inFence = true;
      }
      continue;
    }

    if (inFence) {
      if (fenceLines.length < 4) fenceLines.push(rawLine);
      continue;
    }

    if (!trimmed || /^<!--.*-->$/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed)) {
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const clean = stripInlineMarkdown(heading[2]);
      if (clean) {
        blocks.push({
          kind: level === 1 ? "h1" : level === 2 ? "h2" : "h3",
          text: clean,
        });
      }
      continue;
    }

    const quote = trimmed.match(/^>\s*(.+)$/);
    if (quote) {
      const clean = stripInlineMarkdown(quote[1]);
      if (clean) blocks.push({ kind: "quote", text: clean });
      continue;
    }

    const bullet = trimmed.match(/^(?:[-*+]|\d+\.)\s+(.+)$/);
    if (bullet) {
      const clean = stripInlineMarkdown(bullet[1]);
      if (clean) blocks.push({ kind: "bullet", text: clean });
      continue;
    }

    // Markdown table row: collapse pipe cells into a readable compact line.
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      if (/^\|[\s:-]+\|$/.test(trimmed.replace(/\|/g, "|").replace(/[^|:\-\s]/g, ""))) {
        if (/^[\s|:-]+$/.test(trimmed)) continue;
      }
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((c) => stripInlineMarkdown(c))
        .filter(Boolean);
      if (cells.length > 0) {
        blocks.push({ kind: "paragraph", text: cells.join(" · ") });
      }
      continue;
    }

    const clean = stripInlineMarkdown(trimmed);
    if (clean) {
      blocks.push({ kind: "paragraph", text: clean });
    }
  }

  if (inFence && fenceLines.length > 0 && blocks.length < maxBlocks) {
    const snippet = fenceLines.filter((l) => l.trim().length > 0).slice(0, 2).join("\n");
    if (snippet) blocks.push({ kind: "code", text: snippet });
  }

  return blocks;
}

// ── Slides Cover Miniature Extractor ──────────────────────────────────

export interface SlideCoverPreview {
  slideCount: number;
  aspect: SlideAspect;
  isCover: boolean;
  title: string;
  subtitle: string | null;
  bullets: string[];
}

export function extractSlideCoverPreview(
  markdown: string,
  fallbackTitle: string,
): SlideCoverPreview {
  const deck = parseSlidesMarkdown(markdown);
  const first = deck.slides[0];
  if (!first || !first.markdown.trim()) {
    return {
      slideCount: deck.slides.length,
      aspect: deck.aspect,
      isCover: true,
      title: fallbackTitle,
      subtitle: null,
      bullets: [],
    };
  }

  const blocks = parseMarkdownPreviewBlocks(first.markdown, 8);
  let title = first.title || fallbackTitle;
  let subtitle: string | null = null;
  const bullets: string[] = [];

  for (let idx = 0; idx < blocks.length; idx += 1) {
    const block = blocks[idx];
    if (!block) continue;
    if (idx === 0 && (block.kind === "h1" || block.kind === "h2" || block.kind === "h3")) {
      title = block.text;
      continue;
    }
    if (block.kind === "bullet") {
      if (bullets.length < 3) bullets.push(block.text);
      continue;
    }
    if (!subtitle && (block.kind === "h2" || block.kind === "h3" || block.kind === "paragraph" || block.kind === "quote")) {
      subtitle = block.text;
      continue;
    }
    if (bullets.length < 3 && (block.kind === "paragraph" || block.kind === "code")) {
      bullets.push(block.text);
    }
  }

  return {
    slideCount: deck.slides.length,
    aspect: deck.aspect,
    isCover: first.isCover,
    title,
    subtitle,
    bullets,
  };
}

// ── Code Miniature Tokenizer ──────────────────────────────────────────

const LANG_BADGE_MAP: Record<string, string> = {
  ts: "TS",
  typescript: "TS",
  tsx: "TSX",
  js: "JS",
  javascript: "JS",
  mjs: "JS",
  cjs: "JS",
  jsx: "JSX",
  py: "PY",
  python: "PY",
  rs: "RS",
  rust: "RS",
  go: "GO",
  golang: "GO",
  java: "JAVA",
  kt: "KT",
  kotlin: "KT",
  swift: "SWIFT",
  c: "C",
  h: "C",
  cpp: "C++",
  cc: "C++",
  cxx: "C++",
  hpp: "C++",
  cs: "C#",
  rb: "RB",
  ruby: "RB",
  php: "PHP",
  sh: "SH",
  bash: "SH",
  zsh: "SH",
  shell: "SH",
  sql: "SQL",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  html: "HTML",
  htm: "HTML",
  css: "CSS",
  scss: "SCSS",
  xml: "XML",
  md: "MD",
  markdown: "MD",
  dockerfile: "DOCKER",
};

export function resolveCodeLanguageLabel(
  language?: string | null,
  entryFile?: string | null,
): string {
  const normLang = (language ?? "").trim().toLowerCase();
  if (normLang && LANG_BADGE_MAP[normLang]) {
    return LANG_BADGE_MAP[normLang];
  }
  const file = (entryFile ?? "").trim().toLowerCase();
  const base = file.split("/").pop() ?? "";
  if (base === "dockerfile") return "DOCKER";
  const dot = base.lastIndexOf(".");
  if (dot >= 0 && dot < base.length - 1) {
    const ext = base.slice(dot + 1);
    if (LANG_BADGE_MAP[ext]) return LANG_BADGE_MAP[ext];
    return ext.slice(0, 6).toUpperCase();
  }
  return normLang ? normLang.slice(0, 6).toUpperCase() : "CODE";
}

export type CodeTokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "type";

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

const CODE_KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "def", "default", "elif", "else", "enum", "export", "extends", "false",
  "finally", "fn", "for", "from", "func", "function", "if", "impl", "import",
  "in", "interface", "let", "match", "mod", "mut", "new", "nil", "none",
  "null", "package", "private", "pub", "public", "raise", "return", "self",
  "static", "struct", "super", "switch", "this", "throw", "trait", "true",
  "try", "type", "typeof", "undefined", "use", "var", "void", "where", "while",
  "with", "yield", "select", "where", "insert", "update", "delete", "create",
]);

const CODE_TOKEN_RE =
  /(\/\/.*$|#(?![0-9a-fA-F]{3,8}\b).*$|--.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

export function tokenizeCodeLine(line: string): CodeToken[] {
  if (!line) return [{ kind: "plain", text: " " }];
  const tokens: CodeToken[] = [];
  let cursor = 0;

  for (const match of line.matchAll(CODE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      tokens.push({ kind: "plain", text: line.slice(cursor, idx) });
    }
    const text = match[0];
    let kind: CodeTokenKind = "plain";
    if (text.startsWith("//") || text.startsWith("#") || text.startsWith("--")) {
      kind = "comment";
    } else if (text.startsWith('"') || text.startsWith("'") || text.startsWith("`")) {
      kind = "string";
    } else if (/^\d/.test(text)) {
      kind = "number";
    } else if (CODE_KEYWORDS.has(text.toLowerCase())) {
      kind = "keyword";
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(text) && text.length > 1) {
      kind = "type";
    }
    tokens.push({ kind, text });
    cursor = idx + text.length;
  }

  if (cursor < line.length) {
    tokens.push({ kind: "plain", text: line.slice(cursor) });
  }
  return tokens.length > 0 ? tokens : [{ kind: "plain", text: line }];
}

// ── Files Bundle Visual Classifier ────────────────────────────────────

const RASTER_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const SVG_EXT_RE = /\.svg$/i;

export type BundleVisualCandidate =
  | { kind: "image"; file: ArtifactFileEntry }
  | { kind: "svg"; file: ArtifactFileEntry };

export function findBundleVisualFile(
  files: readonly ArtifactFileEntry[],
): BundleVisualCandidate | null {
  for (const file of files) {
    const mime = file.mime_type.toLowerCase();
    if ((mime.startsWith("image/") && !mime.includes("svg")) || RASTER_IMAGE_EXT_RE.test(file.path)) {
      return { kind: "image", file };
    }
  }
  for (const file of files) {
    const mime = file.mime_type.toLowerCase();
    if (mime.includes("svg") || SVG_EXT_RE.test(file.path)) {
      return { kind: "svg", file };
    }
  }
  return null;
}

export function fileExtensionBadge(filePath: string): string {
  const base = filePath.split("/").pop() ?? filePath;
  const dot = base.lastIndexOf(".");
  if (dot >= 0 && dot < base.length - 1) {
    return base.slice(dot + 1, dot + 7).toUpperCase();
  }
  return "FILE";
}

// ── Link Preview Meta Extractor ───────────────────────────────────────

export interface LinkPreviewMeta {
  host: string;
  path: string;
  initial: string;
  displayUrl: string;
  isSecure: boolean;
}

export function extractLinkPreviewMeta(
  url: string | null | undefined,
  fallbackLabel?: string,
): LinkPreviewMeta {
  const raw = (url ?? "").trim();
  if (raw) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.replace(/^www\./i, "") || raw;
      const path = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}` || "/";
      const initial = (host[0] ?? "L").toUpperCase();
      return {
        host,
        path,
        initial,
        displayUrl: `${host}${path === "/" ? "" : path}`,
        isSecure: parsed.protocol === "https:",
      };
    } catch {
      // Fall through to raw display.
    }
  }
  const label = raw || fallbackLabel || "外部链接";
  return {
    host: label,
    path: "/",
    initial: (label[0] ?? "L").toUpperCase(),
    displayUrl: label,
    isSecure: false,
  };
}

// ── Card Info Fallback & Meta Line ────────────────────────────────────

export function resolveCardSummaryFallback(item: ArtifactSummary): string {
  const summary = item.summary?.trim();
  if (summary) return summary;
  if (item.kind === "link" && item.url) {
    return extractLinkPreviewMeta(item.url).displayUrl;
  }
  if (item.kind === "files" && item.file_count > 1) {
    return `${item.file_count} 个文件 · ${item.entry_file}`;
  }
  return item.entry_file;
}

export function formatCardMetaParts(item: ArtifactSummary): string[] {
  const parts: string[] = [
    `v${item.current_version}`,
    formatArtifactTime(item.updated_at),
  ];
  const contextLabel =
    item.project?.trim() ||
    item.session_title?.trim() ||
    formatBytes(item.size_bytes);
  if (contextLabel) {
    parts.push(contextLabel);
  }
  return parts;
}
