const EXTENSION_TAIL_RE =
  /(?:^|[^./\\])(\.(?:tar\.(?:gz|bz2|xz)|d\.ts|module\.css|spec\.[A-Za-z0-9]{1,4}|test\.[A-Za-z0-9]{1,4})|\.[A-Za-z0-9]{1,10})$/i;
const VERSION_SUFFIX_RE =
  /(?:^|[-_.\s])(v\d+(?:\.\d+)*(?:[-_.][A-Za-z0-9]+)?|r\d+|rev\d+|\(\d+\))$/i;

function extractSemanticTail(text: string): { fullTail: string; extOnly: string } {
  const slashIdx = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
  const segment = slashIdx >= 0 ? text.slice(slashIdx + 1) : text;
  if (!segment) return { fullTail: "", extOnly: "" };

  const extMatch = EXTENSION_TAIL_RE.exec(segment);
  const ext = extMatch?.[1] ?? "";
  const stem = ext ? segment.slice(0, segment.length - ext.length) : segment;
  const versionMatch = stem ? VERSION_SUFFIX_RE.exec(stem) : null;
  const version = versionMatch?.[1] ?? "";

  if (version && ext) {
    return { fullTail: `${version}${ext}`, extOnly: ext };
  }
  if (ext) {
    return { fullTail: ext, extOnly: ext };
  }
  if (version) {
    return { fullTail: version, extOnly: "" };
  }
  return { fullTail: "", extOnly: "" };
}

export function truncateMiddle(
  text: string | null | undefined,
  maxLength = 56,
  ellipsis = "…",
): string {
  if (!text) return "";
  if (text.length <= maxLength) return text;
  if (maxLength <= ellipsis.length + 2) return text.slice(0, maxLength);

  const remaining = maxLength - ellipsis.length;
  const defaultFront = Math.ceil(remaining / 2);
  const defaultBack = remaining - defaultFront;
  const minFront = Math.max(2, Math.floor(remaining * 0.3));
  const maxBack = remaining - minFront;

  const { fullTail, extOnly } = extractSemanticTail(text);
  let back = defaultBack;
  if (fullTail && fullTail.length > back && fullTail.length <= maxBack) {
    back = fullTail.length;
  } else if (extOnly && extOnly.length > back && extOnly.length <= remaining - 2) {
    back = extOnly.length;
  }

  const front = remaining - back;
  return `${text.slice(0, front)}${ellipsis}${text.slice(-back)}`;
}
