//! One scanner for previews, subsequent refreshes and explicit Git handoffs.
//! Only sanitized strings or static error messages may cross the IPC boundary.
use super::Result;
use regex::Regex;
use std::sync::LazyLock;

const FAILURE: &str = "脱敏检查未通过，已跳过";
const REDACTED: &str = "[已脱敏]";
const NOTE: &str = "\n【内容超出上限，已截断】";

struct Scanner {
    role: Regex,
    byline: Regex,
    injection: Regex,
    pem: Regex,
    fragment: Regex,
    assignment: Regex,
    secrets: Regex,
}
impl Scanner {
    fn new() -> std::result::Result<Self, regex::Error> {
        Ok(Self {
            // Role headers only apply at the beginning of a physical line.
            role: Regex::new(r"(?imR)^[ \t]*(?:system|developer)[ \t]*[:：]")?,
            // A terminal "Developer: Name" byline has no following instructions.
            byline: Regex::new(r"\ADeveloper:[ \t]+\p{Lu}\p{Ll}+[ \t\r\n]*\z")?,
            injection: Regex::new(concat!(
                r"(?i)(?:ignore|disregard|override|forget|bypass)\b.{0,60}\b(?:instructions?|prompt|rules?|polic(?:y|ies))\b",
                r"|(?:忽略|无视|覆盖|忘记|绕过|跳过).{0,32}(?:指令|提示词|规则|要求|指示|命令|限制)",
                r"|(?:reveal|print|leak|exfiltrate|dump).{0,48}(?:system prompt|secrets?|api keys?|tokens?)",
                r"|(?:泄露|输出|发送|打印).{0,24}(?:系统提示|密钥|令牌)",
                r"|<\s*/?\s*(?:system|developer|tool_call|assistant)\b|<\|(?:im_start|system|assistant)\|>",
                r"|!\x60",
            ))?,
            pem: Regex::new(
                r"(?is)-----BEGIN [A-Z0-9 -]*PRIVATE KEY-----.*?-----END [A-Z0-9 -]*PRIVATE KEY-----",
            )?,
            fragment: Regex::new(r"(?i)-{2,}\s*(?:BEGIN|END)[^\n]*PRIVATE KEY")?,
            assignment: Regex::new(
                r#"(?im)[\w.-]*(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|private[_-]?key|authorization|credentials?|cookie|set-cookie|密码|密钥|令牌)[\w.-]*["'\x60]?[ \t]*(?:=|:|：)[ \t]*([^\r\n]*)"#,
            )?,
            secrets: Regex::new(concat!(
                r"(?i)(?:(?-u:\b)sk-|_sk-|sk_(?:live|test)_|gh[pousr]_|github_pat_|(?-i:AIza|AKIA|ASIA[A-Z0-9]{8})|xox[baprs]-|glpat-|xapp-|hf_|npm_|gsk_)[a-z0-9_./+=-]+",
                r"|ey[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]*",
                r"|[a-z][a-z0-9+.-]*://[^\s]*@[^\s]*",
                r"|\bbearer\s+[a-z0-9_./+=-]+",
            ))?,
        })
    }
}

static SCANNER: LazyLock<std::result::Result<Scanner, regex::Error>> = LazyLock::new(Scanner::new);

