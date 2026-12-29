//! A separate, positive allowlist for feedback. Never enumerate the user's home,
//! load credentials, or reuse the much broader local debug export.
use super::{now_unix_ms, redact_feedback_text, runtime, AppState};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::{Cursor, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use zip::{write::SimpleFileOptions, ZipWriter};

pub(crate) const MAX_ZIP: usize = 5 * 1024 * 1024;
const MAX_SUMMARY: usize = 24 * 1024;
const ZIP_ERROR: &str = "无法生成反馈附件";

static PRIVATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)-----BEGIN [A-Z ]*PRIVATE KEY-----(?s:.*?)(?:-----END [A-Z ]*PRIVATE KEY-----|\z)"#,
        r#"|(?-u:\b)(?:fbt_|fbu_|github_pat_|sk-|gh[pousr]_|xox[bpars]-)[\w-]+|\b[0-9a-f]{32,}\b"#,
        r#"|(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}|\+\d(?:[ -]?\d){7,14}"#,
        r#"|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:\d{1,3}\.){3}\d{1,3}\b"#,
        r#"|/api/[^\s"'?#]*[?#][^\s"']*"#,
        r#"|(?:[a-z][a-z0-9+.-]*://|[a-z]:[\\/]|\\\\|<HOME>|~[\\/]"#,
        r#"|/(?:Users|home|var|tmp|etc|opt|private|Volumes|Library|Applications|System|root|usr|srv|mnt|media|run|bin|sbin|dev|proc|data|storage)/)[^\r\n"']*"#,
        r#"|(?:user(?:name)?|passwd|cookie|credential|webhook|contact|session_id|prompt|messages?|content|assistant|transcript|request_body|response_body)["']?\s*[:=][^\r\n]*"#,
    )).unwrap()
});
// Include whole identifiers in candidates: parsing the "d::" inside
// "std::io::Error" in isolation would falsely identify a valid IPv6 address.
static IPV6_CANDIDATE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)[a-z0-9_.]*:[a-z0-9_.]*:[a-z0-9_.:]*(?:%[a-z0-9_.-]+)?").unwrap()
});
static CHAT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?i)\b(?:user|assistant|system|tool|prompt|messages?|content|transcript|conversation|chat_history|request_body|response_body)\b["']?\s*[:=]"#,
        r#"|["']role["']\s*:|用户输入|助手回复"#,
    )).unwrap()
});

pub(crate) fn scrub(text: &str) -> String {
    // Handle credentials first, then IPv6 before its embedded IPv4 can be split.
    let text = redact_feedback_text(text);
    let text = IPV6_CANDIDATE.replace_all(&text, |caps: &regex::Captures<'_>| {
        let token = &caps[0];
        let addr = token
            .split('%')
            .next()
            .unwrap_or_default()
            .trim_end_matches('.');
        let valid = |s: &str| s != "::" && s.parse::<std::net::Ipv6Addr>().is_ok();
        if valid(addr) || addr.split_once(':').is_some_and(|(_, tail)| valid(tail)) {
            "[已隐藏]".to_owned()
        } else {
            token.to_owned()
        }
    });
    PRIVATE.replace_all(&text, "[已隐藏]").into_owned()
}

fn bounded(text: &str, limit: usize) -> &str {
    &text[..text.floor_char_boundary(limit.min(text.len()))]
}

fn log_text(text: &str) -> String {
    // Drop structured payload lines instead of attempting to sanitize chat data.
    static LOG_PREFIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^\[?(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|info|warn|error|debug|trace)\b").unwrap()
    });
    let mut in_payload = false;
    let mut filtered = String::new();
    for line in text.lines() {
        if CHAT.is_match(line) {
            in_payload = true;
            continue;
        }
        if in_payload && !LOG_PREFIX.is_match(line) {
            continue;
        }
        in_payload = false;
        filtered.push_str(line);
        filtered.push('\n');
    }
    scrub(filtered.trim_end())
}

