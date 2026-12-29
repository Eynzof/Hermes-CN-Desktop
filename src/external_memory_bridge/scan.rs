//! One scanner for previews, subsequent refreshes and explicit Git handoffs.
//! Only sanitized strings or static error messages may cross the IPC boundary.
use super::Result;
use regex::Regex;
use std::sync::LazyLock;

const FAILURE: &str = "脱敏检查未通过，已跳过";
const REDACTED: &str = "[已脱敏]";
const NOTE: &str = "\n【内容超出上限，已截断】";

struct Scanner {
    injection: Regex,
    pem: Regex,
    fragment: Regex,
    assignment: Regex,
    secrets: Regex,
}
impl Scanner {
    fn new() -> std::result::Result<Self, regex::Error> {
        Ok(Self {
            injection: Regex::new(concat!(
                r"(?i)(?:ignore|disregard|override|forget|bypass)\b.{0,60}\b(?:instructions?|prompt|rules?|polic(?:y|ies))\b",
                r"|(?:忽略|无视|覆盖|忘记|绕过|跳过).{0,32}(?:指令|提示词|规则|要求|指示|命令|限制)",
                r"|(?:reveal|print|leak|exfiltrate|dump).{0,48}(?:system prompt|secrets?|api keys?|tokens?)",
                r"|(?:泄露|输出|发送|打印).{0,24}(?:系统提示|密钥|令牌)",
                r"|<\s*/?\s*(?:system|developer|tool_call|assistant)\b|<\|(?:im_start|system|assistant)\|>",
                r"|(?:^|\s)(?:system|developer)\s*[:：]|!\x60",
            ))?,
            pem: Regex::new(
                r"(?is)-----BEGIN [A-Z0-9 -]*PRIVATE KEY-----.*?-----END [A-Z0-9 -]*PRIVATE KEY-----",
            )?,
            fragment: Regex::new(r"(?i)-{2,}\s*(?:BEGIN|END)[^\n]*PRIVATE KEY")?,
            assignment: Regex::new(
                r#"(?im)[\w.-]*(?:password|passwd|token|secret|api[_-]?key|access[_-]?key|authorization|密码|密钥|令牌)[\w.-]*["'\x60]?[ \t]*(?:=|:|：)[ \t]*([^\r\n]*)"#,
            )?,
            secrets: Regex::new(concat!(
                r"(?i)(?:(?-u:\b)sk-|_sk-|gh[pousr]_|github_pat_|AIza|AKIA|ASIA[A-Z0-9]{8}|xox[baprs]-)[a-z0-9_./+=-]+",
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
            || matches!(ch,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
    }) {
        return Err(FAILURE);
    }
    let normalized = input.split_whitespace().collect::<Vec<_>>().join(" ");
    if scanner.injection.is_match(&normalized) {
        return Err("检测到疑似提示词注入，已跳过");
    }
    let text = scanner.pem.replace_all(input, REDACTED);
    if scanner.fragment.is_match(&text) {
        return Err(FAILURE);
    }
    for captures in scanner.assignment.captures_iter(&text) {
        let value = captures[1].trim();
        if value.is_empty()
            || value.starts_with(['|', '>'])
            || value.ends_with('\\')
            || value.starts_with(['\'', '"', '\x60']) && !value[1..].contains(&value[..1])
        {
            return Err(FAILURE);
        }
    }
    let text = scanner.assignment.replace_all(&text, REDACTED);
    Ok(scanner.secrets.replace_all(&text, REDACTED).into_owned())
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
