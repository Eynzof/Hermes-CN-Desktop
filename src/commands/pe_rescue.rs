//! Offline recovery. Only fixed local files are eligible. Never call Core or
//! collect the full runtime report (which hashes the configured executable).
use super::debug_bundle::{self, PathFormat};
use crate::connection::ConnectionMode;
use crate::error::{AppError, AppResult};
use crate::process::{managed_gateway, runtime};
use crate::state::AppState;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use tempfile::NamedTempFile;

const TAIL_BYTES: u64 = 256 * 1024;
const DEFAULT_LINES: usize = 60;
const MAX_LINES: usize = 200;
const MAX_CONFIG_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadOfflineLogTailInput {
    pub source: Option<String>,
    pub max_lines: Option<usize>,
    pub redact_paths: Option<bool>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineLogTailResult {
    pub ok: bool,
    pub source: String,
    pub file_name: String,
    pub display_path: String,
    pub line_count: usize,
    pub truncated: bool,
    pub content: String,
    pub updated_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigInspectResult {
    pub config_exists: bool,
    pub config_valid: bool,
    pub config_line_count: usize,
    pub error_line: Option<usize>,
    pub error_column: Option<usize>,
    pub error_message: Option<String>,
    pub error_context: Vec<ConfigContextLine>,
    pub env_exists: bool,
    pub env_valid: bool,
    pub env_problems: Vec<String>,
    pub env_nul_key_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigContextLine {
    pub line_number: usize,
    pub text: String,
    pub is_error_line: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetConfigResult {
    pub ok: bool,
    pub backup_file_name: String,
    pub backup_path: String,
    pub config_path: String,
    pub preserved_items: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuildRescuePromptInput {
    pub mode: String,
    pub frontend_error: Option<String>,
    pub log_lines: Option<usize>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RescuePromptResult {
    pub mode: String,
    pub prompt: String,
    pub char_count: usize,
    pub paths_preserved: bool,
    pub log_lines_included: usize,
    pub config_has_error: bool,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| AppError::Internal("离线检查未完成，请重试".into()))?
}

fn managed_homes(state: &AppState) -> AppResult<(PathBuf, PathBuf)> {
    let inner = state.inner.lock()?;
    crate::connection::require_managed_mode(inner.connection_mode, "本机设置与日志")?;
    Ok((
        PathBuf::from(&inner.hermes_home),
        PathBuf::from(&inner.hermes_home_base),
    ))
}

#[tauri::command]
pub async fn read_offline_log_tail(
    state: State<'_, AppState>,
    input: ReadOfflineLogTailInput,
) -> AppResult<OfflineLogTailResult> {
    let (home, _) = managed_homes(&state)?;
    blocking(move || read_tail(&Paths::new(home), input)).await
}

#[tauri::command]
pub async fn inspect_config_yaml(state: State<'_, AppState>) -> AppResult<ConfigInspectResult> {
    let (home, _) = managed_homes(&state)?;
    blocking(move || inspect(&Paths::new(home), PathFormat::Cloud)).await
}

#[tauri::command]
pub async fn reset_config_yaml_with_backup(
    state: State<'_, AppState>,
) -> AppResult<ResetConfigResult> {
    let _guard =
        super::restart::RestartGuard::try_begin(&state)?.ok_or(AppError::ProfileSwitchInFlight)?;
    let (home, base) = managed_homes(&state)?;
    blocking(move || reset_config(&home, &base)).await
}

struct Paths {
    home: PathBuf,
    root: PathBuf,
}

impl Paths {
    fn new(home: PathBuf) -> Self {
        Self {
            home,
            root: runtime::runtime_root(),
        }
    }

    fn scrub(&self, text: &str, format: PathFormat) -> String {
        static COOKIE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r#"(?i)(\b(?:set-)?cookie["']?[ \t]*[:=])[^\r\n]*"#).unwrap()
        });
        let text = COOKIE.replace_all(text, "$1 ***");
        if format == PathFormat::PreserveLocalForAgent {
            return debug_bundle::redact_diagnostic_text(&text, format);
        }
        // Replace the active profile before its containing runtime or user home.
        let mut text = text.into_owned();
        for (dir, label) in [
            (&self.home, "<HOME>/.hermes"),
            (&self.root, "<RUNTIME_ROOT>"),
        ] {
            if !dir.is_absolute() || dir.parent().is_none() {
                continue;
            }
            let raw = dir.to_string_lossy();
            if raw.contains('\\') {
                text = replace_dir_prefix_bounded(&text, &raw.replace('\\', "\\\\"), label);
                text = replace_dir_prefix_bounded(&text, &raw.replace('\\', "/"), label);
            }
            text = replace_dir_prefix_bounded(&text, raw.as_ref(), label);
        }
        let text = debug_bundle::redact_feedback_text(&text);
        // Feedback keeps the platform root. Shared prompts have a single
        // logical home even for paths copied from another machine.
        static HOME: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"(?i)(?:(?-u:\b)[a-z]:[\\/]+users[\\/]+|/(?:users|home)/)<USER>").unwrap()
        });
        static HOST: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r#"(?i)(\b[a-z][a-z0-9+.-]*://(?:\*{3}@)?)(\[[0-9a-f:]+\]|[a-z0-9._-]+)"#)
                .unwrap()
        });
        static IDENTITY: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r#"(?i)(\b(?:host(?:name)?|computername|user(?:name)?|profile|proxy(?:[_-]?host)?)"#,
                r#"["']?[ \t]*[:=][ \t]*["']?)[^\s"',;}]+"#
            )).unwrap()
        });
        static OTHER_PATH: LazyLock<Regex> = LazyLock::new(|| {
            // A space inside a directory name needs another separator. Never
            // consume the following error text, or treat HTTP routes as files.
            Regex::new(concat!(
                r#"(?im)(\b(?:(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)[ \t]+|endpoint[ \t]*[:=][ \t]*["']?))"#,
                r#"(/[^\s"'<>|;,)\]}?]*(?:\?(?:<(?:HOME|USER|path|email|query|RUNTIME_ROOT)>|[^\s"'<>|;,)\]}])*)?)|"#,
                r#"(^|[\s"'=(（:])(?:[a-z]:[\\/]+|\\\\|/[^/\s"'<>|;,)\]}，；。：！？])"#,
                r#"(?:[^\s"'<>|;,)\]}，；。：！？\\/]*(?: [^\s"'<>|;,)\]}，；。：！？\\/]+)?[\\/]+)*"#,
                r#"[^\s"'<>|;,)\]}，；。：！？]*"#
            )).unwrap()
        });
        let text = HOME.replace_all(&text, "<HOME>");
        let text = scrub_placeholder_subpaths(&text);
        let text = OTHER_PATH.replace_all(&text, |caps: &regex::Captures<'_>| {
            if let Some(route) = caps.get(2) {
                return match route.as_str().split_once('?') {
                    Some((path, _)) => format!("{}{path}?<query>", &caps[1]),
                    None => caps[0].to_owned(),
                };
            }
            format!("{}<path>", &caps[3])
        });
        let text = HOST.replace_all(&text, |caps: &regex::Captures<'_>| match &caps[2] {
            host if host.eq_ignore_ascii_case("localhost")
                || matches!(host, "127.0.0.1" | "[::1]") =>
            {
                caps[0].to_owned()
            }
            _ => format!("{}<proxy-host>", &caps[1]),
        });
        let text = IDENTITY.replace_all(&text, "$1***").into_owned();
        static MACHINE: LazyLock<Option<Regex>> = LazyLock::new(|| {
            sysinfo::System::host_name()
                .as_deref()
                .and_then(hostname_pattern)
        });
        if let Some(host) = MACHINE.as_ref() {
            return host.replace_all(&text, "<host>").into_owned();
        }
        text
    }
}

const MAX_QUOTED_SUBPATH_BYTES: usize = 4096;

#[derive(Clone, Copy, Default)]
struct BracketDepth {
    ascii_paren: usize,
    ascii_bracket: usize,
    fullwidth_paren: usize,
}

#[derive(Clone, Copy)]
enum QuoteStyle {
    Unescaped(char),
    EscapedDouble,
}

fn replace_dir_prefix_bounded(text: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() || !text.contains(needle) {
        return text.to_owned();
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    while let Some(rel) = text[cursor..].find(needle) {
        let start = cursor + rel;
        let end = start + needle.len();
        let before_ok = text[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_ascii_alphanumeric() && c != '_');
        let after_ok = match text[end..].chars().next() {
            None => true,
            Some(' ') => {
                lookahead_dir_with_spaces(&text[end..], 0, BracketDepth::default()).is_none()
            }
            Some('(') => !paren_continues_path(&text[end..], 0, '(', ')'),
            Some('[') => !paren_continues_path(&text[end..], 0, '[', ']'),
            Some('（') => !paren_continues_path(&text[end..], 0, '（', '）'),
            Some(',') => !comma_continues_path(&text[end..], "dir.ext", 0),
            Some(c) => !c.is_alphanumeric() && !matches!(c, '_' | '-' | '.'),
        };
        if before_ok && after_ok {
            out.push_str(&text[cursor..start]);
            out.push_str(replacement);
        } else {
            out.push_str(&text[cursor..end]);
        }
        cursor = end;
    }
    out.push_str(&text[cursor..]);
    out
}

fn is_path_sep(ch: char) -> bool {
    ch == '/' || ch == '\\'
}

fn is_hard_path_delim(ch: char) -> bool {
    ch.is_whitespace()
        || matches!(
            ch,
            '"' | '\''
                | '`'
                | '<'
                | '>'
                | '|'
                | ';'
                | '}'
                | ':'
                | '，'
                | '；'
                | '。'
                | '：'
                | '！'
                | '？'
        )
}

fn has_file_extension(token: &str) -> bool {
    let trimmed = token.strip_suffix('.').unwrap_or(token);
    let Some((stem, ext)) = trimmed.rsplit_once('.') else {
        return false;
    };
    if stem.is_empty() || ext.is_empty() || ext.len() > 12 {
        return false;
    }
    let mut chars = ext.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic())
        && chars.all(|c| c.is_ascii_alphanumeric())
}

fn is_dir_prose_stop_word(token: &str) -> bool {
    matches!(
        token.to_ascii_lowercase().as_str(),
        "failed"
            | "error"
            | "denied"
            | "exited"
            | "returned"
            | "cannot"
            | "could"
            | "unable"
            | "to"
            | "from"
            | "into"
            | "onto"
            | "while"
            | "when"
            | "because"
            | "since"
            | "reading"
            | "writing"
            | "opening"
            | "loading"
            | "checking"
            | "copying"
            | "moving"
            | "失败"
            | "错误"
            | "无法"
            | "找不到"
            | "不存在"
            | "拒绝"
    )
}

fn is_prose_stop_word(token: &str) -> bool {
    is_dir_prose_stop_word(token)
        || matches!(
            token.to_ascii_lowercase().as_str(),
            "not"
                | "found"
                | "in"
                | "at"
                | "on"
                | "by"
                | "with"
                | "for"
                | "of"
                | "and"
                | "or"
                | "is"
                | "was"
                | "are"
                | "ok"
                | "missing"
                | "contains"
                | "requires"
                | "after"
                | "before"
                | "during"
                | "permission"
                | "no"
                | "such"
                | "读取"
                | "打开"
                | "写入"
                | "加载"
                | "检查"
        )
}

fn paren_continues_path(rest: &str, open_idx: usize, open: char, close: char) -> bool {
    let mut nested = 0usize;
    for (rel, ch) in rest[open_idx..].char_indices().take(64) {
        if ch == open {
            nested += 1;
        } else if ch == close {
            nested = nested.saturating_sub(1);
            if nested == 0 {
                let after = open_idx + rel + ch.len_utf8();
                return rest[after..]
                    .chars()
                    .next()
                    .is_some_and(|c| c == '.' || is_path_sep(c));
            }
        } else if is_hard_path_delim(ch) && ch != ' ' {
            return false;
        }
    }
    false
}

fn comma_continues_path(rest: &str, token_before_comma: &str, comma_idx: usize) -> bool {
    let after = &rest[comma_idx + 1..];
    let Some(first) = after.chars().next() else {
        return false;
    };
    if is_path_sep(first) || is_hard_path_delim(first) || matches!(first, ')' | ']' | '）' | '=') {
        return false;
    }
    let mut saw_sep = false;
    for ch in after.chars().take(128) {
        if ch == '=' {
            return false;
        }
        if is_path_sep(ch) {
            saw_sep = true;
            break;
        }
        if is_hard_path_delim(ch) || matches!(ch, ')' | ']' | '）') {
            break;
        }
    }
    saw_sep || !has_file_extension(token_before_comma)
}

