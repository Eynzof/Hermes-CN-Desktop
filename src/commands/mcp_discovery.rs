//! Read-only local MCP server auto-discovery & user-confirmed resolution.
//!
//! Security & privacy boundaries:
//! - Strictly read-only: NEVER creates or modifies any scanned config file.
//! - Secret-safe preview (`discover_local_mcp_servers`): masks sensitive env vars,
//!   HTTP headers, URL query parameters / userinfo, and CLI flag values; NEVER
//!   returns raw secrets or caches raw secrets in memory.
//! - Explicit resolution (`resolve_discovered_mcp_servers`): invoked ONLY when
//!   the user confirms selected server IDs in the import modal, returning full
//!   payloads only for the requested IDs.
//! - Respects ConnectionMode (disabled in Remote mode) and Enterprise isolated
//!   single-profile mode / managed policy (never reads personal host `~/.hermes`
//!   or personal host configs under isolation).

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsStr;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::connection::ConnectionMode;
use crate::environment::now_ms;
use crate::error::AppError;
use crate::probe_cache::ProbeCache;
use crate::state::{AppState, AppStateInner};

const MCP_DISCOVERY_CACHE_TTL: Duration = Duration::from_secs(20);
const MAX_JSON_CONFIG_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_TEXT_CONFIG_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_TOML_NESTING_DEPTH: usize = 32;

fn mcp_discovery_cache() -> &'static ProbeCache<DiscoverLocalMcpResult> {
    static CACHE: OnceLock<ProbeCache<DiscoverLocalMcpResult>> = OnceLock::new();
    CACHE.get_or_init(|| ProbeCache::new(MCP_DISCOVERY_CACHE_TTL))
}

