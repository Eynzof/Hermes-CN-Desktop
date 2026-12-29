//! 窗口收进托盘时，回合完成通知的兜底（F-19）。
//!
//! 平时由页面处理网关帧、决定并发出完成通知（`web/src/lib/notifications.ts`）。
//! Windows 上窗口收进托盘后，WebView2 里的页面处理不到 Rust 中继转发过去的网关帧：
//! 页面计时器还在跑，回合的应答和事件却一直没处理（QA F-19，1.0.3-qa.3 Enzo-Win）。
//! 页面不处理完成事件，就不会发完成通知。
//!
//! 网关帧都经过 Rust 中继（`gateway_link.rs`），这里旁路观察，不改任何帧：
//! - 页面发出的 `prompt.submit` 记一个进行中的回合，带上用户问题的摘要（和页面通知正文一致）；
//! - 页面发出的 `session.interrupt` 把正在跑的回合标成用户已停止，不通知；
//! - 内核发来的 `message.complete` 结束回合。主窗口收在托盘里时，先给页面
//!   [`PAGE_GRACE`] 自己发；页面这段时间没发这条通知，就由 Rust 直接发系统通知。
//!
//! 去重：页面晚些时候处理到同一回合、再请求通知时，`desktop_notify` 按网关会话 id
//! 认出 Rust 已经发过，不再弹第二次（[`TurnWatch::page_notified`]）。

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::Value;

/// 页面自己发通知的宽限时间。页面正常工作时，处理完成事件到调用 `desktop_notify`
/// 只要几十毫秒；超过这个时间还没来，就当页面处理不到。
pub const PAGE_GRACE: Duration = Duration::from_secs(4);

/// Rust 发过通知的记录保留多久。页面在窗口重新打开后才处理到这一回合时用它去重。
const NATIVE_MARK_TTL: Duration = Duration::from_secs(60 * 60);

/// 与 `notifications.ts` 的 SUMMARY_CHARS / MAX_BODY_CHARS 一致。
const SUMMARY_CHARS: usize = 80;
const MAX_BODY_CHARS: usize = 120;

/// 与 `web/src/lib/composer-prompt.ts` 的工作区说明块一致；摘要里去掉它。
const WORKSPACE_BLOCK_START: &str = "[Hermes UI Workspace]";
const WORKSPACE_BLOCK_END: &str = "[/Hermes UI Workspace]";
const ATTACHED_FILE_PREFIX: &str = "[User attached file:";

/// 页面发给内核的帧里，跟回合有关的两种。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outbound {
    Answer(String),
    Prompt {
        rpc_id: Option<String>,
        execution_id: Option<String>,
        session_id: String,
        summary: Option<String>,
    },
    Interrupt {
        session_id: String,
    },
}

/// 内核发来的 `message.complete`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Completion {
    pub execution_id: Option<String>,
    pub session_id: String,
    pub status: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FinishedKind {
    Complete,
    Error,
}

impl FinishedKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FinishedKind::Complete => "complete",
            FinishedKind::Error => "error",
        }
    }
}

/// 一个要通知的回合结束，文案与 `notifications.ts` 的 decideNotification 一致。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinishedTurn {
    pub session_id: String,
    pub kind: FinishedKind,
    pub title: String,
    pub body: String,
    pub completed_at: Instant,
}

#[derive(Debug, Clone)]
struct Turn {
    rpc_id: Option<String>,
    execution_id: Option<String>,
    summary: Option<String>,
    interrupted: bool,
}

/// One tap per installed link. The link registry verifies its backend,
/// principal and profile before forwarding either direction here.
#[derive(Debug, Default)]
struct TurnActivityTap {
    link_id: u64,
    requests: HashMap<String, String>,
    // Ignore repeated terminal events for the same execution. Never treat an
    // admission_id as an execution or turn identifier.
    completed: VecDeque<(String, String)>,
}

