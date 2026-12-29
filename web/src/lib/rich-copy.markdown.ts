import { isImageReference, isLikelyLocalFilePath } from "@/lib/message-images";

const SAFE_LINK_HREF_RE = /^(?:https?:|mailto:)/i;
const WINDOWS_PATH_PREFIX_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const ASCII_PUNCT_RE = /^[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]$/;
const TRAILING_QUOTED_TITLE_RE = /\s+(?:"[^"\n]*"|'[^'\n]*')\s*$/;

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

export function stripBlockquotePrefix(line: string): { bqDepth: number; rest: string } {
  let pos = 0;
  let bqDepth = 0;
  while (pos < line.length) {
    let sp = pos;
    while (sp < line.length && sp - pos < 3 && line[sp] === " ") sp += 1;
    if (line[sp] === ">") {
      bqDepth += 1;
      pos = sp + 1;
      if (line[pos] === " ") pos += 1;
      continue;
    }
    break;
  }
  return { bqDepth, rest: line.slice(pos) };
}

export interface CodeFenceLineState {
  inCode: boolean;
  kind: "none" | "open" | "body" | "close";
  bqDepth: number;
}

function parseFenceMarker(rest: string): { marker: "`" | "~"; length: number; trailing: string } | null {
  let pos = 0;
  while (pos < rest.length && pos < 3 && rest[pos] === " ") pos += 1;
  const ch = rest[pos];
  if (ch !== "`" && ch !== "~") return null;
  let len = 0;
  while (pos + len < rest.length && rest[pos + len] === ch) len += 1;
  if (len < 3) return null;
  return { marker: ch, length: len, trailing: rest.slice(pos + len) };
}

/**
 * 统一 CommonMark 围栏代码块状态计算（引用定义扫描、`text/plain`、`text/html` 三处共用）：
 * - 严格追踪开围栏字符（`` ` `` 或 `~`）、长度（`>= 3`）与所属 blockquote 深度；
 * - 仅当遇到同字符、长度 `>=` 开围栏长度且后面只有空白符的行时才闭合围栏（如 4 反引号内嵌套 3 反引号绝不误闭合）。
 */