#[allow(dead_code)]
pub fn invalidate_mcp_discovery_cache() {
    mcp_discovery_cache().invalidate_all();
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "lowercase")]
pub enum DiscoveredMcpTransport {
    Stdio,
    Http,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpEnvPreview {
    pub key: String,
    pub sensitive: bool,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredMcpServerPreview {
    pub id: String,
    pub name: String,
    pub source_tool: String,
    pub source_tools: Vec<String>,
    pub source_path: String,
    pub transport: DiscoveredMcpTransport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<String>,
    #[serde(default)]
    pub env_keys: Vec<DiscoveredMcpEnvPreview>,
    #[serde(default)]
    pub header_keys: Vec<DiscoveredMcpEnvPreview>,
    #[serde(default)]
    pub has_unsupported_custom_headers: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverLocalMcpResult {
    pub enabled: bool,
    pub isolated: bool,
    pub generated_at_ms: u64,
    pub servers: Vec<DiscoveredMcpServerPreview>,
    pub warnings: Vec<String>,
}

impl DiscoverLocalMcpResult {
    fn disabled(isolated: bool) -> Self {
        Self {
            enabled: false,
            isolated,
            generated_at_ms: now_ms(),
            servers: Vec::new(),
            warnings: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedMcpServerPayload {
    pub id: String,
    pub name: String,
    pub source_tool: String,
    pub transport: DiscoveredMcpTransport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bearer_token: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolveDiscoveredMcpResult {
    pub servers: Vec<ResolvedMcpServerPayload>,
    pub missing_ids: Vec<String>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ScanContext {
    pub home_dir: PathBuf,
    pub claude_desktop_config: Option<PathBuf>,
    pub codex_home: Option<PathBuf>,
    pub gemini_home: Option<PathBuf>,
    pub claude_config_dir: Option<PathBuf>,
    pub active_hermes_home: Option<PathBuf>,
    pub hermes_home_base: Option<PathBuf>,
    pub allow_hermes_cli: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RawMcpServer {
    name: String,
    transport: DiscoveredMcpTransport,
    command: Option<String>,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    url: Option<String>,
    headers: BTreeMap<String, String>,
    auth: Option<String>,
    bearer_token_env_var: Option<String>,
    env_http_headers: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
struct CollectedCandidate {
    id: String,
    priority: usize,
    source_tool: String,
    source_tools: Vec<String>,
    source_path: String,
    raw: RawMcpServer,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
struct DedupKey {
    name: String,
    transport: DiscoveredMcpTransport,
    command: Option<String>,
    args: Vec<String>,
    env: Vec<(String, String)>,
    url: Option<String>,
    headers: Vec<(String, String)>,
    auth: Option<String>,
    bearer_token_env_var: Option<String>,
    env_http_headers: Vec<(String, String)>,
}

impl RawMcpServer {
    fn dedup_key(&self) -> DedupKey {
        DedupKey {
            name: self.name.clone(),
            transport: self.transport,
            command: self.command.clone(),
            args: self.args.clone(),
            env: self
                .env
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            url: self.url.clone(),
            headers: self
                .headers
                .iter()
                .map(|(k, v)| (k.to_ascii_lowercase(), v.clone()))
                .collect(),
            auth: self.auth.clone(),
            bearer_token_env_var: self.bearer_token_env_var.clone(),
            env_http_headers: self
                .env_http_headers
                .iter()
                .map(|(k, v)| (k.to_ascii_lowercase(), v.clone()))
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum SourceFormat {
    Json,
    Toml,
    Yaml,
}

#[derive(Debug, Clone)]
struct ScanSource {
    source_id: &'static str,
    source_tool: &'static str,
    source_path_label: &'static str,
    file_path: PathBuf,
    format: SourceFormat,
    priority: usize,
}

// ── Path & Isolation Guards ──────────────────────────────────────────────────

fn is_safe_local_abs_path(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let raw = path.to_string_lossy();
    !(raw.starts_with(r"\\") || raw.starts_with("//"))
}

fn sanitize_env_dir(raw: Option<&OsStr>) -> Option<PathBuf> {
    let trimmed = raw?.to_string_lossy().trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    is_safe_local_abs_path(&path).then_some(path)
}

fn normalize_for_compare(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

fn same_path(a: &Path, b: &Path) -> bool {
    normalize_for_compare(a) == normalize_for_compare(b)
}

fn default_claude_desktop_config(home: &Path) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        Some(
            home.join("Library")
                .join("Application Support")
                .join("Claude")
                .join("claude_desktop_config.json"),
        )
    }
    #[cfg(target_os = "windows")]
    {
        let _ = home;
        sanitize_env_dir(std::env::var_os("APPDATA").as_deref())
            .map(|dir| dir.join("Claude").join("claude_desktop_config.json"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let base = sanitize_env_dir(std::env::var_os("XDG_CONFIG_HOME").as_deref())
            .unwrap_or_else(|| home.join(".config"));
        Some(base.join("Claude").join("claude_desktop_config.json"))
    }
}

fn is_enterprise_isolated(inner: &AppStateInner) -> bool {
    !crate::commands::profiles::allows_named_profiles(inner)
        || crate::process::managed_env::isolated_home().is_ok_and(|home| home.is_some())
}

fn build_host_scan_context(
    active_hermes_home: Option<String>,
    hermes_home_base: Option<String>,
    allow_hermes_cli: bool,
) -> Option<ScanContext> {
    let home_dir = dirs::home_dir()?;
    let claude_desktop_config = default_claude_desktop_config(&home_dir);
    Some(ScanContext {
        home_dir,
        claude_desktop_config,
        codex_home: sanitize_env_dir(std::env::var_os("CODEX_HOME").as_deref()),
        gemini_home: sanitize_env_dir(std::env::var_os("GEMINI_CLI_HOME").as_deref()),
        claude_config_dir: sanitize_env_dir(std::env::var_os("CLAUDE_CONFIG_DIR").as_deref()),
        active_hermes_home: active_hermes_home
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from),
        hermes_home_base: hermes_home_base
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from),
        allow_hermes_cli,
    })
}

fn build_sources(ctx: &ScanContext) -> Vec<ScanSource> {
    let mut sources = Vec::new();
    let mut seen_paths = HashSet::new();

    let mut push_source = |source: ScanSource| {
        let key = normalize_for_compare(&source.file_path);
        if seen_paths.insert(key) {
            sources.push(source);
        }
    };

    // 1. Claude Code: ~/.claude.json (+ optional $CLAUDE_CONFIG_DIR/.claude.json)
    push_source(ScanSource {
        source_id: "claude-code",
        source_tool: "Claude Code",
        source_path_label: "~/.claude.json",
        file_path: ctx.home_dir.join(".claude.json"),
        format: SourceFormat::Json,
        priority: 0,
    });
    if let Some(dir) = &ctx.claude_config_dir {
        push_source(ScanSource {
            source_id: "claude-code-env",
            source_tool: "Claude Code",
            source_path_label: "$CLAUDE_CONFIG_DIR/.claude.json",
            file_path: dir.join(".claude.json"),
            format: SourceFormat::Json,
            priority: 1,
        });
    }

    // 2. Claude Desktop
    if let Some(path) = &ctx.claude_desktop_config {
        push_source(ScanSource {
            source_id: "claude-desktop",
            source_tool: "Claude Desktop",
            source_path_label: "claude_desktop_config.json",
            file_path: path.clone(),
            format: SourceFormat::Json,
            priority: 2,
        });
    }

    // 3. Cursor: ~/.cursor/mcp.json
    push_source(ScanSource {
        source_id: "cursor",
        source_tool: "Cursor",
        source_path_label: "~/.cursor/mcp.json",
        file_path: ctx.home_dir.join(".cursor").join("mcp.json"),
        format: SourceFormat::Json,
        priority: 3,
    });

    // 4. Codex CLI: ~/.codex/config.toml (or $CODEX_HOME/config.toml)
    let codex_dir = ctx
        .codex_home
        .clone()
        .unwrap_or_else(|| ctx.home_dir.join(".codex"));
    push_source(ScanSource {
        source_id: "codex",
        source_tool: "Codex",
        source_path_label: "~/.codex/config.toml",
        file_path: codex_dir.join("config.toml"),
        format: SourceFormat::Toml,
        priority: 4,
    });

    // 5. Gemini CLI / Antigravity: ~/.gemini/settings.json (+ antigravity/mcp_config.json)
    // Gemini CLI treats GEMINI_CLI_HOME as a home root ($GEMINI_CLI_HOME/.gemini/settings.json),
    // while some setups point it directly at the config dir ($GEMINI_CLI_HOME/settings.json).
    if let Some(custom_gemini) = &ctx.gemini_home {
        push_source(ScanSource {
            source_id: "gemini",
            source_tool: "Gemini",
            source_path_label: "$GEMINI_CLI_HOME/.gemini/settings.json",
            file_path: custom_gemini.join(".gemini").join("settings.json"),
            format: SourceFormat::Json,
            priority: 5,
        });
        push_source(ScanSource {
            source_id: "gemini-direct",
            source_tool: "Gemini",
            source_path_label: "$GEMINI_CLI_HOME/settings.json",
            file_path: custom_gemini.join("settings.json"),
            format: SourceFormat::Json,
            priority: 6,
        });
        push_source(ScanSource {
            source_id: "antigravity",
            source_tool: "Antigravity",
            source_path_label: "$GEMINI_CLI_HOME/.gemini/antigravity/mcp_config.json",
            file_path: custom_gemini
                .join(".gemini")
                .join("antigravity")
                .join("mcp_config.json"),
            format: SourceFormat::Json,
            priority: 7,
        });
        push_source(ScanSource {
            source_id: "antigravity-direct",
            source_tool: "Antigravity",
            source_path_label: "$GEMINI_CLI_HOME/antigravity/mcp_config.json",
            file_path: custom_gemini.join("antigravity").join("mcp_config.json"),
            format: SourceFormat::Json,
            priority: 8,
        });
    } else {
        let gemini_dir = ctx.home_dir.join(".gemini");
        push_source(ScanSource {
            source_id: "gemini",
            source_tool: "Gemini",
            source_path_label: "~/.gemini/settings.json",
            file_path: gemini_dir.join("settings.json"),
            format: SourceFormat::Json,
            priority: 5,
        });
        push_source(ScanSource {
            source_id: "antigravity",
            source_tool: "Antigravity",
            source_path_label: "~/.gemini/antigravity/mcp_config.json",
            file_path: gemini_dir.join("antigravity").join("mcp_config.json"),
            format: SourceFormat::Json,
            priority: 6,
        });
    }

    // 6. Local Hermes CLI: ~/.hermes/config.yaml
    // Strictly excluded when ~/.hermes IS the active managed profile/base home
    // or when Enterprise managed policy / isolated mode forbids reading it.
    if ctx.allow_hermes_cli {
        let local_hermes_dir = ctx.home_dir.join(".hermes");
        let matches_active = ctx
            .active_hermes_home
            .as_deref()
            .is_some_and(|active| same_path(&local_hermes_dir, active));
        let matches_base = ctx
            .hermes_home_base
            .as_deref()
            .is_some_and(|base| same_path(&local_hermes_dir, base));
        if !matches_active && !matches_base {
            push_source(ScanSource {
                source_id: "hermes-cli",
                source_tool: "本地 Hermes",
                source_path_label: "~/.hermes/config.yaml",
                file_path: local_hermes_dir.join("config.yaml"),
                format: SourceFormat::Yaml,
                priority: 9,
            });
        }
    }

    sources
}

// ── Secret Detection & Masking ───────────────────────────────────────────────

fn is_sensitive_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    [
        "KEY",
        "TOKEN",
        "SECRET",
        "PASS",
        "AUTH",
        "COOKIE",
        "BEARER",
        "CREDENTIAL",
        "PRIVATE",
        "APIKEY",
        "PWD",
        "SESSION",
        "SIG",
    ]
    .iter()
    .any(|needle| upper.contains(needle))
}

fn looks_like_secret_value(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    [
        "sk-",
        "ghp_",
        "gho_",
        "ghu_",
        "ghs_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "xoxa-",
        "xoxr-",
        "eyj",
        "aiza",
        "akia",
        "bearer ",
        "basic ",
        "npm_",
        "hf_",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

fn truncate_preview_value(value: &str) -> String {
    let single_line = value.replace(['\r', '\n'], " ");
    let trimmed = single_line.trim();
    if trimmed.is_empty() {
        return "(空)".to_string();
    }
    let mut chars = trimmed.chars();
    let prefix: String = chars.by_ref().take(24).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

fn mask_kv_preview(key: &str, value: &str) -> DiscoveredMcpEnvPreview {
    if is_sensitive_key(key)
        || looks_like_secret_value(value)
        || (value.contains("://") && mask_url_for_preview(value) != value)
    {
        DiscoveredMcpEnvPreview {
            key: key.to_string(),
            sensitive: true,
            preview: "已脱敏".to_string(),
        }
    } else {
        DiscoveredMcpEnvPreview {
            key: key.to_string(),
            sensitive: false,
            preview: truncate_preview_value(value),
        }
    }
}

fn mask_fragment_for_preview(fragment: &str) -> String {
    if fragment.contains('=') {
        return fragment
            .split('&')
            .map(|part| match part.split_once('=') {
                Some((k, _)) if !k.is_empty() => format!("{k}=***"),
                _ => "***".to_string(),
            })
            .collect::<Vec<_>>()
            .join("&");
    }
    if looks_like_secret_value(fragment) {
        return "***".to_string();
    }
    fragment.to_string()
}

fn mask_unparseable_url_for_preview(raw_url: &str) -> String {
    // Strip userinfo before '@' inside the authority portion (between "://" and first / ? #).
    let authority_sanitized = if let Some(scheme_pos) = raw_url.find("://") {
        let auth_start = scheme_pos + 3;
        let rest = &raw_url[auth_start..];
        let auth_end_rel = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..auth_end_rel];
        if let Some(at_pos) = authority.rfind('@') {
            format!("{}***@{}", &raw_url[..auth_start], &rest[at_pos + 1..])
        } else {
            raw_url.to_string()
        }
    } else {
        raw_url.to_string()
    };

    if let Some((prefix, _)) = authority_sanitized.split_once('?') {
        return format!("{prefix}?***");
    }
    if let Some((prefix, frag)) = authority_sanitized.split_once('#') {
        return format!("{prefix}#{}", mask_fragment_for_preview(frag));
    }
    authority_sanitized
}

fn mask_url_for_preview(raw_url: &str) -> String {
    let Ok(mut parsed) = url::Url::parse(raw_url) else {
        return mask_unparseable_url_for_preview(raw_url);
    };

    if !parsed.username().is_empty() {
        let _ = parsed.set_username("***");
    }
    if parsed.password().is_some() {
        let _ = parsed.set_password(Some("***"));
    }

    let query_pairs: Vec<(String, String)> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let masked_fragment = parsed.fragment().map(mask_fragment_for_preview);

    parsed.set_query(None);
    parsed.set_fragment(None);
    let mut out = parsed.to_string();

    if !query_pairs.is_empty() {
        out.push('?');
        for (idx, (k, v)) in query_pairs.iter().enumerate() {
            if idx > 0 {
                out.push('&');
            }
            out.push_str(&urlencoding::encode(k));
            out.push('=');
            if is_sensitive_key(k) || looks_like_secret_value(v) {
                out.push_str("***");
            } else {
                out.push_str(&urlencoding::encode(v));
            }
        }
    }
    if let Some(frag) = masked_fragment {
        out.push('#');
        out.push_str(&frag);
    }
    out
}

#[derive(Clone, Copy)]
enum NextArgMask {
    None,
    Always,
    Header,
    Env,
}

fn mask_header_arg_value(val: &str) -> String {
    match val.split_once(':') {
        Some((name, _)) if !name.trim().is_empty() => format!("{}: ***", name.trim()),
        _ => "***".to_string(),
    }
}

fn mask_kv_arg_value(val: &str) -> String {
    if let Some((k, v)) = val.split_once('=') {
        let key = k.trim();
        if !key.is_empty() && !key.contains("://") && !key.contains(' ') {
            if is_sensitive_key(key)
                || looks_like_secret_value(v)
                || (v.contains("://") && mask_url_for_preview(v) != v)
            {
                return format!("{k}=***");
            }
            if v.contains("://") {
                return format!("{k}={}", mask_url_for_preview(v));
            }
            return val.to_string();
        }
    }
    if val.contains("://") {
        return mask_url_for_preview(val);
    }
    if looks_like_secret_value(val) {
        return "***".to_string();
    }
    val.to_string()
}

fn has_scheme_before_eq(arg: &str) -> bool {
    match (arg.find("://"), arg.find('=')) {
        (Some(scheme), Some(eq)) => scheme < eq,
        (Some(_), None) => true,
        _ => false,
    }
}

fn mask_args_for_preview(args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut next_mask = NextArgMask::None;

    for arg in args {
        match next_mask {
            NextArgMask::Always => {
                out.push("***".to_string());
                next_mask = NextArgMask::None;
                continue;
            }
            NextArgMask::Header => {
                out.push(mask_header_arg_value(arg));
                next_mask = NextArgMask::None;
                continue;
            }
            NextArgMask::Env => {
                out.push(mask_kv_arg_value(arg));
                next_mask = NextArgMask::None;
                continue;
            }
            NextArgMask::None => {}
        }

        if arg.starts_with('-') {
            if let Some((flag, value)) = arg.split_once('=') {
                let lower_flag = flag.to_ascii_lowercase();
                if matches!(lower_flag.as_str(), "--header" | "--headers" | "-h") && flag != "-h" {
                    out.push(format!("{flag}={}", mask_header_arg_value(value)));
                    continue;
                }
                if matches!(lower_flag.as_str(), "--env" | "-e") {
                    out.push(format!("{flag}={}", mask_kv_arg_value(value)));
                    continue;
                }
                if matches!(
                    lower_flag.as_str(),
                    "--user" | "--password" | "--pass" | "-u" | "-p"
                ) || is_sensitive_key(flag)
                    || looks_like_secret_value(value)
                {
                    out.push(format!("{flag}=***"));
                    continue;
                }
                if value.contains("://") {
                    out.push(format!("{flag}={}", mask_url_for_preview(value)));
                    continue;
                }
            } else {
                let lower = arg.to_ascii_lowercase();
                if arg == "-H" || matches!(lower.as_str(), "--header" | "--headers") {
                    out.push(arg.clone());
                    next_mask = NextArgMask::Header;
                    continue;
                }
                if arg == "-e" || lower == "--env" {
                    out.push(arg.clone());
                    next_mask = NextArgMask::Env;
                    continue;
                }
                if arg == "-u"
                    || arg == "-p"
                    || matches!(lower.as_str(), "--user" | "--password" | "--pass")
                    || is_sensitive_key(arg)
                {
                    out.push(arg.clone());
                    next_mask = NextArgMask::Always;
                    continue;
                }
                // Handle attached short options: -H<val>, -e<K=V>, -u<user:pass>, -p<pass>
                if arg.starts_with("-H") && arg.len() > 2 {
                    out.push(format!("-H{}", mask_header_arg_value(&arg[2..])));
                    continue;
                }
                if arg.starts_with("-e") && arg.len() > 2 {
                    out.push(format!("-e{}", mask_kv_arg_value(&arg[2..])));
                    continue;
                }
                if (arg.starts_with("-u") || arg.starts_with("-p")) && arg.len() > 2 {
                    out.push(format!("{}***", &arg[..2]));
                    continue;
                }
            }
        }

        if has_scheme_before_eq(arg) {
            out.push(mask_url_for_preview(arg));
        } else {
            out.push(mask_kv_arg_value(arg));
        }
    }
    out
}

// ── File Reading & Format Parsers ────────────────────────────────────────────

fn read_source_file_readonly(path: &Path, format: SourceFormat) -> Result<Option<String>, String> {
    let max_bytes = match format {
        SourceFormat::Json => MAX_JSON_CONFIG_FILE_BYTES,
        SourceFormat::Toml | SourceFormat::Yaml => MAX_TEXT_CONFIG_FILE_BYTES,
    };
    let file = match fs::File::open(path) {
        Ok(f) => f,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("无法打开配置文件：{err}")),
    };
    let meta = file
        .metadata()
        .map_err(|err| format!("无法读取配置元数据：{err}"))?;
    if !meta.is_file() {
        return Ok(None);
    }
    let mut buf = Vec::new();
    file.take(max_bytes.saturating_add(1))
        .read_to_end(&mut buf)
        .map_err(|err| format!("读取失败：{err}"))?;
    if (buf.len() as u64) > max_bytes {
        return Err("配置文件过大，已跳过".to_string());
    }
    let raw =
        String::from_utf8(buf).map_err(|_| "配置文件包含无效 UTF-8 字符，已跳过".to_string())?;
    Ok(Some(
        raw.strip_prefix('\u{feff}').unwrap_or(&raw).to_string(),
    ))
}

fn json_scalar_to_string(val: &serde_json::Value) -> Option<String> {
    match val {
        serde_json::Value::String(s) => Some(s.clone()),
        serde_json::Value::Number(n) => Some(n.to_string()),
        serde_json::Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn json_string_map(val: Option<&serde_json::Value>) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let Some(obj) = val.and_then(serde_json::Value::as_object) else {
        return map;
    };
    for (k, v) in obj {
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        if let Some(s) = json_scalar_to_string(v) {
            map.insert(key.to_string(), s);
        }
    }
    map
}

#[derive(Default)]
struct RawServerInput {
    name: String,
    type_hint: Option<String>,
    command: Option<String>,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    url: Option<String>,
    headers: BTreeMap<String, String>,
    auth: Option<String>,
    bearer_token_env_var: Option<String>,
    env_http_headers: BTreeMap<String, String>,
}

fn build_raw_server(input: RawServerInput) -> Option<RawMcpServer> {
    let RawServerInput {
        name,
        type_hint,
        command,
        args,
        env,
        url,
        headers,
        auth,
        bearer_token_env_var,
        env_http_headers,
    } = input;
    let name = name.trim().to_string();
    if name.is_empty() {
        return None;
    }
    let command = command
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let url = url.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let ty = type_hint.map(|s| s.trim().to_ascii_lowercase());
    let prefer_http = matches!(
        ty.as_deref(),
        Some("http" | "sse" | "streamable-http" | "streamablehttp")
    );

    let transport = if url.is_some() && (command.is_none() || prefer_http) {
        DiscoveredMcpTransport::Http
    } else if command.is_some() {
        DiscoveredMcpTransport::Stdio
    } else {
        return None;
    };

    let normalized_auth = auth
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| matches!(s.as_str(), "oauth" | "header"));

    match transport {
        DiscoveredMcpTransport::Stdio => Some(RawMcpServer {
            name,
            transport,
            command,
            args,
            env,
            url: None,
            headers: BTreeMap::new(),
            auth: None,
            bearer_token_env_var: None,
            env_http_headers: BTreeMap::new(),
        }),
        DiscoveredMcpTransport::Http => Some(RawMcpServer {
            name,
            transport,
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            url,
            headers,
            auth: normalized_auth,
            bearer_token_env_var: bearer_token_env_var
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            env_http_headers,
        }),
    }
}

fn parse_json_mcp_servers(raw: &str) -> Result<Vec<RawMcpServer>, String> {
    let root: serde_json::Value =
        serde_json::from_str(raw).map_err(|err| format!("JSON 解析失败：{err}"))?;
    let Some(servers_obj) = root
        .get("mcpServers")
        .and_then(serde_json::Value::as_object)
    else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for (name, entry) in servers_obj {
        let Some(obj) = entry.as_object() else {
            continue;
        };
        if obj.get("disabled").and_then(serde_json::Value::as_bool) == Some(true)
            || obj.get("enabled").and_then(serde_json::Value::as_bool) == Some(false)
        {
            continue;
        }
        let type_hint = obj
            .get("type")
            .or_else(|| obj.get("transport"))
            .and_then(serde_json::Value::as_str)
            .map(ToOwned::to_owned);
        let command = obj
            .get("command")
            .and_then(serde_json::Value::as_str)
            .map(ToOwned::to_owned);
        let args = obj
            .get("args")
            .and_then(serde_json::Value::as_array)
            .map(|items| items.iter().filter_map(json_scalar_to_string).collect())
            .unwrap_or_default();
        let env = json_string_map(obj.get("env"));
        let url = obj
            .get("url")
            .or_else(|| obj.get("serverUrl"))
            .or_else(|| obj.get("httpUrl"))
            .and_then(serde_json::Value::as_str)
            .map(ToOwned::to_owned);
        let headers = json_string_map(
            obj.get("headers")
                .or_else(|| obj.get("httpHeaders"))
                .or_else(|| obj.get("http_headers")),
        );
        let auth = obj
            .get("auth")
            .and_then(serde_json::Value::as_str)
            .map(ToOwned::to_owned);

        if let Some(srv) = build_raw_server(RawServerInput {
            name: name.clone(),
            type_hint,
            command,
            args,
            env,
            url,
            headers,
            auth,
            ..Default::default()
        }) {
            out.push(srv);
        }
    }
    Ok(out)
}

fn yaml_scalar_to_string(val: &serde_yaml::Value) -> Option<String> {
    match val {
        serde_yaml::Value::String(s) => Some(s.clone()),
        serde_yaml::Value::Number(n) => Some(n.to_string()),
        serde_yaml::Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

fn yaml_mapping_get<'a>(map: &'a serde_yaml::Mapping, key: &str) -> Option<&'a serde_yaml::Value> {
    map.get(serde_yaml::Value::String(key.to_string()))
}

fn yaml_string_map(val: Option<&serde_yaml::Value>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Some(map) = val.and_then(serde_yaml::Value::as_mapping) else {
        return out;
    };
    for (k, v) in map {
        let Some(key) = yaml_scalar_to_string(k) else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        if let Some(s) = yaml_scalar_to_string(v) {
            out.insert(key.to_string(), s);
        }
    }
    out
}

fn parse_yaml_mcp_servers(raw: &str) -> Result<Vec<RawMcpServer>, String> {
    let root: serde_yaml::Value =
        serde_yaml::from_str(raw).map_err(|err| format!("YAML 解析失败：{err}"))?;
    let Some(root_map) = root.as_mapping() else {
        return Ok(Vec::new());
    };
    let Some(servers_map) =
        yaml_mapping_get(root_map, "mcp_servers").and_then(serde_yaml::Value::as_mapping)
    else {
        return Ok(Vec::new());
    };

    let mut out = Vec::new();
    for (k, v) in servers_map {
        let Some(name) = yaml_scalar_to_string(k) else {
            continue;
        };
        let Some(entry) = v.as_mapping() else {
            continue;
        };
        if yaml_mapping_get(entry, "disabled").and_then(serde_yaml::Value::as_bool) == Some(true)
            || yaml_mapping_get(entry, "enabled").and_then(serde_yaml::Value::as_bool)
                == Some(false)
        {
            continue;
        }
        let type_hint = yaml_mapping_get(entry, "type")
            .or_else(|| yaml_mapping_get(entry, "transport"))
            .and_then(yaml_scalar_to_string);
        let command = yaml_mapping_get(entry, "command").and_then(yaml_scalar_to_string);
        let args = yaml_mapping_get(entry, "args")
            .and_then(serde_yaml::Value::as_sequence)
            .map(|seq| seq.iter().filter_map(yaml_scalar_to_string).collect())
            .unwrap_or_default();
        let env = yaml_string_map(yaml_mapping_get(entry, "env"));
        let url = yaml_mapping_get(entry, "url").and_then(yaml_scalar_to_string);
        let headers = yaml_string_map(yaml_mapping_get(entry, "headers"));
        let auth = yaml_mapping_get(entry, "auth").and_then(yaml_scalar_to_string);

        if let Some(srv) = build_raw_server(RawServerInput {
            name,
            type_hint,
            command,
            args,
            env,
            url,
            headers,
            auth,
            ..Default::default()
        }) {
            out.push(srv);
        }
    }
    Ok(out)
}

// ── Self-Contained TOML Parser for Codex `~/.codex/config.toml` ──────────────

#[derive(Debug, Clone)]
enum TomlValue {
    String(String),
    Scalar(String),
    Array(Vec<TomlValue>),
    Table(BTreeMap<String, TomlValue>),
}

impl TomlValue {
    fn as_string(&self) -> Option<String> {
        match self {
            Self::String(s) | Self::Scalar(s) => Some(s.clone()),
            _ => None,
        }
    }

    fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Scalar(s) if s == "true" => Some(true),
            Self::Scalar(s) if s == "false" => Some(false),
            _ => None,
        }
    }
}

struct TomlCursor<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> TomlCursor<'a> {
    fn new(src: &'a str) -> Self {
        Self { src, pos: 0 }
    }

    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn is_eof(&self) -> bool {
        self.pos >= self.src.len()
    }

    fn peek(&self) -> Option<char> {
        self.rest().chars().next()
    }

    fn bump(&mut self) -> Option<char> {
        let ch = self.peek()?;
        self.pos += ch.len_utf8();
        Some(ch)
    }

    fn starts_with(&self, pat: &str) -> bool {
        self.rest().starts_with(pat)
    }

    fn skip_hws(&mut self) {
        while matches!(self.peek(), Some(' ' | '\t')) {
            self.bump();
        }
    }

    fn skip_ws_and_comments(&mut self, allow_newlines: bool) {
        loop {
            while let Some(ch) = self.peek() {
                if ch == ' ' || ch == '\t' || (allow_newlines && (ch == '\n' || ch == '\r')) {
                    self.bump();
                } else {
                    break;
                }
            }
            if self.peek() == Some('#') {
                while let Some(ch) = self.bump() {
                    if ch == '\n' {
                        break;
                    }
                }
                if !allow_newlines {
                    break;
                }
            } else {
                break;
            }
        }
    }

    fn consume_line_tail(&mut self) -> Result<(), String> {
        self.skip_hws();
        if self.peek() == Some('#') {
            while let Some(ch) = self.bump() {
                if ch == '\n' {
                    return Ok(());
                }
            }
            return Ok(());
        }
        match self.peek() {
            None => Ok(()),
            Some('\n') => {
                self.bump();
                Ok(())
            }
            Some('\r') => {
                self.bump();
                if self.peek() == Some('\n') {
                    self.bump();
                }
                Ok(())
            }
            Some(other) => Err(format!("TOML 行尾出现意外字符 '{other}'")),
        }
    }

    fn parse_escape(&mut self, multiline: bool) -> Result<Option<char>, String> {
        let esc = self.bump().ok_or_else(|| "字符串转义未结束".to_string())?;
        match esc {
            '"' => Ok(Some('"')),
            '\\' => Ok(Some('\\')),
            'n' => Ok(Some('\n')),
            'r' => Ok(Some('\r')),
            't' => Ok(Some('\t')),
            'b' => Ok(Some('\u{0008}')),
            'f' => Ok(Some('\u{000C}')),
            'u' => self.parse_unicode_escape(4).map(Some),
            'U' => self.parse_unicode_escape(8).map(Some),
            ' ' | '\t' | '\r' | '\n' if multiline => {
                while matches!(self.peek(), Some(' ' | '\t' | '\r' | '\n')) {
                    self.bump();
                }
                Ok(None)
            }
            other => Err(format!("不支持的 TOML 转义字符 \\{other}")),
        }
    }

    fn parse_unicode_escape(&mut self, digits: usize) -> Result<char, String> {
        let mut hex = String::with_capacity(digits);
        for _ in 0..digits {
            let ch = self
                .bump()
                .ok_or_else(|| "Unicode 转义长度不足".to_string())?;
            hex.push(ch);
        }
        let code =
            u32::from_str_radix(&hex, 16).map_err(|_| format!("无效的 Unicode 转义 \\u{hex}"))?;
        char::from_u32(code).ok_or_else(|| format!("无效的 Unicode 码点 {hex}"))
    }

    fn parse_basic_string(&mut self) -> Result<String, String> {
        if self.starts_with("\"\"\"") {
            self.pos += 3;
            if self.peek() == Some('\r') {
                self.bump();
            }
            if self.peek() == Some('\n') {
                self.bump();
            }
            let mut out = String::new();
            while !self.is_eof() {
                if self.starts_with("\"\"\"") {
                    let quote_run = self.rest().bytes().take_while(|&b| b == b'"').count();
                    if quote_run > 5 {
                        return Err("多行基本字符串结尾引号过多".to_string());
                    }
                    for _ in 0..(quote_run - 3) {
                        out.push('"');
                    }
                    self.pos += quote_run;
                    return Ok(out);
                }
                let ch = self.bump().unwrap();
                if ch == '\\' {
                    if let Some(unescaped) = self.parse_escape(true)? {
                        out.push(unescaped);
                    }
                } else {
                    out.push(ch);
                }
            }
            return Err("多行基本字符串未闭合".to_string());
        }

        self.bump(); // opening '"'
        let mut out = String::new();
        while let Some(ch) = self.bump() {
            match ch {
                '"' => return Ok(out),
                '\\' => {
                    if let Some(unescaped) = self.parse_escape(false)? {
                        out.push(unescaped);
                    }
                }
                '\n' | '\r' => return Err("单行字符串未闭合".to_string()),
                other => out.push(other),
            }
        }
        Err("基本字符串未闭合".to_string())
    }

    fn parse_literal_string(&mut self) -> Result<String, String> {
        if self.starts_with("'''") {
            self.pos += 3;
            if self.peek() == Some('\r') {
                self.bump();
            }
            if self.peek() == Some('\n') {
                self.bump();
            }
            let start = self.pos;
            if let Some(rel_end) = self.rest().find("'''") {
                let tail = &self.src[start + rel_end..];
                let quote_run = tail.bytes().take_while(|&b| b == b'\'').count();
                if quote_run > 5 {
                    return Err("多行字面字符串结尾引号过多".to_string());
                }
                let mut text = self.src[start..start + rel_end].to_string();
                for _ in 0..(quote_run - 3) {
                    text.push('\'');
                }
                self.pos = start + rel_end + quote_run;
                return Ok(text);
            }
            return Err("多行字面字符串未闭合".to_string());
        }

        self.bump(); // opening '\''
        let mut out = String::new();
        while let Some(ch) = self.bump() {
            match ch {
                '\'' => return Ok(out),
                '\n' | '\r' => return Err("单行字面字符串未闭合".to_string()),
                other => out.push(other),
            }
        }
        Err("字面字符串未闭合".to_string())
    }

    fn parse_key_segment(&mut self) -> Result<String, String> {
        self.skip_hws();
        match self.peek() {
            Some('"') => self.parse_basic_string(),
            Some('\'') => self.parse_literal_string(),
            Some(_) => {
                let start = self.pos;
                while let Some(ch) = self.peek() {
                    if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                        self.bump();
                    } else {
                        break;
                    }
                }
                if self.pos == start {
                    return Err("缺少有效的 TOML 键名".to_string());
                }
                Ok(self.src[start..self.pos].to_string())
            }
            None => Err("意外的文件结束（期望键名）".to_string()),
        }
    }

    fn parse_dotted_key(&mut self) -> Result<Vec<String>, String> {
        let mut parts = vec![self.parse_key_segment()?];
        loop {
            self.skip_hws();
            if self.peek() == Some('.') {
                self.bump();
                parts.push(self.parse_key_segment()?);
            } else {
                break;
            }
        }
        Ok(parts)
    }

    fn parse_value(&mut self, depth: usize) -> Result<TomlValue, String> {
        if depth > MAX_TOML_NESTING_DEPTH {
            return Err("TOML 嵌套层级过深".to_string());
        }
        self.skip_hws();
        match self.peek() {
            Some('"') => self.parse_basic_string().map(TomlValue::String),
            Some('\'') => self.parse_literal_string().map(TomlValue::String),
            Some('[') => self.parse_array(depth + 1),
            Some('{') => self.parse_inline_table(depth + 1),
            Some(_) => {
                let start = self.pos;
                while let Some(ch) = self.peek() {
                    if matches!(ch, '\n' | '\r' | '#' | ',' | ']' | '}') {
                        break;
                    }
                    self.bump();
                }
                let raw = self.src[start..self.pos].trim();
                if raw.is_empty() {
                    return Err("缺少 TOML 值".to_string());
                }
                Ok(TomlValue::Scalar(raw.to_string()))
            }
            None => Err("缺少 TOML 值".to_string()),
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<TomlValue, String> {
        if depth > MAX_TOML_NESTING_DEPTH {
            return Err("TOML 嵌套层级过深".to_string());
        }
        self.bump(); // '['
        let mut items = Vec::new();
        loop {
            self.skip_ws_and_comments(true);
            if self.peek() == Some(']') {
                self.bump();
                return Ok(TomlValue::Array(items));
            }
            if self.is_eof() {
                return Err("TOML 数组未闭合".to_string());
            }
            items.push(self.parse_value(depth)?);
            self.skip_ws_and_comments(true);
            match self.peek() {
                Some(',') => {
                    self.bump();
                }
                Some(']') => {
                    self.bump();
                    return Ok(TomlValue::Array(items));
                }
                _ => return Err("TOML 数组元素之间缺少逗号或闭合括号".to_string()),
            }
        }
    }

    fn parse_inline_table(&mut self, depth: usize) -> Result<TomlValue, String> {
        if depth > MAX_TOML_NESTING_DEPTH {
            return Err("TOML 嵌套层级过深".to_string());
        }
        self.bump(); // '{'
        let mut map = BTreeMap::new();
        loop {
            self.skip_ws_and_comments(true);
            if self.peek() == Some('}') {
                self.bump();
                return Ok(TomlValue::Table(map));
            }
            if self.is_eof() {
                return Err("TOML 内联表未闭合".to_string());
            }
            let keys = self.parse_dotted_key()?;
            self.skip_hws();
            if self.bump() != Some('=') {
                return Err("TOML 内联表缺少 '='".to_string());
            }
            let val = self.parse_value(depth)?;
            insert_nested_toml(&mut map, &keys, val);
            self.skip_ws_and_comments(true);
            match self.peek() {
                Some(',') => {
                    self.bump();
                }
                Some('}') => {
                    self.bump();
                    return Ok(TomlValue::Table(map));
                }
                _ => return Err("TOML 内联表缺少逗号或闭合花括号".to_string()),
            }
        }
    }
}

fn insert_nested_toml(table: &mut BTreeMap<String, TomlValue>, keys: &[String], val: TomlValue) {
    let Some((first, rest)) = keys.split_first() else {
        return;
    };
    if rest.is_empty() {
        table.insert(first.clone(), val);
        return;
    }
    let entry = table
        .entry(first.clone())
        .or_insert_with(|| TomlValue::Table(BTreeMap::new()));
    if let TomlValue::Table(child) = entry {
        insert_nested_toml(child, rest, val);
    }
}

#[derive(Default)]
struct PartialTomlServer {
    type_hint: Option<String>,
    command: Option<String>,
    args: Vec<String>,
    env: BTreeMap<String, String>,
    url: Option<String>,
    headers: BTreeMap<String, String>,
    auth: Option<String>,
    bearer_token_env_var: Option<String>,
    env_http_headers: BTreeMap<String, String>,
    disabled: Option<bool>,
    enabled: Option<bool>,
}

fn merge_toml_string_table(dst: &mut BTreeMap<String, String>, value: &TomlValue) {
    if let TomlValue::Table(map) = value {
        for (k, v) in map {
            if let Some(s) = v.as_string() {
                dst.insert(k.clone(), s);
            }
        }
    }
}

fn apply_toml_mcp_assignment(
    servers: &mut BTreeMap<String, PartialTomlServer>,
    full_path: &[String],
    val: TomlValue,
) {
    if full_path.first().map(String::as_str) != Some("mcp_servers") {
        return;
    }
    if full_path.len() == 1 {
        if let TomlValue::Table(map) = val {
            for (name, child) in map {
                apply_toml_mcp_assignment(servers, &["mcp_servers".to_string(), name], child);
            }
        }
        return;
    }
    if full_path.len() == 2 {
        if let TomlValue::Table(map) = val {
            let server_name = full_path[1].clone();
            for (field, child) in map {
                apply_toml_mcp_assignment(
                    servers,
                    &["mcp_servers".to_string(), server_name.clone(), field],
                    child,
                );
            }
        }
        return;
    }

    let server_name = full_path[1].clone();
    let entry = servers.entry(server_name).or_default();

    match full_path[2].as_str() {
        "command" if full_path.len() == 3 => {
            entry.command = val.as_string();
        }
        "url" if full_path.len() == 3 => {
            entry.url = val.as_string();
        }
        "type" | "transport" if full_path.len() == 3 => {
            entry.type_hint = val.as_string();
        }
        "auth" if full_path.len() == 3 => {
            entry.auth = val.as_string();
        }
        "disabled" if full_path.len() == 3 => {
            entry.disabled = val.as_bool();
        }
        "enabled" if full_path.len() == 3 => {
            entry.enabled = val.as_bool();
        }
        "bearer_token_env_var" if full_path.len() == 3 => {
            entry.bearer_token_env_var = val.as_string();
        }
        "args" if full_path.len() == 3 => {
            if let TomlValue::Array(items) = val {
                entry.args = items.iter().filter_map(TomlValue::as_string).collect();
            }
        }
        "env" => {
            if full_path.len() == 3 {
                merge_toml_string_table(&mut entry.env, &val);
            } else if full_path.len() == 4 {
                if let Some(s) = val.as_string() {
                    entry.env.insert(full_path[3].clone(), s);
                }
            }
        }
        "http_headers" | "headers" => {
            if full_path.len() == 3 {
                merge_toml_string_table(&mut entry.headers, &val);
            } else if full_path.len() == 4 {
                if let Some(s) = val.as_string() {
                    entry.headers.insert(full_path[3].clone(), s);
                }
            }
        }
        "env_http_headers" => {
            if full_path.len() == 3 {
                merge_toml_string_table(&mut entry.env_http_headers, &val);
            } else if full_path.len() == 4 {
                if let Some(s) = val.as_string() {
                    entry.env_http_headers.insert(full_path[3].clone(), s);
                }
            }
        }
        _ => {}
    }
}

fn parse_toml_mcp_servers(raw: &str) -> Result<Vec<RawMcpServer>, String> {
    let mut cursor = TomlCursor::new(raw);
    let mut current_table: Vec<String> = Vec::new();
    let mut servers: BTreeMap<String, PartialTomlServer> = BTreeMap::new();

    loop {
        cursor.skip_ws_and_comments(true);
        if cursor.is_eof() {
            break;
        }
        if cursor.starts_with("[[") {
            cursor.pos += 2;
            let _ = cursor.parse_dotted_key()?;
            cursor.skip_hws();
            if !cursor.starts_with("]]") {
                return Err("TOML 数组表头未以 ']]' 闭合".to_string());
            }
            cursor.pos += 2;
            cursor.consume_line_tail()?;
            current_table.clear();
            continue;
        }
        if cursor.peek() == Some('[') {
            cursor.bump();
            let header = cursor.parse_dotted_key()?;
            cursor.skip_hws();
            if cursor.bump() != Some(']') {
                return Err("TOML 表头未以 ']' 闭合".to_string());
            }
            cursor.consume_line_tail()?;
            current_table = header;
            continue;
        }

        let lhs = cursor.parse_dotted_key()?;
        cursor.skip_hws();
        if cursor.bump() != Some('=') {
            return Err("TOML 键值行缺少 '='".to_string());
        }
        let val = cursor.parse_value(0)?;
        cursor.consume_line_tail()?;

        let mut full_path = current_table.clone();
        full_path.extend(lhs);
        apply_toml_mcp_assignment(&mut servers, &full_path, val);
    }

    let mut out = Vec::new();
    for (name, partial) in servers {
        if partial.disabled == Some(true) || partial.enabled == Some(false) {
            continue;
        }
        if let Some(srv) = build_raw_server(RawServerInput {
            name,
            type_hint: partial.type_hint,
            command: partial.command,
            args: partial.args,
            env: partial.env,
            url: partial.url,
            headers: partial.headers,
            auth: partial.auth,
            bearer_token_env_var: partial.bearer_token_env_var,
            env_http_headers: partial.env_http_headers,
        }) {
            out.push(srv);
        }
    }
    Ok(out)
}

// ── Collection, Deduplication, Preview & Resolution ──────────────────────────

fn collect_all_candidates(ctx: &ScanContext) -> (Vec<CollectedCandidate>, Vec<String>) {
    let sources = build_sources(ctx);
    let mut candidates: Vec<CollectedCandidate> = Vec::new();
    let mut dedup_index: BTreeMap<DedupKey, usize> = BTreeMap::new();
    let mut warnings: Vec<String> = Vec::new();

    for source in sources {
        let content = match read_source_file_readonly(&source.file_path, source.format) {
            Ok(Some(text)) => text,
            Ok(None) => continue,
            Err(err) => {
                warnings.push(format!(
                    "{}（{}）：{}",
                    source.source_tool, source.source_path_label, err
                ));
                continue;
            }
        };

        let parsed = match source.format {
            SourceFormat::Json => parse_json_mcp_servers(&content),
            SourceFormat::Toml => parse_toml_mcp_servers(&content),
            SourceFormat::Yaml => parse_yaml_mcp_servers(&content),
        };

        let servers = match parsed {
            Ok(list) => list,
            Err(err) => {
                warnings.push(format!(
                    "{}（{}）：{}",
                    source.source_tool, source.source_path_label, err
                ));
                continue;
            }
        };

        for raw in servers {
            let sig = raw.dedup_key();
            if let Some(&existing_idx) = dedup_index.get(&sig) {
                let existing = &mut candidates[existing_idx];
                if !existing
                    .source_tools
                    .iter()
                    .any(|tool| tool == source.source_tool)
                {
                    existing.source_tools.push(source.source_tool.to_string());
                }
                continue;
            }

            let id = format!("{}:{}", source.source_id, raw.name);
            let idx = candidates.len();
            dedup_index.insert(sig, idx);
            candidates.push(CollectedCandidate {
                id,
                priority: source.priority,
                source_tool: source.source_tool.to_string(),
                source_tools: vec![source.source_tool.to_string()],
                source_path: source.source_path_label.to_string(),
                raw,
            });
        }
    }

    candidates.sort_by(|a, b| {
        a.raw
            .name
            .to_ascii_lowercase()
            .cmp(&b.raw.name.to_ascii_lowercase())
            .then_with(|| a.priority.cmp(&b.priority))
            .then_with(|| a.id.cmp(&b.id))
    });

    (candidates, warnings)
}

struct HttpHeaderAnalysis {
    auth: Option<String>,
    bearer_token: Option<String>,
    unsupported_header_names: Vec<String>,
    warnings: Vec<String>,
}

fn is_env_placeholder(value: &str) -> bool {
    let trimmed = value.trim();
    (trimmed.starts_with("${") && trimmed.ends_with('}'))
        || (trimmed.starts_with('$') && trimmed.len() > 1 && !trimmed.contains(' '))
}

fn analyze_http_headers(raw: &RawMcpServer) -> HttpHeaderAnalysis {
    let mut auth = raw.auth.clone();
    let mut bearer_token: Option<String> = None;
    let mut unsupported_header_names: Vec<String> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    for (key, value) in &raw.headers {
        if key.eq_ignore_ascii_case("authorization") {
            let trimmed = value.trim();
            if trimmed
                .as_bytes()
                .get(..7)
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(b"bearer "))
            {
                let token = trimmed[7..].trim();
                if token.is_empty() || token.eq_ignore_ascii_case("bearer") {
                    warnings.push(
                        "该服务的 Authorization Bearer 令牌无效或为空，导入后请重新配置鉴权"
                            .to_string(),
                    );
                    continue;
                }
                if is_env_placeholder(token) {
                    warnings.push(
                        "该服务的 Authorization 头引用了环境变量占位符，导入后请重新配置鉴权"
                            .to_string(),
                    );
                } else {
                    auth = Some("header".to_string());
                    bearer_token = Some(token.to_string());
                }
            } else if !trimmed.is_empty() {
                unsupported_header_names.push(key.clone());
            }
        } else {
            unsupported_header_names.push(key.clone());
        }
    }

    for key in raw.env_http_headers.keys() {
        if !unsupported_header_names
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(key))
        {
            unsupported_header_names.push(key.clone());
        }
    }

    if let Some(env_var) = &raw.bearer_token_env_var {
        if bearer_token.is_none() {
            warnings.push(format!(
                "该服务引用了本机环境变量 {env_var} 作为鉴权令牌，导入后请按需补充鉴权"
            ));
        }
    }

    if !unsupported_header_names.is_empty() {
        warnings.push(format!(
            "包含自定义 HTTP 请求头（{}），导入后请按需补充",
            unsupported_header_names.join("、")
        ));
    }

    // Core's POST /api/mcp/servers rejects auth="header" without a non-empty bearer_token (HTTP 400).
    if bearer_token.is_none() && auth.as_deref() == Some("header") {
        auth = None;
        if warnings.is_empty() {
            warnings.push(
                "该服务配置了 header 鉴权但未检测到可用明文 Bearer 令牌，导入后请手动补充鉴权"
                    .to_string(),
            );
        }
    }

    HttpHeaderAnalysis {
        auth,
        bearer_token,
        unsupported_header_names,
        warnings,
    }
}

fn candidate_to_preview(candidate: &CollectedCandidate) -> DiscoveredMcpServerPreview {
    let raw = &candidate.raw;
    let env_keys = raw.env.iter().map(|(k, v)| mask_kv_preview(k, v)).collect();

    let mut header_keys: Vec<DiscoveredMcpEnvPreview> = raw
        .headers
        .iter()
        .map(|(k, v)| mask_kv_preview(k, v))
        .collect();

    for (hdr, env_var) in &raw.env_http_headers {
        header_keys.push(DiscoveredMcpEnvPreview {
            key: hdr.clone(),
            sensitive: is_sensitive_key(hdr) || is_sensitive_key(env_var),
            preview: "已脱敏".to_string(),
        });
    }

    if let Some(env_var) = &raw.bearer_token_env_var {
        if !header_keys
            .iter()
            .any(|h| h.key.eq_ignore_ascii_case("authorization"))
        {
            header_keys.push(DiscoveredMcpEnvPreview {
                key: env_var.clone(),
                sensitive: true,
                preview: "已脱敏".to_string(),
            });
        }
    }

    let (auth, has_unsupported_custom_headers) = match raw.transport {
        DiscoveredMcpTransport::Http => {
            let analysis = analyze_http_headers(raw);
            (analysis.auth, !analysis.unsupported_header_names.is_empty())
        }
        DiscoveredMcpTransport::Stdio => (None, false),
    };

    DiscoveredMcpServerPreview {
        id: candidate.id.clone(),
        name: raw.name.clone(),
        source_tool: candidate.source_tool.clone(),
        source_tools: candidate.source_tools.clone(),
        source_path: candidate.source_path.clone(),
        transport: raw.transport,
        command: raw.command.clone(),
        args: mask_args_for_preview(&raw.args),
        url: raw.url.as_deref().map(mask_url_for_preview),
        auth,
        env_keys,
        header_keys,
        has_unsupported_custom_headers,
    }
}

fn candidate_to_resolved(candidate: &CollectedCandidate) -> ResolvedMcpServerPayload {
    let raw = &candidate.raw;
    match raw.transport {
        DiscoveredMcpTransport::Stdio => ResolvedMcpServerPayload {
            id: candidate.id.clone(),
            name: raw.name.clone(),
            source_tool: candidate.source_tool.clone(),
            transport: DiscoveredMcpTransport::Stdio,
            command: raw.command.clone(),
            args: raw.args.clone(),
            env: raw.env.clone(),
            url: None,
            auth: None,
            bearer_token: None,
            warnings: Vec::new(),
        },
        DiscoveredMcpTransport::Http => {
            let analysis = analyze_http_headers(raw);
            ResolvedMcpServerPayload {
                id: candidate.id.clone(),
                name: raw.name.clone(),
                source_tool: candidate.source_tool.clone(),
                transport: DiscoveredMcpTransport::Http,
                command: None,
                args: Vec::new(),
                env: BTreeMap::new(),
                url: raw.url.clone(),
                auth: analysis.auth,
                bearer_token: analysis.bearer_token,
                warnings: analysis.warnings,
            }
        }
    }
}

pub(crate) fn scan_preview_in(ctx: &ScanContext) -> DiscoverLocalMcpResult {
    let (candidates, warnings) = collect_all_candidates(ctx);
    let servers = candidates.iter().map(candidate_to_preview).collect();
    DiscoverLocalMcpResult {
        enabled: true,
        isolated: false,
        generated_at_ms: now_ms(),
        servers,
        warnings,
    }
}

pub(crate) fn resolve_in(ctx: &ScanContext, ids: &[String]) -> ResolveDiscoveredMcpResult {
    let (candidates, _) = collect_all_candidates(ctx);
    let by_id: BTreeMap<&str, &CollectedCandidate> =
        candidates.iter().map(|c| (c.id.as_str(), c)).collect();

    let mut servers = Vec::new();
    let mut missing_ids = Vec::new();
    let mut seen = HashSet::new();

    for raw_id in ids {
        let id = raw_id.trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        if let Some(candidate) = by_id.get(id) {
            servers.push(candidate_to_resolved(candidate));
        } else {
            missing_ids.push(id.to_string());
        }
    }

    ResolveDiscoveredMcpResult {
        servers,
        missing_ids,
    }
}

// ── Tauri Command Entrypoints ────────────────────────────────────────────────

struct DiscoveryGate {
    connection_mode: ConnectionMode,
    isolated: bool,
    has_managed_policy: bool,
    active_hermes_home: Option<String>,
    hermes_home_base: Option<String>,
}

fn read_discovery_gate(state: &AppState) -> Result<DiscoveryGate, AppError> {
    let inner = state.inner.lock()?;
    let isolated = is_enterprise_isolated(&inner);
    let has_managed_policy = crate::process::managed_env::current_managed_policy_dir().is_some();
    let active_hermes_home =
        (!inner.hermes_home.trim().is_empty()).then(|| inner.hermes_home.clone());
    let hermes_home_base =
        (!inner.hermes_home_base.trim().is_empty()).then(|| inner.hermes_home_base.clone());
    Ok(DiscoveryGate {
        connection_mode: inner.connection_mode,
        isolated,
        has_managed_policy,
        active_hermes_home,
        hermes_home_base,
    })
}

pub(crate) async fn discover_with_state(
    state: &AppState,
    force_refresh: bool,
) -> Result<DiscoverLocalMcpResult, AppError> {
    let gate = read_discovery_gate(state)?;
    if gate.connection_mode == ConnectionMode::Remote {
        return Ok(DiscoverLocalMcpResult::disabled(false));
    }
    if gate.isolated {
        return Ok(DiscoverLocalMcpResult::disabled(true));
    }

    let allow_hermes_cli = !gate.has_managed_policy;
    let scope_key = format!(
        "{}\0{}\0{}",
        gate.active_hermes_home.as_deref().unwrap_or(""),
        gate.hermes_home_base.as_deref().unwrap_or(""),
        allow_hermes_cli,
    );

    let active_home = gate.active_hermes_home;
    let base_home = gate.hermes_home_base;

    mcp_discovery_cache()
        .get_or_try_probe(&scope_key, force_refresh, move || async move {
            tokio::task::spawn_blocking(move || {
                let Some(ctx) = build_host_scan_context(active_home, base_home, allow_hermes_cli)
                else {
                    return DiscoverLocalMcpResult {
                        enabled: true,
                        isolated: false,
                        generated_at_ms: now_ms(),
                        servers: Vec::new(),
                        warnings: Vec::new(),
                    };
                };
                scan_preview_in(&ctx)
            })
            .await
            .map_err(|err| {
                crate::error::logged_error("扫描本地 MCP 服务时后台任务异常结束，请重试", err)
            })
        })
        .await
        .map_err(AppError::Internal)
}

pub(crate) async fn resolve_with_state(
    state: &AppState,
    ids: Vec<String>,
) -> Result<ResolveDiscoveredMcpResult, AppError> {
    let gate = read_discovery_gate(state)?;
    if gate.connection_mode == ConnectionMode::Remote {
        return Err(AppError::InvalidRequest(
            "远程连接模式下不支持导入本机 MCP 服务".into(),
        ));
    }
    if gate.isolated {
        return Err(AppError::InvalidRequest(
            "隔离模式下不支持导入本机 MCP 服务".into(),
        ));
    }
    if ids.is_empty() {
        return Ok(ResolveDiscoveredMcpResult {
            servers: Vec::new(),
            missing_ids: Vec::new(),
        });
    }

    let allow_hermes_cli = !gate.has_managed_policy;
    let active_home = gate.active_hermes_home;
    let base_home = gate.hermes_home_base;

    tokio::task::spawn_blocking(move || {
        let Some(ctx) = build_host_scan_context(active_home, base_home, allow_hermes_cli) else {
            return ResolveDiscoveredMcpResult {
                servers: Vec::new(),
                missing_ids: ids,
            };
        };
        resolve_in(&ctx, &ids)
    })
    .await
    .map_err(|err| {
        AppError::Internal("读取本地 MCP 设置的任务异常结束，请重试".into()).with_raw(err)
    })
}

#[tauri::command]
pub async fn discover_local_mcp_servers(
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<DiscoverLocalMcpResult, AppError> {
    discover_with_state(&state, force_refresh.unwrap_or(false)).await
}

#[tauri::command]
pub async fn resolve_discovered_mcp_servers(
    ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<ResolveDiscoveredMcpResult, AppError> {
    resolve_with_state(&state, ids).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::ConnectionMode;
    use crate::process::managed_env::{
        replace_managed_gateway_scope, replace_managed_policy_dir, ManagedGatewayScope, TestReset,
    };
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use std::fs;
    use tempfile::TempDir;

    fn test_ctx(home: &Path) -> ScanContext {
        ScanContext {
            home_dir: home.to_path_buf(),
            claude_desktop_config: Some(home.join("claude_desktop_config.json")),
            codex_home: None,
            gemini_home: None,
            claude_config_dir: None,
            active_hermes_home: Some(home.join("managed-hermes")),
            hermes_home_base: Some(home.join("managed-hermes")),
            allow_hermes_cli: true,
        }
    }

    #[test]
    fn scans_all_six_local_sources_and_masks_secrets_in_preview() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();

        let secret_github = "ghp_CANARY_GITHUB_SECRET_999";
        let secret_cursor = "sk-CANARY-CURSOR-KEY-888";
        let secret_codex = "Bearer CANARY_CODEX_BEARER_777";
        let secret_gemini_q = "CANARY_GEMINI_URL_TOKEN_666";
        let secret_hermes = "CANARY_HERMES_PASS_555";

        // 1. Claude Code: ~/.claude.json
        fs::write(
            home.join(".claude.json"),
            format!(
                r#"{{
                  "mcpServers": {{
                    "github": {{
                      "command": "npx",
                      "args": ["-y", "@modelcontextprotocol/server-github"],
                      "env": {{
                        "GITHUB_PERSONAL_ACCESS_TOKEN": "{secret_github}",
                        "LOG_LEVEL": "info"
                      }}
                    }}
                  }}
                }}"#
            ),
        )
        .unwrap();

        // 2. Claude Desktop
        fs::write(
            home.join("claude_desktop_config.json"),
            r#"{
              "mcpServers": {
                "filesystem": {
                  "command": "npx",
                  "args": ["-y", "@modelcontextprotocol/server-filesystem", "/Users/demo"]
                }
              }
            }"#,
        )
        .unwrap();

        // 3. Cursor: ~/.cursor/mcp.json
        fs::create_dir_all(home.join(".cursor")).unwrap();
        fs::write(
            home.join(".cursor/mcp.json"),
            format!(
                r#"{{
                  "mcpServers": {{
                    "cursor-db": {{
                      "command": "uvx",
                      "args": ["mcp-postgres", "--token={secret_cursor}"],
                      "env": {{
                        "OPENAI_API_KEY": "{secret_cursor}"
                      }}
                    }}
                  }}
                }}"#
            ),
        )
        .unwrap();

        // 4. Codex CLI: ~/.codex/config.toml (stdio + http with subtable & inline table)
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            format!(
                r#"
model = "gpt-6.3-astra"

[mcp_servers.codex_stdio]
command = "python3"
args = [
  "-m",
  "my_mcp_server", # inline comment
]
[mcp_servers.codex_stdio.env]
SERVICE_SECRET = "CANARY_CODEX_STDIO_SECRET"
DEBUG = "1"

[mcp_servers."codex-http"]
url = "https://mcp.codex.example/v1"
http_headers = {{ Authorization = "{secret_codex}", "X-Custom-Header" = "abc" }}
"#
            ),
        )
        .unwrap();

        // 5. Gemini CLI: ~/.gemini/settings.json
        fs::create_dir_all(home.join(".gemini")).unwrap();
        fs::write(
            home.join(".gemini/settings.json"),
            format!(
                r#"{{
                  "mcpServers": {{
                    "gemini-remote": {{
                      "httpUrl": "https://mcp.gemini.example/sse?api_key={secret_gemini_q}&mode=fast"
                    }}
                  }}
                }}"#
            ),
        )
        .unwrap();

        // 6. Local Hermes CLI: ~/.hermes/config.yaml
        fs::create_dir_all(home.join(".hermes")).unwrap();
        fs::write(
            home.join(".hermes/config.yaml"),
            format!(
                r#"
model:
  default: demo
mcp_servers:
  hermes-local:
    command: node
    args:
      - server.js
    env:
      DB_PASSWORD: "{secret_hermes}"
"#
            ),
        )
        .unwrap();

        let ctx = test_ctx(home);
        let preview = scan_preview_in(&ctx);
        assert!(preview.enabled);
        assert!(!preview.isolated);
        assert!(
            preview.warnings.is_empty(),
            "warnings: {:?}",
            preview.warnings
        );

        // Preview MUST NEVER expose any raw secret or absolute home path.
        let serialized = serde_json::to_string(&preview).unwrap();
        for canary in [
            secret_github,
            secret_cursor,
            "CANARY_CODEX_BEARER_777",
            "CANARY_CODEX_STDIO_SECRET",
            secret_gemini_q,
            secret_hermes,
        ] {
            assert!(
                !serialized.contains(canary),
                "preview leaked canary secret: {canary}"
            );
        }
        assert!(!serialized.contains(&home.to_string_lossy().to_string()));

        assert_eq!(preview.servers.len(), 7);

        let gh = preview.servers.iter().find(|s| s.name == "github").unwrap();
        assert_eq!(gh.source_tool, "Claude Code");
        assert_eq!(gh.transport, DiscoveredMcpTransport::Stdio);
        let tok = gh
            .env_keys
            .iter()
            .find(|e| e.key == "GITHUB_PERSONAL_ACCESS_TOKEN")
            .unwrap();
        assert!(tok.sensitive);
        assert_eq!(tok.preview, "已脱敏");
        let lvl = gh.env_keys.iter().find(|e| e.key == "LOG_LEVEL").unwrap();
        assert!(!lvl.sensitive);
        assert_eq!(lvl.preview, "info");

        let cursor_db = preview
            .servers
            .iter()
            .find(|s| s.name == "cursor-db")
            .unwrap();
        assert_eq!(cursor_db.args, vec!["mcp-postgres", "--token=***"]);

        let codex_http = preview
            .servers
            .iter()
            .find(|s| s.name == "codex-http")
            .unwrap();
        assert_eq!(codex_http.source_tool, "Codex");
        assert_eq!(codex_http.transport, DiscoveredMcpTransport::Http);
        assert!(codex_http.has_unsupported_custom_headers);
        let auth_hdr = codex_http
            .header_keys
            .iter()
            .find(|h| h.key == "Authorization")
            .unwrap();
        assert!(auth_hdr.sensitive);
        assert_eq!(auth_hdr.preview, "已脱敏");

        let gemini = preview
            .servers
            .iter()
            .find(|s| s.name == "gemini-remote")
            .unwrap();
        assert_eq!(gemini.source_tool, "Gemini");
        assert_eq!(gemini.transport, DiscoveredMcpTransport::Http);
        assert!(gemini.url.as_deref().unwrap().contains("mode=fast"));
        assert!(gemini.url.as_deref().unwrap().contains("api_key=***"));

        let hermes = preview
            .servers
            .iter()
            .find(|s| s.name == "hermes-local")
            .unwrap();
        assert_eq!(hermes.source_tool, "本地 Hermes");
        assert_eq!(hermes.env_keys[0].preview, "已脱敏");

        // Resolve returns full payloads ONLY for explicitly requested IDs.
        let requested_ids = vec![gh.id.clone(), codex_http.id.clone(), "nonexistent".into()];
        let resolved = resolve_in(&ctx, &requested_ids);
        assert_eq!(resolved.servers.len(), 2);
        assert_eq!(resolved.missing_ids, vec!["nonexistent".to_string()]);

        let resolved_gh = resolved
            .servers
            .iter()
            .find(|s| s.name == "github")
            .unwrap();
        assert_eq!(
            resolved_gh
                .env
                .get("GITHUB_PERSONAL_ACCESS_TOKEN")
                .map(String::as_str),
            Some(secret_github)
        );
        let resolved_http = resolved
            .servers
            .iter()
            .find(|s| s.name == "codex-http")
            .unwrap();
        assert_eq!(resolved_http.auth.as_deref(), Some("header"));
        assert_eq!(
            resolved_http.bearer_token.as_deref(),
            Some("CANARY_CODEX_BEARER_777")
        );
        assert!(!resolved_http.warnings.is_empty());
    }

    #[test]
    fn malformed_files_never_panic_and_other_sources_still_scan() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();

        fs::write(home.join(".claude.json"), "{ invalid json !!!").unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            "[mcp_servers.broken\ncommand = \"unterminated",
        )
        .unwrap();
        fs::create_dir_all(home.join(".hermes")).unwrap();
        fs::write(home.join(".hermes/config.yaml"), "mcp_servers: [::bad yaml").unwrap();

        fs::create_dir_all(home.join(".cursor")).unwrap();
        fs::write(
            home.join(".cursor/mcp.json"),
            r#"{"mcpServers":{"healthy":{"command":"npx","args":["-y","ok"]}}}"#,
        )
        .unwrap();

        let preview = scan_preview_in(&test_ctx(home));
        assert_eq!(preview.servers.len(), 1);
        assert_eq!(preview.servers[0].name, "healthy");
        assert!(!preview.warnings.is_empty());
    }