#[derive(Debug, Default)]
pub struct TurnWatch {
    tap: TurnActivityTap,
    /// 网关会话 id → 还没结束的回合（排队的 prompt 也算，按发出顺序结束）。
    turns: HashMap<String, VecDeque<Turn>>,
    /// 页面最近一次为这个会话请求完成/出错通知的时间。
    page_notified_at: HashMap<String, Instant>,
    /// Rust 替页面发过、页面还没认领的通知：会话 id → (条数, 最近一次的时间)。
    native_marks: HashMap<String, (u32, Instant)>,
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

/// 解析页面发出的一帧。只认 `prompt.submit` / `session.interrupt`，其余返回 None。
pub fn parse_outbound(frame: &str) -> Option<Outbound> {
    // 绝大多数帧不相关，先做字符串预筛，省掉 JSON 解析。
    if !frame.contains("prompt.submit")
        && !frame.contains("session.interrupt")
        && !frame.contains("srq-")
    {
        return None;
    }
    let value: Value = serde_json::from_str(frame).ok()?;
    if value.get("method").is_none()
        && (value.get("result").is_some() || value.get("error").is_some())
    {
        return Some(Outbound::Answer(request_id(&value)?.into()));
    }
    let method = str_field(&value, "method")?;
    let params = value.get("params")?;
    let session_id = non_empty(str_field(params, "session_id"))?.to_string();
    match method {
        "prompt.submit" => Some(Outbound::Prompt {
            rpc_id: rpc_id(&value),
            execution_id: execution_id(params),
            session_id,
            summary: str_field(params, "text").and_then(prompt_summary),
        }),
        "session.interrupt" => Some(Outbound::Interrupt { session_id }),
        _ => None,
    }
}

#[derive(Debug)]
pub(crate) enum Activity {
    Request {
        id: String,
        session_id: String,
    },
    Cancel(String),
    Receipt {
        id: String,
        refused: bool,
        execution_id: Option<String>,
    },
    Finish(Completion),
}

fn rpc_id(value: &Value) -> Option<String> {
    match value.get("id")? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn request_id(value: &Value) -> Option<&str> {
    str_field(value, "id").filter(|id| id.starts_with("srq-") && id.len() > 4)
}

fn execution_id(value: &Value) -> Option<String> {
    non_empty(str_field(value, "execution_id").or_else(|| str_field(value, "turn_id")))
        .map(str::to_owned)
}

pub(crate) fn parse_inbound(frame: &str) -> Option<Activity> {
    if ![
        "message.complete",
        "interrupted",
        "srq-",
        "request.cancel",
        "\"error\"",
        "\"result\"",
    ]
    .iter()
    .any(|key| frame.contains(key))
    {
        return None;
    }
    let value: Value = serde_json::from_str(frame).ok()?;
    if value.get("method").is_none() {
        let result = &value["result"];
        let refused = value.get("error").is_some()
            || result["accepted"] == false
            || matches!(
                str_field(result, "status"),
                Some("refused" | "rejected" | "error")
            );
        let execution_id = execution_id(result);
        if !refused && execution_id.is_none() {
            return None;
        }
        return Some(Activity::Receipt {
            id: rpc_id(&value)?,
            refused,
            execution_id,
        });
    }
    let params = value.get("params")?;
    let session = || non_empty(str_field(params, "session_id")).map(str::to_owned);
    match str_field(&value, "method")? {
        "approval" | "clarify" | "sudo" | "secret" => {
            return Some(Activity::Request {
                id: request_id(&value)?.into(),
                session_id: session()?,
            })
        }
        "request.cancel" => return Some(Activity::Cancel(request_id(params)?.into())),
        "event" => (),
        _ => return None,
    }
    let payload = &params["payload"];
    let status = match str_field(params, "type")? {
        "request.cancel" => return Some(Activity::Cancel(request_id(payload)?.into())),
        "message.complete" => str_field(payload, "status"),
        terminal @ ("error" | "interrupted") => Some(terminal),
        _ => return None,
    };
    let detail = ["error", "message", "warning", "detail"]
        .iter()
        .find_map(|key| non_empty(str_field(payload, key)))
        .map(str::to_owned);
    Some(Activity::Finish(Completion {
        session_id: session()?,
        status: status.map(str::to_owned),
        detail,
        execution_id: execution_id(params).or_else(|| execution_id(payload)),
    }))
}

#[cfg(test)]
fn parse_completion(frame: &str) -> Option<Completion> {
    match parse_inbound(frame)? {
        Activity::Finish(completion) => Some(completion),
        _ => None,
    }
}

/// 用户问题的摘要：去掉工作区说明块和附件行，剥除 Markdown（保护行内代码），压缩空白，按字素簇截到 [`SUMMARY_CHARS`]。
pub fn prompt_summary(text: &str) -> Option<String> {
    let mut rest = text.trim();
    if rest.starts_with(WORKSPACE_BLOCK_START) {
        rest = match rest.find(WORKSPACE_BLOCK_END) {
            Some(end) => &rest[end + WORKSPACE_BLOCK_END.len()..],
            None => "",
        };
    }
    let kept: Vec<&str> = rest
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with(ATTACHED_FILE_PREFIX))
        .collect();
    let plain = strip_markdown(&kept.join("\n"));
    if plain.is_empty() {
        None
    } else {
        Some(truncate_graphemes(&plain, SUMMARY_CHARS))
    }
}

const PUA_START: u32 = 0xE000;
const PUA_END: u32 = 0xF8FF;

static MD_FENCE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}(?:```|~~~)").expect("valid fence regex"));
static MD_TABLE_SEP_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$")
        .expect("valid table sep regex")
});
static MD_HEADING_QUOTE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}(?:#{1,6}\s+|>\s?)+").expect("valid heading/quote regex"));
static MD_LIST_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*(?:[-*+•]|\d+[.)])\s+(?:\[[ xX]\]\s+)?").expect("valid list regex")
});
static MD_HR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^ {0,3}(?:[-*_]\s*){3,}$").expect("valid hr regex"));
static MD_IMAGE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!\[[^\]\n]*\]\(\s*<?([^)\s>]*)>?[^)]*\)").expect("valid image regex")
});
static MD_LINK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\[([^\]\n]*)\]\(\s*<?([^)\s>]*)>?[^)]*\)").expect("valid link regex")
});
static MD_IMAGE_EXT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\.(?:png|jpe?g|gif|webp|svg|heic|avif)(?:\?[^)\s]*)?$")
        .expect("valid image ext regex")
});
static MD_URL_SCHEME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)^(?:https?:|mailto:|www\.)").expect("valid url regex"));

fn strip_paired_delim(text: &str, delim: &str, word_bounded: bool) -> String {
    let bytes = text.as_bytes();
    let dlen = delim.len();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        if text[i..].starts_with(delim) {
            let prev_char = text[..i].chars().next_back();
            let prev_ok = if word_bounded {
                !prev_char.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '*')
            } else {
                true
            };
            let content_start = i + dlen;
            let next_char = text[content_start..].chars().next();
            let next_ok = next_char.is_some_and(|c| {
                !c.is_whitespace() && c != '\n' && (!word_bounded || (c != '*' && c != '_'))
            });
            if prev_ok && next_ok {
                let mut search = content_start;
                let mut matched_end = None;
                while let Some(rel) = text[search..].find(delim) {
                    let close = search + rel;
                    if text[content_start..close].contains('\n') {
                        break;
                    }
                    let before_close = text[content_start..close].chars().next_back();
                    let after_close = text[close + dlen..].chars().next();
                    let before_ok = before_close.is_some_and(|c| {
                        !c.is_whitespace() && (!word_bounded || (c != '*' && c != '_'))
                    });
                    let after_ok = if word_bounded {
                        !after_close
                            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_' || c == '*')
                    } else {
                        true
                    };
                    if close > content_start && before_ok && after_ok {
                        matched_end = Some(close);
                        break;
                    }
                    search = close + dlen;
                }
                if let Some(close) = matched_end {
                    out.push_str(&text[content_start..close]);
                    i = close + dlen;
                    continue;
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn unescape_markdown(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(&next) = chars.peek() {
                if matches!(
                    next,
                    '\\' | '`'
                        | '*'
                        | '_'
                        | '{'
                        | '}'
                        | '['
                        | ']'
                        | '('
                        | ')'
                        | '#'
                        | '+'
                        | '-'
                        | '.'
                        | '!'
                        | '|'
                        | '~'
                        | '>'
                ) {
                    out.push(next);
                    chars.next();
                    continue;
                }
            }
        }
        out.push(ch);
    }
    out
}