export function computeCodeFenceLineStates(lines: readonly string[]): CodeFenceLineState[] {
  const states: CodeFenceLineState[] = [];
  let active: { marker: "`" | "~"; length: number; bqDepth: number } | null = null;

  for (const line of lines) {
    const { bqDepth, rest } = stripBlockquotePrefix(line);

    // 若围栏位于 blockquote 内且当前行退出该引用深度，先关闭围栏再按普通行解析。
    if (active && bqDepth < active.bqDepth) {
      active = null;
    }

    if (active) {
      const candidate = parseFenceMarker(rest);
      if (
        candidate &&
        candidate.marker === active.marker &&
        candidate.length >= active.length &&
        /^[ \t]*$/.test(candidate.trailing)
      ) {
        states.push({ inCode: true, kind: "close", bqDepth: active.bqDepth });
        active = null;
      } else {
        states.push({ inCode: true, kind: "body", bqDepth: active.bqDepth });
      }
      continue;
    }

    const open = parseFenceMarker(rest);
    // CommonMark §4.5: backtick 开围栏 info string 中不得包含反引号字符（排除单行 ```` ```foo``` ````）。
    if (open && !(open.marker === "`" && open.trailing.includes("`"))) {
      active = { marker: open.marker, length: open.length, bqDepth };
      states.push({ inCode: true, kind: "open", bqDepth });
      continue;
    }

    states.push({ inCode: false, kind: "none", bqDepth });
  }

  return states;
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

/** 从 `start`（指向 `[`）扫描平衡方括号内容，支持嵌套 `[...]` 与 CommonMark ASCII 标点转义。 */
function parseBalancedBrackets(text: string, start: number): { content: string; end: number } | null {
  if (text[start] !== "[") return null;
  let depth = 0;
  let pos = start;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === "\\" && pos + 1 < text.length && ASCII_PUNCT_RE.test(text[pos + 1]!)) {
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
 * 解析 CommonMark 链接/图片 destination：
 * - 完整保留 Windows 路径（`C:\图片\生成.png`、`<C:\图片\生成.png>`、`\\server\share\a.png`）中的所有反斜杠；
 * - 对非 Windows 路径仅按 CommonMark §2.4 反转义 ASCII 标点，绝不吞掉目录分隔符或 CJK 字符前的 `\`；
 * - 支持 `<...>` 包裹与平衡括号路径（如 `/Users/demo/(2026)/charts/chart.png`）。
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
    const isWin = WINDOWS_PATH_PREFIX_RE.test(text.slice(pos + 1));
    let cur = pos + 1;
    let out = "";
    while (cur < text.length) {
      const ch = text[cur]!;
      if (!isWin && ch === "\\" && cur + 1 < text.length && ASCII_PUNCT_RE.test(text[cur + 1]!)) {
        out += text[cur + 1]!;
        cur += 2;
        continue;
      }
      if (ch === ">") {
        const dest = out.trim();
        return dest ? { destination: dest, end: cur + 1 } : null;
      }
      if (ch === "\n" || ch === "\r" || ch === "<") return null;
      out += ch;
      cur += 1;
    }
    return null;
  }

  const isWin = WINDOWS_PATH_PREFIX_RE.test(text.slice(pos));
  let cur = pos;
  let parenDepth = 0;
  let out = "";
  while (cur < text.length) {
    const ch = text[cur]!;
    if (!isWin && ch === "\\" && cur + 1 < text.length && ASCII_PUNCT_RE.test(text[cur + 1]!)) {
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
    if (ch === "\\" && cur + 1 < text.length && ASCII_PUNCT_RE.test(text[cur + 1]!)) {
      cur += 2;
      continue;
    }
    if (ch === close) return cur + 1;
    cur += 1;
  }
  return start;
}

function isStandaloneTitleLine(rest: string): boolean {
  const trimmed = rest.trim();
  if (!trimmed) return false;
  const end = skipOptionalTitle(trimmed, 0);
  return end > 0 && end === trimmed.length;
}

/**
 * 从 `(` 起解析行内 `(destination [title])`：
 * 优先走标准 CommonMark 语法；当为图片节点且括号内是含裸空格的本地路径
 * （如 `C:/图片/生成 结果.png`、`/Users/demo/my photo.png`）时，复用平衡括号扫描放行。
 */
function parseInlineTarget(
  text: string,
  start: number,
  isImage: boolean,
): { destination: string; end: number } | null {
  if (text[start] !== "(") return null;

  const dest = parseDestination(text, start + 1, true);
  if (dest) {
    let pos = dest.end;
    while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
    if (pos < text.length && text[pos] !== ")") {
      const afterTitle = skipOptionalTitle(text, pos);
      if (afterTitle > pos) {
        pos = afterTitle;
        while (pos < text.length && (text[pos] === " " || text[pos] === "\t")) pos += 1;
      }
    }
    if (text[pos] === ")") {
      return { destination: dest.destination, end: pos + 1 };
    }
  }

  // 含空格裸本地图片路径兜底（对齐 markdown-stream-blocks.ts 的本地图片路径规范化行为）
  if (isImage) {
    let cur = start + 1;
    let depth = 0;
    while (cur < text.length) {
      const ch = text[cur]!;
      if (ch === "\n" || ch === "\r") return null;
      if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        if (depth === 0) break;
        depth -= 1;
      }
      cur += 1;
    }
    if (text[cur] !== ")") return null;
    const rawInside = text.slice(start + 1, cur).trim();
    if (!rawInside || rawInside.startsWith("<")) return null;
    const candidate = rawInside.replace(TRAILING_QUOTED_TITLE_RE, "").trim();
    if (candidate && (isLocalFilesystemTarget(candidate) || isImageReference(candidate))) {
      return { destination: candidate, end: cur + 1 };
    }
  }

  return null;
}

function parseRefDefDestinationOnLine(raw: string): { destination: string; hasTitle: boolean } | null {
  const dest = parseDestination(raw, 0, false);
  if (dest) {
    let rest = dest.end;
    while (rest < raw.length && (raw[rest] === " " || raw[rest] === "\t")) rest += 1;
    if (rest === raw.length) return { destination: dest.destination, hasTitle: false };
    const afterTitle = skipOptionalTitle(raw, rest);
    if (afterTitle > rest) {
      let tail = afterTitle;
      while (tail < raw.length && (raw[tail] === " " || raw[tail] === "\t")) tail += 1;
      if (tail === raw.length) return { destination: dest.destination, hasTitle: true };
    }
  }

  // 裸含空格本地路径的引用定义行（如 `[pic]: /Users/demo/my photo.png`）
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("<")) return null;
  const withoutTitle = trimmed.replace(TRAILING_QUOTED_TITLE_RE, "").trim();
  if (withoutTitle && (isLocalFilesystemTarget(withoutTitle) || isImageReference(withoutTitle))) {
    return { destination: withoutTitle, hasTitle: withoutTitle.length !== trimmed.length };
  }
  return null;
}

export interface MarkdownReferenceDefs {
  defs: Map<string, string>;
  defLines: Map<number, string>;
}

/**
 * 扫描围栏代码块之外的 CommonMark 引用定义：
 * 支持单行定义、多行定义（`[pic]:\n  /Users/demo/a.png`）以及 blockquote 内定义（`> [pic]: /Users/demo/a.png`）。
 */
export function extractMarkdownReferenceDefs(
  lines: readonly string[],
  fenceStates: readonly CodeFenceLineState[] = computeCodeFenceLineStates(lines),
): MarkdownReferenceDefs {
  const defs = new Map<string, string>();
  const defLines = new Map<number, string>();

  for (let i = 0; i < lines.length; i += 1) {
    if (fenceStates[i]?.inCode) continue;

    const { bqDepth, rest } = stripBlockquotePrefix(lines[i]!);
    let start = 0;
    while (start < rest.length && start < 3 && rest[start] === " ") start += 1;
    if (rest[start] !== "[") continue;

    const labelBracket = parseBalancedBrackets(rest, start);
    if (!labelBracket) continue;
    const normLabel = normalizeRefLabel(labelBracket.content);
    if (!normLabel || rest[labelBracket.end] !== ":") continue;

    const afterColon = rest.slice(labelBracket.end + 1);
    let parsed: { destination: string; hasTitle: boolean } | null = null;
    const consumed: number[] = [];

    if (afterColon.trim()) {
      parsed = parseRefDefDestinationOnLine(afterColon);
      if (parsed) consumed.push(i);
    } else if (i + 1 < lines.length && !fenceStates[i + 1]?.inCode) {
      const next = stripBlockquotePrefix(lines[i + 1]!);
      if (next.bqDepth === bqDepth && next.rest.trim()) {
        parsed = parseRefDefDestinationOnLine(next.rest);
        if (parsed) consumed.push(i, i + 1);
      }
    }

    if (!parsed || consumed.length === 0) continue;

    // 可选独立标题行（CommonMark §4.7）
    const lastIdx = consumed[consumed.length - 1]!;
    if (!parsed.hasTitle && lastIdx + 1 < lines.length && !fenceStates[lastIdx + 1]?.inCode) {
      const maybeTitle = stripBlockquotePrefix(lines[lastIdx + 1]!);
      if (maybeTitle.bqDepth === bqDepth && isStandaloneTitleLine(maybeTitle.rest)) {
        consumed.push(lastIdx + 1);
      }
    }

    if (!defs.has(normLabel)) defs.set(normLabel, parsed.destination);
    for (const lineIdx of consumed) defLines.set(lineIdx, parsed.destination);
    i = consumed[consumed.length - 1]!;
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
    const inline = parseInlineTarget(line, altBracket.end, isImage);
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
 * 仅用于富文本复制附带的 `text/plain` 分支：
 * - 共用统一围栏代码块区间（支持 4+ 反引号嵌套 3 反引号）；
 * - 按 CommonMark + 本地路径规则移除行内/引用式/多行/引用块内本地图片路径（保留安全 alt 文本）；
 * - 完整保留围栏代码块、行内代码、段首全角缩进与外链图片。
 */
export function stripLocalImagePathsFromPlainMarkdown(markdown: string): string {
  const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
  const fenceStates = computeCodeFenceLineStates(lines);
  const { defs, defLines } = extractMarkdownReferenceDefs(lines, fenceStates);
  const out: string[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (fenceStates[i]?.inCode) {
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
 * 支持代码跨度、Windows 路径、含空格本地路径、链接包裹图片（递归渲染 label 内嵌图片）与引用式定义。
 */
export function renderMarkdownInlineToHtml(
  text: string,
  defs: ReadonlyMap<string, string>,
  depth = 0,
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
        } else {
          // 链接 label 内可能包裹图片（如 `[![alt](/Users/demo/a.png)](https://...)`），递归走统一解析。
          const innerHtml = depth < 4
            ? renderMarkdownInlineToHtml(node.label, defs, depth + 1)
            : formatPlainTextSegment(node.label);
          if (depth === 0 && SAFE_LINK_HREF_RE.test(node.destination)) {
            out += `<a href="${escapeHtmlAttrLocal(node.destination)}">${innerHtml}</a>`;
          } else {
            out += innerHtml;
          }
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
