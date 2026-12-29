const MASK = "***";
const MAX_DEPTH = 6;

// Use the same rules for JSON properties, headers, URL parameters and env names.
// Match key as a component so that words like "keyboard" and "monkey" survive.
function isSensitiveKey(key: string): boolean {
  if (/^(?:tokenizer|token[_-]?(?:count|usage|limit)|(?:input|output|max|total|completion|prompt)[_-]?tokens)$/i.test(key)) {
    return false;
  }
  return /api[_-]?key|authorization|basic[_-]?auth|secret|password|key_env|token|ticket/i.test(key)
    || /(?:^|[_.-])(?:key|cookie)(?:$|[_.-])/i.test(key);
}

const USERINFO_RE = /\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^/\s?#"<>]+@/gi;
const WS_TICKET_RE = /\b(hermes-(?:gateway|plugin)-ticket\.)[^\s,"'\]]+/gi;
const BEARER_RE = /\b(Bearer[ \t]+)[A-Za-z0-9_.~+/=-]+/gi;
const BASIC_RE = /\b(Basic[ \t]+)([A-Za-z0-9+/]+=*)/gi;
const LONG_TOKEN_RE = /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|gh[pous]_[A-Za-z0-9_]{20,}|xox[abprsu]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|(?:AKIA|ASIA)[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g;
const BOT_WEBHOOK_RE = /(?:https?:\/\/)?(?:open\.(?:feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/|oapi\.dingtalk\.com\/robot\/send\?|qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?)[^\\\s"'<>]+/gi;
// At most one extra name segment, and only before a path separator. Keep following prose.
const WIN_HOME_RE = /(^|[^a-z0-9_])([a-z]:[\\/]+Users[\\/]+)[^\\/\s"'<>|;,)\]}]+(?: [^\\/\s"'<>|;,)\]}]+([\\/]))?/gi;
const UNIX_HOME_RE = /(^|[^A-Za-z0-9_.-])(\/(?:Users|home)\/)[^\\/\s"'<>|;,)\]}]+(?: [^\\/\s"'<>|;,)\]}]+([\\/]))?/g;

export function redactUserPaths(text: string, home?: string): string {
  if (home && home.length > 1) {
    text = text.replaceAll(home, (match, index) =>
      /^(?:[\\/\s"',;:]|$)/.test(text.slice(index + match.length)) ? "<HOME>" : match);
  }
  return text.replace(WIN_HOME_RE, "$1$2<USER>$3").replace(UNIX_HOME_RE, "$1$2<USER>$3");
}

// Scan only names first. A non-secret "message:" or "url=" must not consume
// the assignment inside its value. Match quoted values including escapes.
const KEY_RE = /(?:^|[^\w.%-])["']?(--[\w.-]+(?=[ \t])|[\w.%-]+(?=["']?[ \t]*[:=]))["']?/g;
const VALUE_RE = /([ \t]*[:=][ \t]*|[ \t]+)("(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|'(?:\\[\s\S]|[^'\\])*(?:'|\\?$)|(?:(?:Basic|Bearer)[ \t]+)?[^"'\s,;}\]]+)/iy;
const QUERY_VALUE_RE = /(=)([^&\s#"']+)/y;

function maskAssignments(text: string): string {
  let result = "";
  let offset = 0;
  for (const match of text.matchAll(KEY_RE)) {
    if (match.index < offset) continue;
    let key = match[1]!;
    if (key.includes("%")) {
      try {
        key = decodeURIComponent(key);
      } catch {
        // A malformed escape must not prevent checking the rest of the log.
      }
    }
    if (!isSensitiveKey(key)) continue;
    const start = match.index + match[0].length;
    const query = /^[?&#]/.test(match[0]) && text[start] === "="
      && !/[\s"']/.test(text[start + 1] ?? "");
    const pattern = query ? QUERY_VALUE_RE : VALUE_RE;
    pattern.lastIndex = start;
    const value = pattern.exec(text);
    if (!value) continue;
    const quote = /^["']/.test(value[2]!) ? value[2]![0] : "";
    result += text.slice(offset, value.index) + value[1] + quote + MASK + quote;
    offset = pattern.lastIndex;
  }
  return result + text.slice(offset);
}

/** Migration needs usable filesystem paths. Diagnostics also mask usernames below. */
export function redactCredentials(value: string): string {
  return maskAssignments(value.replace(BOT_WEBHOOK_RE, MASK).replace(USERINFO_RE, "$1***@"))
    .replace(WS_TICKET_RE, "$1***")
    .replace(BEARER_RE, "$1***")
    .replace(BASIC_RE, (match, prefix, encoded) => {
      // Outside an Authorization header, distinguish user:pass from prose.
      try {
        return atob(encoded).includes(":") ? prefix + MASK : match;
      } catch {
        return match;
      }
    })
    .replace(LONG_TOKEN_RE, MASK);
}

function maskString(value: string): string {
  return redactUserPaths(redactCredentials(value));
}

export function redact<T>(value: T, depth = 0): T {
  if (value == null) return value;
  if (typeof value === "string") return maskString(value) as T;
  if (typeof value !== "object") return value;
  // Never reattach the raw subtree, even when it contains a cycle.
  if (depth > MAX_DEPTH) return MASK as T;
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      const previous = value[index - 1];
      return typeof previous === "string" && /^--[\w.-]+$/.test(previous) && isSensitiveKey(previous)
        ? MASK : redact(item, depth + 1);
    }) as T;
  }

  return Object.fromEntries(Object.entries(value).map(([key, val]) => [
    maskString(key),
    isSensitiveKey(key) && val != null && typeof val !== "boolean" ? MASK : redact(val, depth + 1),
  ])) as T;
}

export function redactSummary(summary: string): string {
  return maskString(summary);
}