/// 剥除常见 Markdown 标记，同时用私用区占位符保护行内反引号代码内容（对齐 Monoid `shared/plain.ts`）。
pub fn strip_markdown(text: &str) -> String {
    let normalized = text.replace("\r\n", "\n");
    let lines: Vec<String> = normalized
        .split('\n')
        .filter(|line| !MD_FENCE_RE.is_match(line) && !MD_TABLE_SEP_RE.is_match(line))
        .map(|line| {
            let line = MD_HEADING_QUOTE_RE.replace(line, "");
            let line = MD_LIST_RE.replace(&line, "");
            let trimmed = line.trim();
            let line = if trimmed.starts_with('|') && trimmed.len() > 1 {
                let inner = trimmed
                    .strip_prefix('|')
                    .unwrap_or(trimmed)
                    .strip_suffix('|')
                    .unwrap_or(trimmed);
                inner
                    .split('|')
                    .map(str::trim)
                    .filter(|cell| !cell.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
            } else {
                line.into_owned()
            };
            if MD_HR_RE.is_match(&line) {
                String::new()
            } else {
                line
            }
        })
        .collect();

    let joined = lines.join("\n");
    // Protect inline backtick code spans (and existing PUA characters) with PUA placeholders.
    let mut kept: Vec<String> = Vec::new();
    let mut held = String::with_capacity(joined.len());
    let mut exhausted_tick_lens = std::collections::HashSet::<usize>::new();
    let bytes = joined.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'`' {
            let mut ticks = 0;
            while i + ticks < bytes.len() && bytes[i + ticks] == b'`' {
                ticks += 1;
            }
            let content_start = i + ticks;
            let mut closing = None;
            if !exhausted_tick_lens.contains(&ticks) {
                let mut j = content_start;
                while j < bytes.len() {
                    if bytes[j] == b'`' {
                        let mut run = 0;
                        while j + run < bytes.len() && bytes[j + run] == b'`' {
                            run += 1;
                        }
                        if run == ticks {
                            closing = Some(j);
                            break;
                        }
                        j += run;
                    } else {
                        j += 1;
                    }
                }
                if closing.is_none() {
                    exhausted_tick_lens.insert(ticks);
                }
            }
            if let Some(close) = closing {
                let code = &joined[content_start..close];
                if (kept.len() as u32) <= PUA_END - PUA_START {
                    let idx = kept.len() as u32;
                    kept.push(code.to_string());
                    held.push(char::from_u32(PUA_START + idx).unwrap());
                } else {
                    held.push_str(code);
                }
                i = close + ticks;
                continue;
            } else {
                // Emit the full unmatched backtick run verbatim and skip past it to
                // avoid re-pairing a suffix of the run or quadratic rescanning.
                held.push_str(&joined[i..content_start]);
                i = content_start;
                continue;
            }
        }
        let ch = joined[i..].chars().next().unwrap();
        let cp = ch as u32;
        if (PUA_START..=PUA_END).contains(&cp) && (kept.len() as u32) <= PUA_END - PUA_START {
            let idx = kept.len() as u32;
            kept.push(ch.to_string());
            held.push(char::from_u32(PUA_START + idx).unwrap());
        } else {
            held.push(ch);
        }
        i += ch.len_utf8();
    }

    let s = MD_IMAGE_RE.replace_all(&held, |caps: &regex::Captures<'_>| {
        let url = caps.get(1).map_or("", |m| m.as_str());
        if MD_URL_SCHEME_RE.is_match(url) || MD_IMAGE_EXT_RE.is_match(url) {
            "[图片]"
        } else {
            "[文件]"
        }
    });
    let s = MD_LINK_RE.replace_all(&s, |caps: &regex::Captures<'_>| {
        let label = caps.get(1).map_or("", |m| m.as_str());
        let url = caps.get(2).map_or("", |m| m.as_str());
        if !label.trim().is_empty() {
            label.to_string()
        } else if MD_URL_SCHEME_RE.is_match(url) {
            "[链接]".to_string()
        } else if MD_IMAGE_EXT_RE.is_match(url) {
            "[图片]".to_string()
        } else {
            "[文件]".to_string()
        }
    });
    let s = strip_paired_delim(&s, "**", false);
    let s = strip_paired_delim(&s, "__", false);
    let s = strip_paired_delim(&s, "~~", false);
    let s = strip_paired_delim(&s, "*", true);
    let s = strip_paired_delim(&s, "_", true);
    let s = unescape_markdown(&s)
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&");

    let mut restored = String::with_capacity(s.len());
    for ch in s.chars() {
        let cp = ch as u32;
        if (PUA_START..=PUA_END).contains(&cp) {
            if let Some(original) = kept.get((cp - PUA_START) as usize) {
                restored.push_str(original);
                continue;
            }
        }
        restored.push(ch);
    }
    restored.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_regional_indicator(c: char) -> bool {
    matches!(c as u32, 0x1F1E6..=0x1F1FF)
}

fn is_extend_or_modifier(c: char) -> bool {
    matches!(
        c as u32,
        0x200D // ZWJ
            | 0xFE00..=0xFE0F // Variation Selectors
            | 0xE0100..=0xE01EF // Variation Selectors Supplement
            | 0x1F3FB..=0x1F3FF // Emoji Fitzpatrick skin-tone modifiers
            | 0x20E3 // Combining Enclosing Keycap
            | 0xE0020..=0xE007F // Tag characters (subdivision flags)
            | 0x0300..=0x036F // Combining Diacritical Marks
            | 0x1AB0..=0x1AFF // Combining Diacritical Marks Extended
            | 0x1DC0..=0x1DFF // Combining Diacritical Marks Supplement
            | 0x20D0..=0x20FF // Combining Diacritical Marks for Symbols
            | 0xFE20..=0xFE2F // Combining Half Marks
            | 0x0483..=0x0489
            | 0x0591..=0x05BD
            | 0x05BF
            | 0x05C1..=0x05C2
            | 0x05C4..=0x05C5
            | 0x05C7
            | 0x0610..=0x061A
            | 0x064B..=0x065F
            | 0x0670
            | 0x0900..=0x0903
            | 0x093A..=0x094F
            | 0x0951..=0x0957
            | 0x0962..=0x0963
            | 0x0E31
            | 0x0E34..=0x0E3A
            | 0x0E47..=0x0E4E
            | 0x302A..=0x302F
            | 0x3099..=0x309A
    )
}

fn is_hangul_l(c: char) -> bool {
    matches!(c as u32, 0x1100..=0x115F | 0xA960..=0xA97C)
}

fn is_hangul_v(c: char) -> bool {
    matches!(c as u32, 0x1160..=0x11A7 | 0xD7B0..=0xD7C6)
}

fn is_hangul_t(c: char) -> bool {
    matches!(c as u32, 0x11A8..=0x11FF | 0xD7CB..=0xD7FB)
}

fn is_hangul_lv(c: char) -> bool {
    let cp = c as u32;
    (0xAC00..=0xD7A3).contains(&cp) && (cp - 0xAC00) % 28 == 0
}

fn is_hangul_lvt(c: char) -> bool {
    let cp = c as u32;
    (0xAC00..=0xD7A3).contains(&cp) && (cp - 0xAC00) % 28 != 0
}

/// Split `text` into extended grapheme cluster byte slices (UAX #29 boundaries
/// for CRLF, regional-indicator flag pairs, Fitzpatrick skin tones, ZWJ
/// sequences, variation selectors, keycaps, tag sequences, combining marks,
/// and Hangul Jamo).
fn grapheme_clusters(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut iter = text.char_indices();
    let Some((mut cluster_start, mut prev)) = iter.next() else {
        return out;
    };
    let mut ri_run: usize = usize::from(is_regional_indicator(prev));

    for (idx, next) in iter {
        let join = if prev == '\r' && next == '\n' {
            true
        } else if prev == '\r' || prev == '\n' || next == '\r' || next == '\n' {
            false
        } else {
            is_extend_or_modifier(next)
                || (prev == '\u{200D}' && !next.is_control() && !next.is_whitespace())
                || (is_regional_indicator(next) && ri_run % 2 == 1)
                || (is_hangul_l(prev)
                    && (is_hangul_l(next)
                        || is_hangul_v(next)
                        || is_hangul_lv(next)
                        || is_hangul_lvt(next)))
                || ((is_hangul_lv(prev) || is_hangul_v(prev))
                    && (is_hangul_v(next) || is_hangul_t(next)))
                || ((is_hangul_lvt(prev) || is_hangul_t(prev)) && is_hangul_t(next))
        };

        if !join {
            out.push(&text[cluster_start..idx]);
            cluster_start = idx;
            ri_run = usize::from(is_regional_indicator(next));
        } else if is_regional_indicator(next) {
            ri_run += 1;
        } else {
            // Per UAX #29 GB12/GB13, Extend or any non-RI breaks an RI pair chain.
            ri_run = 0;
        }
        prev = next;
    }
    out.push(&text[cluster_start..]);
    out
}

