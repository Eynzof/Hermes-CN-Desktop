import { isLikelyLocalFilePath } from "@/lib/message-images";

const SAFE_LINK_HREF_RE = /^(?:https?:|mailto:)/i;
const FENCE_LINE_RE = /^\s*(```|~~~)/;

export function isLocalFilesystemTarget(target: string): boolean {
  const trimmed = target.trim();
  return Boolean(trimmed) && (isLikelyLocalFilePath(trimmed) || /^file:/i.test(trimmed));
}

function escapeHtmlTextLocal(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00A0/g, "&nbsp;");
}

function escapeHtmlAttrLocal(value: string): string {
  return escapeHtmlTextLocal(value).replace(/"/g, "&quot;");
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toLowerCase();
}

/** 扫描 CommonMark 行内代码跨度（支持任意长度反引号序列），找不到配对则返回 -1。 */
function findCodeSpanEnd(text: string, start: number): number {
  let ticks = 0;
  while (start + ticks < text.length && text[start + ticks] === "`") ticks += 1;
  if (ticks === 0) return -1;
  let pos = start + ticks;
  while (pos < text.length) {
    if (text[pos] === "`") {
      let run = 0;
      while (pos + run < text.length && text[pos + run] === "`") run += 1;
      if (run === ticks) return pos + run;
      pos += run;
    } else {
      pos += 1;
    }
  }
  return -1;
}

/** 从 `start`（指向 `[`）扫描平衡方括号内容，支持嵌套 `[...]` 与反斜杠转义。 */
function parseBalancedBrackets(text: string, start: number): { content: string; end: number } | null {
  if (text[start] !== "[") return null;
  let depth = 0;
  let pos = start;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === "\\" && pos + 1 < text.length) {
      pos += 2;
      continue;
    }
    if (ch === "`") {
      const codeEnd = findCodeSpanEnd(text, pos);
      if (codeEnd > pos) {
        pos = codeEnd;
        continue;
      }
    }
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return { content: text.slice(start + 1, pos), end: pos + 1 };
      }
    }
    pos += 1;
  }
  return null;
}

/**
 * 解析 CommonMark 链接/图片 destination（支持 `<...>` 包裹与平衡括号路径如 `/Users/demo/(2026)/chart.png`）。
 * `stopAtCloseParen`: 行内 `(...)` 场景下遇到不平衡 `)` 时停止；引用定义行则读到空白或行尾。
 */
function parseDestination(
  text: string,
  start: number,
  stopAtCloseParen: boolean,
): { destination: string; end: number } | null {
  let pos = start;
  while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  if (pos >= text.length) return null;

  if (text[pos] === "<") {
    let cur = pos + 1;
    let out = "";
    while (cur < text.length) {
      const ch = text[cur]!;
      if (ch === "\\" && cur + 1 < text.length) {
        out += text[cur + 1]!;
        cur += 2;
        continue;
      }
      if (ch === ">") {
        return { destination: out.trim(), end: cur + 1 };
      }
      if (ch === "\n" || ch === "\r" || ch === "<") return null;
      out += ch;
      cur += 1;
    }
    return null;
  }

  let cur = pos;
  let parenDepth = 0;
  let out = "";
  while (cur < text.length) {
    const ch = text[cur]!;
    if (ch === "\\" && cur + 1 < text.length) {
      out += text[cur + 1]!;
      cur += 2;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") break;
    if (ch === "(") {
      parenDepth += 1;
      out += ch;
      cur += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth === 0) {
        if (stopAtCloseParen) break;
        out += ch;
        cur += 1;
        continue;
      }
      parenDepth -= 1;
      out += ch;
      cur += 1;
      continue;
    }
    out += ch;
    cur += 1;
  }

  if (!out || parenDepth !== 0) return null;
  return { destination: out, end: cur };
}

/** 跳过可选引号/括号包裹的 title（`"..."` / `'...'` / `(...)`）。 */
function skipOptionalTitle(text: string, start: number): number {
  let pos = start;
  while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  if (pos >= text.length) return pos;
  const open = text[pos];
  if (open !== "\"" && open !== "'" && open !== "(") return start;
  const close = open === "(" ? ")" : open;
  let cur = pos + 1;
  while (cur < text.length) {
    const ch = text[cur]!;
    if (ch === "\\" && cur + 1 < text.length) {
      cur += 2;
      continue;
    }
    if (ch === close) return cur + 1;
    cur += 1;
  }
  return start;
}