fn read_path_token(rest: &str, start: usize, depth: &mut BracketDepth) -> usize {
    let mut end = start;
    for (rel, ch) in rest[start..].char_indices() {
        let abs = start + rel;
        if is_path_sep(ch) || is_hard_path_delim(ch) {
            break;
        }
        match ch {
            ',' => {
                if !comma_continues_path(rest, &rest[start..abs], abs) {
                    break;
                }
            }
            '(' => {
                if has_file_extension(&rest[start..abs])
                    && !paren_continues_path(rest, abs, '(', ')')
                {
                    break;
                }
                depth.ascii_paren += 1;
            }
            ')' => {
                if depth.ascii_paren == 0 {
                    break;
                }
                depth.ascii_paren -= 1;
            }
            '[' => {
                if has_file_extension(&rest[start..abs])
                    && !paren_continues_path(rest, abs, '[', ']')
                {
                    break;
                }
                depth.ascii_bracket += 1;
            }
            ']' => {
                if depth.ascii_bracket == 0 {
                    break;
                }
                depth.ascii_bracket -= 1;
            }
            '（' => {
                if has_file_extension(&rest[start..abs])
                    && !paren_continues_path(rest, abs, '（', '）')
                {
                    break;
                }
                depth.fullwidth_paren += 1;
            }
            '）' => {
                if depth.fullwidth_paren == 0 {
                    break;
                }
                depth.fullwidth_paren -= 1;
            }
            _ => {}
        }
        end = abs + ch.len_utf8();
    }
    end
}

fn lookahead_dir_with_spaces(
    rest: &str,
    start: usize,
    mut depth: BracketDepth,
) -> Option<(usize, BracketDepth)> {
    let mut cursor = start;
    for _ in 0..6 {
        if !rest[cursor..].starts_with(' ') {
            return None;
        }
        let word_start = cursor + 1;
        let word_end = read_path_token(rest, word_start, &mut depth);
        if word_end == word_start {
            return None;
        }
        let word = &rest[word_start..word_end];
        if is_dir_prose_stop_word(word) {
            return None;
        }
        if rest[word_end..].chars().next().is_some_and(is_path_sep) {
            return Some((word_end, depth));
        }
        if has_file_extension(word) {
            return None;
        }
        cursor = word_end;
    }
    None
}

fn lookahead_filename_with_spaces(
    rest: &str,
    start: usize,
    mut depth: BracketDepth,
) -> Option<usize> {
    let mut cursor = start;
    for _ in 0..5 {
        if !rest[cursor..].starts_with(' ') {
            return None;
        }
        let word_start = cursor + 1;
        let word_end = read_path_token(rest, word_start, &mut depth);
        if word_end == word_start {
            return None;
        }
        let word = &rest[word_start..word_end];
        if is_prose_stop_word(word) {
            return None;
        }
        if has_file_extension(word) {
            return Some(word_end);
        }
        cursor = word_end;
    }
    None
}

fn trim_trailing_sentence_dot(rest: &str, pos: usize) -> usize {
    let slice = &rest[..pos];
    if let Some(without_dot) = slice.strip_suffix('.') {
        let prev_alnum = without_dot
            .chars()
            .next_back()
            .is_some_and(|c| c.is_alphanumeric());
        let after_boundary = rest[pos..].chars().next().is_none_or(|c| {
            c.is_whitespace() || is_hard_path_delim(c) || matches!(c, ',' | ')' | ']' | '）')
        });
        if prev_alnum && after_boundary {
            return without_dot.len();
        }
    }
    pos
}

fn detect_opening_quote(prefix: &str) -> Option<QuoteStyle> {
    let quote = prefix
        .chars()
        .next_back()
        .filter(|c| matches!(c, '"' | '\'' | '`'))?;
    if quote == '"' {
        let before_q = &prefix[..prefix.len() - 1];
        let backslashes = before_q.bytes().rev().take_while(|&b| b == b'\\').count();
        if backslashes % 2 == 1 {
            return Some(QuoteStyle::EscapedDouble);
        }
    }
    Some(QuoteStyle::Unescaped(quote))
}

fn scan_quoted_subpath(rest: &str, style: QuoteStyle) -> Option<usize> {
    let mut closing = None;
    let mut backslashes = 0usize;
    for (idx, ch) in rest.char_indices() {
        if idx >= MAX_QUOTED_SUBPATH_BYTES
            || matches!(
                ch,
                '\r' | '\n' | '<' | '：' | '，' | '；' | '。' | '！' | '？'
            )
        {
            return None;
        }
        match style {
            QuoteStyle::Unescaped(quote) => {
                if ch == quote && !(quote == '"' && backslashes % 2 == 1) {
                    closing = Some(idx);
                    break;
                }
            }
            QuoteStyle::EscapedDouble => {
                if ch == '"' {
                    if backslashes % 2 == 1 {
                        closing = Some(idx - 1);
                        break;
                    }
                    return None;
                }
            }
        }
        if ch == '\\' {
            backslashes += 1;
        } else {
            backslashes = 0;
        }
    }
    let close_idx = closing?;
    let inside = &rest[..close_idx];
    if inside.contains("://") || inside.contains(": ") {
        return None;
    }
    let mut words = inside.split(' ');
    if let Some(mut prev) = words.next() {
        for next in words {
            let last_seg = prev.rsplit(['/', '\\']).next().unwrap_or(prev);
            if has_file_extension(last_seg) && is_prose_stop_word(next) {
                return None;
            }
            prev = next;
        }
    }
    Some(close_idx)
}

fn scan_unquoted_subpath(rest: &str) -> usize {
    let mut pos = 0;
    let mut depth = BracketDepth::default();
    while pos < rest.len() {
        let sep_start = pos;
        while let Some(ch) = rest[pos..].chars().next() {
            if is_path_sep(ch) {
                pos += ch.len_utf8();
            } else {
                break;
            }
        }
        if pos == sep_start {
            break;
        }
        let tok_start = pos;
        let tok_end = read_path_token(rest, tok_start, &mut depth);
        if tok_end == tok_start {
            // Do not swallow the escape backslash of a closing JSON `\"`.
            if rest[pos..].starts_with('"') && rest[sep_start..pos].ends_with('\\') {
                pos -= 1;
            }
            break;
        }
        let tok = &rest[tok_start..tok_end];
        pos = tok_end;

        if rest[pos..].chars().next().is_some_and(is_path_sep) {
            continue;
        }
        if !rest[pos..].starts_with(' ') || has_file_extension(tok) {
            break;
        }

        if let Some((dir_end, next_depth)) = lookahead_dir_with_spaces(rest, pos, depth) {
            pos = dir_end;
            depth = next_depth;
            continue;
        }
        if !matches!(tok, ".hermes" | "." | "..") {
            if let Some(file_end) = lookahead_filename_with_spaces(rest, pos, depth) {
                pos = file_end;
            }
        }
        break;
    }

    trim_trailing_sentence_dot(rest, pos)
}

/// Redacts any `<HOME>` subpath outside `.hermes` as well as any `<HOME>` or
/// `<RUNTIME_ROOT>` path containing `..` traversal components.
fn scrub_placeholder_subpaths(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    let mut next_home = text.find("<HOME>");
    let mut next_root = text.find("<RUNTIME_ROOT>");
    while cursor < text.len() {
        if let Some(pos) = next_home {
            if pos < cursor {
                next_home = text[cursor..].find("<HOME>").map(|rel| cursor + rel);
            }
        }
        if let Some(pos) = next_root {
            if pos < cursor {
                next_root = text[cursor..]
                    .find("<RUNTIME_ROOT>")
                    .map(|rel| cursor + rel);
            }
        }
        let Some((start, tag)) = (match (next_home, next_root) {
            (Some(a), Some(b)) => Some(if a <= b {
                (a, "<HOME>")
            } else {
                (b, "<RUNTIME_ROOT>")
            }),
            (Some(a), None) => Some((a, "<HOME>")),
            (None, Some(b)) => Some((b, "<RUNTIME_ROOT>")),
            (None, None) => None,
        }) else {
            out.push_str(&text[cursor..]);
            break;
        };

        out.push_str(&text[cursor..start]);
        let after_tag = start + tag.len();
        let rest = &text[after_tag..];
        if !rest.chars().next().is_some_and(is_path_sep) {
            out.push_str(tag);
            cursor = after_tag;
            continue;
        }

        let subpath_len = detect_opening_quote(&text[..start])
            .and_then(|style| scan_quoted_subpath(rest, style))
            .unwrap_or_else(|| scan_unquoted_subpath(rest));
        let subpath = &rest[..subpath_len];
        let segments: Vec<&str> = subpath
            .split(['/', '\\'])
            .filter(|s| !s.is_empty())
            .collect();

        if segments.is_empty() {
            out.push_str(&text[start..after_tag + subpath_len]);
            cursor = after_tag + subpath_len;
            continue;
        }

        let has_traversal = segments.iter().any(|seg| {
            if *seg == ".." {
                return true;
            }
            let lower = seg.to_ascii_lowercase();
            lower == "%2e%2e"
                || lower == ".%2e"
                || lower == "%2e."
                || lower.contains("%2f")
                || lower.contains("%5c")
        });
        let keep = if tag == "<HOME>" {
            let first_non_dot = segments.iter().copied().find(|s| *s != ".");
            first_non_dot == Some(".hermes") && !has_traversal
        } else {
            !has_traversal
        };

        if keep {
            out.push_str(&text[start..after_tag + subpath_len]);
        } else {
            out.push_str("<path>");
        }
        cursor = after_tag + subpath_len;
    }
    out
}

fn hostname_pattern(host: &str) -> Option<Regex> {
    if host.is_empty() || host.eq_ignore_ascii_case("localhost") {
        return None;
    }
    Regex::new(&format!(r"(?i)\b{}\b", regex::escape(host))).ok()
}

fn inaccessible() -> AppError {
    AppError::InvalidRequest("无法安全读取当前档案的文件，请检查文件位置和权限".into())
}

fn check_dir(dir: &Path) -> AppResult<()> {
    if !dir.is_absolute()
        || dir.parent().is_none()
        || dir
            .components()
            .any(|c| c == std::path::Component::ParentDir)
    {
        return Err(inaccessible());
    }
    for parent in dir.ancestors() {
        #[cfg(target_os = "macos")]
        if parent != dir && matches!(parent.to_str(), Some("/tmp" | "/var" | "/etc")) {
            continue;
        }
        let meta = parent.symlink_metadata().map_err(|_| inaccessible())?;
        if !meta.is_dir() || runtime::is_link(&meta) {
            return Err(inaccessible());
        }
    }
    Ok(())
}

// Never follow a configuration or log name to unrelated personal data.
// Use the same opened handle for inspection and reading, including tail seeks.
fn open_regular(path: &Path) -> AppResult<Option<File>> {
    check_dir(path.parent().ok_or_else(inaccessible)?)?;
    let expected = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        _ => return Err(inaccessible()),
    };
    if !expected.is_file() || runtime::is_link(&expected) {
        return Err(inaccessible());
    }
    #[cfg(unix)]
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    #[cfg(unix)]
    if expected.nlink() != 1 {
        return Err(inaccessible());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|_| inaccessible())?;
    let actual = file.metadata().map_err(|_| inaccessible())?;
    if !actual.is_file() || runtime::is_link(&actual) {
        return Err(inaccessible());
    }
    #[cfg(unix)]
    if actual.nlink() != 1 || actual.dev() != expected.dev() || actual.ino() != expected.ino() {
        return Err(inaccessible());
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::{
            GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
        };
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: the file and output buffer live throughout this call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0
            || info.nNumberOfLinks != 1
        {
            return Err(inaccessible());
        }
    }
    Ok(Some(file))
}

fn scrub_log(paths: &Paths, text: &str, format: PathFormat) -> String {
    // Only logs have multiline request/chat payloads. A diagnostic "message"
    // field or the word "memory" is not evidence of a conversation.
    static CHAT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r#"(?i)^\s*(?:user|assistant)\s*[:=]|["']role["']\s*:\s*["'](?:user|assistant|system|tool)["']|"#,
            r#"\b(?:transcript|conversation|chat_history|request_body|response_body|messages)\b["']?\s*[:=]|用户输入|助手回复"#
        )).unwrap()
    });
    static EVENT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)^\s*\[?(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{2}:[0-9]{2}:[0-9]{2}",
            r"|(?:info|warn|error|debug|trace|traceback)\b|thread '|caused by:)"
        ))
        .unwrap()
    });
    let mut payload = false;
    let mut lines = Vec::new();
    for line in text.lines() {
        if CHAT.is_match(line) {
            payload = true;
        } else if !payload || EVENT.is_match(line) {
            payload = false;
            lines.push(line);
        }
    }
    paths.scrub(&lines.join("\n"), format)
}