#[derive(Deserialize)]
pub(crate) struct DebugEntry {
    level: String,
    #[serde(rename = "type")]
    kind: String,
    summary: String,
}

pub(crate) struct Capture {
    home: PathBuf,
    mode: &'static str,
    running: bool,
    restarting: bool,
    connected: bool,
    error: String,
}

impl Capture {
    pub(crate) fn from_state(state: &AppState) -> Result<Self, String> {
        let inner = state.inner.lock().map_err(|_| "无法读取桌面状态")?;
        let home = crate::commands::profiles::profile_hermes_home(
            &inner.hermes_home_base,
            &inner.current_profile,
        );
        let active = crate::profile_name::is_valid_profile_name(&inner.current_profile)
            && home == Path::new(&inner.hermes_home);
        Ok(Self {
            home: if active { home } else { PathBuf::new() },
            mode: inner.connection_mode.as_str(),
            running: inner.dashboard_handle.is_some(),
            restarting: inner.dashboard_restart_in_flight,
            connected: inner.gateway_links.is_live(),
            error: inner.last_runtime_error.clone().unwrap_or_default(),
        })
    }

    pub(crate) fn prepare(self, debug: Vec<DebugEntry>) -> Bundle {
        let root = runtime::runtime_root();
        self.build(&root, &runtime::smoke_output::last_failure_output(), debug)
    }

    fn build(self, root: &Path, smoke: &str, debug: Vec<DebugEntry>) -> Bundle {
        // Reading the record directly avoids runtime discovery, executable hashing
        // and legacy record migration while the kernel may be down.
        let record = read_source(root, &["current.json"], 64 * 1024, false)
            .and_then(|s| serde_json::from_str::<runtime::RuntimeInstallRecord>(&s).ok());
        let version = record
            .as_ref()
            .filter(|_| self.mode == "managed")
            .map(|r| r.kernel_version.as_str())
            .filter(|s| valid_version(s))
            .unwrap_or("unknown");
        let manifest = json!({
            "app_version": env!("CARGO_PKG_VERSION"), "core_version": version,
            "os": std::env::consts::OS, "arch": std::env::consts::ARCH,
            "install_kind": if runtime::portable_mode_active() { "portable" } else { "installer" },
            "connection_mode": self.mode, "generated_at": now_unix_ms(),
        });
        let desktop = json!({"running": self.running, "restarting": self.restarting,
            "gateway_connected": self.connected});
        let runtime_info = json!({"installed": record.is_some(), "kernel_version": version,
            "revision": record.map(|r| r.runtime_revision)});
        let error = log_text(bounded(&self.error, 32 * 1024));
        let mut summary = json!({"manifest": manifest, "desktop_state": desktop, "runtime_info": runtime_info,
            "last_runtime_error": bounded(&error, 2048), "frontend": []});
        let mut recent = Vec::new();
        for entry in debug
            .into_iter()
            .rev()
            .filter(|e| {
                matches!(e.level.as_str(), "error" | "warn")
                    && matches!(
                        e.kind.as_str(),
                        "rest" | "gateway" | "backend" | "console" | "exception"
                    )
            })
            .take(30)
        {
            let text = log_text(bounded(&entry.summary, 2048));
            if !text.is_empty() {
                recent.push(json!({"level": entry.level, "type": entry.kind, "summary": bounded(&text, 480)}));
            }
        }
        recent.reverse();
        summary["frontend"] = Value::Array(recent);
        trim_frontend(&mut summary);
        let mut bundle = Bundle {
            summary,
            entries: Vec::new(),
            warnings: Vec::new(),
        };
        for (key, name) in [
            ("manifest", "manifest"),
            ("desktop_state", "desktop-state"),
            ("runtime_info", "runtime-info"),
            ("last_runtime_error", "last-runtime-error"),
            ("frontend", "frontend-debug-bus"),
        ] {
            bundle.add(
                &format!("diagnostics/{name}.json"),
                bundle.summary[key].to_string(),
                true,
            );
        }
        if !smoke.is_empty() {
            let tail = if smoke.len() > 128 * 1024 {
                smoke[smoke.ceil_char_boundary(smoke.len() - 128 * 1024)..]
                    .split_once('\n')
                    .map_or("", |(_, rest)| rest)
            } else {
                smoke
            };
            bundle.add(
                "smoke-check.txt",
                bounded(&log_text(tail), 128 * 1024).to_owned(),
                true,
            );
        }
        bundle.add_log(root, "desktop-panic.log", 256 * 1024);
        if self.home.is_absolute() && self.mode != "remote" {
            for name in ["errors.log", "gateway.log", "gateway-watchdog.log"] {
                bundle.add_log(&self.home, name, 512 * 1024);
            }
            if let Some(config) = read_source(&self.home, &["config.yaml"], 256 * 1024, false) {
                // Custom keys and multiline scalars can both contain secrets.
                // Retain only the shape of known configuration sections.
                if let Ok(Value::Object(map)) = serde_yaml::from_str::<Value>(&config) {
                    let keys = [
                        "model",
                        "providers",
                        "platforms",
                        "agent",
                        "tools",
                        "toolsets",
                        "terminal",
                        "memory",
                        "gateway",
                        "display",
                        "auxiliary",
                        "compression",
                        "security",
                        "approvals",
                        "tts",
                    ];
                    let sections = keys
                        .iter()
                        .filter(|k| map.contains_key(**k))
                        .map(|k| format!("{k}: [已隐藏]"))
                        .collect::<Vec<_>>()
                        .join("\n");
                    bundle.add("config.yaml.redacted.txt", sections, false);
                }
            }
            if let Some(env) = read_source(&self.home, &[".env"], 128 * 1024, false) {
                let mut names = Vec::new();
                for item in dotenvy::from_read_iter(env.as_bytes()) {
                    let Ok((key, _)) = item else { break };
                    if key.len() <= 80
                        && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    {
                        names.push(key);
                    }
                }
                bundle.add(".env.keys.txt", scrub(&names.join("\n")), false);
            }
        } else {
            bundle
                .warnings
                .push("没有可用的本机活动档案，仅收集桌面诊断。".into());
        }
        bundle
    }
}