/** 从 `(` 起解析行内 `(destination [title])`。 */
function parseInlineTarget(text: string, start: number): { destination: string; end: number } | null {
  if (text[start] !== "(") return null;
  const dest = parseDestination(text, start + 1, true);
  if (!dest) return null;
  let pos = dest.end;
  while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  if (pos < text.length && text[pos] !== ")") {
    const afterTitle = skipOptionalTitle(text, pos);
    if (afterTitle === pos) return null;
    pos = afterTitle;
    while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
  }
  if (text[pos] !== ")") return null;
  return { destination: dest.destination, end: pos + 1 };
}

export interface MarkdownReferenceDefs {
  defs: Map<string, string>;
  defLines: Map<number, string>;
}

/**
 * 扫描围栏代码块之外的 CommonMark 引用定义行 `[id]: destination [title]`。
 * 返回归一化 label → destination 映射，以及每个定义行号对应的 destination。
 */
export function extractMarkdownReferenceDefs(lines: readonly string[]): MarkdownReferenceDefs {
  const defs = new Map<string, string>();
  const defLines = new Map<number, string>();
  let activeFence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (activeFence) {
      if (line.trim().startsWith(activeFence)) activeFence = null;
      continue;
    }
    const fence = FENCE_LINE_RE.exec(line);
    if (fence) {
      activeFence = fence[1]!;
      continue;
    }

    // CommonMark 允许行首最多 3 个空格缩进
    let start = 0;
    while (start < line.length && start < 3 && line[start] === " ") start += 1;
    if (line[start] !== "[") continue;

    const labelBracket = parseBalancedBrackets(line, start);
    if (!labelBracket) continue;
    const normLabel = normalizeRefLabel(labelBracket.content);
    if (!normLabel || line[labelBracket.end] !== ":") continue;

    const dest = parseDestination(line, labelBracket.end + 1, false);
    if (!dest) continue;

    let rest = dest.end;
    while (rest < line.length && (line[rest] === " " || line[rest] === "\t")) rest += 1;
    if (rest < line.length) {
      const afterTitle = skipOptionalTitle(line, rest);
      if (afterTitle === rest) continue;
      rest = afterTitle;
      while (rest < line.length && (line[rest] === " " || line[rest] === "\t")) rest += 1;
      if (rest < line.length) continue;
    }

    if (!defs.has(normLabel)) defs.set(normLabel, dest.destination);
    defLines.set(i, dest.destination);
  }

  return { defs, defLines };
}

interface ScannedMediaNode {
  isImage: boolean;
  start: number;
  end: number;
  label: string;
  destination: string;
}

/** 从 `pos`（指向 `![` 或 `[`）解析 CommonMark 图片或链接节点（行内 / 完整引用 / 折叠引用 / 快捷引用）。 */
function parseMediaAt(
  line: string,
  pos: number,
  defs: ReadonlyMap<string, string>,
): ScannedMediaNode | null {
  const isImage = line[pos] === "!" && line[pos + 1] === "[";
  const bracketStart = isImage ? pos + 1 : pos;
  if (line[bracketStart] !== "[") return null;

  const altBracket = parseBalancedBrackets(line, bracketStart);
  if (!altBracket) return null;

  const nextChar = line[altBracket.end];
  // 1. 行内 ![alt](dest) 或 [label](dest)
  if (nextChar === "(") {
    const inline = parseInlineTarget(line, altBracket.end);
    if (inline) {
      return {
        isImage,
        start: pos,
        end: inline.end,
        label: altBracket.content,
        destination: inline.destination,
      };
    }
  }

  // 2. 完整引用 ![alt][id] 或折叠引用 ![alt][]
  if (nextChar === "[") {
    const refBracket = parseBalancedBrackets(line, altBracket.end);
    if (refBracket) {
      const key = normalizeRefLabel(refBracket.content || altBracket.content);
      const dest = key ? defs.get(key) : undefined;
      if (dest !== undefined) {
        return {
          isImage,
          start: pos,
          end: refBracket.end,
          label: altBracket.content,
          destination: dest,
        };
      }
    }
  }

  // 3. 快捷引用 ![id] 或 [id]
  const shortcutKey = normalizeRefLabel(altBracket.content);
  const shortcutDest = shortcutKey ? defs.get(shortcutKey) : undefined;
  if (shortcutDest !== undefined) {
    return {
      isImage,
      start: pos,
      end: altBracket.end,
      label: altBracket.content,
      destination: shortcutDest,
    };
  }

  return null;
}