fn read_tail(paths: &Paths, input: ReadOfflineLogTailInput) -> AppResult<OfflineLogTailResult> {
    let source = input.source.as_deref().unwrap_or("auto");
    let candidates: &[&str] = match source {
        "auto" => &["errors", "gateway", "desktop"],
        "gateway" | "errors" | "agent" | "desktop" => std::slice::from_ref(&source),
        _ => return Err(AppError::InvalidRequest("不支持该日志来源".into())),
    };
    let format = if input.redact_paths.unwrap_or(true) {
        PathFormat::Cloud
    } else {
        PathFormat::PreserveLocalForAgent
    };
    let mut result = OfflineLogTailResult {
        ok: false,
        source: source.into(),
        file_name: String::new(),
        display_path: String::new(),
        line_count: 0,
        truncated: false,
        content: String::new(),
        updated_at: None,
    };
    let mut selected = None;
    let mut latest = None;
    for &kind in candidates {
        let base = if kind == "desktop" {
            &paths.root
        } else {
            &paths.home
        };
        let mut path = base.join("logs").join(format!("{kind}.log"));
        // Production writes the panic log even when ordinary desktop logging
        // is disabled. Do not enumerate the directory or accept a filename.
        if kind == "desktop"
            && path
                .symlink_metadata()
                .is_err_and(|e| e.kind() == io::ErrorKind::NotFound)
        {
            path.set_file_name("desktop-panic.log");
        }
        let Ok(Some(file)) = open_regular(&path) else {
            continue;
        };
        let meta = file.metadata().map_err(|_| inaccessible())?;
        let modified = meta.modified().ok();
        if selected.is_none() || modified > latest {
            latest = modified;
            selected = Some((kind, path, file, meta.len()));
        }
    }
    let Some((kind, path, mut file, size)) = selected else {
        return Ok(result);
    };
    let offset = size.saturating_sub(TAIL_BYTES);
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes)?;
    // A partial line may be missing the assignment that identifies a secret.
    let start = if offset > 0 {
        bytes
            .iter()
            .position(|b| *b == b'\n')
            .map_or(bytes.len(), |i| i + 1)
    } else {
        0
    };
    let text = scrub_log(paths, &String::from_utf8_lossy(&bytes[start..]), format);
    let limit = input.max_lines.unwrap_or(DEFAULT_LINES).min(MAX_LINES);
    let mut lines = text.lines().rev().take(limit + 1).collect::<Vec<_>>();
    result.truncated = offset > 0 || lines.len() > limit;
    lines.truncate(limit);
    lines.reverse();
    result.line_count = lines.len();
    result.content = lines.join("\n");
    result.source = kind.into();
    result.file_name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    result.display_path = match format {
        PathFormat::Cloud if kind == "desktop" => {
            format!("<RUNTIME_ROOT>/logs/{}", result.file_name)
        }
        PathFormat::Cloud => format!("<HOME>/.hermes/logs/{}", result.file_name),
        _ => paths.scrub(&path.to_string_lossy(), format),
    };
    result.updated_at = latest
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|t| runtime::format_rfc3339_utc(t.as_secs()));
    result.ok = true;
    Ok(result)
}

fn inspect(paths: &Paths, format: PathFormat) -> AppResult<ConfigInspectResult> {
    let config = open_regular(&paths.home.join("config.yaml"))?;
    let env_exists = open_regular(&paths.home.join(".env"))?.is_some();
    let mut result = ConfigInspectResult {
        config_exists: config.is_some(),
        config_valid: true,
        config_line_count: 0,
        error_line: None,
        error_column: None,
        error_message: None,
        error_context: vec![],
        env_exists,
        env_valid: true,
        env_problems: vec![],
        env_nul_key_count: 0,
    };
    if env_exists {
        let env = crate::env_file::read_env_file(paths.home.to_str().ok_or_else(inaccessible)?);
        result.env_nul_key_count = env.nul_names.len();
        result.env_problems = env.problems;
        result.env_valid = result.env_nul_key_count == 0 && result.env_problems.is_empty();
    }
    let Some(file) = config else {
        return Ok(result);
    };
    let mut bytes = Vec::new();
    file.take(MAX_CONFIG_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_CONFIG_BYTES {
        return Err(AppError::InvalidRequest(
            "config.yaml 超过 4 MiB，无法离线检查".into(),
        ));
    }
    let text = String::from_utf8_lossy(&bytes);
    result.config_line_count = text.lines().count();
    // Never forward a serde error string: duplicate keys and parser excerpts
    // can themselves contain credentials.
    let (line, column, reason) = match std::str::from_utf8(&bytes) {
        Err(e) => {
            let valid = std::str::from_utf8(&bytes[..e.valid_up_to()]).unwrap_or_default();
            let line = valid.bytes().filter(|&b| b == b'\n').count() + 1;
            let column = valid
                .rsplit('\n')
                .next()
                .unwrap_or_default()
                .chars()
                .count()
                + 1;
            (line, column, "包含无效的 UTF-8 字符")
        }
        Ok(s) => match serde_yaml::from_str::<serde_yaml::Value>(s) {
            Ok(_) => return Ok(result),
            Err(e) => {
                let Some(loc) = e.location() else {
                    result.config_valid = false;
                    result.error_message = Some("设置文件语法错误".into());
                    return Ok(result);
                };
                (loc.line(), loc.column(), "语法错误")
            }
        },
    };
    result.config_valid = false;
    result.error_line = Some(line);
    result.error_column = Some(column);
    result.error_message = Some(format!("第 {line} 行第 {column} 列{reason}"));

    // Find sensitive parent keys before the visible window too. A block
    // scalar may have started well above the first displayed line.
    let mut sensitive_indent = None;
    for (i, raw) in text.lines().take(line.saturating_add(2)).enumerate() {
        let number = i + 1;
        let stripped = raw.trim_start();
        let indent = raw.len() - stripped.len();
        if let Some(parent) = sensitive_indent {
            // PyYAML emits indentless sequences. A wrapped quoted scalar can
            // likewise continue in column one, outside the visible window.
            let item = stripped == "-" || stripped.starts_with("- ") || stripped.starts_with("-\t");
            let continuation =
                !matches!(stripped.trim_end(), "---" | "...") && !stripped.contains(':');
            if !stripped.is_empty()
                && !stripped.starts_with('#')
                && (indent < parent || (indent == parent && !item && !continuation))
            {
                sensitive_indent = None;
            }
        }
        let mut safe = if sensitive_indent.is_some() {
            "***".to_owned()
        } else if let Some((key, _)) = stripped.split_once(':').filter(|(key, _)| {
            debug_bundle::is_sensitive_key(
                key.trim_start_matches("- ")
                    .trim()
                    .trim_matches(['"', '\'']),
            )
        }) {
            sensitive_indent = Some(indent);
            format!("{key}: ***")
        } else {
            raw.to_owned()
        };
        if number.abs_diff(line) <= 2 {
            safe = paths.scrub(&safe, format);
            result.error_context.push(ConfigContextLine {
                line_number: number,
                text: safe.chars().take(500).collect(),
                is_error_line: number == line,
            });
        }
    }
    Ok(result)
}

fn backup_timestamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let time = seconds as libc::time_t;
    let mut tm = std::mem::MaybeUninit::<libc::tm>::uninit();
    // SAFETY: both APIs write to our own buffer and neither retains the pointers.
    #[cfg(unix)]
    let ok = unsafe { !libc::localtime_r(&time, tm.as_mut_ptr()).is_null() };
    #[cfg(windows)]
    let ok = unsafe { libc::localtime_s(tm.as_mut_ptr(), &time) == 0 };
    if !ok {
        return "YYYYMMDD-HHMM".into();
    }
    // SAFETY: the successful conversion initialized the entire tm.
    let tm = unsafe { tm.assume_init() };
    format!(
        "{:04}{:02}{:02}-{:02}{:02}",
        tm.tm_year + 1900,
        tm.tm_mon + 1,
        tm.tm_mday,
        tm.tm_hour,
        tm.tm_min
    )
}

fn private_temp(home: &Path) -> io::Result<NamedTempFile> {
    let file = NamedTempFile::new_in(home)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    Ok(file)
}

#[cfg(unix)]
fn sync_config_parent(home: &Path) -> io::Result<()> {
    match File::open(home)?.sync_all() {
        // Some filesystems support fsync only on files. Keep other failures visible.
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            ) =>
        {
            Ok(())
        }
        result => result,
    }
}

fn publish_backup(home: &Path, mut original: File) -> io::Result<PathBuf> {
    let mut temp = private_temp(home)?;
    io::copy(&mut original, &mut temp)?;
    temp.as_file().sync_all()?;
    let base = format!("config.yaml.bak.{}", backup_timestamp());
    let mut name = base.clone();
    let mut sequence = 0u64;
    loop {
        let target = home.join(&name);
        match temp.persist_noclobber(&target) {
            Ok(_) => {
                #[cfg(unix)]
                sync_config_parent(home)?;
                return Ok(target);
            }
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {
                temp = e.file;
                sequence += 1;
                name = format!("{base}-{sequence}");
            }
            Err(e) => return Err(e.error),
        }
    }
}

fn reset_config(home: &Path, base: &Path) -> AppResult<ResetConfigResult> {
    check_dir(home)?;
    managed_gateway::ensure_not_global_cli_home(base).map_err(|_| inaccessible())?;
    managed_gateway::ensure_not_global_cli_home(home).map_err(|_| inaccessible())?;
    let config = home.join("config.yaml");
    let backup = open_regular(&config)?
        .map(|original| publish_backup(home, original))
        .transpose()?;
    let mut fresh = private_temp(home)?;
    fresh.write_all(crate::environment::FRESH_HOME_DEFAULT_CONFIG.as_bytes())?;
    fresh.as_file().sync_all()?;
    if backup.is_some() {
        let temp = fresh.into_temp_path();
        crate::store_atomic::retry_rename(|| fs::rename(&temp, &config))?;
    } else {
        // A concurrent first write must not be overwritten without a backup.
        fresh.persist_noclobber(&config).map_err(|e| e.error)?;
    }
    #[cfg(unix)]
    sync_config_parent(home)?;
    let backup = backup.unwrap_or_default();
    Ok(ResetConfigResult {
        ok: true,
        backup_file_name: backup
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned(),
        backup_path: backup.to_string_lossy().into_owned(),
        config_path: config.to_string_lossy().into_owned(),
        preserved_items: ["state.db", "memory", "skills", ".env", "profiles"]
            .map(String::from)
            .into(),
    })
}

struct PromptSnapshot {
    home: PathBuf,
    profile: String,
    mode: ConnectionMode,
    last_error: Option<String>,
    last_exit_code: Option<i32>,
    admitted: bool,
    stage: String,
}

#[tauri::command]
pub async fn build_external_ai_rescue_prompt(
    state: State<'_, AppState>,
    input: BuildRescuePromptInput,
) -> AppResult<RescuePromptResult> {
    let format = match input.mode.as_str() {
        "local_agent" => PathFormat::PreserveLocalForAgent,
        "redacted_share" => PathFormat::Cloud,
        _ => return Err(AppError::InvalidRequest("不支持该排查说明格式".into())),
    };
    // Use only the boot milestone, never serialize RuntimeConfig (it also
    // holds the current session token). Drop locks before any filesystem I/O.
    let boot = serde_json::to_value(state.startup.lock()?.snapshot()).unwrap_or_default();
    let snapshot = {
        let inner = state.inner.lock()?;
        let last_exit_code = inner.runtime_exit_code();
        PromptSnapshot {
            home: if inner.connection_mode == ConnectionMode::Managed {
                PathBuf::from(&inner.hermes_home)
            } else {
                PathBuf::new()
            },
            profile: inner.current_profile.clone(),
            mode: inner.connection_mode,
            last_error: inner.last_runtime_error.clone().or_else(|| {
                (boot["phase"] == "error")
                    .then(|| boot["message"].as_str().map(str::to_owned))
                    .flatten()
            }),
            last_exit_code,
            admitted: inner
                .dashboard_handle
                .as_ref()
                .is_some_and(|handle| handle.is_managed()),
            stage: boot["phase"].as_str().unwrap_or_default().into(),
        }
    };
    blocking(move || Ok(build_prompt(snapshot, input, format))).await
}