    #[test]
    fn deduplicates_identical_servers_across_tools_and_keeps_distinct_configs() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();

        // Identical "context7" in Claude Code and Cursor -> merged into 1 entry with both sourceTools.
        fs::write(
            home.join(".claude.json"),
            r#"{
              "mcpServers": {
                "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] },
                "github": { "command": "npx", "args": ["-y", "gh-mcp"] }
              }
            }"#,
        )
        .unwrap();

        fs::create_dir_all(home.join(".cursor")).unwrap();
        fs::write(
            home.join(".cursor/mcp.json"),
            r#"{
              "mcpServers": {
                "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] },
                "github": { "url": "https://api.githubcopilot.com/mcp/" }
              }
            }"#,
        )
        .unwrap();

        let preview = scan_preview_in(&test_ctx(home));
        let context7: Vec<_> = preview
            .servers
            .iter()
            .filter(|s| s.name == "context7")
            .collect();
        assert_eq!(context7.len(), 1);
        assert_eq!(context7[0].source_tool, "Claude Code");
        assert_eq!(
            context7[0].source_tools,
            vec!["Claude Code".to_string(), "Cursor".to_string()]
        );

        let github: Vec<_> = preview
            .servers
            .iter()
            .filter(|s| s.name == "github")
            .collect();
        assert_eq!(github.len(), 2);
        assert_ne!(github[0].id, github[1].id);
    }

    #[test]
    fn excludes_hermes_cli_when_it_matches_active_managed_home_or_disallowed() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        let hermes_dir = home.join(".hermes");
        fs::create_dir_all(&hermes_dir).unwrap();
        fs::write(
            hermes_dir.join("config.yaml"),
            "mcp_servers:\n  mine:\n    command: npx\n    args: ['-y', 'demo']\n",
        )
        .unwrap();

        // When active_hermes_home IS ~/.hermes, exclude it.
        let mut ctx = test_ctx(home);
        ctx.active_hermes_home = Some(hermes_dir.clone());
        let res = scan_preview_in(&ctx);
        assert!(res.servers.is_empty());

        // When allow_hermes_cli is false (e.g. managed policy), exclude it.
        let mut ctx2 = test_ctx(home);
        ctx2.allow_hermes_cli = false;
        let res2 = scan_preview_in(&ctx2);
        assert!(res2.servers.is_empty());
    }

    #[test]
    fn handles_hermes_env_placeholder_authorization_header_safely() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        fs::create_dir_all(home.join(".hermes")).unwrap();
        fs::write(
            home.join(".hermes/config.yaml"),
            r#"
mcp_servers:
  remote-ref:
    url: https://mcp.example.com/v1
    headers:
      Authorization: "Bearer ${MCP_REMOTE_REF_API_KEY}"
"#,
        )
        .unwrap();

        let ctx = test_ctx(home);
        let preview = scan_preview_in(&ctx);
        assert_eq!(preview.servers.len(), 1);
        let id = preview.servers[0].id.clone();
        let resolved = resolve_in(&ctx, &[id]);
        assert_eq!(resolved.servers.len(), 1);
        assert_eq!(resolved.servers[0].bearer_token, None);
        assert_eq!(resolved.servers[0].auth, None);
        assert!(!resolved.servers[0].warnings.is_empty());
    }

    #[test]
    fn toml_parser_supports_windows_paths_multiline_strings_and_array_of_tables() {
        let toml = r#"
model = "gpt-6.3-astra"
approval_policy = "on-request"

[projects."/Users/demo/project-alpha"]
trust_level = "trusted"

[[projects]]
path = '/tmp/demo'

[mcp_servers.'win.server']
command = 'C:\Tools\mcp\server.exe'
args = ["--flag", """multi
line"""]
startup_timeout_sec = 30
enabled = true
bearer_token_env_var = "MY_CODEX_TOKEN"

[mcp_servers.'win.server'.env]
PATH_HINT = "C:\\Program Files\\Node"
"#;
        let servers = parse_toml_mcp_servers(toml).unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].name, "win.server");
        assert_eq!(
            servers[0].command.as_deref(),
            Some(r"C:\Tools\mcp\server.exe")
        );
        assert_eq!(servers[0].args, vec!["--flag", "multi\nline"]);
        assert_eq!(
            servers[0].env.get("PATH_HINT").map(String::as_str),
            Some(r"C:\Program Files\Node")
        );
    }

    #[tokio::test]
    #[serial]
    async fn isolated_mode_and_remote_mode_block_host_discovery_and_resolution() {
        let _reset = TestReset;
        let tmp = TempDir::new().unwrap();
        let isolated_dir = tmp.path().canonicalize().unwrap().join("enterprise-home");
        fs::create_dir_all(&isolated_dir).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = ConnectionMode::Remote;
        }
        let remote_res = discover_with_state(&state, true).await.unwrap();
        assert!(!remote_res.enabled);
        assert!(!remote_res.isolated);
        assert!(remote_res.servers.is_empty());
        assert!(resolve_with_state(&state, vec!["claude-code:demo".into()])
            .await
            .is_err());

        // Enterprise isolated single-profile mode
        {
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = ConnectionMode::Managed;
            inner.hermes_home = isolated_dir.to_string_lossy().into_owned();
            inner.hermes_home_base = isolated_dir.to_string_lossy().into_owned();
        }
        replace_managed_gateway_scope(ManagedGatewayScope::Isolated(isolated_dir.clone()), None)
            .unwrap();

        let iso_res = discover_with_state(&state, true).await.unwrap();
        assert!(!iso_res.enabled);
        assert!(iso_res.isolated);
        assert!(iso_res.servers.is_empty());
        assert!(resolve_with_state(&state, vec!["claude-code:demo".into()])
            .await
            .is_err());

        let _ = replace_managed_policy_dir(None);
    }

    #[test]
    fn chinese_multibyte_authorization_header_never_panics() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        fs::write(
            home.join(".claude.json"),
            r#"{
              "mcpServers": {
                "cn-auth": {
                  "url": "https://mcp.example.com/v1",
                  "headers": {
                    "Authorization": "请替换为你的Token"
                  }
                },
                "cn-bearer": {
                  "url": "https://mcp.example.com/v2",
                  "headers": {
                    "Authorization": "Bearer 请替换为你的令牌"
                  }
                }
              }
            }"#,
        )
        .unwrap();

        let ctx = test_ctx(home);
        let preview = scan_preview_in(&ctx);
        assert_eq!(preview.servers.len(), 2);
        let cn_auth = preview
            .servers
            .iter()
            .find(|s| s.name == "cn-auth")
            .unwrap();
        assert!(cn_auth.has_unsupported_custom_headers);
        assert_eq!(cn_auth.auth, None);

        let cn_bearer = preview
            .servers
            .iter()
            .find(|s| s.name == "cn-bearer")
            .unwrap();
        assert_eq!(cn_bearer.auth.as_deref(), Some("header"));

        let resolved = resolve_in(&ctx, &[cn_auth.id.clone(), cn_bearer.id.clone()]);
        let res_auth = resolved
            .servers
            .iter()
            .find(|s| s.name == "cn-auth")
            .unwrap();
        assert_eq!(res_auth.auth, None);
        assert_eq!(res_auth.bearer_token, None);

        let res_bearer = resolved
            .servers
            .iter()
            .find(|s| s.name == "cn-bearer")
            .unwrap();
        assert_eq!(res_bearer.auth.as_deref(), Some("header"));
        assert_eq!(res_bearer.bearer_token.as_deref(), Some("请替换为你的令牌"));
    }

    #[test]
    fn masks_cli_flags_dsn_urls_kv_urls_userinfo_and_fragment_secrets_in_preview() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();

        let secret_hdr = "CANARY_HDR_VAL_111";
        let secret_env_arg = "CANARY_ENV_ARG_222";
        let secret_user_pass = "CANARY_UPASS_333";
        let secret_dsn_pass = "CANARY_DSN_PASS_444";
        let secret_db_env = "CANARY_DB_ENV_555";
        let secret_url_user = "CANARY_URL_USER_666";
        let secret_frag = "CANARY_FRAG_TOK_777";
        let secret_malformed_user = "CANARY_BAD_URL_USER_888";

        fs::write(
            home.join(".claude.json"),
            format!(
                r#"{{
                  "mcpServers": {{
                    "arg-secrets": {{
                      "command": "mcp-proxy",
                      "args": [
                        "-H", "Authorization: Bearer {secret_hdr}",
                        "--header", "X-Custom: {secret_hdr}",
                        "-e", "API_SECRET={secret_env_arg}",
                        "--env", "MY_TOKEN={secret_env_arg}",
                        "-u", "admin:{secret_user_pass}",
                        "-p", "{secret_user_pass}",
                        "PLAIN_TOKEN={secret_env_arg}",
                        "postgresql://dbadmin:{secret_dsn_pass}@db.internal:5432/prod?sslmode=require"
                      ],
                      "env": {{
                        "DATABASE_URL": "postgresql://app:{secret_db_env}@pg.internal:5432/app",
                        "REDIS_URL": "redis://:{secret_db_env}@redis.internal:6379/0",
                        "PUBLIC_ENDPOINT": "https://api.example/v1"
                      }}
                    }},
                    "url-user-frag": {{
                      "url": "https://{secret_url_user}@mcp.example.com/sse#access_token={secret_frag}&state=ok"
                    }},
                    "bad-url": {{
                      "url": "https://{secret_malformed_user}@bad host:9999/mcp?secret={secret_frag}#tok={secret_frag}"
                    }}
                  }}
                }}"#
            ),
        )
        .unwrap();

        let preview = scan_preview_in(&test_ctx(home));
        let serialized = serde_json::to_string(&preview).unwrap();
        for canary in [
            secret_hdr,
            secret_env_arg,
            secret_user_pass,
            secret_dsn_pass,
            secret_db_env,
            secret_url_user,
            secret_frag,
            secret_malformed_user,
        ] {
            assert!(
                !serialized.contains(canary),
                "preview leaked secret canary: {canary}\nserialized={serialized}"
            );
        }

        let arg_srv = preview
            .servers
            .iter()
            .find(|s| s.name == "arg-secrets")
            .unwrap();
        let db_env = arg_srv
            .env_keys
            .iter()
            .find(|e| e.key == "DATABASE_URL")
            .unwrap();
        assert!(db_env.sensitive);
        assert_eq!(db_env.preview, "已脱敏");
        let pub_ep = arg_srv
            .env_keys
            .iter()
            .find(|e| e.key == "PUBLIC_ENDPOINT")
            .unwrap();
        assert!(!pub_ep.sensitive);
        assert_eq!(pub_ep.preview, "https://api.example/v1");
    }

    #[test]
    fn clears_header_auth_when_no_valid_plaintext_bearer_token_exists() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        fs::create_dir_all(home.join(".hermes")).unwrap();
        fs::write(
            home.join(".hermes/config.yaml"),
            r#"
mcp_servers:
  header-no-token:
    url: https://mcp.example.com/a
    auth: header
  header-placeholder:
    url: https://mcp.example.com/b
    auth: header
    headers:
      Authorization: "Bearer ${ENV_TOK}"
  header-literal-bearer:
    url: https://mcp.example.com/c
    auth: header
    headers:
      Authorization: "Bearer Bearer"
"#,
        )
        .unwrap();

        let ctx = test_ctx(home);
        let preview = scan_preview_in(&ctx);
        assert_eq!(preview.servers.len(), 3);
        for srv in &preview.servers {
            assert_eq!(
                srv.auth, None,
                "preview auth should be None for {}",
                srv.name
            );
        }

        let ids: Vec<String> = preview.servers.iter().map(|s| s.id.clone()).collect();
        let resolved = resolve_in(&ctx, &ids);
        assert_eq!(resolved.servers.len(), 3);
        for srv in &resolved.servers {
            assert_eq!(
                srv.auth, None,
                "resolved auth should be None for {}",
                srv.name
            );
            assert_eq!(srv.bearer_token, None);
            assert!(!srv.warnings.is_empty());
        }
    }

    #[test]
    fn skips_disabled_or_enabled_false_servers_across_json_yaml_and_toml() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();

        // JSON: disabled: true & enabled: false skipped; active kept
        fs::write(
            home.join(".claude.json"),
            r#"{
              "mcpServers": {
                "json-disabled": { "command": "npx", "args": ["a"], "disabled": true },
                "json-enabled-false": { "command": "npx", "args": ["b"], "enabled": false },
                "json-active": { "command": "npx", "args": ["c"], "disabled": false, "enabled": true }
              }
            }"#,
        )
        .unwrap();

        // TOML: disabled = true & enabled = false skipped; active kept
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::write(
            home.join(".codex/config.toml"),
            r#"
[mcp_servers.toml-disabled]
command = "npx"
disabled = true

[mcp_servers.toml-enabled-false]
command = "npx"
enabled = false

[mcp_servers.toml-active]
command = "npx"
enabled = true
"#,
        )
        .unwrap();

        // YAML: disabled: true & enabled: false skipped; active kept
        fs::create_dir_all(home.join(".hermes")).unwrap();
        fs::write(
            home.join(".hermes/config.yaml"),
            r#"
mcp_servers:
  yaml-disabled:
    command: npx
    disabled: true
  yaml-enabled-false:
    command: npx
    enabled: false
  yaml-active:
    command: npx
    enabled: true
"#,
        )
        .unwrap();

        let preview = scan_preview_in(&test_ctx(home));
        let names: Vec<&str> = preview.servers.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, vec!["json-active", "toml-active", "yaml-active"]);
    }

    #[test]
    fn toml_inline_server_table_multiline_trailing_quotes_nesting_cap_and_gemini_home() {
        let toml = r#"
[mcp_servers]
inline_srv = { command = "uvx", args = ["demo", """say "hi""""], env = { MODE = "fast" } }
"#;
        let servers = parse_toml_mcp_servers(toml).unwrap();
        assert_eq!(servers.len(), 1);
        assert_eq!(servers[0].name, "inline_srv");
        assert_eq!(servers[0].command.as_deref(), Some("uvx"));
        assert_eq!(servers[0].args, vec!["demo", r#"say "hi""#]);
        assert_eq!(servers[0].env.get("MODE").map(String::as_str), Some("fast"));

        // Deeply nested arrays should fail cleanly rather than stack-overflow.
        let deep = format!("x = {}{}", "[".repeat(64), "]".repeat(64));
        assert!(parse_toml_mcp_servers(&deep).is_err());

        // $GEMINI_CLI_HOME/.gemini/settings.json compatibility
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        let gemini_cli_home = home.join("custom-gemini-home");
        fs::create_dir_all(gemini_cli_home.join(".gemini")).unwrap();
        fs::write(
            gemini_cli_home.join(".gemini/settings.json"),
            r#"{"mcpServers":{"gem-nested":{"url":"https://gem.example/mcp"}}}"#,
        )
        .unwrap();
        let mut ctx = test_ctx(home);
        ctx.gemini_home = Some(gemini_cli_home);
        let preview = scan_preview_in(&ctx);
        assert_eq!(preview.servers.len(), 1);
        assert_eq!(preview.servers[0].name, "gem-nested");
    }
}