function stripLocalImagesInLine(line: string, defs: ReadonlyMap<string, string>): string {
  let out = "";
  let pos = 0;
  while (pos < line.length) {
    if (line[pos] === "`") {
      const codeEnd = findCodeSpanEnd(line, pos);
      if (codeEnd > pos) {
        out += line.slice(pos, codeEnd);
        pos = codeEnd;
        continue;
      }
    }
    if (line[pos] === "!" && line[pos + 1] === "[") {
      const node = parseMediaAt(line, pos, defs);
      if (node && node.isImage && isLocalFilesystemTarget(node.destination)) {
        out += node.label.trim();
        pos = node.end;
        continue;
      }
    }
    out += line[pos]!;
    pos += 1;
  }
  return out;
}

/**
 * 仅用于富文本复制附带的 `text/plain` 分支：按 CommonMark 规则解析行内图片、引用式图片、
 * 含嵌套方括号 alt 与含括号目录路径的本地图片，将其替换为安全 alt 文本并移除本地路径定义行；
 * 完整保留围栏代码块、行内代码、段首全角缩进与外链图片。
 */
export function stripLocalImagePathsFromPlainMarkdown(markdown: string): string {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const { defs, defLines } = extractMarkdownReferenceDefs(lines);
  let activeFence: string | null = null;
  const out: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (activeFence) {
      out.push(line);
      if (line.trim().startsWith(activeFence)) activeFence = null;
      continue;
    }
    const fence = FENCE_LINE_RE.exec(line);
    if (fence) {
      activeFence = fence[1]!;
      out.push(line);
      continue;
    }
    const defTarget = defLines.get(i);
    if (defTarget !== undefined && isLocalFilesystemTarget(defTarget)) {
      continue;
    }
    out.push(stripLocalImagesInLine(line, defs));
  }

  return out.join("\n");
}

function formatPlainTextSegment(segment: string): string {
  const NBSP_TOKEN = "\uE000NBSP\uE001";
  let escaped = escapeHtmlTextLocal(segment.replace(/&nbsp;/gi, NBSP_TOKEN)).replaceAll(NBSP_TOKEN, "&nbsp;");
  escaped = escaped.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
  escaped = escaped.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
  escaped = escaped.replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?!\w)/g, "$1<em>$2</em>");
  return escaped;
}

/**
 * CommonMark 行内渲染（供 `markdownToRichHtml` 使用）：
 * 完整支持反引号代码跨度、平衡方括号 alt、平衡括号路径、`<...>` 目标与引用式图片/链接。
 */
export function renderMarkdownInlineToHtml(
  text: string,
  defs: ReadonlyMap<string, string>,
): string {
  let out = "";
  let textBuf = "";
  const flushText = () => {
    if (textBuf) {
      out += formatPlainTextSegment(textBuf);
      textBuf = "";
    }
  };

  let pos = 0;
  while (pos < text.length) {
    if (text[pos] === "`") {
      const codeEnd = findCodeSpanEnd(text, pos);
      if (codeEnd > pos) {
        flushText();
        let ticks = 0;
        while (pos + ticks < codeEnd && text[pos + ticks] === "`") ticks += 1;
        const inner = text.slice(pos + ticks, codeEnd - ticks);
        out += `<code>${escapeHtmlTextLocal(inner)}</code>`;
        pos = codeEnd;
        continue;
      }
    }

    if ((text[pos] === "!" && text[pos + 1] === "[") || text[pos] === "[") {
      const node = parseMediaAt(text, pos, defs);
      if (node) {
        flushText();
        if (node.isImage) {
          out += `<img src="${escapeHtmlAttrLocal(node.destination)}" alt="${escapeHtmlAttrLocal(node.label)}">`;
        } else if (SAFE_LINK_HREF_RE.test(node.destination)) {
          out += `<a href="${escapeHtmlAttrLocal(node.destination)}">${formatPlainTextSegment(node.label)}</a>`;
        } else {
          out += formatPlainTextSegment(node.label);
        }
        pos = node.end;
        continue;
      }
    }

    textBuf += text[pos]!;
    pos += 1;
  }

  flushText();
  return out;
}