fn bounded_line(s: &str, max: usize) -> String {
    s.replace("```", "｀｀｀")
        .chars()
        .take(max)
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect()
}

fn log_block(text: &str, budget: usize) -> (String, usize) {
    let mut left = budget;
    let mut lines = Vec::new();
    for line in text.lines().rev().take(DEFAULT_LINES) {
        let line = bounded_line(line, 500);
        let cost = line.chars().count() + usize::from(!lines.is_empty());
        if cost > left {
            break;
        }
        left -= cost;
        lines.push(line);
    }
    if lines.is_empty() {
        return ("未找到可读取的日志文件".into(), 0);
    }
    lines.reverse();
    (lines.join("\n"), lines.len())
}

fn config_summary(config: &ConfigInspectResult) -> String {
    let yaml = if !config.config_exists {
        "未找到 config.yaml".into()
    } else if let Some(error) = &config.error_message {
        format!("config.yaml {error}")
    } else {
        "config.yaml 语法通过".into()
    };
    let env = if !config.env_exists {
        "未找到 .env"
    } else if config.env_nul_key_count > 0
        || config.env_problems.iter().any(|p| p.contains("空字符"))
    {
        ".env 发现空字符损坏"
    } else if config.env_valid {
        ".env 编码正常"
    } else {
        ".env 格式或编码异常"
    };
    format!("{yaml}；{env}")
}

fn proxy_summary(local: bool) -> String {
    use crate::network_proxy::{self, Mode};
    // Use the same settings as proxy_get_status, without its live gateway probe.
    let Ok(home) = crate::process::managed_env::fallback_home() else {
        return "跟随系统代理".into();
    };
    let path = network_proxy::settings_path(&home);
    if open_regular(&path).is_err() {
        return "跟随系统代理".into();
    }
    let Ok(snapshot) = network_proxy::STORE.read(path) else {
        return "跟随系统代理".into();
    };
    match snapshot.config.mode {
        Mode::Direct => "直连".into(),
        Mode::System => "跟随系统代理".into(),
        Mode::Manual if local => format!("手动代理（{}）", snapshot.config.manual.url()),
        Mode::Manual => "手动代理（本地/自定义端口）".into(),
    }
}

fn failure_stage(snapshot: &PromptSnapshot, frontend: bool, config_error: bool) -> &'static str {
    if frontend {
        return "主界面加载失败";
    }
    if snapshot.last_exit_code.is_some() {
        return if snapshot.admitted {
            "内核运行期间"
        } else {
            "冷启动等待网关就绪"
        };
    }
    if config_error {
        return "启动前配置读取";
    }
    match snapshot.stage.as_str() {
        "checking-env" => "启动前环境检查",
        "preparing-runtime" | "installing" => "准备内核",
        "starting-dashboard" => "启动本地服务",
        "waiting-gateway" => "冷启动等待网关就绪",
        _ => "启动阶段",
    }
}

// Disk metadata only. In particular do not run current-record migrations,
// inspect source repositories, hash executables, or print quarantine reasons.
fn record<T: serde::de::DeserializeOwned>(path: PathBuf) -> Option<T> {
    let file = open_regular(&path).ok()??;
    serde_json::from_reader(file.take(256 * 1024)).ok()
}

// This is a cache hint, not a launch check. Never run a binary, follow
// links, or create/migrate an installation just to build the prompt.
fn rollback_hint(
    paths: &Paths,
    version: &str,
    current: Option<&runtime::RuntimeInstallRecord>,
    bad: &runtime::BadRuntimeVersions,
) -> &'static str {
    if bad
        .versions
        .iter()
        .any(|entry| entry.runtime_version == version)
    {
        return "已隔离，无法回滚";
    }
    if current.is_some_and(|record| record.runtime_version == version) {
        return "与当前版本相同，无需回滚";
    }
    if runtime::safe_version_segment(version).is_err()
        || managed_gateway::check_release(version).is_err()
    {
        return "版本不兼容，无法回滚";
    }
    let dir = paths.root.join("versions").join(version);
    let names = runtime::runtime_binary_names();
    let cached = [dir.clone(), dir.join("bin")].iter().any(|folder| {
        check_dir(folder).is_ok()
            && names.iter().any(|name| {
                folder
                    .join(name)
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file() && !runtime::is_link(&m) && m.len() > 0)
            })
    });
    if !cached {
        "本地缓存缺失，无法回滚"
    } else if current.is_none() {
        "本地缓存存在，缺少当前安装记录，无法回滚"
    } else {
        "本地缓存存在，可尝试回滚"
    }
}

