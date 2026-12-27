// Formats terminal subagent summaries for Markdown rendering while keeping
// newlines, indentation, lists, and fenced code blocks intact. Safari 15 safe
// (zero regex lookbehind).

const LEADING_DECORATION_RE =
  /^(?:[\p{Extended_Pictographic}\uFE0F\u200D\u20E3☆★♡♥♪♫✦✧❖◆◇•·◦▪▫▸▹→⇒⚡⚙🛠🔍🔎📖📝🧠💭🤔✨🚀✅❌🔀]+[\s]*)+/u;

const TRAILING_DECORATION_RE =
  /(?:[\s]*[\p{Extended_Pictographic}\uFE0F\u200D\u20E3☆★♡♥♪♫✦✧❖◆◇]+)+$/u;

const LEADING_KAOMOJI_PAREN_RE =
  /^(?:[ヽヾﾉ٩۹oOつづ¯\\_~*☆♡♥♪♫✦✧°`´'.,^<>=-]{0,4})\s*[(（ʕ][^(）)\n]{1,28}[)）ʔ](?:[☆★♡♥♪♫✦✧۶وﾉづつブ°*•_~\\/`'oOω^<>=-]{0,6})\s*/u;

const LEADING_KAOMOJI_BARE_RE =
  /^(?:¯\\_\(ツ\)_\/¯|ಠ_ಠ|[>^TToOòó•◉⊙°¬][_.▽ωᴗᵕoO-][<^TToOòó•◉⊙°¬]|\\o\/)\s*/u;

const FENCE_OPEN_RE = /^([ \t]{0,3})(`{3,}|~{3,})(.*)$/;
const FENCE_LANG_ONLY_RE = /^[A-Za-z][A-Za-z0-9_+.#-]{0,24}$/;
const FENCE_LANG_WITH_BODY_RE = /^([A-Za-z][A-Za-z0-9_+.#-]{0,24})[ \t]+([\s\S]+)$/;
const PARTIAL_CLOSING_FENCE_RE = /^[ \t]{0,3}(?:`{1,2}|~{1,2})(?:…|\.\.\.)?[ \t]*$/;
const MARKDOWN_STRUCTURAL_START_RE = /^[ \t]*(?:`{1,}|~{3,}|#{1,6}[ \t]|>|\* |[-+] |\d+[.)] |[{[<|])/;

function isKaomojiInner(inner: string): boolean {
  if (/[\u4e00-\u9fff]/.test(inner)) return false;
  if (/[A-Za-z]{2,}/.test(inner)) return false;
  if (/^\d+(?:[./:-]\d+)*$/.test(inner.trim())) return false;
  return /[^A-Za-z0-9\s]/.test(inner);
}

function stripLeadingLineDecoration(line: string): string {
  let next = line.replace(LEADING_DECORATION_RE, "").trimStart();
  if (!next || MARKDOWN_STRUCTURAL_START_RE.test(next)) return next;

  for (let pass = 0; pass < 3; pass += 1) {
    const prev = next;
    next = next.replace(LEADING_DECORATION_RE, "").trimStart();
    if (!next || MARKDOWN_STRUCTURAL_START_RE.test(next)) break;
    next = next.replace(LEADING_KAOMOJI_BARE_RE, "").trimStart();
    if (!next || MARKDOWN_STRUCTURAL_START_RE.test(next)) break;

    const parenMatch = next.match(LEADING_KAOMOJI_PAREN_RE);
    if (parenMatch) {
      const full = parenMatch[0];
      const openIdx = full.search(/[(（ʕ]/u);
      const closeIdx = Math.max(full.lastIndexOf(")"), full.lastIndexOf("）"), full.lastIndexOf("ʔ"));
      if (openIdx >= 0 && closeIdx > openIdx && isKaomojiInner(full.slice(openIdx + 1, closeIdx))) {
        next = next.slice(full.length).trimStart();
      }
    }
    if (next === prev) break;
  }

  return next;
}

function isMatchingClosingFence(line: string, marker: "`" | "~", minLength: number): boolean {
  const match = line.match(/^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/);
  return Boolean(match && match[1]![0] === marker && match[1]!.length >= minLength);
}

function hasSubsequentFenceBody(
  lines: readonly string[],
  fromIndex: number,
  marker: "`" | "~",
  minLength: number,
): boolean {
  for (let idx = fromIndex; idx < lines.length; idx += 1) {
    const candidate = lines[idx] ?? "";
    if (isMatchingClosingFence(candidate, marker, minLength)) return false;
    if (candidate.trim().length > 0) return true;
  }
  return false;
}

function formatSingleLineFenceBody(lang: string, body: string): string {
  if (lang.toLowerCase() !== "json") return body;
  const trimmed = body.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return body;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object") {
      return JSON.stringify(parsed, null, 2);
    }
  } catch {
    // Truncated or partial JSON snippet — keep original text intact.
  }
  return body;
}

