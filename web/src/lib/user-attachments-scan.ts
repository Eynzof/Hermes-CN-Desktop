export type ScannedAttachmentKind = "file" | "directory" | "image";

export interface FenceState {
  char: "`" | "~";
  len: number;
}

export interface ScannedBracketTag {
  kind: ScannedAttachmentKind;
  path: string;
  raw: string;
  end: number;
  complete: boolean;
}

export interface ScannedAtDirective {
  kind: ScannedAttachmentKind;
  keyword: "file" | "folder" | "image";
  raw: string;
  rawPath: string;
  end: number;
  complete: boolean;
}

const WORKSPACE_OPEN = "[Hermes UI Workspace]";
const WORKSPACE_CLOSE = "[/Hermes UI Workspace]";
const IMAGE_OPEN = "[Hermes UI Image]";
const IMAGE_CLOSE = "[/Hermes UI Image]";
const PREAMBLE_OPEN = "[The user attached an image";

const BRACKET_TAG_PREFIXES: ReadonlyArray<{ prefix: string; kind: ScannedAttachmentKind }> = [
  { prefix: "[user attached file:", kind: "file" },
  { prefix: "[user attached directory:", kind: "directory" },
  { prefix: "[user attached image:", kind: "image" },
];

const AT_DIRECTIVE_PREFIXES: ReadonlyArray<{
  prefix: string;
  keyword: "file" | "folder" | "image";
  kind: ScannedAttachmentKind;
}> = [
  { prefix: "@file:", keyword: "file", kind: "file" },
  { prefix: "@folder:", keyword: "folder", kind: "directory" },
  { prefix: "@image:", keyword: "image", kind: "image" },
];

export function updateFenceState(line: string, active: FenceState | null): FenceState | null {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === " ") i += 1;
  const ch = line[i];
  if (ch !== "`" && ch !== "~") return active;

  let runEnd = i;
  while (runEnd < line.length && line[runEnd] === ch) runEnd += 1;
  const len = runEnd - i;
  if (len < 3) return active;

  const rest = line.slice(runEnd);
  if (!active) {
    // CommonMark: backtick fence info strings cannot contain backticks.
    if (ch === "`" && rest.includes("`")) return null;
    return { char: ch, len };
  }
  if (active.char === ch && len >= active.len && /^[ \t]*$/.test(rest)) {
    return null;
  }
  return active;
}

export function splitMarkdownFenceSegments(text: string): Array<{ inFence: boolean; text: string }> {
  const lines = text.split("\n");
  const segments: Array<{ inFence: boolean; text: string }> = [];
  let activeFence: FenceState | null = null;
  let bucket: string[] = [];
  let bucketInFence = false;

  const flush = () => {
    if (bucket.length === 0) return;
    segments.push({ inFence: bucketInFence, text: bucket.join("\n") });
    bucket = [];
  };

  for (const line of lines) {
    const nextFence = updateFenceState(line, activeFence);
    const lineInFence = activeFence !== null || nextFence !== null;
    if (bucket.length > 0 && lineInFence !== bucketInFence) {
      flush();
    }
    bucketInFence = lineInFence;
    bucket.push(line);
    activeFence = nextFence;
  }
  flush();
  return segments;
}

export function mapOutsideCodeFences(text: string, transform: (plain: string) => string): string {
  if (!text.includes("```") && !text.includes("~~~")) {
    return transform(text);
  }
  return splitMarkdownFenceSegments(text)
    .map((seg) => (seg.inFence ? seg.text : transform(seg.text)))
    .join("\n");
}

export function findOutsideFenceMatchIndex(
  text: string,
  re: RegExp,
): { index: number; matchLen: number } | null {
  if (!text.includes("```") && !text.includes("~~~")) {
    const m = re.exec(text);
    return m && m.index !== undefined ? { index: m.index, matchLen: m[0].length } : null;
  }
  const segments = splitMarkdownFenceSegments(text);
  let offset = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (!seg.inFence) {
      const m = re.exec(seg.text);
      if (m && m.index !== undefined) {
        return { index: offset + m.index, matchLen: m[0].length };
      }
    }
    offset += seg.text.length + 1;
  }
  return null;
}