/// 按字素簇安全截断（码点总数不超过 `max`，超出时以 `…` 结尾，绝不劈碎国旗/肤色/ZWJ emoji）。
pub fn truncate_graphemes(text: &str, max: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if max == 0 {
        return String::new();
    }
    if collapsed.chars().count() <= max {
        return collapsed;
    }
    let budget = max.saturating_sub(1);
    let mut out = String::new();
    let mut used_points = 0usize;
    for cluster in grapheme_clusters(&collapsed) {
        let cluster_points = cluster.chars().count();
        if used_points + cluster_points > budget {
            break;
        }
        out.push_str(cluster);
        used_points += cluster_points;
    }
    let trimmed = out.trim_end();
    let mut result = trimmed.to_string();
    result.push('…');
    result
}

const DEFAULT_ERROR_NOTICE: &str = "这次回复没有完成，点击查看详情";

static ERROR_RULES: LazyLock<Vec<(Regex, &'static str)>> = LazyLock::new(|| {
    let specs: &[(&str, &str)] = &[
        (
            r"(?i)repetition loop|response stopped\s*[—–-]\s*repetition detected|repetition detected",
            "模型输出陷入重复循环，已自动停止",
        ),
        (
            r"(?i)thinking budget exhausted|exhausted its thinking budget",
            "模型思考额度已耗尽",
        ),
        (
            r"(?i)declared by multiple configured providers",
            "这个模型在多个服务商下都有配置",
        ),
        (
            r"(?i)no api key configured|missing api key|launch_credentials_unavailable",
            "尚未配置模型服务的访问凭证",
        ),
        (
            r"(?i)content[_ ]policy|content[_ ]filter|safety[_ ]?filter|guardrail|data_inspection_failed|output.*blocked|input.*blocked|moderation|refused by.*safety|inappropriate content|敏感内容|安全过滤|内容审查",
            "请求或回复触发了安全内容审查",
        ),
        (
            r"(?i)\b402\b|insufficient[_ ](?:balance|quota|credit)|credit balance is too low|spend limit|plan limit|free tier|exceeded your current quota|余额不足|欠费|额度不足|payment required",
            "模型服务的余额或额度不足",
        ),
        (
            r"(?i)\b401\b|unauthori[sz]ed|invalid[_ ]api[_ ]key|incorrect api key|authentication|api key not valid|鉴权失败|密钥无效",
            "模型服务拒绝了 API Key",
        ),
        (
            r"(?i)\b403\b|unsupported_country_region_territory|country, region, or territory not supported|region.*not supported|geo[- ]?block|firewall|cdn.*block|forbidden|access denied|地区不支持|无权访问",
            "当前账号或所在地区无权访问该模型服务",
        ),
        (
            r"(?i)ssl_cert_verification|certificate_verify_failed|self[_ ]signed certificate|unable to verify the first certificate|unable to get local issuer certificate|tls handshake|cert.*expired|ssl.*error|证书校验失败",
            "网络代理或 SSL 证书校验失败",
        ),
        (
            r"(?i)does not support (?:tools|function calling|images|vision|multimodal|reasoning|system)|image input.*not supported|vision.*not supported|tool[s]? (?:use|calling).*not supported",
            "当前模型不支持本次请求的能力",
        ),
        (
            r"(?i)role alternation|roles must alternate|invalid_request_error|malformed request|\b400\b.*bad request",
            "请求格式不被当前模型接受",
        ),
        (
            r"(?i)session busy|already running a turn|gateway is running a turn in this chat",
            "当前会话正在处理上一条消息",
        ),
        (
            r"(?i)session not found",
            "找不到该会话，可能已被删除或内核已重启",
        ),
        (
            r"(?i)backend is retiring",
            "内核正在重启或切换中，请稍后重试",
        ),
        (
            r"(?i)subagent still running",
            "仍有子任务正在运行，请等待完成或先停止后再操作",
        ),
        (
            r"(?i)still starting the agent",
            "内核正在初始化中，请稍候再试",
        ),
        (
            r"(?i)session store is corrupt|database disk image is malformed",
            "会话数据库文件受损",
        ),
        (
            r"(?i)session store is busy|database is locked|sqlite.*busy",
            "会话存储正忙",
        ),
        (
            r"(?i)session storage is unavailable|no space left on device|disk full",
            "无法写入会话存储",
        ),
        (
            r"(?i)\b429\b|rate[_ ]?limit|too many requests|quota exceeded|请求过于频繁|限流",
            "请求太频繁，被模型服务限流了",
        ),
        (
            r"(?i)context[_ ]length|maximum context|context window|too many tokens|prompt is too long|上下文.*(?:超|过长|已满)",
            "对话超出了模型的上下文长度",
        ),
        (
            r#"(?i)\b404\b|model[_ ]not[_ ]found|does not exist|unknown model|no such model|模型不存在|\bmodel\b[^.\n]{0,120}\bis(?:n't| not)\s+(?:available|loaded)\b|['"`][^'"`\n]{1,160}['"`]\s+is(?:n't| not)\s+available\s+on\b|\bis not loaded\b"#,
            "找不到这个模型",
        ),
        (
            r"(?i)empty response|model returned empty|no choices|stream_max_lifetime|closed the stream|unexpected eof|prematurely closed|response was truncated|output truncated",
            "模型返回为空或响应流提前中断",
        ),
        (
            r"(?i)turn timed out after \d+s of inactivity",
            "本轮回复长时间无进展，已自动超时停止",
        ),
        (
            r"(?i)timed? ?out|timeout|deadline exceeded|超时",
            "模型响应超时",
        ),
        (
            r"(?i)econnrefused|econnreset|enotfound|ehostunreach|no route to host|errno\s*65\b|os error 65\b|connection (?:refused|reset|error|aborted)|network|failed to fetch|getaddrinfo|ssl|certificate|连接失败|无法连接",
            "连不上模型服务",
        ),
        (
            r"(?i)\b5\d\d\b|overloaded|bad gateway|service unavailable|internal server error|server error|服务不可用",
            "模型服务暂时不可用",
        ),
        (
            r"(?i)^连接已断开$|gateway.*disconnect|websocket.*clos|websocket not connected|websocket connection failed",
            "与内核的连接断开了",
        ),
    ];
    specs
        .iter()
        .map(|(pat, msg)| (Regex::new(pat).expect("valid error rule regex"), *msg))
        .collect()
});

static STACK_TRACE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)^(?:Traceback\b|File\s+"|at\s+\S+\s+\(|panicked at\b|stack backtrace:|caused by:|[A-Z]\w*(?:Error|Exception):)"#,
    )
    .expect("valid stack trace regex")
});

fn extract_error_summary(text: &str) -> String {
    let normalized_end = text
        .find("\n\n")
        .into_iter()
        .chain(text.find("\r\n\r\n"))
        .min();
    let para = match normalized_end {
        Some(idx) => text[..idx].trim(),
        None => text.trim(),
    };
    let mut kept = Vec::new();
    for line in para.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if STACK_TRACE_RE.is_match(trimmed) {
            break;
        }
        kept.push(trimmed);
    }
    kept.join(" ")
}

