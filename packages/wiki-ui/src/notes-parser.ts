/**
 * Linear O(N) inline block syntax parser for wiki links, tags, attributes,
 * block references, embeds, todos, formatting, code blocks, math, and media.
 */

export type NoteInline =
  | { readonly t: "text"; readonly v: string }
  | { readonly t: "br" }
  | { readonly t: "page"; readonly title: string; readonly kids: readonly NoteInline[] }
  | { readonly t: "tag"; readonly title: string }
  | { readonly t: "attr"; readonly title: string }
  | { readonly t: "bref"; readonly uid: string }
  | { readonly t: "embed"; readonly uid: string }
  | { readonly t: "todo"; readonly done: boolean }
  | { readonly t: "button"; readonly v: string }
  | { readonly t: "bold" | "italic" | "hl" | "strike"; readonly kids: readonly NoteInline[] }
  | { readonly t: "code"; readonly v: string }
  | { readonly t: "codeblock"; readonly lang: string; readonly v: string; readonly n: number }
  | { readonly t: "math"; readonly v: string }
  | { readonly t: "link"; readonly href: string; readonly kids: readonly NoteInline[] }
  | { readonly t: "alias-page"; readonly title: string; readonly kids: readonly NoteInline[] }
  | { readonly t: "alias-block"; readonly uid: string; readonly kids: readonly NoteInline[] }
  | { readonly t: "url"; readonly href: string }
  | { readonly t: "img"; readonly src: string; readonly alt: string }
  | { readonly t: "media"; readonly kind: "pdf" | "video" | "youtube"; readonly src: string };

/**
 * Right-to-left nested delimiter matcher with O(1) lookup, avoiding quadratic
 * backtracking on inputs with many unclosed brackets or braces.
 */
function buildNextCloseTable(s: string, open: string, close: string): Int32Array | null {
  if (s.indexOf(close) === -1) return null;
  const n = s.length;
  const openLen = open.length;
  const closeLen = close.length;
  const nextClose = new Int32Array(n + 1);
  nextClose[n] = -1;
  for (let p = n - 1; p >= 0; p -= 1) {
    if (s.startsWith(close, p)) {
      nextClose[p] = p;
    } else if (s.startsWith(open, p)) {
      const inner = p + openLen <= n ? nextClose[p + openLen]! : -1;
      nextClose[p] = inner === -1 ? -1 : inner + closeLen <= n ? nextClose[inner + closeLen]! : -1;
    } else {
      nextClose[p] = nextClose[p + 1]!;
    }
  }
  return nextClose;
}