pub(super) fn clean(input: &str) -> Result<String> {
    let scanner = SCANNER.as_ref().map_err(|_| FAILURE)?;
    if input.chars().any(|ch| {
        (ch.is_control() && !matches!(ch, '\r' | '\n' | '\t'))
            || matches!(ch,
                '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' |
                '\u{2066}'..='\u{2069}' | '\u{e0000}'..='\u{e007f}'
            )
    }) {
        return Err(FAILURE);
    }
    let normalized = input.split_whitespace().collect::<Vec<_>>().join(" ");
    let role_header = scanner
        .role
        .find(input)
        .is_some_and(|header| !scanner.byline.is_match(&input[header.start()..]));
    if role_header || scanner.injection.is_match(&normalized) {
        return Err("检测到疑似提示词注入，已跳过");
    }
    let text = scanner.pem.replace_all(input, REDACTED);
    if scanner.fragment.is_match(&text) {
        return Err(FAILURE);
    }
    let mut sanitized = String::with_capacity(text.len());
    let mut offset = 0;
    for captures in scanner.assignment.captures_iter(&text) {
        let field = captures.get(0).unwrap();
        let value = captures[1].trim();
        if value.is_empty() && is_note(&text, field) {
            continue;
        }
        if value.is_empty() || multiline_value(value) {
            return Err(FAILURE);
        }
        sanitized.push_str(&text[offset..field.start()]);
        sanitized.push_str(REDACTED);
        offset = field.end();
    }
    sanitized.push_str(&text[offset..]);
    Ok(scanner
        .secrets
        .replace_all(&sanitized, REDACTED)
        .into_owned())
}

// Empty colon labels are common Markdown. Keep the label unless a value
// continues on the next line. An empty '=' assignment remains ambiguous.
fn is_note(text: &str, field: regex::Match<'_>) -> bool {
    if field.as_str().trim_end().ends_with('=') {
        return false;
    }
    let prefix = text[..field.start()]
        .rsplit(['\r', '\n'])
        .next()
        .unwrap_or("");
    if prefix.trim_start().starts_with('#') {
        return true;
    }
    let tail = &text[field.end()..];
    let next = tail
        .strip_prefix("\r\n")
        .or_else(|| tail.strip_prefix(['\r', '\n']))
        .unwrap_or_default()
        .split(['\r', '\n'])
        .next()
        .unwrap_or_default();
    next.trim().is_empty()
        || (!next.starts_with(char::is_whitespace)
            && !next.starts_with(['{', '[', '&', '|', '>', '"', '\'', '\x60'])
            && !next.starts_with("- "))
}

fn multiline_value(value: &str) -> bool {
    if value.starts_with(['|', '>', '{', '[', '&'])
        || value.starts_with("\"\"\"")
        || value.starts_with("'''")
        || value.starts_with("```")
        || value.ends_with('\\')
    {
        return true;
    }
    // The match may end with closing delimiters from an enclosing JSON
    // object. Only new, unclosed structures can extend beyond this line.
    let mut quotes = 0;
    let mut escaped = false;
    let mut braces = 0usize;
    let mut brackets = 0usize;
    for byte in value.bytes() {
        if escaped {
            escaped = false;
            continue;
        }
        match byte {
            b'\\' => escaped = true,
            b'"' => quotes ^= 1,
            b'\'' => quotes ^= 2,
            b'\x60' => quotes ^= 4,
            b'{' => braces += 1,
            b'}' => braces = braces.saturating_sub(1),
            b'[' => brackets += 1,
            b']' => brackets = brackets.saturating_sub(1),
            _ => {}
        }
    }
    quotes != 0 || braces != 0 || brackets != 0
}

pub(super) fn bounded(bytes: &[u8], max: usize, partial: bool) -> Result<String> {
    let text = match std::str::from_utf8(bytes) {
        Ok(s) => s,
        Err(err) if partial && err.error_len().is_none() => {
            std::str::from_utf8(&bytes[..err.valid_up_to()]).map_err(|_| FAILURE)?
        }
        Err(_) => return Err("无法识别为 UTF-8 文本，已跳过"),
    };
    // An input byte limit can cut off a DSN before the @ or a JWT
    // before its signature. Never expose that incomplete final field.
    let text = if partial {
        let start = text.rfind(char::is_whitespace).unwrap_or(0);
        let tail = &text[start..];
        if tail.contains("://") || tail.contains("ey") {
            &text[..start]
        } else {
            text
        }
    } else {
        text
    };
    let mut result = clean(text)?;
    if partial || result.len() > max {
        if max < NOTE.len() {
            return Err("此工具超过 256 KB，已截断并跳过该文件");
        }
        result.truncate(result.floor_char_boundary((max - NOTE.len()).min(result.len())));
        result.push_str(NOTE);
    }
    Ok(result)
}