fn trim_frontend(summary: &mut Value) {
    while summary.to_string().len() > MAX_SUMMARY {
        let Some(entries) = summary["frontend"].as_array_mut().filter(|a| !a.is_empty()) else {
            break;
        };
        entries.remove(0);
    }
}

fn valid_version(value: &str) -> bool {
    let raw = value.strip_prefix('v').unwrap_or(value);
    raw.len() <= 32
        && raw.as_bytes().first().is_some_and(u8::is_ascii_digit)
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".+-_".contains(&b))
}

fn read_source(root: &Path, parts: &[&str], limit: u64, tail: bool) -> Option<String> {
    if !root.is_absolute()
        || root.is_symlink()
        || root
            .parent()
            .is_some_and(|p| p.ends_with("profiles") && p.is_symlink())
        || parts.is_empty()
    {
        return None;
    }
    // Windows canonicalization returns a verbatim path. Push native components
    // on both sides so separators never depend on verbatim path normalization.
    let mut path = root.to_owned();
    let mut canonical = fs::canonicalize(root).ok()?;
    for &part in parts {
        if matches!(part, "" | "." | "..") || part.contains(['/', '\\', ':']) {
            return None;
        }
        path.push(part);
        canonical.push(part);
    }
    let expected = fs::symlink_metadata(&path).ok()?;
    if path.parent()?.is_symlink()
        || !expected.is_file()
        || fs::canonicalize(&path).ok()? != canonical
    {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut file = options.open(path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() != 1 || meta.dev() != expected.dev() || meta.ino() != expected.ino() {
            return None;
        }
    }
    let truncated = meta.len() > limit;
    if truncated {
        if !tail {
            return None;
        }
        file.seek(SeekFrom::End(-(limit as i64))).ok()?;
    }
    let mut bytes = Vec::new();
    file.take(limit).read_to_end(&mut bytes).ok()?;
    // A partial first line may have lost the key identifying a secret.
    let start = if truncated {
        bytes.iter().position(|b| *b == b'\n')? + 1
    } else {
        0
    };
    Some(String::from_utf8_lossy(&bytes[start..]).into_owned())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    id: String,
    name: String,
    size_bytes: usize,
    default_selected: bool,
    #[serde(skip)]
    text: String,
}

pub(crate) struct Bundle {
    pub(crate) summary: Value,
    pub(crate) entries: Vec<Entry>,
    pub(crate) warnings: Vec<String>,
}

impl Bundle {
    pub(crate) fn add(&mut self, name: &str, text: String, default_selected: bool) {
        if !text.is_empty() {
            self.entries.push(Entry {
                id: name.into(),
                name: name.into(),
                size_bytes: text.len(),
                default_selected,
                text,
            });
        }
    }

    fn add_log(&mut self, root: &Path, name: &str, limit: u64) {
        if let Some(contents) = read_source(root, &["logs", name], limit, true) {
            self.add(
                name,
                bounded(&log_text(&contents), limit as usize).to_owned(),
                true,
            );
        } else if root.join("logs").join(name).exists() {
            self.warnings.push(format!("已跳过无法安全读取的 {name}"));
        }
    }

    pub(crate) fn defaults(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter(|f| f.default_selected)
            .map(|f| f.id.clone())
            .collect()
    }

    // Paths and content always come from this immutable snapshot, never IPC.
    pub(crate) fn zip(
        &self,
        selected: &[String],
        local_report: Option<Value>,
    ) -> Result<Vec<u8>, String> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let mut write = |name: &str, text: &str| -> Result<(), String> {
            zip.start_file(
                name,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
            )
            .map_err(|_| ZIP_ERROR)?;
            zip.write_all(text.as_bytes()).map_err(|_| ZIP_ERROR.into())
        };
        if let Some(report) = local_report {
            write("feedback.json", &report.to_string())?;
        } else if selected.is_empty() {
            return Err("请选择附件文件或取消附加诊断包".into());
        }
        let mut count = 0;
        for file in &self.entries {
            if selected.contains(&file.id) {
                write(&file.name, &file.text)?;
                count += 1;
            }
        }
        if count != selected.len() {
            return Err("诊断文件选择无效，请重新预览".into());
        }
        let bytes = zip.finish().map_err(|_| ZIP_ERROR)?.into_inner();
        if bytes.len() > MAX_ZIP {
            return Err("诊断附件超过 5 MiB，请减少文件".into());
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn capture(home: PathBuf) -> Capture {
        Capture {
            home,
            mode: "managed",
            running: false,
            restarting: false,
            connected: false,
            error: format!(
                "failed username=alice\n{}\n/Users/alice/folder",
                "错".repeat(4000)
            ),
        }
    }

    #[test]
    fn reads_all_four_logs_from_canonical_roots() {
        let temp = TempDir::new().unwrap();
        // On Windows canonicalize returns a verbatim path. Build the fixture
        // with native components so it doesn't share a separator bug with the reader.
        let root = fs::canonicalize(temp.path()).unwrap();
        let home = root.join("profiles").join("active");
        let names = [
            "desktop-panic.log",
            "errors.log",
            "gateway.log",
            "gateway-watchdog.log",
        ];
        for name in names {
            let logs = if name == "desktop-panic.log" {
                &root
            } else {
                &home
            }
            .join("logs");
            fs::create_dir_all(&logs).unwrap();
            fs::write(logs.join(name), format!("WARN {name}")).unwrap();
        }
        let bundle = capture(home).build(&root, "", vec![]);
        assert!(bundle.warnings.is_empty(), "{:?}", bundle.warnings);
        let bytes = bundle.zip(&bundle.defaults(), None).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        for name in names {
            let mut line = String::new();
            zip.by_name(name)
                .unwrap()
                .read_to_string(&mut line)
                .unwrap();
            assert_eq!(line, format!("WARN {name}"));
        }
    }

    #[test]
    fn source_rejects_separators_and_traversal_in_a_single_component() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("logs")).unwrap();
        fs::write(root.join("logs").join("errors.log"), "unreviewed").unwrap();
        for part in [
            "logs/errors.log",
            r"logs\errors.log",
            "../logs/errors.log",
            ".",
            "..",
            "",
        ] {
            assert!(read_source(root, &[part], 1024, true).is_none(), "{part}");
        }
        for part in ["", ".", "..", "/logs", r"C:\logs"] {
            assert!(read_source(root, &["logs", part, "errors.log"], 1024, true).is_none());
        }
    }

    #[test]
    fn keeps_routes_protocols_and_embedded_sk_words_in_diagnostics() {
        for safe in [
            "disk-space",
            "task-scheduler",
            "macOS/Windows",
            "HTTP/1.1",
            "GET /api/sessions -> 500",
            "2026-12-30T06:00:00Z",
            "std::io::Error",
        ] {
            assert_eq!(log_text(safe), safe);
        }
    }

    #[test]
    fn masks_cloud_paths_endpoints_and_keys() {
        for sensitive in [
            "~/private-file",
            "/Users/alice/private-file",
            "/home/alice/private-file",
            "/var/log/private-file",
            "/tmp/private-file",
            "/etc/private-file",
            "/opt/private-file",
            "/private/tmp/private-file",
            "/Volumes/Disk Name/private-file",
            "<HOME>/private-file",
            r"C:\Program Files\private-file",
            "D:/private-file",
            r"\\server\share\private-file",
            "https://example.org/private-file",
            "wss://example.org/private-file",
            "/api/sessions?name=private-file",
            "sk-private-key",
            "fbt_private",
            "fbu_private",
            "github_pat_private",
            "ghp_private",
            "xoxb-private",
        ] {
            assert_eq!(scrub(sensitive), "[已隐藏]", "{sensitive}");
        }
    }

    #[test]
    fn masks_bare_ipv6_including_scoped_and_ipv4_mapped_addresses() {
        for addr in [
            "2001:db8:1234:ABCD:1:2:3:4",
            "2001:db8::1",
            "fd00:abcd::",
            "::1",
            "fe80::1234%en0",
            "::ffff:192.0.2.7",
        ] {
            assert_eq!(
                scrub(&format!("peer={addr} closed")),
                "peer=[已隐藏] closed"
            );
            assert_eq!(scrub(&format!("[{addr}]:9120")), "[[已隐藏]]:9120");
        }
    }

    #[test]
    fn oversized_summary_stops_when_the_last_frontend_entry_is_removed() {
        let mut summary = json!({"other": "x".repeat(MAX_SUMMARY), "frontend": ["first"]});
        trim_frontend(&mut summary);
        assert_eq!(summary["frontend"], json!([]));
    }

    #[test]
    fn allowlist_masks_active_profile_and_rejects_other_files_and_paths() {
        let temp = TempDir::new().unwrap();
        let root = temp.path();
        let home = root.join("profiles/active");
        for path in [
            root.join("logs"),
            root.join("profiles/other/logs"),
            home.join("logs"),
        ] {
            fs::create_dir_all(path).unwrap();
        }
        for path in [
            "logs/gateway.log",
            "profiles/other/logs/errors.log",
            "profiles/active/auth.json",
            "profiles/active/.anthropic_oauth.json",
            "profiles/active/logs/chat.log",
            "profiles/active/session.jsonl",
        ] {
            fs::write(root.join(path), "excluded-text").unwrap();
        }
        fs::write(root.join("logs/desktop-panic.log"), "desktop panic").unwrap();
        fs::write(home.join("logs/errors.log"),"active error\nfoo@example.com 13812345678\npath C:\\Users\\alice\\secret.txt\n/home/alice/work\nBearer fake-secret\napi_key: abcdefgh\nfbt_12345678\n{\"role\":\"user\",\"content\":\"excluded-text\"}").unwrap();
        fs::write(
            home.join("config.yaml"),
            "model:\n  api_key: fake-secret\n  name: excluded-text\n",
        )
        .unwrap();
        fs::write(
            home.join(".env"),
            "API_KEY=excluded-text\nOTHER_KEY='fake-secret'\n",
        )
        .unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(home.join("auth.json"), home.join("logs/gateway.log")).unwrap();
        let debug = (0..38)
            .map(|i| DebugEntry {
                level: "warn".into(),
                kind: "rest".into(),
                summary: format!("error #{i} {}", "中".repeat(512)),
            })
            .collect();
        let bundle = capture(home).build(root, "smoke test", debug);
        let summary = bundle.summary.to_string();
        assert!(summary.len() <= MAX_SUMMARY && !summary.contains("alice"));
        assert_eq!(bundle.summary["frontend"].as_array().unwrap().len(), 30);
        assert!(bundle.summary["frontend"][0]["summary"]
            .as_str()
            .unwrap()
            .starts_with("error #8 "));
        assert!(
            (2046..=2048).contains(&bundle.summary["last_runtime_error"].as_str().unwrap().len())
        );
        let all = bundle
            .entries
            .iter()
            .map(|e| e.id.clone())
            .collect::<Vec<_>>();
        assert!(all.contains(&"errors.log".into()) && all.contains(&"desktop-panic.log".into()));
        assert!(!all.contains(&"gateway.log".into()));
        assert!(!bundle.defaults().contains(&".env.keys.txt".into()));
        assert!(bundle.zip(&["../auth.json".into()], None).is_err());
        let bytes = bundle.zip(&all, None).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let mut text = String::new();
        for i in 0..zip.len() {
            let mut file = zip.by_index(i).unwrap();
            assert!(!["profiles", "auth.json", "anthropic", "chat.log"]
                .iter()
                .any(|s| file.name().contains(s)));
            file.read_to_string(&mut text).unwrap();
        }
        for secret in [
            "excluded-text",
            "foo@example.com",
            "13812345678",
            "alice",
            "secret.txt",
            "abcdefgh",
            "fake-secret",
            "fbt_12345678",
        ] {
            assert!(!text.contains(secret), "leaked {secret}");
        }
        for expected in [
            "smoke test",
            "active error",
            "desktop panic",
            "API_KEY",
            "OTHER_KEY",
            "model:",
        ] {
            assert!(text.contains(expected), "missing {expected}");
        }
    }

    #[test]
    fn drops_multiline_payloads_without_losing_later_events() {
        let redacted = log_text(
            "ERROR gateway failed\nmessages: [\n  private chat content\n]\nWARN retrying\nAuthorization: Bearer AA+/secret",
        );
        assert!(redacted.contains("gateway failed") && redacted.contains("retrying"));
        assert!(
            !redacted.contains("private")
                && !redacted.contains("AA+")
                && !redacted.contains("secret")
        );
    }

    #[test]
    fn reads_only_complete_tail_lines_and_rejects_oversize_zip() {
        let root = TempDir::new().unwrap();
        fs::write(
            root.path().join("example"),
            "api_key=truncatedsecret\nlast line",
        )
        .unwrap();
        assert_eq!(
            read_source(root.path(), &["example"], 18, true).unwrap(),
            "last line"
        );
        let mut bundle = capture(PathBuf::new()).build(root.path(), "", vec![]);
        let mut noise = vec![0; MAX_ZIP + 1024 * 128];
        getrandom::fill(&mut noise).unwrap();
        use base64::Engine;
        bundle.add(
            "errors.log",
            base64::engine::general_purpose::STANDARD.encode(noise),
            true,
        );
        assert!(bundle
            .zip(&bundle.defaults(), None)
            .unwrap_err()
            .contains("5 MiB"));
    }
}