fn contains_cjk(text: &str) -> bool {
    text.chars().any(|c| ('\u{4E00}'..='\u{9FFF}').contains(&c))
}

fn match_error_rule(raw: &str) -> Option<&'static str> {
    ERROR_RULES
        .iter()
        .find(|(pattern, _)| pattern.is_match(raw))
        .map(|(_, localized)| *localized)
}

/// 将内核原始报错中文化为简洁单句（对齐 `web/src/lib/error-presentation.ts`），
/// 并仅保留堆栈前的首段人类可读摘要，剥除堆栈与 Markdown 标记，按字素簇安全截断。
pub fn localize_error_detail(detail: Option<&str>) -> String {
    let Some(raw) = detail.map(str::trim).filter(|s| !s.is_empty()) else {
        return DEFAULT_ERROR_NOTICE.to_string();
    };
    let summary = extract_error_summary(raw);
    // If the error opens directly with a stack trace / exception (even one containing
    // Chinese Windows paths like `C:\Users\张三\agent.py`), never pass it through raw.
    if summary.is_empty() {
        return match_error_rule(raw)
            .map(|localized| truncate_graphemes(localized, MAX_BODY_CHARS))
            .unwrap_or_else(|| DEFAULT_ERROR_NOTICE.to_string());
    }
    if summary == "连接已断开" {
        return "与内核的连接断开了".to_string();
    }
    if contains_cjk(&summary) {
        let plain = strip_markdown(&summary);
        return if plain.is_empty() {
            DEFAULT_ERROR_NOTICE.to_string()
        } else {
            truncate_graphemes(&plain, MAX_BODY_CHARS)
        };
    }
    if let Some(localized) = match_error_rule(raw) {
        return truncate_graphemes(localized, MAX_BODY_CHARS);
    }
    let plain = strip_markdown(&summary);
    if plain.is_empty() {
        DEFAULT_ERROR_NOTICE.to_string()
    } else {
        truncate_graphemes(&plain, MAX_BODY_CHARS)
    }
}

impl TurnWatch {
    pub(crate) fn begin(&mut self, link_id: u64) {
        self.tap = TurnActivityTap {
            link_id,
            ..Default::default()
        };
        self.turns.clear();
    }

    pub(crate) fn retire(&mut self, link_id: u64) {
        if self.tap.link_id == link_id {
            self.begin(0);
        }
    }

    // Page acknowledgements and delayed native notifications can cross a redial.
    pub(crate) fn clear_notification_history(&mut self) {
        self.page_notified_at.clear();
        self.native_marks.clear();
    }

    pub(crate) fn sent(&mut self, link_id: u64, frame: Outbound) {
        if self.tap.link_id == link_id {
            self.on_outbound(frame);
        }
    }

    pub(crate) fn observe(
        &mut self,
        link_id: u64,
        activity: Activity,
        now: Instant,
    ) -> Option<FinishedTurn> {
        if self.tap.link_id != link_id {
            return None;
        }
        match activity {
            Activity::Request { id, session_id } => {
                self.tap.requests.insert(id, session_id);
            }
            Activity::Cancel(id) => {
                self.tap.requests.remove(&id);
            }
            Activity::Finish(completion) => return self.on_completion(completion, now),
            Activity::Receipt {
                id,
                refused,
                execution_id,
            } => {
                for turns in self.turns.values_mut() {
                    if let Some(i) = turns.iter().position(|t| t.rpc_id.as_deref() == Some(&id)) {
                        if refused {
                            turns.remove(i);
                        } else {
                            turns[i].execution_id = execution_id;
                        }
                        break;
                    }
                }
                self.turns.retain(|_, turns| !turns.is_empty());
            }
        }
        None
    }

    pub fn on_outbound(&mut self, frame: Outbound) {
        match frame {
            Outbound::Answer(id) => {
                self.tap.requests.remove(&id);
            }
            Outbound::Prompt {
                rpc_id,
                execution_id,
                session_id,
                summary,
            } => {
                // 新的提问开始了：之前替页面发过的通知不会再被认领，清掉，免得误吞下一回合的通知。
                self.native_marks.remove(&session_id);
                self.turns.entry(session_id).or_default().push_back(Turn {
                    rpc_id,
                    execution_id,
                    summary,
                    interrupted: false,
                });
            }
            Outbound::Interrupt { session_id } => {
                if let Some(turn) = self
                    .turns
                    .get_mut(&session_id)
                    .and_then(|turns| turns.front_mut())
                {
                    turn.interrupted = true;
                }
            }
        }
    }

    /// 一个回合结束。返回需要通知的回合；不是本机发起的回合、或用户已经停止的回合返回 None。
    pub fn on_completion(&mut self, completion: Completion, now: Instant) -> Option<FinishedTurn> {
        if let Some(execution) = &completion.execution_id {
            let key = (completion.session_id.clone(), execution.clone());
            if self.tap.completed.contains(&key) {
                return None;
            }
            if self.tap.completed.len() == 256 {
                self.tap.completed.pop_front();
            }
            self.tap.completed.push_back(key);
        }
        if !self.turns.contains_key(&completion.session_id) {
            self.tap
                .requests
                .retain(|_, session| session != &completion.session_id);
            return None;
        }
        let turns = self.turns.get_mut(&completion.session_id)?;
        let index = match &completion.execution_id {
            Some(id) => turns
                .iter()
                .position(|t| t.execution_id.as_ref() == Some(id))
                .or_else(|| turns.iter().position(|t| t.execution_id.is_none()))?,
            None => 0,
        };
        let turn = turns.remove(index)?;
        self.tap
            .requests
            .retain(|_, session| session != &completion.session_id);
        if turns.is_empty() {
            self.turns.remove(&completion.session_id);
        }
        let status = completion.status.as_deref().unwrap_or("complete");
        if turn.interrupted || matches!(status, "interrupted" | "cancelled" | "canceled") {
            return None;
        }
        let (kind, title, body) = if status == "error" {
            (
                FinishedKind::Error,
                "回复出错",
                localize_error_detail(completion.detail.as_deref()),
            )
        } else {
            (
                FinishedKind::Complete,
                "回复完成",
                turn.summary
                    .unwrap_or_else(|| "Hermes 已经回复".to_string()),
            )
        };
        Some(FinishedTurn {
            session_id: completion.session_id,
            kind,
            title: title.to_string(),
            body,
            completed_at: now,
        })
    }

    /// 页面请求了这个会话的完成/出错通知。返回 true 表示 Rust 已经替它发过，这次不要再弹。
    pub fn page_notified(&mut self, session_id: &str, now: Instant) -> bool {
        self.prune(now);
        match self.native_marks.get(session_id).map(|(count, _)| *count) {
            Some(count) if count > 1 => {
                if let Some(mark) = self.native_marks.get_mut(session_id) {
                    mark.0 -= 1;
                }
                true
            }
            Some(_) => {
                self.native_marks.remove(session_id);
                true
            }
            None => {
                self.page_notified_at.insert(session_id.to_string(), now);
                false
            }
        }
    }