fn build_prompt(
    snapshot: PromptSnapshot,
    input: BuildRescuePromptInput,
    format: PathFormat,
) -> RescuePromptResult {
    let local = format == PathFormat::PreserveLocalForAgent;
    let paths = Paths::new(snapshot.home.clone());
    let clean = |s: &str, max: usize| bounded_line(&paths.scrub(s, format), max);
    let config = inspect(&paths, format).ok();
    let config_has_error = config.as_ref().is_some_and(|c| !c.config_valid);
    let config_summary = config
        .as_ref()
        .map(config_summary)
        .unwrap_or_else(|| "尚未检测".into());
    let context = config
        .as_ref()
        .filter(|c| !c.error_context.is_empty())
        .map(|c| {
            let lines = c
                .error_context
                .iter()
                .map(|line| {
                    let pointer = if line.is_error_line { ">" } else { " " };
                    format!(
                        "{pointer} {} | {}",
                        line.line_number,
                        bounded_line(&line.text, 300)
                    )
                })
                .collect::<Vec<_>>()
                .join("\n");
            format!("## 配置文件错误上下文（已脱敏）\n```text\n{lines}\n```\n\n")
        })
        .unwrap_or_default();
    let tail = read_tail(
        &paths,
        ReadOfflineLogTailInput {
            source: None,
            max_lines: Some(input.log_lines.unwrap_or(DEFAULT_LINES).min(DEFAULT_LINES)),
            redact_paths: Some(!local),
        },
    )
    .ok()
    .filter(|t| t.ok);
    let log_file = tail.as_ref().map_or("未找到日志", |t| t.file_name.as_str());
    let (gateway_file, desktop_file) = match tail.as_ref() {
        Some(t) if t.source == "desktop" => ("gateway.log", log_file),
        Some(_) => (log_file, ""),
        None => ("gateway.log", ""),
    };

    let os = sysinfo::System::long_os_version().unwrap_or_else(|| "未知系统".into());
    let os = clean(&os, 100);
    let platform = format!(
        "{}-{}",
        runtime::current_platform(),
        runtime::current_arch()
    );
    let mut desktop = format!("v{}", env!("CARGO_PKG_VERSION"));
    if let Some(sha) = option_env!("HERMES_BUILD_COMMIT")
        .or(option_env!("GITHUB_SHA"))
        .filter(|s| s.len() >= 7 && s.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        desktop.push_str(&format!(" ({})", &sha[..7]));
    }
    let install = if runtime::portable_mode_active() {
        "绿色便携版"
    } else {
        "标准安装"
    };
    let connection = match snapshot.mode {
        ConnectionMode::Managed => "内置托管内核",
        ConnectionMode::Local => "外部本地",
        ConnectionMode::Remote => "远程服务",
    };
    let profile = match snapshot.profile.trim() {
        "" | "default" => "default".to_owned(),
        name if local => clean(name, 100),
        _ => "custom-profile".to_owned(),
    };
    let current =
        record::<runtime::RuntimeInstallRecord>(runtime::current_record_path()).filter(|r| {
            r.schema_version == runtime::MANIFEST_SCHEMA_VERSION
                && r.platform == runtime::current_platform()
                && r.arch == runtime::current_arch()
                && !r.runtime_version.trim().is_empty()
        });
    let version = current
        .as_ref()
        .map(|c| clean(&c.runtime_version, 80))
        .unwrap_or_else(|| "未安装".into());
    let source = match current.as_ref().map(|c| c.source.as_str()) {
        Some("bundled") => "随包内置",
        Some("update") => "在线更新",
        Some("local-source" | "dev") => "本地源码",
        _ => "未知",
    };
    let bad = record::<runtime::BadRuntimeVersions>(runtime::bad_versions_path())
        .filter(|r| r.schema_version == runtime::LKG_STATE_SCHEMA_VERSION)
        .unwrap_or_default();
    let last_good = record::<runtime::LastGoodRuntimeRecord>(runtime::last_good_record_path())
        .filter(|r| {
            r.schema_version == runtime::LKG_STATE_SCHEMA_VERSION
                && r.platform == runtime::current_platform()
                && r.arch == runtime::current_arch()
                && !r.runtime_version.trim().is_empty()
        })
        .map(|r| {
            let hint = rollback_hint(&paths, &r.runtime_version, current.as_ref(), &bad);
            format!("{}（{hint}）", clean(&r.runtime_version, 80))
        })
        .unwrap_or_else(|| "无历史稳定版本记录".into());
    let quarantine = if bad.versions.is_empty() {
        "正常（无隔离版本）".into()
    } else {
        let versions = bad
            .versions
            .iter()
            .rev()
            .take(4)
            .map(|e| clean(&e.runtime_version, 60))
            .collect::<Vec<_>>()
            .join("、");
        format!("{versions} 已被隔离")
    };
    let paused = if crate::supervisor::is_paused() {
        "已暂停"
    } else {
        "未暂停"
    };
    let count = crate::supervisor::auto_restart_count();
    let frontend = input
        .frontend_error
        .as_deref()
        .filter(|s| !s.trim().is_empty());
    let stage = failure_stage(&snapshot, frontend.is_some(), config_has_error);
    let exit = snapshot
        .last_exit_code
        .map(|code| code.to_string())
        .unwrap_or_else(|| "未捕获".into());
    let mut fault = [snapshot.last_error.as_deref(), frontend]
        .into_iter()
        .flatten()
        .map(|s| clean(s, 600))
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join("；");
    if fault.is_empty() {
        fault = "内置内核未就绪".into();
    }
    let proxy = clean(&proxy_summary(local), 200);
    let (intro, locations, log_heading, reply, budget, log_budget) = if local {
        let timestamp = backup_timestamp();
        let path = |p: &Path| {
            if p.is_absolute() {
                clean(&p.to_string_lossy(), 400)
            } else {
                "未初始化".into()
            }
        };
        let home = path(&paths.home);
        let yaml = path(&paths.home.join("config.yaml"));
        let gateway = path(&paths.home.join("logs"));
        let logs = path(&paths.root.join("logs"));
        let installed = current
            .as_ref()
            .map(|c| path(Path::new(&c.path)))
            .unwrap_or_else(|| "未初始化".into());
        (
            format!(
                r#"# Hermes Agent 中文社区桌面版 · 本机启动排障请求

你好，我在启动 Hermes Agent 中文社区桌面版时内置内核冷启动失败，桌面端已自动进入 PE 维护模式。
请你直接在本机协助我只读排查原因，并给出最小安全修复方案。

## 操作红线（请务必遵守）
1. 先只读诊断，再提方案：未向我说明根因和修改范围前，不要改写任何文件。
2. 修改 config.yaml 前必须先建立 .bak 备份（例如 config.yaml.bak.{timestamp}）。
3. 严禁修改、移动或删除 state.db（聊天记录）、memory/（记忆）、skills/（技能）与 profiles/ 目录。
4. 修复完成后不要在终端常驻启动网关，请提示我回到 Hermes 点「自动修复并重新打开」。
5. 绝不在回复中回显或索要我的 API 密钥、访问令牌、Cookie 或 .env 原文。

"#
            ),
            format!(
                "## 本机只读排查路径（已自动隐藏密钥，仅保留目录便于查日志）
- 当前档案数据目录：{home}
- 配置文件路径：{yaml}
- 网关日志目录：{gateway}
- 桌面端日志目录：{logs}
- 当前内核安装目录：{installed}"
            ),
            format!("来源：{log_file}，最近"),
            r#"## 希望你按以下顺序回复
1. 根据以上日志、配置体检与运行环境，判断最可能的 1–2 个根因；
2. 先给出只读核查结论（如需查阅更完整日志，请直接只读上方路径中的日志文件）；
3. 给出最小、可回退的修复步骤，并明确告诉我修复后在 Hermes PE 模式内点击哪个按钮验证。"#,
            12_000usize,
            6_000usize,
        )
    } else {
        (
            r#"# Hermes Agent 中文社区桌面版 · 启动故障求助（全脱敏版）

你好，我在启动 Hermes Agent 中文社区桌面版时内置内核冷启动失败，桌面端已自动进入 PE 维护模式。
以下信息已完成全量脱敏（不包含本机用户名、绝对路径、API 密钥、访问令牌、邮箱或聊天内容），请帮我分析原因并指导修复。

## 排障约束（请务必遵守）
1. 先说明判断依据与排查思路，再给出操作步骤，不要让我盲目卸载或清空个人数据。
2. 若需要修改 config.yaml，请先提醒我备份为 .bak 文件，或直接使用 PE 模式「备份并恢复默认配置」。
3. 严禁指导我删除 state.db（聊天记录）、memory/（记忆）、skills/（技能）或 profiles/ 目录。
4. 修复完成后由我在 Hermes PE 模式点击「重新启动内核」验证，不要在外部终端常驻启动网关。
5. 不要索要我的 API 密钥、访问令牌、Cookie 或 .env 原文。

"#.to_owned(),
            format!("## 逻辑目录位置（路径与用户名已脱敏）
- 配置文件：<HOME>/.hermes/config.yaml
- 网关日志：<HOME>/.hermes/logs/{gateway_file}
- 桌面端日志：<RUNTIME_ROOT>/logs/{desktop_file}"),
            "最近".into(),
            r#"## 希望你按以下顺序回复
1. 结合日志、配置体检、代理与版本状态，判断最可能的 1–2 个原因；
2. 优先告诉我应该先在 Hermes PE 模式点哪个自救按钮验证（例如「切回直连并重启」「备份并恢复默认配置」「回滚至上次稳定版本」或「重装当前内核」）；
3. 若仍需补充排查信息，请说明只需要我再提供哪一条脱敏日志字段即可。"#,
            10_000usize, 5_000usize,
        )
    };
    let suffix = if local { "" } else { "（全量脱敏）" };
    let redaction = if local { "已脱敏" } else { "全量脱敏" };
    let header = format!(
        "{intro}## 运行环境与故障摘要{suffix}
- 操作系统与架构：{os}（{platform}）
- 桌面端版本：{desktop}（安装形态：{install}）
- 连接模式：{connection}（当前档案：{profile}）
- 当前内核版本：{version}（来源：{source}）
- 上次稳定版本：{last_good}
- 故障隔离与看门狗状态：{quarantine}；自动重启{paused}（累计 {count} 次）
- 故障摘要：{fault}
- 失败阶段与退出码：{stage}｜退出码：{exit}
- 网络代理模式：{proxy}
- 配置文件离线体检：{config_summary}

{locations}

{context}## 最近崩溃日志尾部（{log_heading}"
    );
    // Budget in Unicode scalar values including fences and separators. Reserve
    // two digits for the line count so the closing instructions always survive.
    let footer = format!(" 行，{redaction}）\n```text\n");
    let closing = format!("\n```\n\n{reply}");
    let fixed = header.chars().count() + 4 + footer.chars().count() + closing.chars().count();
    let (logs, included) = log_block(
        tail.as_ref().map_or("", |t| &t.content),
        log_budget.min(budget.saturating_sub(fixed)),
    );
    let prompt = format!("{header} {included}{footer}{logs}{closing}");
    RescuePromptResult {
        mode: input.mode,
        char_count: prompt.chars().count(),
        prompt,
        paths_preserved: local,
        log_lines_included: included,
        config_has_error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};
    use tauri::Manager;
    use tempfile::TempDir;

    struct Fixture {
        app: tauri::App<MockRuntime>,
        root: TempDir,
        home: PathBuf,
        previous: Option<std::ffi::OsString>,
    }

    impl Fixture {
        fn new() -> Self {
            let root = TempDir::new().unwrap();
            let home = root.path().join("demo@example.com");
            fs::create_dir_all(home.join("logs")).unwrap();
            fs::create_dir(root.path().join("logs")).unwrap();
            let previous = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
            std::env::set_var(runtime::RUNTIME_ROOT_ENV, root.path());
            let state = AppState::new();
            {
                let mut inner = state.inner.lock().unwrap();
                inner.hermes_home = home.to_string_lossy().into_owned();
                inner.hermes_home_base = inner.hermes_home.clone();
                crate::state::set_runtime_exit_code(None);
                inner.current_profile = "demo".into();
                inner.last_runtime_error = Some("启动失败 token=masked-error".into());
            }
            let app = mock_builder()
                .manage(state)
                .build(mock_context(noop_assets()))
                .unwrap();
            Self {
                app,
                root,
                home,
                previous,
            }
        }

        fn state(&self) -> State<'_, AppState> {
            self.app.state()
        }

        async fn prompt(&self, mode: &str, frontend_error: &str) -> RescuePromptResult {
            build_external_ai_rescue_prompt(
                self.state(),
                BuildRescuePromptInput {
                    mode: mode.into(),
                    frontend_error: Some(frontend_error.into()),
                    log_lines: Some(500),
                },
            )
            .await
            .unwrap()
        }

        async fn tail(
            &self,
            source: &str,
            max_lines: Option<usize>,
        ) -> AppResult<OfflineLogTailResult> {
            read_offline_log_tail(
                self.state(),
                ReadOfflineLogTailInput {
                    source: Some(source.into()),
                    max_lines,
                    redact_paths: None,
                },
            )
            .await
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            match self.previous.take() {
                Some(path) => std::env::set_var(runtime::RUNTIME_ROOT_ENV, path),
                None => std::env::remove_var(runtime::RUNTIME_ROOT_ENV),
            }
        }
    }

    const MODES: [&str; 2] = ["local_agent", "redacted_share"];

    #[tokio::test]
    #[serial]
    async fn review_yaml_masks_indentless_sequences_and_quoted_continuations() {
        let f = Fixture::new();
        for yaml in [
            "api_keys:\n- private-custom-provider-key-987654\n- private-plain-token\nbad: ]",
            "api_keys:\n-\n  private-item\nbad: ]",
            "outer:\n  api_keys:\n  - name: private-provider\n    value: private-value\n  bad: ]",
            "secret: \"private-first-part\nprivate-second-part\"\nbad: ]",
            "api_keys:\n-\tprivate-tab\n- private-item\nbad: ]",
            "api_keys:\n# provider: demo\n- private-after-comment\nbad: ]",
        ] {
            fs::write(f.home.join("config.yaml"), yaml).unwrap();
            let inspection = inspect_config_yaml(f.state()).await.unwrap();
            assert!(!inspection.config_valid);
            let mut outputs = vec![serde_json::to_string(&inspection).unwrap()];
            for mode in MODES {
                outputs.push(f.prompt(mode, "").await.prompt);
            }
            for text in outputs {
                assert!(text.contains("***"));
                assert!(!text.contains("private-"));
                assert!(text.contains("bad: ]"));
            }
        }
    }

    #[tokio::test]
    #[serial]
    async fn review_config_context_keeps_non_chat_mapping_keys() {
        let f = Fixture::new();
        for key in ["memory", "tool", "prompt", "system", "message"] {
            let broken = format!("{key}: [");
            fs::write(f.home.join("config.yaml"), &broken).unwrap();
            let inspection = inspect_config_yaml(f.state()).await.unwrap();
            assert!(inspection
                .error_context
                .iter()
                .any(|line| line.text == broken));
            for mode in MODES {
                assert!(f.prompt(mode, "").await.prompt.contains(&broken));
            }
        }
    }

    #[tokio::test]
    #[serial]
    async fn review_log_preserves_traces_after_diagnostics_and_private_payloads() {
        let f = Fixture::new();
        fs::write(f.home.join("logs/errors.log"), concat!(
            "Failed to load memory:\nTraceback (most recent call last):\nValueError: config\n",
            "request_body: private-input\nprivate-multiline\nTraceback (most recent call last):\nKeyError: settings\n",
            "{\"role\":\"assistant\",\"content\":\"private-answer\"}\nthread 'main' panicked\n",
            "助手回复: private-chat\nCaused by: invalid config\n",
            "user: private-question\nassistant: private-answer\n",
        )).unwrap();
        let text = f.tail("errors", None).await.unwrap().content;
        for marker in [
            "Failed to load memory:",
            "Traceback",
            "ValueError",
            "KeyError",
            "thread 'main'",
            "Caused by: invalid config",
        ] {
            assert!(text.contains(marker), "missing {marker}");
        }
        assert!(!text.contains("private-"));
    }

    #[tokio::test]
    #[serial]
    async fn review_log_resumes_at_clock_times_and_keeps_json_errors() {
        let f = Fixture::new();
        fs::write(
            f.home.join("logs/errors.log"),
            concat!(
                "12:01:00 {\"error\":{\"message\":\"connect failed\"}}\n",
                "12:01:01 retry\nchat_history: private-body\nprivate-followup\n",
                "[12:01:02] timeout\n",
            ),
        )
        .unwrap();
        let text = f.tail("errors", None).await.unwrap().content;
        assert!(
            text.contains("connect failed") && text.contains("retry") && text.contains("timeout")
        );
        assert!(!text.contains("private-"));
    }

    #[tokio::test]
    #[serial]
    async fn review_frontend_json_keeps_message_and_hides_cookies() {
        let f = Fixture::new();
        let error = "{\"message\":\"Failed to fetch bundle\",\"token\":\"private-token\"}\nCookie: id=private-cookie; sid=private-session";
        for mode in MODES {
            let prompt = f.prompt(mode, error).await.prompt;
            assert!(prompt.contains("Failed to fetch bundle"));
            assert!(!prompt.contains("private-"));
        }
    }

    #[tokio::test]
    #[serial]
    async fn review_shared_paths_keep_http_routes_and_error_suffixes() {
        let f = Fixture::new();
        let paths = Paths::new(f.home.clone());
        for (input, expected) in [
            (
                "ERROR GET /api/health returned 502 Bad Gateway",
                "ERROR GET /api/health returned 502 Bad Gateway",
            ),
            (
                "POST /v1/chat/completions failed",
                "POST /v1/chat/completions failed",
            ),
            (
                "ERROR spawn /opt/hermes/bin/hermes failed: Permission denied",
                "ERROR spawn <path> failed: Permission denied",
            ),
            (
                r"ERROR C:\Program Files\Hermes\hermes.exe exited with code 1",
                "ERROR <path> exited with code 1",
            ),
            ("endpoint: /api/v1 broken ]", "endpoint: /api/v1 broken ]"),
        ] {
            assert_eq!(paths.scrub(input, PathFormat::Cloud), expected);
        }
    }

    #[tokio::test]
    #[serial]
    async fn share_redacts_non_hermes_home_subpaths_and_traversal_while_keeping_diagnostics() {
        let f = Fixture::new();
        let paths = Paths::new(f.home.clone());

        // 1. Personal subpaths under $HOME (macOS, Linux, Windows, mixed, spaces, quoted, traversal)
        // must be redacted to <path> with zero leakage while preserving trailing error prose.
        for (input, expected, leaks) in [
            (
                "ERROR open /Users/alice/SecretDir/top-secret-plan.txt failed: Permission denied",
                "ERROR open <path> failed: Permission denied",
                &["alice", "SecretDir", "top-secret-plan.txt"][..],
            ),
            (
                "ERROR reading /home/bob/Private Docs/note.md failed",
                "ERROR reading <path> failed",
                &["bob", "Private Docs", "note.md"][..],
            ),
            (
                r"ERROR C:\Users\enzo\Desktop\salary.xlsx exited with code 1",
                "ERROR <path> exited with code 1",
                &["enzo", "Desktop", "salary.xlsx"][..],
            ),
            (
                r#"{"file":"C:\\Users\\enzo\\Desktop\\salary.xlsx"}"#,
                r#"{"file":"<path>"}"#,
                &["enzo", "Desktop", "salary.xlsx"][..],
            ),
            (
                r"ERROR C:\Users\enzo/My Secret Folder\tax 2026.pdf denied",
                "ERROR <path> denied",
                &["enzo", "My Secret Folder", "tax", "2026.pdf"][..],
            ),
            (
                r#"open "/Users/alice/SecretDir/top secret plan.txt" failed"#,
                r#"open "<path>" failed"#,
                &["alice", "SecretDir", "top", "secret", "plan.txt"][..],
            ),
            (
                "打开 /Users/alice/SecretDir/秘密 计划.docx 失败",
                "打开 <path> 失败",
                &["alice", "SecretDir", "秘密", "计划.docx"][..],
            ),
            (
                "读取 /Users/alice/SecretDir/top-secret-plan.txt：权限不足",
                "读取 <path>：权限不足",
                &["alice", "SecretDir", "top-secret-plan.txt"][..],
            ),
            (
                "ERROR open <HOME>/.hermes/../SecretDir/a.txt failed",
                "ERROR open <path> failed",
                &["SecretDir", "a.txt"][..],
            ),
            (
                "ERROR open /Users/alice/.hermes/../SecretDir/secret.txt failed",
                "ERROR open <path> failed",
                &["alice", "SecretDir", "secret.txt"][..],
            ),
            (
                r"ERROR open C:\Users\enzo\.hermes\..\SecretDir\salary.xlsx failed",
                "ERROR open <path> failed",
                &["enzo", "SecretDir", "salary.xlsx"][..],
            ),
            (
                "ERROR open <HOME>/.hermes/logs/../../SecretDir/secret.txt failed",
                "ERROR open <path> failed",
                &["SecretDir", "secret.txt"][..],
            ),
            (
                "ERROR stat <HOME>/.hermes/.. failed",
                "ERROR stat <path> failed",
                &[".hermes/.."][..],
            ),
            (
                "ERROR open <HOME>/.hermes-backup/secret.txt failed",
                "ERROR open <path> failed",
                &[".hermes-backup", "secret.txt"][..],
            ),
            (
                "file:///Users/alice/.hermes/%2e%2e/SecretDir/secret.txt",
                "file://<path>",
                &["alice", "SecretDir", "secret.txt"][..],
            ),
            (
                "ERROR open <RUNTIME_ROOT>/../SecretDir/secret.txt failed",
                "ERROR open <path> failed",
                &["SecretDir", "secret.txt"][..],
            ),
            (
                "copy /Users/alice/SecretDir/a.txt to /Users/alice/.hermes/config.yaml",
                "copy <path> to <HOME>/.hermes/config.yaml",
                &["alice", "SecretDir", "a.txt"][..],
            ),
            (
                "GET /api/config?path=/Users/alice/SecretDir/top-secret-plan.txt",
                "GET /api/config?<query>",
                &["alice", "SecretDir", "top-secret-plan.txt"][..],
            ),
        ] {
            let actual = paths.scrub(input, PathFormat::Cloud);
            assert_eq!(actual, expected, "input: {input}");
            for leak in leaks {
                assert!(
                    !actual.contains(leak),
                    "leaked {leak:?} in {actual:?} for input {input:?}"
                );
            }
        }

        // 2. Diagnostic invariants: .hermes, <RUNTIME_ROOT>, HTTP routes, and prose stay intact.
        for (input, expected) in [
            ("check <HOME>/.hermes ok", "check <HOME>/.hermes ok"),
            (
                "ERROR parse /Users/alice/.hermes/config.yaml failed: bad yaml",
                "ERROR parse <HOME>/.hermes/config.yaml failed: bad yaml",
            ),
            (
                "load <HOME>/.hermes/profiles/work/config.yaml",
                "load <HOME>/.hermes/profiles/work/config.yaml",
            ),
            (
                r"tail C:\Users\enzo\.hermes\logs\gateway.log",
                r"tail <HOME>\.hermes\logs\gateway.log",
            ),
            (
                "spawn <RUNTIME_ROOT>/python.exe exited with code 1",
                "spawn <RUNTIME_ROOT>/python.exe exited with code 1",
            ),
            (
                "GET /api/config?token=abc returned 500",
                "GET /api/config?<query> returned 500",
            ),
        ] {
            assert_eq!(
                paths.scrub(input, PathFormat::Cloud),
                expected,
                "input: {input}"
            );
        }

        // 3. End-to-end redacted_share prompt verification.
        fs::write(
            f.home.join("logs/errors.log"),
            concat!(
                "open /Users/alice/SecretDir/top-secret-plan.txt failed\n",
                "open /home/bob/Private Docs/note.md failed\n",
                "open C:\\Users\\enzo\\Desktop\\salary.xlsx failed\n",
                "open <HOME>/.hermes/../SecretDir/a.txt failed\n",
                "reading <HOME>/.hermes/config.yaml ok\n",
                "spawn <RUNTIME_ROOT>/python.exe ok\n",
            ),
        )
        .unwrap();
        let shared = f
            .prompt(
                "redacted_share",
                "GET /api/config?secret=1 reading /Users/alice/SecretDir/top-secret-plan.txt",
            )
            .await;
        for leak in [
            "SecretDir",
            "top-secret-plan.txt",
            "Private Docs",
            "note.md",
            "Desktop",
            "salary.xlsx",
            "a.txt",
        ] {
            assert!(!shared.prompt.contains(leak), "prompt leaked {leak}");
        }
        assert!(shared.prompt.contains("<HOME>/.hermes/config.yaml"));
        assert!(shared.prompt.contains("<RUNTIME_ROOT>/python.exe"));
        assert!(shared.prompt.contains("GET /api/config?<query>"));
    }

    #[tokio::test]
    #[serial]
    async fn share_scrub_r2_audit_regressions_chinese_prefix_brackets_commas_and_escaped_quotes() {
        let f = Fixture::new();
        let paths = Paths::new(f.home.clone());

        for (input, expected, leaks) in [
            // P1-1: Chinese text tightly preceding Windows home paths and traversal paths.
            (
                r"打开C:\Users\enzo\Desktop\salary.xlsx",
                "打开<path>",
                &["enzo", "Desktop", "salary.xlsx"][..],
            ),
            (
                r"打开C:\Users\enzo\.hermes\..\SecretDir\a.txt",
                "打开<path>",
                &["enzo", "SecretDir", "a.txt"][..],
            ),
            (
                r"打开C:\Users\enzo\.hermes\config.yaml",
                r"打开<HOME>\.hermes\config.yaml",
                &["enzo"][..],
            ),
            // P1-2: ASCII parens, square brackets, commas inside path components, and `.hermes (copy)/`.
            (
                "ERROR open /Users/alice/.hermes/foo(1)/../../SecretDir/salary.xlsx failed",
                "ERROR open <path> failed",
                &["alice", "SecretDir", "salary.xlsx"][..],
            ),
            (
                "ERROR open /Users/alice/.hermes/a[1]/../../SecretDir/salary.xlsx failed",
                "ERROR open <path> failed",
                &["alice", "SecretDir", "salary.xlsx"][..],
            ),
            (
                "ERROR open /Users/alice/.hermes/a,b/../../SecretDir/salary.xlsx failed",
                "ERROR open <path> failed",
                &["alice", "SecretDir", "salary.xlsx"][..],
            ),
            (
                "ERROR open /Users/alice/Desktop/Report (1).pdf failed",
                "ERROR open <path> failed",
                &["alice", "Desktop", "Report", "(1).pdf"][..],
            ),
            (
                "ERROR open /Users/alice/Desktop/copy (1)/salary.xlsx failed",
                "ERROR open <path> failed",
                &["alice", "Desktop", "copy", "salary.xlsx"][..],
            ),
            (
                "ERROR open /Users/alice/MyFolder(work)/salary.xlsx failed",
                "ERROR open <path> failed",
                &["alice", "MyFolder", "work", "salary.xlsx"][..],
            ),
            (
                "ERROR open /Users/alice/.hermes (copy)/secret.txt failed",
                "ERROR open <path> failed",
                &["alice", "copy", "secret.txt"][..],
            ),
            // Outer delimiters and legitimate `.hermes` paths with parens/brackets must remain intact.
            (
                "open (/Users/alice/SecretDir/a.txt)",
                "open (<path>)",
                &["alice", "SecretDir", "a.txt"][..],
            ),
            (
                "open [/Users/alice/SecretDir/a.txt]",
                "open [<path>]",
                &["alice", "SecretDir", "a.txt"][..],
            ),
            (
                "open /Users/alice/SecretDir/a.txt, errno=13",
                "open <path>, errno=13",
                &["alice", "SecretDir", "a.txt"][..],
            ),
            (
                "check /Users/alice/.hermes (default)",
                "check <HOME>/.hermes (default)",
                &["alice"][..],
            ),
            // P2-1: JSON-escaped quotes `\"...\"` must preserve closing `\"` and trailing text.
            (
                r#"{"msg":"open \"/Users/alice/SecretDir/a.txt\" failed"}"#,
                r#"{"msg":"open \"<path>\" failed"}"#,
                &["alice", "SecretDir", "a.txt"][..],
            ),
            (
                r#"{"msg":"open \"/Users/alice/SecretDir/top secret plan.txt\" failed"}"#,
                r#"{"msg":"open \"<path>\" failed"}"#,
                &["alice", "SecretDir", "top", "secret", "plan.txt"][..],
            ),
            (
                r#"{"msg":"open \"/Users/alice/.hermes/config.yaml\" ok"}"#,
                r#"{"msg":"open \"<HOME>/.hermes/config.yaml\" ok"}"#,
                &["alice"][..],
            ),
            (
                r#"{"msg":"open \"/Users/alice/.hermes/../SecretDir/a.txt\" failed"}"#,
                r#"{"msg":"open \"<path>\" failed"}"#,
                &["alice", "SecretDir", "a.txt"][..],
            ),
        ] {
            let actual = paths.scrub(input, PathFormat::Cloud);
            assert_eq!(actual, expected, "input: {input}");
            for leak in leaks {
                assert!(
                    !actual.contains(leak),
                    "leaked {leak:?} in {actual:?} for input {input:?}"
                );
            }
        }

        // Also test `replace_dir_prefix_bounded` with Chinese prefix and `.hermes (copy)/`
        // when `self.home` itself is `/Users/alice/.hermes` (and `self.root` is separate).
        let active_paths = Paths {
            home: PathBuf::from("/Users/alice/.hermes"),
            root: PathBuf::from("/Users/alice/runtime"),
        };
        assert_eq!(
            active_paths.scrub("打开/Users/alice/.hermes/config.yaml", PathFormat::Cloud),
            "打开<HOME>/.hermes/config.yaml"
        );
        assert_eq!(
            active_paths.scrub(
                "open /Users/alice/.hermes (copy)/secret.txt failed",
                PathFormat::Cloud
            ),
            "open <path> failed"
        );
        assert_eq!(
            active_paths.scrub(
                "open /Users/alice/runtime (backup)/secret.txt failed",
                PathFormat::Cloud
            ),
            "open <path> failed"
        );
        assert_eq!(
            active_paths.scrub("open /Users/alice/.hermes (default)", PathFormat::Cloud),
            "open <HOME>/.hermes (default)"
        );
        assert_eq!(
            active_paths.scrub(
                "open /Users/alice/runtime(backup)/secret.txt failed",
                PathFormat::Cloud
            ),
            "open <path> failed"
        );
        assert_eq!(
            active_paths.scrub("open /Users/alice/runtime(ok)", PathFormat::Cloud),
            "open <RUNTIME_ROOT>(ok)"
        );
    }

    #[tokio::test]
    #[serial]
    async fn share_scrub_placeholder_subpaths_is_linear_on_large_minified_inputs() {
        use std::time::{Duration, Instant};

        let f = Fixture::new();
        let paths = Paths::new(f.home.clone());

        // P1-3: 88 KB single-line minified JSON array (n=8000) must finish in O(N) time.
        let n = 8_000;
        let mut json = String::with_capacity(n * 11 + 2);
        json.push('[');
        for i in 0..n {
            if i > 0 {
                json.push(',');
            }
            json.push_str("\"<HOME>/a\"");
        }
        json.push(']');

        let t0 = Instant::now();
        let out_json = scrub_placeholder_subpaths(&json);
        let json_elapsed = t0.elapsed();
        assert!(out_json.starts_with("[\"<path>\",\"<path>\""));
        assert!(!out_json.contains("<HOME>"));
        assert!(
            json_elapsed < Duration::from_secs(2),
            "minified JSON (n={n}) took {json_elapsed:?}, expected linear O(N) (< 2s)"
        );

        let t_full = Instant::now();
        let out_full = paths.scrub(&json, PathFormat::Cloud);
        let full_elapsed = t_full.elapsed();
        assert!(out_full.starts_with("[\"<path>\",\"<path>\""));
        assert!(!out_full.contains("<HOME>"));
        assert!(
            full_elapsed < Duration::from_secs(2),
            "full scrub on minified JSON (n={n}) took {full_elapsed:?}, expected linear O(N) (< 2s)"
        );

        // Unquoted repeated `<HOME>/.hermes/a ` (n=8000) with no `<RUNTIME_ROOT>` must also be O(N).
        let unquoted = "<HOME>/.hermes/a ".repeat(n);
        let t1 = Instant::now();
        let out_unquoted = scrub_placeholder_subpaths(&unquoted);
        let unquoted_elapsed = t1.elapsed();
        assert_eq!(out_unquoted, unquoted);
        assert!(
            unquoted_elapsed < Duration::from_secs(1),
            "unquoted .hermes repeat (n={n}) took {unquoted_elapsed:?}, expected linear O(N) (< 1s)"
        );
        eprintln!(
            "R2 perf (n={n}, {} bytes): scrub_placeholder_subpaths(json)={json_elapsed:?}, full_scrub(json)={full_elapsed:?}, unquoted={unquoted_elapsed:?}",
            json.len()
        );
    }

    #[tokio::test]
    #[serial]
    async fn review_inspection_rejects_oversized_config_without_copying_it() {
        let f = Fixture::new();
        File::create(f.home.join("config.yaml"))
            .unwrap()
            .set_len(4 * 1024 * 1024 + 1)
            .unwrap();
        let error = inspect_config_yaml(f.state())
            .await
            .expect_err("oversized YAML must not be parsed");
        assert!(error.to_string().contains("4 MiB"));
    }

    #[tokio::test]
    #[serial]
    async fn review_reset_never_writes_a_profile_under_a_global_base() {
        use crate::update_config::UpdateTestEnv;
        let f = Fixture::new();
        let _env = UpdateTestEnv::set("LOCALAPPDATA", f.root.path());
        let _deny = UpdateTestEnv::unset("HERMES_DESKTOP_ALLOW_GLOBAL_HOME");
        let base = f.root.path().join("hermes");
        let home = base.join("profiles/demo");
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("config.yaml"), "unchanged").unwrap();
        {
            let state = f.state();
            let mut inner = state.inner.lock().unwrap();
            inner.hermes_home = home.to_string_lossy().into_owned();
            inner.hermes_home_base = base.to_string_lossy().into_owned();
        }
        assert!(reset_config_yaml_with_backup(f.state()).await.is_err());
        assert_eq!(
            fs::read_to_string(home.join("config.yaml")).unwrap(),
            "unchanged"
        );
        assert_eq!(fs::read_dir(home).unwrap().count(), 1);
    }

    #[tokio::test]
    #[serial]
    async fn review_loopback_case_and_last_good_cache_status() {
        let f = Fixture::new();
        let stable = serde_json::json!({
            "schemaVersion": runtime::LKG_STATE_SCHEMA_VERSION,
            "runtimeVersion": "1.0.3-cn.16", "kernelVersion": "1.0.3", "runtimeRevision": 16,
            "runtimeFlavor": "cn", "platform": runtime::current_platform(),
            "arch": runtime::current_arch(), "promotedAt": "2026-12-31T00:00:00Z",
        });
        fs::write(runtime::last_good_record_path(), stable.to_string()).unwrap();
        for mode in MODES {
            let result = f.prompt(mode, "http://LOCALHOST:9120/api/health").await;
            assert!(result.prompt.contains("http://LOCALHOST:9120/api/health"));
            assert!(
                result.prompt.contains("上次稳定版本：1.0.3-cn.16（")
                    && result.prompt.contains("无法回滚")
            );
        }
        let bin = f.root.path().join("versions/1.0.3-cn.16/bin");
        fs::create_dir_all(&bin).unwrap();
        let exe = bin.join(&runtime::runtime_binary_names()[0]);
        fs::write(&exe, b"cached").unwrap();
        runtime::write_test_current_record(&exe);
        assert!(f
            .prompt("local_agent", "")
            .await
            .prompt
            .contains("与当前版本相同"));
        let mut current =
            record::<runtime::RuntimeInstallRecord>(runtime::current_record_path()).unwrap();
        current.runtime_version = "1.0.3-cn.17".into();
        fs::write(
            runtime::current_record_path(),
            serde_json::to_vec(&current).unwrap(),
        )
        .unwrap();
        for mode in MODES {
            assert!(f
                .prompt(mode, "")
                .await
                .prompt
                .contains("本地缓存存在，可尝试回滚"));
        }
        runtime::quarantine_runtime_version("1.0.3-cn.16", "private-reason").unwrap();
        let prompt = f.prompt("redacted_share", "").await.prompt;
        assert!(prompt.contains("已隔离，无法回滚"));
        assert!(!prompt.contains("private-reason"));
    }

    #[tokio::test]
    #[serial]
    async fn review_detach_and_connection_switch_drop_old_exit_codes() {
        let f = Fixture::new();
        for mode in [
            ConnectionMode::Managed,
            ConnectionMode::Local,
            ConnectionMode::Remote,
        ] {
            {
                let state = f.state();
                let mut inner = state.inner.lock().unwrap();
                inner.connection_mode = ConnectionMode::Managed;
                *inner.last_runtime_exit_code.lock().unwrap() = Some(19);
                if mode == ConnectionMode::Managed {
                    inner.detach();
                } else {
                    inner.invalidate_backend();
                    inner.connection_mode = mode;
                }
            }
            let exit = super::super::runtime_manager::runtime_info(f.state())
                .await
                .unwrap()
                .last_exit_code;
            let prompt = f.prompt("local_agent", "").await;
            assert_eq!(*crate::state::LAST_RUNTIME_EXIT_CODE.lock().unwrap(), None);
            assert_eq!(exit, None);
            assert!(prompt.prompt.contains("退出码：未捕获"));
        }
    }

    #[tokio::test]
    #[serial]
    async fn review_failed_managed_preflight_drops_previous_exit_code() {
        let f = Fixture::new();
        *crate::state::LAST_RUNTIME_EXIT_CODE.lock().unwrap() = Some(0);
        let result = super::super::runtime_manager::restart_dashboard_guarded(&f.state()).await;
        assert!(result.is_err());
        let code = crate::state::LAST_RUNTIME_EXIT_CODE.lock().unwrap().take();
        assert_eq!(code, None);
    }

    #[tokio::test]
    #[serial]
    async fn review_retry_switch_resets_exit_code_before_acquire() {
        let f = Fixture::new();
        *crate::state::LAST_RUNTIME_EXIT_CODE.lock().unwrap() = Some(23);
        let result = super::super::connection::apply_managed_with(&f.state(), |_| async {
            Err("preflight failed".to_owned())
        })
        .await;
        let code = crate::state::LAST_RUNTIME_EXIT_CODE.lock().unwrap().take();
        assert!(!result.unwrap().ok);
        assert_eq!(code, None);
    }

    #[tokio::test]
    #[serial]
    async fn review_poisoned_exit_slot_does_not_disable_diagnostics() {
        let f = Fixture::new();
        // Poison a dedicated slot so parallel unrelated tests can still launch.
        static EXIT: std::sync::Mutex<Option<i32>> = std::sync::Mutex::new(None);
        let slot = &EXIT;
        f.state().inner.lock().unwrap().last_runtime_exit_code = slot;
        let _ = std::panic::catch_unwind(|| {
            let mut code = slot.lock().unwrap();
            *code = Some(0);
            panic!("poison the isolated exit observation");
        });
        let info = super::super::runtime_manager::runtime_info(f.state()).await;
        let prompt = build_external_ai_rescue_prompt(
            f.state(),
            BuildRescuePromptInput {
                mode: "local_agent".into(),
                frontend_error: None,
                log_lines: None,
            },
        )
        .await;
        slot.clear_poison();
        *slot.lock().unwrap() = None;
        assert_eq!(info.unwrap().last_exit_code, Some(0));
        assert!(prompt.unwrap().prompt.contains("退出码：0"));
    }

    #[test]
    fn review_exit_after_admission_is_not_labeled_as_cold_start() {
        let mut snapshot = PromptSnapshot {
            home: PathBuf::new(),
            profile: "demo".into(),
            mode: ConnectionMode::Managed,
            last_error: None,
            last_exit_code: Some(23),
            admitted: true,
            stage: "ready".into(),
        };
        assert_eq!(failure_stage(&snapshot, false, false), "内核运行期间");
        snapshot.admitted = false;
        assert_eq!(failure_stage(&snapshot, false, false), "冷启动等待网关就绪");
    }

    #[test]
    fn review_hostname_matches_whole_words_in_any_case() {
        for host in ["mac", "pro", "dev", "demo.host"] {
            let message = format!(
                "{} macOS profile proxy developer demoXhost",
                host.to_uppercase()
            );
            let filtered = hostname_pattern(host)
                .unwrap()
                .replace_all(&message, "<host>");
            assert_eq!(filtered, "<host> macOS profile proxy developer demoXhost");
        }
        assert!(hostname_pattern("LOCALHOST").is_none());
    }

    async fn check_log(log: &str, markers: &[&str], leaks: &[&str]) {
        let f = Fixture::new();
        fs::write(f.home.join("logs/gateway.log"), log).unwrap();
        for mode in MODES {
            let result = f.prompt(mode, "前端异常 password=private-frontend").await;
            let text = &result.prompt;
            assert_eq!(result.char_count, text.chars().count());
            assert!(text.contains("前端异常") && text.contains("启动失败"));
            assert!(!text.contains("private-frontend") && !text.contains("masked-error"));
            for marker in markers {
                assert!(text.contains(marker), "missing expected marker in {mode}");
            }
            for leak in leaks {
                assert!(!text.contains(leak), "unexpected canary in {mode}");
            }
        }
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_mask_bare_api_keys() {
        check_log(
            "key test sk-ant-api03-SECRET1234567890abcdef",
            &["key test ***"],
            &["SECRET123"],
        )
        .await;
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_keep_the_bearer_scheme_only() {
        check_log(
            "Authorization: Bearer eyJhbGciOi...",
            &["Authorization: Bearer ***"],
            &["eyJ"],
        )
        .await;
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_remove_bot_webhooks() {
        check_log(
            "hook https://open.feishu.cn/open-apis/bot/v2/hook/abc123",
            &["hook ***"],
            &["abc123", "feishu.cn"],
        )
        .await;
    }

    #[tokio::test]
    #[serial]
    async fn proxy_userinfo_is_never_kept_and_sharing_hides_the_host() {
        let f = Fixture::new();
        fs::write(
            f.home.join("logs/errors.log"),
            "proxy http://demo:hunter2@proxy.corp.local:8080",
        )
        .unwrap();
        for mode in MODES {
            let result = f.prompt(mode, "").await;
            assert!(!result.prompt.contains("hunter2"));
            assert_eq!(
                result.prompt.contains("proxy.corp.local"),
                mode == "local_agent"
            );
        }
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_only_report_env_damage() {
        let f = Fixture::new();
        fs::write(
            f.home.join(".env"),
            b"OPENAI_API_KEY=sk-proj-xxxx\0broken\n",
        )
        .unwrap();
        for mode in MODES {
            let result = f.prompt(mode, "").await;
            assert!(result.prompt.contains(".env 发现空字符损坏"));
            assert!(
                !result.prompt.contains("OPENAI_API_KEY") && !result.prompt.contains("sk-proj")
            );
        }
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_remove_email_and_email_directories() {
        check_log("mail user@example.com\nmail-dir C:\\Users\\demo@example.com\\logs\n/opt/demo-gmail-com/",
            &["mail <email>"], &["@example.com", "demo-gmail-com"]).await;
    }

    #[tokio::test]
    #[serial]
    async fn only_local_prompt_keeps_home_and_profile() {
        let f = Fixture::new();
        let path = r"C:\Users\demo\.hermes\logs\gateway.log";
        fs::write(
            f.home.join("logs/gateway.log"),
            format!("path {path}\n{}", f.home.display()),
        )
        .unwrap();
        let local = f.prompt("local_agent", "").await;
        assert!(local.paths_preserved && local.prompt.contains(path));
        assert!(!local.prompt.contains("@example.com"));
        let shared = f.prompt("redacted_share", "").await;
        assert!(!shared.paths_preserved);
        assert!(shared.prompt.contains(r"<HOME>\.hermes\logs\gateway.log"));
        assert!(shared.prompt.contains("custom-profile"));
        assert!(!shared.prompt.contains("demo"));
        assert!(!shared.prompt.contains(&*f.root.path().to_string_lossy()));
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_mask_config_neighbors_including_multiline_secrets() {
        let f = Fixture::new();
        fs::write(
            f.home.join("config.yaml"),
            concat!(
                "password: |\n  first word\n  private-continuation\n",
                "api_key: sk-1234567890abcdef1234\ninvalid: ]\n",
            ),
        )
        .unwrap();
        for mode in MODES {
            let result = f.prompt(mode, "").await;
            assert!(result.config_has_error && result.prompt.contains("api_key: ***"));
            assert!(
                !result.prompt.contains("sk-123456")
                    && !result.prompt.contains("private-continuation")
            );
        }
    }

    #[tokio::test]
    #[serial]
    async fn both_prompts_scrub_auth_queries_and_chat_but_keep_metrics() {
        check_log(
            concat!(
                "https://example.org/a?id=private-query Basic ZGVtbzpwYXNz\n",
                "hermes-gateway-ticket.private-ticket max_tokens=55 token_count=3\n",
                "HTTP_PROXY=http://private-proxy:1234\n",
                "jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJkZW1vIn0.private-signature\n",
                "Cookie: foo=private-cookie; bar=private-more\n",
                "{\"role\":\"user\",\"content\":\"private-chat\"}\n",
            ),
            &["?<query>", "Basic ***", "max_tokens=55 token_count=3"],
            &["private-", "eyJ", "ZGVtbzpwYXNz"],
        )
        .await;
    }

    #[tokio::test]
    #[serial]
    async fn share_masks_nonstandard_absolute_paths_and_host_identity() {
        let f = Fixture::new();
        let error = "hostname=private-laptop\nD:\\private-folder\\run.log\n/Volumes/private-disk/debug.log\nproxy=private-proxy.local:8080";
        let result = f.prompt("redacted_share", error).await;
        assert!(!result.prompt.contains("private-"));
    }

    #[tokio::test]
    #[serial]
    async fn prompt_budgets_keep_the_latest_complete_lines_and_instructions() {
        let f = Fixture::new();
        let logs = (0..120)
            .map(|n| format!("line-{n} {}\n", "文".repeat(720)))
            .collect::<String>();
        fs::write(f.home.join("logs/errors.log"), logs).unwrap();
        for (mode, total, block) in [
            ("local_agent", 12000, 6000),
            ("redacted_share", 10000, 5000),
        ] {
            let result = f.prompt(mode, &"错".repeat(18000)).await;
            assert!(result.char_count <= total);
            let logs = result
                .prompt
                .split_once("```text\n")
                .unwrap()
                .1
                .split_once("\n```")
                .unwrap()
                .0;
            assert!(logs.contains("line-119") && logs.chars().count() <= block);
            assert!(logs.lines().all(|line| line.chars().count() <= 500));
            assert_eq!(result.log_lines_included, logs.lines().count());
            assert!(result.log_lines_included <= 60);
            assert!(result.prompt.contains("## 希望你按以下顺序回复"));
        }
    }

    #[tokio::test]
    #[serial]
    async fn tail_seeks_skips_partial_secrets_caps_lines_and_rejects_paths() {
        let f = Fixture::new();
        let mut file = File::create(f.home.join("logs/errors.log")).unwrap();
        file.write_all(b"key=").unwrap();
        file.set_len(8 * 1024 * 1024).unwrap();
        file.seek(SeekFrom::End(-262144)).unwrap();
        file.write_all(&vec![b'x'; 262144]).unwrap();
        writeln!(file, "private-fragment").unwrap();
        for n in 0..230 {
            writeln!(file, "error {n}").unwrap();
        }
        drop(file);
        let tail = f.tail("auto", None).await.unwrap();
        assert_eq!(tail.line_count, 60);
        assert_eq!(tail.display_path, "<HOME>/.hermes/logs/errors.log");
        assert!(tail.content.starts_with("error 170\n") && tail.content.ends_with("error 229"));
        assert!(tail.truncated && tail.updated_at.is_some());
        assert_eq!(f.tail("errors", Some(501)).await.unwrap().line_count, 200);
        fs::write(f.root.path().join("logs/desktop.log"), "last\n").unwrap();
        assert_eq!(f.tail("desktop", None).await.unwrap().content, "last");
        for source in ["../state.db", "/tmp/demo", "logs/agent.log", "auth.json"] {
            assert!(f.tail(source, None).await.is_err());
        }
        assert!(!f.tail("agent", None).await.unwrap().ok);
    }

    #[tokio::test]
    #[serial]
    async fn seek_never_returns_the_value_of_a_split_assignment() {
        let f = Fixture::new();
        let mut file = File::create(f.home.join("logs/errors.log")).unwrap();
        writeln!(
            file,
            "password={}private-fragment\nlast event",
            "x".repeat(300 * 1024)
        )
        .unwrap();
        drop(file);
        let tail = f.tail("errors", None).await.unwrap();
        assert!(tail.truncated);
        assert_eq!(tail.content, "last event");
        assert_eq!(tail.line_count, 1);
    }

    #[test]
    #[serial]
    fn reset_rejects_a_global_cli_home_before_creating_any_backup() {
        let tmp = TempDir::new().unwrap();
        let global = tmp.path().join("hermes");
        fs::create_dir(&global).unwrap();
        fs::write(global.join("config.yaml"), "unchanged").unwrap();
        let previous = std::env::var_os("LOCALAPPDATA");
        let allow = std::env::var_os("HERMES_DESKTOP_ALLOW_GLOBAL_HOME");
        std::env::set_var("LOCALAPPDATA", tmp.path());
        std::env::remove_var("HERMES_DESKTOP_ALLOW_GLOBAL_HOME");
        let result = reset_config(&global, &global);
        for (key, old) in [
            ("LOCALAPPDATA", previous),
            ("HERMES_DESKTOP_ALLOW_GLOBAL_HOME", allow),
        ] {
            match old {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
        assert!(result.is_err());
        assert_eq!(
            fs::read_to_string(global.join("config.yaml")).unwrap(),
            "unchanged"
        );
        assert_eq!(fs::read_dir(global).unwrap().count(), 1);
    }

    #[tokio::test]
    #[serial]
    async fn desktop_prefers_the_regular_log_and_reports_the_real_fallback_path() {
        let f = Fixture::new();
        let logs = f.root.path().join("logs");
        fs::write(logs.join("desktop-panic.log"), "panic").unwrap();
        fs::write(logs.join("desktop.log"), "normal").unwrap();
        fs::write(logs.join("unrelated.log"), "ignored").unwrap();
        for (name, content) in [("desktop.log", "normal"), ("desktop-panic.log", "panic")] {
            let tail = f.tail("desktop", None).await.unwrap();
            assert_eq!(tail.file_name, name);
            assert_eq!(tail.source, "desktop");
            assert_eq!(tail.content, content);
            let path = format!("<RUNTIME_ROOT>/logs/{name}");
            assert_eq!(tail.display_path, path);
            let shared = f.prompt("redacted_share", "").await;
            assert!(shared.prompt.contains(&path));
            assert!(!shared
                .prompt
                .contains(&format!("<HOME>/.hermes/logs/{name}")));
            fs::remove_file(logs.join(name)).unwrap();
        }
        assert!(!f.tail("auto", None).await.unwrap().ok);
    }

    #[tokio::test]
    #[serial]
    async fn auto_selects_the_latest_allowed_log_and_respects_the_path_switch() {
        use std::fs::FileTimes;
        let f = Fixture::new();
        for (name, age) in [("errors", 1), ("gateway", 2), ("agent", 3)] {
            let mut file = File::create(f.home.join(format!("logs/{name}.log"))).unwrap();
            writeln!(file, "key=private-value").unwrap();
            file.set_times(
                FileTimes::new()
                    .set_modified(UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000 + age)),
            )
            .unwrap();
        }
        let auto = f.tail("auto", Some(1)).await.unwrap();
        assert_eq!(auto.source, "gateway");
        assert_eq!(auto.content, "key=***");
        let local = read_offline_log_tail(
            f.state(),
            ReadOfflineLogTailInput {
                source: Some("agent".into()),
                max_lines: None,
                redact_paths: Some(false),
            },
        )
        .await
        .unwrap();
        assert!(
            local.display_path.contains("<email>") && !local.display_path.contains("@example.com")
        );
        assert_eq!(local.content, "key=***");
        assert!(build_external_ai_rescue_prompt(
            f.state(),
            BuildRescuePromptInput {
                mode: "raw".into(),
                frontend_error: None,
                log_lines: None
            }
        )
        .await
        .is_err());
    }

    #[tokio::test]
    #[serial]
    async fn inspect_localizes_yaml_and_invalid_utf8_without_disclosing_env_or_neighbors() {
        let f = Fixture::new();
        fs::write(
            f.home.join(".env"),
            b"DEMO_PRIVATE=opaque\0value\nSECOND=hidden\n",
        )
        .unwrap();
        let config = f.home.join("config.yaml");
        let yaml = format!(
            "{}api_key: private-key\nbad: ]\npassword: private-value\nok: 3\nother: outside\n",
            "# comment\n".repeat(40)
        );
        fs::write(&config, yaml).unwrap();
        let result = inspect_config_yaml(f.state()).await.unwrap();
        assert_eq!(
            (result.error_line, result.error_column),
            (Some(42), Some(6))
        );
        assert_eq!(result.error_context.len(), 5);
        assert!(result.error_context[2].is_error_line && !result.env_valid);
        assert_eq!(result.env_nul_key_count, 1);
        let json = serde_json::to_string(&result).unwrap();
        for leak in [
            "DEMO_PRIVATE",
            "opaque",
            "SECOND",
            "hidden",
            "private-",
            "outside",
        ] {
            assert!(!json.contains(leak));
        }
        fs::write(
            &config,
            [b"ok: 1\r\n".as_slice(), "名: ".as_bytes(), &[0xff]].concat(),
        )
        .unwrap();
        let bad = inspect_config_yaml(f.state()).await.unwrap();
        assert_eq!((bad.error_line, bad.error_column), (Some(2), Some(4)));
        fs::write(&config, "ok: valid\n").unwrap();
        let valid = inspect_config_yaml(f.state()).await.unwrap();
        assert!(valid.config_valid && valid.error_context.is_empty());
    }

    #[tokio::test]
    #[serial]
    async fn reset_preserves_backups_permissions_and_all_personal_files() {
        let f = Fixture::new();
        let config = f.home.join("config.yaml");
        let personal = [
            "state.db",
            "memory/demo",
            "skills/demo",
            ".env",
            "profiles/demo/config.yaml",
        ];
        for item in &personal {
            let path = f.home.join(item);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, [0, 1, 255]).unwrap();
        }
        fs::write(&config, [0xff, 42]).unwrap();
        let first = reset_config_yaml_with_backup(f.state()).await.unwrap();
        fs::write(&config, "edited").unwrap();
        let second = reset_config_yaml_with_backup(f.state()).await.unwrap();
        assert_ne!(first.backup_file_name, second.backup_file_name);
        assert_eq!(fs::read(&first.backup_path).unwrap(), [0xff, 42]);
        assert_eq!(fs::read(&second.backup_path).unwrap(), b"edited");
        assert_eq!(
            fs::read_to_string(&config).unwrap(),
            crate::environment::FRESH_HOME_DEFAULT_CONFIG
        );
        assert_eq!(
            second.preserved_items,
            ["state.db", "memory", "skills", ".env", "profiles"]
        );
        #[cfg(unix)]
        for path in [&config, &PathBuf::from(&first.backup_path)] {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        for item in personal {
            assert_eq!(fs::read(f.home.join(item)).unwrap(), [0, 1, 255]);
        }
        fs::remove_file(config).unwrap();
        assert!(reset_config_yaml_with_backup(f.state())
            .await
            .unwrap()
            .backup_path
            .is_empty());
        f.state().inner.lock().unwrap().hermes_home.clear();
        assert!(reset_config_yaml_with_backup(f.state()).await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial]
    async fn rejects_linked_logs_config_and_credentials() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let personal = f.home.join("state.db");
        fs::write(&personal, "private-canary").unwrap();
        symlink(&personal, f.home.join("config.yaml")).unwrap();
        symlink(&personal, f.home.join(".env")).unwrap();
        fs::hard_link(&personal, f.home.join("logs/errors.log")).unwrap();
        symlink(&personal, f.home.join("logs/gateway.log")).unwrap();
        assert!(reset_config_yaml_with_backup(f.state()).await.is_err());
        assert!(!f
            .prompt("local_agent", "")
            .await
            .prompt
            .contains("private-canary"));
        assert_eq!(fs::read_to_string(personal).unwrap(), "private-canary");
    }
}