function recoverSingleLineFence(
  indent: string,
  fence: string,
  marker: "`" | "~",
  rest: string,
): string[] | null {
  const trimmedRest = rest.trim();
  if (!trimmedRest) return null;

  let inner = trimmedRest;
  const closeSuffixRe =
    marker === "`"
      ? new RegExp(`\`{${fence.length},}$`)
      : new RegExp(`~{${fence.length},}$`);
  if (closeSuffixRe.test(inner)) {
    inner = inner.replace(closeSuffixRe, "").trimEnd();
  }

  // Leave ordinary prose starting with an inline code span (e.g. ```` ```token``` ok ````) untouched.
  if (inner.includes(fence)) return null;

  const langMatch = inner.match(FENCE_LANG_WITH_BODY_RE);
  const lang = langMatch ? langMatch[1]! : "";
  const rawBody = langMatch ? langMatch[2]!.trim() : inner.trim();
  if (!rawBody) return null;

  const formattedBody = formatSingleLineFenceBody(lang, rawBody);
  return [`${indent}${fence}${lang}`, ...formattedBody.split("\n"), `${indent}${fence}`];
}

function repairSummaryCodeFences(text: string): string {
  if (!text.includes("```") && !text.includes("~~~")) return text;

  const lines = text.split("\n");
  const out: string[] = [];
  let openFence: {
    indent: string;
    fence: string;
    marker: "`" | "~";
    info: string;
    bodyLines: string[];
  } | null = null;

  const flushOpenFence = () => {
    if (!openFence) return;
    const body = [...openFence.bodyLines];
    while (body.length > 0 && PARTIAL_CLOSING_FENCE_RE.test(body[body.length - 1] ?? "")) {
      body.pop();
    }
    if (body.some((line) => line.trim().length > 0)) {
      out.push(`${openFence.indent}${openFence.fence}${openFence.info}`);
      out.push(...body);
      out.push(`${openFence.indent}${openFence.fence}`);
    }
    openFence = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";

    if (openFence) {
      if (isMatchingClosingFence(line, openFence.marker, openFence.fence.length)) {
        flushOpenFence();
      } else {
        openFence.bodyLines.push(line);
      }
      continue;
    }

    const match = line.match(FENCE_OPEN_RE);
    if (!match) {
      out.push(line);
      continue;
    }

    const indent = match[1] ?? "";
    const fence = match[2] ?? "```";
    const marker = fence[0] as "`" | "~";
    const rest = match[3] ?? "";
    const trimmedRest = rest.trim();

    if (!trimmedRest || FENCE_LANG_ONLY_RE.test(trimmedRest)) {
      openFence = { indent, fence, marker, info: trimmedRest, bodyLines: [] };
      continue;
    }

    // Legitimate multiline fence with info-string metadata (e.g. ```ts title="app.ts").
    if (
      !(marker === "`" && rest.includes("`")) &&
      hasSubsequentFenceBody(lines, i + 1, marker, fence.length)
    ) {
      openFence = { indent, fence, marker, info: trimmedRest, bodyLines: [] };
      continue;
    }

    const recovered = recoverSingleLineFence(indent, fence, marker, rest);
    if (recovered) {
      out.push(...recovered);
      if (
        i + 1 < lines.length &&
        isMatchingClosingFence(lines[i + 1] ?? "", marker, fence.length)
      ) {
        i += 1;
      }
      continue;
    }

    out.push(line);
  }

  flushOpenFence();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Formats a terminal subagent summary for Markdown rendering:
 * - Preserves newlines, indentation, lists, and fenced code blocks
 * - Strips leading/trailing decorative emojis without corrupting Markdown syntax
 * - Closes truncated fenced blocks, drops empty fences, and recovers single-line flattened fences
 */
export function formatSubagentSummary(raw: string): string {
  if (!raw) return "";
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";

  const lines = normalized.split("\n");
  lines[0] = stripLeadingLineDecoration(lines[0] ?? "");
  while (lines.length > 0 && lines[0]!.trim().length === 0) {
    lines.shift();
  }
  if (lines.length === 0) return "";

  const repaired = repairSummaryCodeFences(lines.join("\n"));
  if (!repaired) return "";

  const finalLines = repaired.split("\n");
  const lastIdx = finalLines.length - 1;
  const lastLine = finalLines[lastIdx] ?? "";
  if (!/^[ \t]{0,3}(?:`{3,}|~{3,})[ \t]*$/.test(lastLine)) {
    finalLines[lastIdx] = lastLine.replace(TRAILING_DECORATION_RE, "").trimEnd();
  }

  return finalLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}