/**
 * O(N) balanced `[` / `]` scanner for `[User attached file|directory|image: ...]`.
 * Closes nested brackets in paths (e.g. `/tmp/logs[v2]`) at depth 0 without
 * merging adjacent tags or swallowing trailing prose containing `]`.
 */
export function scanUserAttachedBracketTag(text: string, start: number): ScannedBracketTag | null {
  if (start >= text.length || text[start] !== "[") return null;
  const head = text.slice(start, start + 28).toLowerCase();
  let matched: { prefix: string; kind: ScannedAttachmentKind } | null = null;
  for (const entry of BRACKET_TAG_PREFIXES) {
    if (head.startsWith(entry.prefix)) {
      matched = entry;
      break;
    }
  }
  if (!matched) return null;

  const contentStart = start + matched.prefix.length;
  let depth = 1;
  let i = contentStart;
  while (i < text.length && text[i] !== "\n") {
    const ch = text[i];
    if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return {
          kind: matched.kind,
          path: text.slice(contentStart, i).trim(),
          raw: text.slice(start, i + 1),
          end: i + 1,
          complete: true,
        };
      }
    }
    i += 1;
  }

  return {
    kind: matched.kind,
    path: "",
    raw: text.slice(start, i),
    end: i,
    complete: false,
  };
}

/**
 * O(N) linear scanner for leading `@file:`, `@folder:`, and `@image:` directives.
 * Supports unquoted paths, backtick/single/double-quoted paths (including spaces),
 * and SQLite-truncated unclosed quoted or ellipsis-terminated paths without regex backtracking.
 */
export function scanLeadingAtDirective(text: string, start: number): ScannedAtDirective | null {
  if (start >= text.length || text[start] !== "@") return null;
  const head = text.slice(start, start + 8).toLowerCase();
  let matched: (typeof AT_DIRECTIVE_PREFIXES)[number] | null = null;
  for (const entry of AT_DIRECTIVE_PREFIXES) {
    if (head.startsWith(entry.prefix)) {
      matched = entry;
      break;
    }
  }
  if (!matched) return null;

  const valueStart = start + matched.prefix.length;
  if (valueStart >= text.length) return null;

  const first = text[valueStart];
  if (first === "`" || first === "\"" || first === "'") {
    let i = valueStart + 1;
    while (i < text.length && text[i] !== "\n" && text[i] !== first) {
      i += 1;
    }
    if (i < text.length && text[i] === first) {
      const after = i + 1;
      if (
        after < text.length &&
        text[after] !== " " &&
        text[after] !== "\t" &&
        text[after] !== "\r" &&
        text[after] !== "\n"
      ) {
        return null;
      }
      const rawPath = text.slice(valueStart + 1, i);
      if (!rawPath) return null;
      return {
        kind: matched.kind,
        keyword: matched.keyword,
        raw: text.slice(start, after),
        rawPath,
        end: after,
        complete: true,
      };
    }
    // Unclosed quote/backtick (SQLite preview truncation before closing delimiter).
    const rawPath = text.slice(valueStart + 1, i);
    if (!rawPath) return null;
    return {
      kind: matched.kind,
      keyword: matched.keyword,
      raw: text.slice(start, i),
      rawPath,
      end: i,
      complete: false,
    };
  }

  if (first === " " || first === "\t" || first === "\r" || first === "\n") {
    return null;
  }

  let i = valueStart;
  while (
    i < text.length &&
    text[i] !== " " &&
    text[i] !== "\t" &&
    text[i] !== "\r" &&
    text[i] !== "\n"
  ) {
    i += 1;
  }
  if (i === valueStart) return null;
  const rawPath = text.slice(valueStart, i);
  const truncated = rawPath.endsWith("...") || rawPath.endsWith("…");
  return {
    kind: matched.kind,
    keyword: matched.keyword,
    raw: text.slice(start, i),
    rawPath,
    end: i,
    complete: !truncated,
  };
}