    /// 宽限期过了，要不要由 Rust 发：页面在回合结束之后已经自己发过就不用。
    /// 返回 true 时同时记下“Rust 已发”，供之后页面的请求去重。
    pub fn claim_fallback(&mut self, finished: &FinishedTurn, now: Instant) -> bool {
        self.prune(now);
        if self
            .page_notified_at
            .get(&finished.session_id)
            .is_some_and(|at| *at >= finished.completed_at)
        {
            return false;
        }
        let mark = self
            .native_marks
            .entry(finished.session_id.clone())
            .or_insert((0, now));
        mark.0 += 1;
        mark.1 = now;
        true
    }

    fn prune(&mut self, now: Instant) {
        self.native_marks
            .retain(|_, (_, at)| now.saturating_duration_since(*at) < NATIVE_MARK_TTL);
        self.page_notified_at
            .retain(|_, at| now.saturating_duration_since(*at) < NATIVE_MARK_TTL);
    }

    pub fn active_turn_count(&self) -> usize {
        let active: usize = self
            .turns
            .values()
            .map(|turns| turns.iter().filter(|turn| !turn.interrupted).count())
            .sum();
        let waiting = self
            .tap
            .requests
            .values()
            .filter(|id| !self.turns.contains_key(*id))
            .collect::<std::collections::HashSet<_>>()
            .len();
        active + waiting
    }

    #[cfg(test)]
    fn pending_turns(&self, session_id: &str) -> usize {
        self.turns.get(session_id).map_or(0, VecDeque::len)
    }
}

/// 全进程共用一份：中继读写任务和 `desktop_notify` 都要访问。
pub fn watch() -> &'static Mutex<TurnWatch> {
    static WATCH: OnceLock<Mutex<TurnWatch>> = OnceLock::new();
    WATCH.get_or_init(|| Mutex::new(TurnWatch::default()))
}

/// Number of currently active (non-interrupted) turns observed on the WS relay.
pub fn active_turn_count() -> usize {
    watch()
        .lock()
        .map(|watch| watch.active_turn_count())
        .unwrap_or(0)
}