const TAG_CHAR_RE = /[^\s,.;:!?()[\]"'#{}，。；：！？（）、「」《》]/u;
const DOUBLE_FORMATS: readonly (readonly [string, "bold" | "italic" | "hl" | "strike"])[] = [
  ["**", "bold"],
  ["__", "italic"],
  ["^^", "hl"],
  ["~~", "strike"],
];

const IMG_STICKY_RE = /!\[([^\]]*)\]\(([^)\s]+)\)/y;
const MENTION_STICKY_RE = /@\[([^\]\n]*)\]\(user:(u[a-z0-9]{10})\)/y;
const URL_STICKY_RE = /https?:\/\/[^\s<>"'）]+/iy;

function isCodeLangHead(line: string): boolean {
  return /^[\w#+-]{0,24}$/.test(line) || /^plain text$/i.test(line);
}

const MAX_NOTE_INLINE_DEPTH = 8;

export function parseNoteInline(s: string, depth = 0): NoteInline[] {
  if (depth > MAX_NOTE_INLINE_DEPTH) {
    return s ? [{ t: "text", v: s }] : [];
  }
  const out: NoteInline[] = [];
  let textStart = 0;
  let i = 0;

  const flush = (endPos: number) => {
    if (endPos > textStart) {
      out.push({ t: "text", v: s.slice(textStart, endPos) });
    }
  };

  let curlyTable: Int32Array | null | undefined;
  let doubleBracketTable: Int32Array | null | undefined;
  let singleBracketTable: Int32Array | null | undefined;
  let parenTable: Int32Array | null | undefined;

  const matchDoubleCurly = (pos: number): number => {
    if (curlyTable === undefined) curlyTable = buildNextCloseTable(s, "{{", "}}");
    return curlyTable === null ? -1 : (curlyTable[pos + 2] ?? -1);
  };
  const matchDoubleBracket = (pos: number): number => {
    if (doubleBracketTable === undefined) doubleBracketTable = buildNextCloseTable(s, "[[", "]]");
    return doubleBracketTable === null ? -1 : (doubleBracketTable[pos + 2] ?? -1);
  };
  const matchSingleBracket = (pos: number): number => {
    if (singleBracketTable === undefined) singleBracketTable = buildNextCloseTable(s, "[", "]");
    return singleBracketTable === null ? -1 : (singleBracketTable[pos + 1] ?? -1);
  };
  const matchParen = (pos: number): number => {
    if (parenTable === undefined) parenTable = buildNextCloseTable(s, "(", ")");
    return parenTable === null ? -1 : (parenTable[pos + 1] ?? -1);
  };

  let noCodeBlock = false;
  let noInlineCode = false;
  let noMath = false;
  let noBref = false;
  let noImg = false;
  let noMention = false;
  let noSingleItalic = false;
  const noDoubleFmt = [false, false, false, false];

  while (i < s.length) {
    const c = s[i]!;

    if (c === "`" && !noCodeBlock && s.startsWith("```", i)) {
      const end = s.indexOf("```", i + 3);
      if (end > 0) {
        flush(i);
        const body = s.slice(i + 3, end);
        const nl = body.indexOf("\n");
        const head = nl >= 0 && isCodeLangHead(body.slice(0, nl));
        out.push({
          t: "codeblock",
          lang: head ? body.slice(0, nl) : "",
          v: head ? body.slice(nl + 1) : body,
          n: 0,
        });
        i = end + 3;
        textStart = i;
        continue;
      }
      noCodeBlock = true;
    }
    if (c === "`" && !noInlineCode) {
      const end = s.indexOf("`", i + 1);
      if (end > i + 1) {
        flush(i);
        out.push({ t: "code", v: s.slice(i + 1, end) });
        i = end + 1;
        textStart = i;
        continue;
      }
      if (end === -1) noInlineCode = true;
    }
    if (c === "$" && !noMath && s.startsWith("$$", i)) {
      const end = s.indexOf("$$", i + 2);
      if (end > i + 2) {
        flush(i);
        out.push({ t: "math", v: s.slice(i + 2, end) });
        i = end + 2;
        textStart = i;
        continue;
      }
      if (end === -1) noMath = true;
    }
    if (c === "{" && s[i + 1] === "{") {
      const end = matchDoubleCurly(i);
      if (end > 0) {
        flush(i);
        const inner = s.slice(i + 2, end).trim();
        const todo = /^(?:\[\[)?(TODO|DONE)(?:\]\])?$/.exec(inner);
        const embed = /^(?:\[\[)?embed(?:\]\])?\s*:\s*\(\(([\w-]+)\)\)$/.exec(inner);
        const media = /^(?:\[\[)?(pdf|video|youtube)(?:\]\])?\s*:\s*(\S+)$/i.exec(inner);
        if (todo) {
          out.push({ t: "todo", done: todo[1] === "DONE" });
        } else if (media) {
          out.push({
            t: "media",
            kind: media[1]!.toLowerCase() as "pdf" | "video" | "youtube",
            src: media[2]!,
          });
        } else if (embed) {
          out.push({ t: "embed", uid: embed[1]! });
        } else {
          out.push({ t: "button", v: inner.replace(/^\[\[|\]\]$/g, "") });
        }
        i = end + 2;
        textStart = i;
        continue;
      }
    }
    if (c === "[" && s[i + 1] === "[") {
      const end = matchDoubleBracket(i);
      if (end > i + 2) {
        flush(i);
        const title = s.slice(i + 2, end);
        out.push({ t: "page", title, kids: parseNoteInline(title, depth + 1) });
        i = end + 2;
        textStart = i;
        continue;
      }
    }
    if (c === "(" && !noBref && s[i + 1] === "(") {
      const end = s.indexOf("))", i + 2);
      if (end === -1) {
        noBref = true;
      } else {
        const uid = s.slice(i + 2, end);
        if (/^[\w-]{6,}$/.test(uid)) {
          flush(i);
          out.push({ t: "bref", uid });
          i = end + 2;
          textStart = i;
          continue;
        }
      }
    }
    if (c === "#" && (i === 0 || /[\s(（\[]/.test(s[i - 1]!))) {
      if (s[i + 1] === "[" && s[i + 2] === "[") {
        const end = matchDoubleBracket(i + 1);
        if (end > i + 3) {
          flush(i);
          out.push({ t: "tag", title: s.slice(i + 3, end) });
          i = end + 2;
          textStart = i;
          continue;
        }
      } else {
        let j = i + 1;
        while (j < s.length && TAG_CHAR_RE.test(s[j]!)) j += 1;
        if (j > i + 1) {
          flush(i);
          out.push({ t: "tag", title: s.slice(i + 1, j) });
          i = j;
          textStart = i;
          continue;
        }
      }
    }
    if (c === "!" && !noImg && s[i + 1] === "[") {
      IMG_STICKY_RE.lastIndex = i;
      const m = IMG_STICKY_RE.exec(s);
      if (m) {
        flush(i);
        out.push({ t: "img", alt: m[1]!, src: m[2]! });
        i += m[0].length;
        textStart = i;
        continue;
      }
      if (s.indexOf("](", i + 2) === -1) noImg = true;
    }
    if (c === "@" && !noMention && s[i + 1] === "[") {
      MENTION_STICKY_RE.lastIndex = i;
      const m = MENTION_STICKY_RE.exec(s);
      if (m) {
        flush(i);
        out.push({
          t: "link",
          href: `user:${m[2]!}`,
          kids: [{ t: "text", v: `@${m[1]!}` }],
        });
        i += m[0].length;
        textStart = i;
        continue;
      }
      if (s.indexOf("](user:", i + 2) === -1) noMention = true;
    }
    if (c === "[" && s[i + 1] !== "[") {
      const close = matchSingleBracket(i);
      if (close > i && s[close + 1] === "(") {
        const tEnd = matchParen(close + 1);
        if (tEnd > close + 1) {
          const label = parseNoteInline(s.slice(i + 1, close), depth + 1);
          const target = s.slice(close + 2, tEnd).trim();
          const pg = /^\[\[(.+)\]\]$/.exec(target);
          const bl = /^\(\(([\w-]+)\)\)$/.exec(target);
          flush(i);
          if (pg) out.push({ t: "alias-page", title: pg[1]!, kids: label });
          else if (bl) out.push({ t: "alias-block", uid: bl[1]!, kids: label });
          else out.push({ t: "link", href: target, kids: label });
          i = tEnd + 1;
          textStart = i;
          continue;
        }
      }
    }
    if (c === "*" || c === "_" || c === "^" || c === "~") {
      let matchedDouble = false;
      for (let fIdx = 0; fIdx < DOUBLE_FORMATS.length; fIdx += 1) {
        const [marker, kind] = DOUBLE_FORMATS[fIdx]!;
        if (!noDoubleFmt[fIdx] && s.startsWith(marker, i)) {
          const end = s.indexOf(marker, i + 2);
          if (end > i + 2) {
            flush(i);
            out.push({ t: kind, kids: parseNoteInline(s.slice(i + 2, end), depth + 1) });
            i = end + 2;
            textStart = i;
            matchedDouble = true;
            break;
          }
          if (end === -1) noDoubleFmt[fIdx] = true;
        }
      }
      if (matchedDouble) continue;
    }
    if (c === "*" && !noSingleItalic && s[i + 1] !== "*" && s[i + 1] !== " ") {
      const end = s.indexOf("*", i + 1);
      if (end === -1) {
        noSingleItalic = true;
      } else if (end > i + 1 && s[end - 1] !== " " && s[end + 1] !== "*") {
        flush(i);
        out.push({ t: "italic", kids: parseNoteInline(s.slice(i + 1, end), depth + 1) });
        i = end + 1;
        textStart = i;
        continue;
      }
    }
    if (c === "h" || c === "H") {
      URL_STICKY_RE.lastIndex = i;
      const m = URL_STICKY_RE.exec(s);
      if (m) {
        let href = m[0];
        while (/[.,;:!?)\]]$/.test(href)) href = href.slice(0, -1);
        flush(i);
        out.push({ t: "url", href });
        i += href.length;
        textStart = i;
        continue;
      }
    }
    if (c === "\n") {
      flush(i);
      out.push({ t: "br" });
      i += 1;
      textStart = i;
      continue;
    }
    i += 1;
  }
  flush(s.length);
  return out;
}

export function parseNoteBlock(raw: string): NoteInline[] {
  let s = raw;
  let attrNode: NoteInline | null = null;
  const attr = /^([^:`\n[\]{}]{1,80})::/.exec(s);
  if (attr) {
    attrNode = { t: "attr", title: attr[1]!.trim() };
    s = s.slice(attr[0].length);
  }
  const inlineNodes = parseNoteInline(s);
  let out: NoteInline[];
  if (attrNode === null) {
    out = inlineNodes;
  } else {
    out = new Array<NoteInline>(inlineNodes.length + 1);
    out[0] = attrNode;
    for (let idx = 0; idx < inlineNodes.length; idx += 1) {
      out[idx + 1] = inlineNodes[idx]!;
    }
  }
  let codeIdx = 0;
  const renumber = (list: readonly NoteInline[]): NoteInline[] => {
    let changed = false;
    const mapped = new Array<NoteInline>(list.length);
    for (let idx = 0; idx < list.length; idx += 1) {
      const node = list[idx]!;
      if (node.t === "codeblock") {
        mapped[idx] = { ...node, n: codeIdx };
        codeIdx += 1;
        changed = true;
      } else if ("kids" in node) {
        const nextKids = renumber(node.kids);
        if (nextKids !== node.kids) {
          mapped[idx] = { ...node, kids: nextKids };
          changed = true;
        } else {
          mapped[idx] = node;
        }
      } else {
        mapped[idx] = node;
      }
    }
    return changed ? mapped : (list as NoteInline[]);
  };
  return renumber(out);
}

const REF_TRIGGER_RE = /\[\[|\(\(|#|\{\{|^[^:`\n[\]{}]{1,80}::/;

export function extractNoteRefs(s: string): {
  readonly pages: Set<string>;
  readonly blocks: Set<string>;
} {
  const pages = new Set<string>();
  const blocks = new Set<string>();
  if (!REF_TRIGGER_RE.test(s)) return { pages, blocks };
  const walk = (nodes: readonly NoteInline[]) => {
    for (const n of nodes) {
      switch (n.t) {
        case "page":
          pages.add(n.title);
          walk(n.kids);
          break;
        case "tag":
        case "attr":
          pages.add(n.title);
          break;
        case "alias-page":
          pages.add(n.title);
          walk(n.kids);
          break;
        case "todo":
          pages.add(n.done ? "DONE" : "TODO");
          break;
        case "button":
          if (/^clarify$/i.test(n.v)) pages.add("clarify");
          break;
        case "bref":
        case "embed":
          blocks.add(n.uid);
          break;
        case "alias-block":
          blocks.add(n.uid);
          walk(n.kids);
          break;
        case "bold":
        case "italic":
        case "hl":
        case "strike":
        case "link":
          walk(n.kids);
          break;
      }
    }
  };
  walk(parseNoteBlock(s));
  return { pages, blocks };
}

export function plainNoteText(nodes: readonly NoteInline[]): string {
  let out = "";
  for (const n of nodes) {
    switch (n.t) {
      case "text":
        out += n.v;
        break;
      case "br":
        out += "\n";
        break;
      case "page":
      case "tag":
      case "attr":
        out += n.title;
        break;
      case "code":
      case "codeblock":
      case "math":
        out += n.v;
        break;
      case "url":
        out += n.href;
        break;
      case "button":
        out += n.v;
        break;
      case "img":
        out += n.alt;
        break;
      case "media":
      case "bref":
      case "embed":
      case "todo":
        break;
      default:
        out += plainNoteText(n.kids);
    }
  }
  return out;
}