/**
 * Parse a trimmed line consisting exclusively of 1+ complete balanced
 * `[User attached file|directory: ...]` markers separated by horizontal spaces.
 */
export function parseBracketMarkerOnlyLine(trimmedLine: string): ScannedBracketTag[] | null {
  if (!trimmedLine.startsWith("[")) return null;
  const tags: ScannedBracketTag[] = [];
  let pos = 0;
  while (pos < trimmedLine.length) {
    const tag = scanUserAttachedBracketTag(trimmedLine, pos);
    if (!tag || !tag.complete || !tag.path || (tag.kind !== "file" && tag.kind !== "directory")) {
      return null;
    }
    tags.push(tag);
    pos = tag.end;
    while (pos < trimmedLine.length && (trimmedLine[pos] === " " || trimmedLine[pos] === "\t")) {
      pos += 1;
    }
  }
  return tags.length > 0 ? tags : null;
}

/** Linear O(N) removal of `[Hermes UI Workspace] ... [/Hermes UI Workspace]` blocks. */
export function stripWorkspaceBlocksLinear(text: string): string {
  if (!text.includes(WORKSPACE_OPEN) || !text.includes(WORKSPACE_CLOSE)) return text;

  const out: string[] = [];
  let pos = 0;
  let nextOpen = text.indexOf(WORKSPACE_OPEN, 0);
  let closeIdx = text.indexOf(WORKSPACE_CLOSE, 0);
  while (pos < text.length && nextOpen !== -1) {
    if (nextOpen < pos) {
      nextOpen = text.indexOf(WORKSPACE_OPEN, pos);
      continue;
    }
    const bodyStart = nextOpen + WORKSPACE_OPEN.length;
    if (closeIdx !== -1 && closeIdx < bodyStart) {
      closeIdx = text.indexOf(WORKSPACE_CLOSE, bodyStart);
    }
    if (closeIdx === -1) {
      out.push(text.slice(pos));
      return out.join("");
    }
    const followingOpen = text.indexOf(WORKSPACE_OPEN, bodyStart);
    if (followingOpen !== -1 && followingOpen < closeIdx) {
      out.push(text.slice(pos, followingOpen));
      pos = followingOpen;
      nextOpen = followingOpen;
      continue;
    }

    const body = text.slice(bodyStart, closeIdx);
    const hasWorkspaceLine = body.startsWith("\nworkspace=");
    const firstNewline = body.indexOf("\n", 1);
    const hasInstructionLine =
      firstNewline !== -1 &&
      (body.startsWith("\ninstruction=", firstNewline) || body.includes("\ninstruction="));
    const endsWithNewline = body.endsWith("\n");

    if (!hasWorkspaceLine || !hasInstructionLine || !endsWithNewline) {
      out.push(text.slice(pos, bodyStart));
      pos = bodyStart;
      nextOpen = followingOpen;
      continue;
    }

    const sliceStart = nextOpen > pos && text[nextOpen - 1] === "\n" ? nextOpen - 1 : nextOpen;
    out.push(text.slice(pos, sliceStart));
    let nextPos = closeIdx + WORKSPACE_CLOSE.length;
    if (text[nextPos] === "\n") nextPos += 1;
    pos = nextPos;
    nextOpen = followingOpen !== -1 && followingOpen >= pos ? followingOpen : text.indexOf(WORKSPACE_OPEN, pos);
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out.join("");
}

/** Linear O(N) removal of `[Hermes UI Image] ... [/Hermes UI Image]` blocks with label harvesting. */
export function stripImageBlocksLinear(text: string, labels: string[]): string {
  if (!text.includes(IMAGE_OPEN) || !text.includes(IMAGE_CLOSE)) return text;

  const out: string[] = [];
  let pos = 0;
  let nextOpen = text.indexOf(IMAGE_OPEN, 0);
  let closeIdx = text.indexOf(IMAGE_CLOSE, 0);
  while (pos < text.length && nextOpen !== -1) {
    if (nextOpen < pos) {
      nextOpen = text.indexOf(IMAGE_OPEN, pos);
      continue;
    }
    const bodyStart = nextOpen + IMAGE_OPEN.length;
    if (closeIdx !== -1 && closeIdx < bodyStart) {
      closeIdx = text.indexOf(IMAGE_CLOSE, bodyStart);
    }
    if (closeIdx === -1) {
      out.push(text.slice(pos));
      return out.join("");
    }
    const followingOpen = text.indexOf(IMAGE_OPEN, bodyStart);
    if (followingOpen !== -1 && followingOpen < closeIdx) {
      out.push(text.slice(pos, followingOpen));
      pos = followingOpen;
      nextOpen = followingOpen;
      continue;
    }

    const body = text.slice(bodyStart, closeIdx);
    const namePrefix = "\nname=";
    const descMarker = "\ndescription:\n";
    if (!body.startsWith(namePrefix) || !body.endsWith("\n")) {
      out.push(text.slice(pos, bodyStart));
      pos = bodyStart;
      nextOpen = followingOpen;
      continue;
    }
    const nameEnd = body.indexOf("\n", namePrefix.length);
    if (nameEnd === -1 || !body.startsWith(descMarker, nameEnd)) {
      out.push(text.slice(pos, bodyStart));
      pos = bodyStart;
      nextOpen = followingOpen;
      continue;
    }

    const label = body.slice(namePrefix.length, nameEnd).trim();
    if (label) labels.push(label);

    const sliceStart = nextOpen > pos && text[nextOpen - 1] === "\n" ? nextOpen - 1 : nextOpen;
    out.push(text.slice(pos, sliceStart), "\n");
    let nextPos = closeIdx + IMAGE_CLOSE.length;
    if (text[nextPos] === "\n") nextPos += 1;
    pos = nextPos;
    nextOpen = followingOpen !== -1 && followingOpen >= pos ? followingOpen : text.indexOf(IMAGE_OPEN, pos);
  }
  if (pos < text.length) out.push(text.slice(pos));
  return out.join("");
}

/** Linear O(N) removal of full-description `[The user attached an image...][...vision_analyze...]` preambles. */
export function stripImageFullPreamblesLinear(text: string): string {
  if (!text.includes(PREAMBLE_OPEN) || !text.includes("vision_analyze ")) return text;

  const out: string[] = [];
  let pos = 0;
  while (pos < text.length) {
    const openIdx = text.indexOf(PREAMBLE_OPEN, pos);
    if (openIdx === -1) {
      out.push(text.slice(pos));
      break;
    }
    const close1 = text.indexOf("]", openIdx + PREAMBLE_OPEN.length);
    if (close1 === -1) {
      out.push(text.slice(pos));
      break;
    }

    let secondStart = close1 + 1;
    if (text[secondStart] === "\n") secondStart += 1;
    if (text[secondStart] !== "[") {
      out.push(text.slice(pos, close1 + 1));
      pos = close1 + 1;
      continue;
    }

    const close2 = text.indexOf("]", secondStart + 1);
    const nlInSecond = text.indexOf("\n", secondStart + 1);
    if (close2 === -1 || (nlInSecond !== -1 && nlInSecond < close2)) {
      out.push(text.slice(pos, close1 + 1));
      pos = close1 + 1;
      continue;
    }

    const secondBracket = text.slice(secondStart + 1, close2);
    const isVisionHint =
      /^(?:If you need a closer look,? use|You can examine it with) vision_analyze (?:with |using )?image_url: .+$/.test(
        secondBracket,
      );
    if (!isVisionHint) {
      out.push(text.slice(pos, close1 + 1));
      pos = close1 + 1;
      continue;
    }

    const sliceStart = openIdx > pos && text[openIdx - 1] === "\n" ? openIdx - 1 : openIdx;
    out.push(text.slice(pos, sliceStart));
    let nextPos = close2 + 1;
    if (text[nextPos] === "\n") nextPos += 1;
    pos = nextPos;
  }
  return out.join("");
}