/// 页面的通知开关（`web/src/stores/ui.ts` 的 readNotifyFlag）：没设置过算开，只有明确存了 false 才算关。
pub fn notify_flag(value: Option<&Value>) -> bool {
    !matches!(value, Some(Value::Bool(false)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(session: &str, text: &str) -> String {
        serde_json::json!({
            "jsonrpc": "2.0", "id": "w7", "method": "prompt.submit",
            "params": { "session_id": session, "text": text }
        })
        .to_string()
    }

    fn complete(session: &str, payload: Value) -> String {
        serde_json::json!({
            "jsonrpc": "2.0", "method": "event",
            "params": { "type": "message.complete", "session_id": session, "payload": payload }
        })
        .to_string()
    }

    fn watch_with_prompt(session: &str, text: &str) -> TurnWatch {
        let mut watch = TurnWatch::default();
        watch.on_outbound(parse_outbound(&prompt(session, text)).unwrap());
        watch
    }

    #[test]
    fn parses_only_turn_frames() {
        assert_eq!(
            parse_outbound(&prompt("s1", "你好")),
            Some(Outbound::Prompt {
                rpc_id: Some("w7".into()),
                execution_id: None,
                session_id: "s1".into(),
                summary: Some("你好".into())
            })
        );
        let interrupt = serde_json::json!({
            "jsonrpc": "2.0", "id": "w8", "method": "session.interrupt",
            "params": { "session_id": "s1" }
        })
        .to_string();
        assert_eq!(
            parse_outbound(&interrupt),
            Some(Outbound::Interrupt {
                session_id: "s1".into()
            })
        );
        let other =
            r#"{"jsonrpc":"2.0","id":"w9","method":"session.usage","params":{"session_id":"s1"}}"#;
        assert_eq!(parse_outbound(other), None);
        // 文本里碰巧有 prompt.submit 字样，但方法不是它。
        let mention = r#"{"jsonrpc":"2.0","id":"w10","method":"session.title","params":{"session_id":"s1","title":"prompt.submit"}}"#;
        assert_eq!(parse_outbound(mention), None);
        assert_eq!(parse_outbound("not json prompt.submit"), None);

        let delta = r#"{"jsonrpc":"2.0","method":"event","params":{"type":"message.delta","session_id":"s1","payload":{"text":"hi"}}}"#;
        assert_eq!(parse_completion(delta), None);
        let reply = r#"{"jsonrpc":"2.0","id":"w7","result":{"status":"streaming","note":"message.complete"}}"#;
        assert_eq!(parse_completion(reply), None);
        assert_eq!(
            parse_completion(&complete(
                "s1",
                serde_json::json!({ "status": "complete", "text": "OK" })
            )),
            Some(Completion {
                execution_id: None,
                session_id: "s1".into(),
                status: Some("complete".into()),
                detail: None
            })
        );
    }

    #[test]
    fn summary_strips_workspace_block_and_attachments() {
        let text = "[Hermes UI Workspace]\nworkspace=/tmp/a\ninstruction=x\n[/Hermes UI Workspace]\n\n[User attached file: /tmp/a/b.png]\n\n  帮我看看\n这张图  ";
        assert_eq!(prompt_summary(text).as_deref(), Some("帮我看看 这张图"));
        assert_eq!(prompt_summary("   "), None);
        let long: String = "长".repeat(200);
        let summary = prompt_summary(&long).unwrap();
        assert_eq!(summary.chars().count(), SUMMARY_CHARS);
        assert!(summary.ends_with('…'));
    }

    #[test]
    fn completion_of_own_turn_yields_complete_notice() {
        let mut watch = watch_with_prompt("s1", "RDQA 只回复 OK");
        let now = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({ "status": "complete" })))
                    .unwrap(),
                now,
            )
            .unwrap();
        assert_eq!(finished.kind, FinishedKind::Complete);
        assert_eq!(finished.title, "回复完成");
        assert_eq!(finished.body, "RDQA 只回复 OK");
        assert_eq!(watch.pending_turns("s1"), 0);
    }

    #[test]
    fn error_completion_uses_detail() {
        let mut watch = watch_with_prompt("s1", "hi");
        let finished = watch
            .on_completion(
                parse_completion(&complete(
                    "s1",
                    serde_json::json!({ "status": "error", "error": "模型超时" }),
                ))
                .unwrap(),
                Instant::now(),
            )
            .unwrap();
        assert_eq!(finished.kind, FinishedKind::Error);
        assert_eq!(finished.title, "回复出错");
        assert_eq!(finished.body, "模型超时");
    }

    #[test]
    fn ignores_turns_this_app_did_not_start_or_the_user_stopped() {
        let mut watch = TurnWatch::default();
        let done = parse_completion(&complete("other", serde_json::json!({}))).unwrap();
        assert_eq!(watch.on_completion(done, Instant::now()), None);

        let mut watch = watch_with_prompt("s1", "hi");
        watch.on_outbound(Outbound::Interrupt {
            session_id: "s1".into(),
        });
        let done =
            parse_completion(&complete("s1", serde_json::json!({ "status": "complete" }))).unwrap();
        assert_eq!(watch.on_completion(done, Instant::now()), None);

        let mut watch = watch_with_prompt("s1", "hi");
        let done = parse_completion(&complete(
            "s1",
            serde_json::json!({ "status": "interrupted" }),
        ))
        .unwrap();
        assert_eq!(watch.on_completion(done, Instant::now()), None);
    }

    #[test]
    fn queued_prompts_finish_in_order() {
        let mut watch = watch_with_prompt("s1", "第一个");
        watch.on_outbound(parse_outbound(&prompt("s1", "第二个")).unwrap());
        let now = Instant::now();
        let first = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                now,
            )
            .unwrap();
        let second = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                now,
            )
            .unwrap();
        assert_eq!(first.body, "第一个");
        assert_eq!(second.body, "第二个");
        assert_eq!(
            watch.on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                now
            ),
            None
        );
    }

    #[test]
    fn page_that_notified_in_time_wins() {
        let mut watch = watch_with_prompt("s1", "hi");
        let t0 = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t0,
            )
            .unwrap();
        // 页面在宽限期内自己发了。
        assert!(!watch.page_notified("s1", t0 + Duration::from_millis(30)));
        assert!(!watch.claim_fallback(&finished, t0 + PAGE_GRACE));
    }

    #[test]
    fn notification_dedup_survives_retire_and_begin_until_expiry() {
        let mut watch = TurnWatch::default();
        watch.begin(1);
        let now = Instant::now();
        let finish = |session_id: &str| FinishedTurn {
            session_id: session_id.into(),
            kind: FinishedKind::Complete,
            title: String::new(),
            body: String::new(),
            completed_at: now,
        };
        assert!(!watch.page_notified("page", now));
        assert!(watch.claim_fallback(&finish("native"), now));
        watch.retire(1);
        assert!(watch.page_notified_at.contains_key("page"));
        assert!(watch.native_marks.contains_key("native"));
        watch.begin(2);
        assert!(!watch.claim_fallback(&finish("page"), now + PAGE_GRACE));
        assert!(watch.page_notified("native", now + PAGE_GRACE));

        assert!(watch.claim_fallback(&finish("native"), now + PAGE_GRACE));
        let later = now + PAGE_GRACE + NATIVE_MARK_TTL;
        assert!(!watch.page_notified("native", later));
        assert!(watch.claim_fallback(&finish("page"), later));
        watch.clear_notification_history();
        assert!(watch.page_notified_at.is_empty() && watch.native_marks.is_empty());
    }

    #[test]
    fn hidden_page_gets_native_fallback_once() {
        let mut watch = watch_with_prompt("s1", "hi");
        let t0 = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t0,
            )
            .unwrap();
        // 页面一直没处理：Rust 兜底。
        assert!(watch.claim_fallback(&finished, t0 + PAGE_GRACE));
        // 窗口打开后页面才处理到这一回合：认出 Rust 发过，不再弹。
        assert!(watch.page_notified("s1", t0 + Duration::from_secs(600)));
        // 之后同一会话的通知照常。
        assert!(!watch.page_notified("s1", t0 + Duration::from_secs(700)));
    }

    #[test]
    fn earlier_page_notice_for_previous_turn_does_not_block_fallback() {
        let mut watch = watch_with_prompt("s1", "上一轮");
        let t0 = Instant::now();
        assert!(!watch.page_notified("s1", t0));
        watch.on_outbound(parse_outbound(&prompt("s1", "这一轮")).unwrap());
        let t1 = t0 + Duration::from_secs(5);
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t1,
            )
            .unwrap();
        assert!(watch.claim_fallback(&finished, t1 + PAGE_GRACE));
    }

    #[test]
    fn new_prompt_clears_unclaimed_native_marks() {
        let mut watch = watch_with_prompt("s1", "hi");
        let t0 = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t0,
            )
            .unwrap();
        assert!(watch.claim_fallback(&finished, t0 + PAGE_GRACE));
        // 页面一直没处理到上一回合（帧丢了），用户又发了一条：下一回合的页面通知照常发。
        watch.on_outbound(parse_outbound(&prompt("s1", "again")).unwrap());
        assert!(!watch.page_notified("s1", t0 + Duration::from_secs(60)));
    }

    #[test]
    fn canonical_questions_and_answers_have_link_scoped_lifetimes() {
        let mut watch = TurnWatch::default();
        watch.begin(10);
        for method in ["approval", "clarify", "sudo", "secret"] {
            let request =
                serde_json::json!({"id":"srq-123","method":method,"params":{"session_id":"s"}});
            let observe = |watch: &mut TurnWatch, link| {
                watch.observe(
                    link,
                    parse_inbound(&request.to_string()).unwrap(),
                    Instant::now(),
                );
            };
            observe(&mut watch, 9);
            assert_eq!(watch.active_turn_count(), 0);
            observe(&mut watch, 10);
            observe(&mut watch, 10);
            assert_eq!(watch.active_turn_count(), 1);
            let cancel = r#"{"method":"event","params":{"type":"request.cancel","session_id":"s","payload":{"id":"srq-123"}}}"#;
            watch.observe(10, parse_inbound(cancel).unwrap(), Instant::now());
            assert_eq!(watch.active_turn_count(), 0);
            observe(&mut watch, 10);
            watch.sent(
                10,
                parse_outbound(r#"{"id":"srq-123","result":{"choice":"ok"}}"#).unwrap(),
            );
            assert_eq!(watch.active_turn_count(), 0);
        }
    }

    #[test]
    fn terminal_execution_events_and_refusals_cannot_end_the_next_turn() {
        let mut watch = TurnWatch::default();
        watch.begin(4);
        let now = Instant::now();
        let first = parse_outbound(&prompt("s", "first")).unwrap();
        watch.sent(4, first.clone());
        watch.observe(
            4,
            parse_inbound(r#"{"id":"w7","error":{"code":4009}}"#).unwrap(),
            now,
        );
        assert_eq!(watch.active_turn_count(), 0);
        watch.sent(4, first);
        watch.observe(
            4,
            parse_inbound(r#"{"id":"w7","result":{"execution_id":"a"}}"#).unwrap(),
            now,
        );
        watch.sent(
            4,
            parse_outbound(&prompt("s", "second").replace("w7", "w8")).unwrap(),
        );
        let error = r#"{"method":"event","params":{"type":"error","session_id":"s","payload":{"execution_id":"a","message":"oops"}}}"#;
        let notice = watch
            .observe(4, parse_inbound(error).unwrap(), now)
            .unwrap();
        assert_eq!(notice.kind, FinishedKind::Error);
        assert_eq!(notice.body, "oops");
        assert!(watch
            .observe(4, parse_inbound(error).unwrap(), now)
            .is_none());
        assert_eq!(watch.active_turn_count(), 1);
        let stopped = r#"{"method":"event","params":{"type":"interrupted","session_id":"s","execution_id":"b"}}"#;
        assert!(watch
            .observe(4, parse_inbound(stopped).unwrap(), now)
            .is_none());
        assert_eq!(watch.active_turn_count(), 0);
        watch.sent(4, parse_outbound(&prompt("s", "late")).unwrap());
        watch.begin(5);
        watch.sent(5, parse_outbound(&prompt("s", "new")).unwrap());
        watch.retire(4);
        assert!(watch
            .observe(4, parse_inbound(error).unwrap(), now)
            .is_none());
        assert_eq!(watch.active_turn_count(), 1);
        watch.retire(5);
        assert_eq!(watch.active_turn_count(), 0);
    }

    #[test]
    fn notify_flag_defaults_to_on() {
        assert!(notify_flag(None));
        assert!(notify_flag(Some(&Value::Bool(true))));
        assert!(notify_flag(Some(&Value::String("false".into()))));
        assert!(!notify_flag(Some(&Value::Bool(false))));
    }

    #[test]
    fn localizes_raw_english_errors_and_extracts_first_paragraph() {
        let cases = [
            ("401 Unauthorized: invalid_api_key", "模型服务拒绝了 API Key"),
            (
                "403 Forbidden: unsupported_country_region_territory",
                "当前账号或所在地区无权访问该模型服务",
            ),
            (
                "HTTP 429 Too Many Requests: rate_limit_exceeded",
                "请求太频繁，被模型服务限流了",
            ),
            ("Request timed out after 30s", "模型响应超时"),
            ("ECONNREFUSED 127.0.0.1:11434", "连不上模型服务"),
            (
                "This model's maximum context length is 128000 tokens",
                "对话超出了模型的上下文长度",
            ),
            (
                "Error 402: insufficient_balance credit balance is too low",
                "模型服务的余额或额度不足",
            ),
            ("502 Bad Gateway", "模型服务暂时不可用"),
            ("404 model_not_found: gpt-99 does not exist", "找不到这个模型"),
            (
                "Traceback (most recent call last):\n  File \"agent.py\", line 12\nRuntimeError: boom",
                "这次回复没有完成，点击查看详情",
            ),
        ];
        for (raw, expected) in cases {
            let mut watch = watch_with_prompt("s1", "hi");
            let finished = watch
                .on_completion(
                    parse_completion(&complete(
                        "s1",
                        serde_json::json!({ "status": "error", "error": raw }),
                    ))
                    .unwrap(),
                    Instant::now(),
                )
                .unwrap();
            assert_eq!(finished.kind, FinishedKind::Error);
            assert_eq!(finished.body, expected, "raw={raw}");
        }

        // First paragraph human summary is kept while stack-trace second paragraph is dropped.
        assert_eq!(
            localize_error_detail(Some(
                "自定义提示 **报错** `err_code`\n\nTraceback (most recent call last):\n  File \"a.py\""
            )),
            "自定义提示 报错 err_code"
        );

        // Single-newline stack frames and Chinese Windows user paths must never leak.
        assert_eq!(
            localize_error_detail(Some(
                "Traceback (most recent call last):\n  File \"C:\\Users\\张三\\agent.py\", line 42\nValueError: bad state"
            )),
            "这次回复没有完成，点击查看详情"
        );
        assert_eq!(
            localize_error_detail(Some(
                "Traceback (most recent call last):\n  File \"C:\\Users\\张三\\agent.py\", line 42\nRateLimitError: 429 Too Many Requests"
            )),
            "请求太频繁，被模型服务限流了"
        );
        assert_eq!(
            localize_error_detail(Some(
                "自定义中文报错\nTraceback (most recent call last):\n  File \"C:\\Users\\张三\\agent.py\", line 1"
            )),
            "自定义中文报错"
        );
        assert_eq!(
            localize_error_detail(Some(
                "请求异常\n  at runTask (C:\\Users\\张三\\app.js:10:2)"
            )),
            "请求异常"
        );
        // Bare Chinese disconnect signal maps cleanly via error rule.
        assert_eq!(
            localize_error_detail(Some("连接已断开")),
            "与内核的连接断开了"
        );
    }

    #[test]
    fn strip_markdown_protects_inline_backtick_code_spans() {
        assert_eq!(
            strip_markdown(
                "### 检查 **认证模块** 里的 `foo_bar` 和 `a**b` 与 [文档](https://example.com)"
            ),
            "检查 认证模块 里的 foo_bar 和 a**b 与 文档"
        );
        assert_eq!(
            strip_markdown("- [x] 修复 `user_id` 的 _超时_ 问题\n```rust\nlet x = 1;\n```"),
            "修复 user_id 的 超时 问题 let x = 1;"
        );
        assert_eq!(
            prompt_summary("帮我查 **登录** 里的 `foo_bar` 和 `**raw**`").as_deref(),
            Some("帮我查 登录 里的 foo_bar 和 **raw**")
        );
        // CJK-adjacent italic matches JS \w boundary while ASCII snake_case stays intact.
        assert_eq!(
            strip_markdown("测试_斜体_文本 和 foo_bar"),
            "测试斜体文本 和 foo_bar"
        );
        // Unclosed multi-backtick runs remain verbatim without re-pairing a suffix.
        assert_eq!(
            strip_markdown("prefix ```unclosed `ok`"),
            "prefix ```unclosed ok"
        );
    }

    #[test]
    fn truncate_graphemes_never_splits_flags_skin_tones_or_zwj_sequences() {
        // UAX #29 GB12/GB13: Extend breaks an RI pair chain.
        assert_eq!(grapheme_clusters("🇨\u{0301}🇳"), vec!["🇨\u{0301}", "🇳"]);
        // Flag emoji 🇨🇳 (2 code points): 118 + 2 + 1 = 121 > 120, budget = 119 -> drop whole flag.
        let flag_input = format!("{}🇨🇳z", "a".repeat(118));
        let flag_cut = truncate_graphemes(&flag_input, 120);
        assert_eq!(flag_cut, format!("{}…", "a".repeat(118)));
        assert!(!flag_cut.contains('🇨'));

        // Whole flag fits within budget (117 + 2 = 119 <= 119).
        let flag_fit_input = format!("{}🇨🇳zz", "a".repeat(117));
        assert_eq!(
            truncate_graphemes(&flag_fit_input, 120),
            format!("{}🇨🇳…", "a".repeat(117))
        );

        // Two adjacent flags are separate clusters (🇨🇳 then 🇺🇸).
        let two_flags = format!("{}🇨🇳🇺🇸z", "a".repeat(117));
        assert_eq!(
            truncate_graphemes(&two_flags, 120),
            format!("{}🇨🇳…", "a".repeat(117))
        );

        // Skin-tone modifier 👋🏽 (2 code points) is never split.
        let skin_input = format!("{}👋🏽z", "b".repeat(118));
        let skin_cut = truncate_graphemes(&skin_input, 120);
        assert_eq!(skin_cut, format!("{}…", "b".repeat(118)));
        assert!(!skin_cut.contains('👋'));

        // ZWJ family 👨‍👩‍👧‍👦 (7 code points) is never split.
        let zwj_input = "👨‍👩‍👧‍👦".repeat(30);
        let zwj_cut = truncate_graphemes(&zwj_input, 120);
        assert!(zwj_cut.ends_with('…'));
        assert!(zwj_cut.chars().count() <= 120);
        assert_eq!(zwj_cut, format!("{}…", "👨‍👩‍👧‍👦".repeat(17)));
    }
}
