//! 本机订阅 CLI / 桌面工具的零密钥 `stat`-only 存在性探测。
//!
//! 隐私与安全边界（红线）：
//! - **零密钥读取**：绝不打开、读取或解析任何文件（如 `auth.json`、`.credentials.json`、
//!   `oauth_creds.json`、SQLite 数据库），仅做 `fs::metadata`（`stat`）存在性探测；
//! - **零子进程 / 零钥匙串**：绝不派生子进程（不跑 `--version`，不调 `security`），
//!   避免阻塞与 macOS 钥匙串 ACL 弹窗；
//! - **零路径泄露**：返回结果仅包含固定工具枚举、存在性布尔值与静态中文提示文案，
//!   绝不把本机文件路径、环境变量值或 token 内容传回 WebView；
//! - **仅受管本地模式**：在远程连接或外接模式下由命令层直接短路返回空列表。

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::environment::now_ms;

/// 限制 PATH 扫描分段数，防止异常超长 PATH 拖慢探测。
const MAX_PATH_ENTRIES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalSubscriptionPresenceSignal {
    Detected,
    InstalledOnly,
    NotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalSubscriptionEvidenceKind {
    BinaryAndMarker,
    AppAndMarker,
    ConfigMarker,
    Binary,
    App,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LocalSubscriptionActionKind {
    OauthLogin,
    GuidanceOnly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLocalSubscriptionTool {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub has_auth_marker: bool,
    pub signal: LocalSubscriptionPresenceSignal,
    pub evidence: LocalSubscriptionEvidenceKind,
    pub detail: String,
    pub mapped_oauth_provider_id: Option<String>,
    pub action_kind: LocalSubscriptionActionKind,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSubscriptionPresenceResult {
    pub generated_at_ms: u64,
    pub managed_local_mode: bool,
    pub tools: Vec<DiscoveredLocalSubscriptionTool>,
}

/// 可选的本机目录环境变量覆盖（供单测与真实环境复用，均经过绝对本地路径校验）。
#[derive(Debug, Default, Clone)]
pub(crate) struct SubscriptionEnvOverrides {
    pub codex_home: Option<OsString>,
    pub gemini_cli_home: Option<OsString>,
    pub claude_config_dir: Option<OsString>,
    pub appdata: Option<OsString>,
    pub local_appdata: Option<OsString>,
}

impl SubscriptionEnvOverrides {
    pub fn from_env() -> Self {
        Self {
            codex_home: std::env::var_os("CODEX_HOME"),
            gemini_cli_home: std::env::var_os("GEMINI_CLI_HOME"),
            claude_config_dir: std::env::var_os("CLAUDE_CONFIG_DIR"),
            appdata: std::env::var_os("APPDATA"),
            local_appdata: std::env::var_os("LOCALAPPDATA"),
        }
    }
}

/// 返回空结果（非受管本地模式短路路径）。
pub fn empty_non_managed_result() -> LocalSubscriptionPresenceResult {
    LocalSubscriptionPresenceResult {
        generated_at_ms: now_ms(),
        managed_local_mode: false,
        tools: Vec::new(),
    }
}

/// 在本机环境中执行零密钥 `stat`-only 存在性探测。
pub fn discover_local_subscriptions() -> LocalSubscriptionPresenceResult {
    let Some(home) = dirs::home_dir() else {
        return LocalSubscriptionPresenceResult {
            generated_at_ms: now_ms(),
            managed_local_mode: true,
            tools: Vec::new(),
        };
    };
    let path_env = std::env::var_os("PATH");
    let overrides = SubscriptionEnvOverrides::from_env();
    discover_local_subscriptions_in(
        &home,
        path_env.as_deref(),
        &overrides,
        &default_app_roots(&home, &overrides),
    )
}

/// 纯 `stat`-only 探测入口（所有路径可由单测注入隔离目录）。
pub(crate) fn discover_local_subscriptions_in(
    home: &Path,
    path_env: Option<&OsStr>,
    overrides: &SubscriptionEnvOverrides,
    app_roots: &[PathBuf],
) -> LocalSubscriptionPresenceResult {
    let path_dirs = bounded_local_path_dirs(path_env);
    let mut tools = Vec::with_capacity(4);

    if let Some(codex) = probe_codex(home, &path_dirs, overrides) {
        tools.push(codex);
    }
    if let Some(agy) = probe_antigravity(home, &path_dirs, overrides, app_roots) {
        tools.push(agy);
    }
    if let Some(gemini) = probe_gemini_cli(home, &path_dirs, overrides) {
        tools.push(gemini);
    }
    if let Some(claude) = probe_claude_code(home, &path_dirs, overrides) {
        tools.push(claude);
    }

    LocalSubscriptionPresenceResult {
        generated_at_ms: now_ms(),
        managed_local_mode: true,
        tools,
    }
}

fn default_app_roots(home: &Path, overrides: &SubscriptionEnvOverrides) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    #[cfg(target_os = "macos")]
    {
        roots.push(PathBuf::from("/Applications"));
        roots.push(home.join("Applications"));
    }
    if let Some(dir) = sanitize_local_dir(overrides.local_appdata.as_deref()) {
        roots.push(dir.join("Programs"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = home;
    }
    roots
}

/// 校验路径是否为安全的本机绝对路径（拒绝空值、相对路径、网络共享 UNC 路径 `\\...` / `//...`）。
pub(crate) fn is_safe_local_abs_path(path: &Path) -> bool {
    if !path.is_absolute() {
        return false;
    }
    let raw = path.to_string_lossy();
    !(raw.starts_with(r"\\") || raw.starts_with("//"))
}

fn sanitize_local_dir(raw: Option<&OsStr>) -> Option<PathBuf> {
    let value = raw?;
    let trimmed = value.to_string_lossy().trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    let path = PathBuf::from(trimmed);
    if !is_safe_local_abs_path(&path) {
        return None;
    }
    Some(path)
}

fn bounded_local_path_dirs(path_env: Option<&OsStr>) -> Vec<PathBuf> {
    let Some(raw) = path_env else {
        return Vec::new();
    };
    std::env::split_paths(raw)
        .filter(|dir| is_safe_local_abs_path(dir))
        .take(MAX_PATH_ENTRIES)
        .collect()
}

/// 严格 `stat`-only 文件存在性检查（仅看 metadata，绝不打开文件）。
fn stat_file_exists(path: &Path) -> bool {
    if !is_safe_local_abs_path(path) {
        return false;
    }
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file())
}

/// 严格 `stat`-only 目录存在性检查（仅看 metadata，绝不枚举或读取内容）。
fn stat_dir_exists(path: &Path) -> bool {
    if !is_safe_local_abs_path(path) {
        return false;
    }
    std::fs::metadata(path).is_ok_and(|meta| meta.is_dir())
}

fn binary_names(stem: &str) -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        vec![
            format!("{stem}.exe"),
            format!("{stem}.cmd"),
            format!("{stem}.bat"),
            stem.to_string(),
        ]
    }
    #[cfg(not(target_os = "windows"))]
    {
        vec![stem.to_string()]
    }
}

fn stat_binary_on_path_or_candidates(
    stem: &str,
    path_dirs: &[PathBuf],
    extra_candidates: &[PathBuf],
) -> bool {
    let names = binary_names(stem);
    for cand in extra_candidates {
        if stat_file_exists(cand) {
            return true;
        }
    }
    for dir in path_dirs {
        for name in &names {
            if stat_file_exists(&dir.join(name)) {
                return true;
            }
        }
    }
    false
}

fn probe_codex(
    home: &Path,
    path_dirs: &[PathBuf],
    overrides: &SubscriptionEnvOverrides,
) -> Option<DiscoveredLocalSubscriptionTool> {
    let mut extras = vec![home.join(".local").join("bin").join("codex")];
    if let Some(appdata) = sanitize_local_dir(overrides.appdata.as_deref()) {
        extras.push(appdata.join("npm").join("codex.cmd"));
        extras.push(appdata.join("npm").join("codex"));
    }
    let has_binary = stat_binary_on_path_or_candidates("codex", path_dirs, &extras);

    let config_dir =
        sanitize_local_dir(overrides.codex_home.as_deref()).unwrap_or_else(|| home.join(".codex"));
    let has_auth_marker = stat_file_exists(&config_dir.join("auth.json"));

    if !has_binary && !has_auth_marker {
        return None;
    }

    let (signal, evidence, detail) = match (has_binary, has_auth_marker) {
        (true, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::BinaryAndMarker,
            "检测到本机已安装 Codex CLI 并存在配置痕迹（仅存在性探测，未读取密钥）",
        ),
        (false, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::ConfigMarker,
            "检测到本机存在 Codex 配置痕迹（仅存在性探测，未读取密钥）",
        ),
        (true, false) => (
            LocalSubscriptionPresenceSignal::InstalledOnly,
            LocalSubscriptionEvidenceKind::Binary,
            "检测到本机已安装 Codex CLI，可通过安全 OAuth 一键接入 ChatGPT / Codex 订阅",
        ),
        (false, false) => return None,
    };

    Some(DiscoveredLocalSubscriptionTool {
        id: "codex".to_string(),
        label: "Codex CLI".to_string(),
        installed: has_binary,
        has_auth_marker,
        signal,
        evidence,
        detail: detail.to_string(),
        mapped_oauth_provider_id: Some("openai-codex".to_string()),
        action_kind: LocalSubscriptionActionKind::OauthLogin,
    })
}

fn probe_antigravity(
    home: &Path,
    path_dirs: &[PathBuf],
    overrides: &SubscriptionEnvOverrides,
    app_roots: &[PathBuf],
) -> Option<DiscoveredLocalSubscriptionTool> {
    let extras = vec![
        home.join(".local").join("bin").join("agy"),
        PathBuf::from("/usr/bin/agy"),
    ];
    let has_binary = stat_binary_on_path_or_candidates("agy", path_dirs, &extras);

    let has_app = app_roots.iter().any(|root| {
        stat_dir_exists(&root.join("Antigravity.app"))
            || stat_file_exists(&root.join("Antigravity").join("Antigravity.exe"))
    });

    let mut marker_dirs = vec![
        home.join(".gemini").join("antigravity-cli"),
        home.join(".gemini").join("antigravity"),
        home.join("Library")
            .join("Application Support")
            .join("Antigravity"),
    ];
    if let Some(appdata) = sanitize_local_dir(overrides.appdata.as_deref()) {
        marker_dirs.push(appdata.join("Antigravity"));
    }
    let has_marker = marker_dirs.iter().any(|dir| stat_dir_exists(dir));

    let installed = has_binary || has_app;
    if !installed && !has_marker {
        return None;
    }

    let (signal, evidence, detail) = match (has_binary, has_app, has_marker) {
        (true, _, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::BinaryAndMarker,
            "检测到本机已安装 Antigravity (AGY) 并存在配置目录（仅存在性探测，未读取密钥）",
        ),
        (false, true, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::AppAndMarker,
            "检测到本机已安装 Antigravity 应用并存在配置目录（仅存在性探测，未读取密钥）",
        ),
        (false, false, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::ConfigMarker,
            "检测到本机存在 Antigravity (AGY) 配置目录（仅存在性探测，未读取密钥）",
        ),
        (true, _, false) => (
            LocalSubscriptionPresenceSignal::InstalledOnly,
            LocalSubscriptionEvidenceKind::Binary,
            "检测到本机已安装 Antigravity (AGY)，可通过安全 OAuth 接入 Google AI Ultra 订阅",
        ),
        (false, true, false) => (
            LocalSubscriptionPresenceSignal::InstalledOnly,
            LocalSubscriptionEvidenceKind::App,
            "检测到本机已安装 Antigravity 应用，可通过安全 OAuth 接入 Google AI Ultra 订阅",
        ),
        (false, false, false) => return None,
    };

    Some(DiscoveredLocalSubscriptionTool {
        id: "antigravity".to_string(),
        label: "Antigravity (AGY)".to_string(),
        installed,
        has_auth_marker: has_marker,
        signal,
        evidence,
        detail: detail.to_string(),
        mapped_oauth_provider_id: Some("google-ai-ultra".to_string()),
        action_kind: LocalSubscriptionActionKind::OauthLogin,
    })
}

fn probe_gemini_cli(
    home: &Path,
    path_dirs: &[PathBuf],
    overrides: &SubscriptionEnvOverrides,
) -> Option<DiscoveredLocalSubscriptionTool> {
    let extras = vec![home.join(".local").join("bin").join("gemini")];
    let has_binary = stat_binary_on_path_or_candidates("gemini", path_dirs, &extras);

    let config_dir = sanitize_local_dir(overrides.gemini_cli_home.as_deref())
        .unwrap_or_else(|| home.join(".gemini"));
    let has_auth_marker = stat_file_exists(&config_dir.join("oauth_creds.json"))
        || stat_file_exists(&config_dir.join("google_accounts.json"));

    if !has_binary && !has_auth_marker {
        return None;
    }

    let (signal, evidence, detail) = match (has_binary, has_auth_marker) {
        (true, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::BinaryAndMarker,
            "检测到本机已安装 Gemini CLI 并存在凭据文件（仅存在性探测，未读取密钥）",
        ),
        (false, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::ConfigMarker,
            "检测到本机存在 Gemini CLI 凭据文件（仅存在性探测，未读取密钥）",
        ),
        (true, false) => (
            LocalSubscriptionPresenceSignal::InstalledOnly,
            LocalSubscriptionEvidenceKind::Binary,
            "检测到本机已安装 Gemini CLI，可通过安全 OAuth 单独授权 Google AI Ultra",
        ),
        (false, false) => return None,
    };

    Some(DiscoveredLocalSubscriptionTool {
        id: "gemini-cli".to_string(),
        label: "Gemini CLI".to_string(),
        installed: has_binary,
        has_auth_marker,
        signal,
        evidence,
        detail: detail.to_string(),
        mapped_oauth_provider_id: Some("google-ai-ultra".to_string()),
        action_kind: LocalSubscriptionActionKind::OauthLogin,
    })
}

fn probe_claude_code(
    home: &Path,
    path_dirs: &[PathBuf],
    overrides: &SubscriptionEnvOverrides,
) -> Option<DiscoveredLocalSubscriptionTool> {
    let extras = vec![
        home.join(".claude").join("local").join("claude"),
        home.join(".local").join("bin").join("claude"),
    ];
    let has_binary = stat_binary_on_path_or_candidates("claude", path_dirs, &extras);

    let config_dir = sanitize_local_dir(overrides.claude_config_dir.as_deref())
        .unwrap_or_else(|| home.join(".claude"));
    let has_auth_marker = stat_file_exists(&config_dir.join(".credentials.json"));

    if !has_binary && !has_auth_marker {
        return None;
    }

    let (signal, evidence, detail) = match (has_binary, has_auth_marker) {
        (true, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::BinaryAndMarker,
            "检测到本机已安装 Claude Code；Anthropic 订阅不支持直连，可在「模型」配置 API Key 或在「编程 Agent」委派",
        ),
        (false, true) => (
            LocalSubscriptionPresenceSignal::Detected,
            LocalSubscriptionEvidenceKind::ConfigMarker,
            "检测到本机存在 Claude Code 配置痕迹；Anthropic 订阅不支持直连，请通过 API Key 或「编程 Agent」使用",
        ),
        (true, false) => (
            LocalSubscriptionPresenceSignal::InstalledOnly,
            LocalSubscriptionEvidenceKind::Binary,
            "检测到本机已安装 Claude Code，可在「编程 Agent」委派任务，或在「模型」配置 Anthropic API Key",
        ),
        (false, false) => return None,
    };

    Some(DiscoveredLocalSubscriptionTool {
        id: "claude-code".to_string(),
        label: "Claude Code".to_string(),
        installed: has_binary,
        has_auth_marker,
        signal,
        evidence,
        detail: detail.to_string(),
        mapped_oauth_provider_id: None,
        action_kind: LocalSubscriptionActionKind::GuidanceOnly,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::fs;
    use tempfile::TempDir;

    #[test]
    fn empty_home_returns_zero_tools() {
        let dir = TempDir::new().unwrap();
        let res = discover_local_subscriptions_in(
            dir.path(),
            None,
            &SubscriptionEnvOverrides::default(),
            &[],
        );
        assert!(res.managed_local_mode);
        assert!(res.tools.is_empty());
    }

    #[test]
    fn detects_codex_and_antigravity_without_reading_secret_contents_or_leaking_paths() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();

        // Write canary secrets into auth files that MUST NEVER be read or leaked.
        let canary_codex = "CANARY_SECRET_CODEX_REFRESH_TOKEN_998877";
        let canary_claude = "CANARY_SECRET_CLAUDE_OAUTH_TOKEN_665544";
        let canary_gemini = "CANARY_SECRET_GEMINI_OAUTH_TOKEN_332211";

        let bin_dir = home.join("bin");
        fs::create_dir_all(&bin_dir).unwrap();
        fs::write(bin_dir.join("codex"), "#!/bin/sh\n").unwrap();

        fs::create_dir_all(home.join(".codex")).unwrap();
        let codex_auth = home.join(".codex").join("auth.json");
        fs::write(&codex_auth, format!(r#"{{"tokens": "{canary_codex}"}}"#)).unwrap();

        fs::create_dir_all(home.join(".gemini").join("antigravity-cli")).unwrap();
        let apps_dir = home.join("Apps");
        fs::create_dir_all(apps_dir.join("Antigravity.app")).unwrap();

        fs::write(
            home.join(".gemini").join("oauth_creds.json"),
            format!(r#"{{"access_token": "{canary_gemini}"}}"#),
        )
        .unwrap();

        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(
            home.join(".claude").join(".credentials.json"),
            format!(r#"{{"claudeAiOauth": {{"accessToken": "{canary_claude}"}}}}"#),
        )
        .unwrap();

        let res = discover_local_subscriptions_in(
            home,
            Some(bin_dir.as_os_str()),
            &SubscriptionEnvOverrides::default(),
            &[apps_dir],
        );

        let serialized = serde_json::to_string(&res).unwrap();
        assert!(!serialized.contains(canary_codex));
        assert!(!serialized.contains(canary_claude));
        assert!(!serialized.contains(canary_gemini));
        // Never leak home filesystem path to WebView.
        assert!(!serialized.contains(&home.to_string_lossy().to_string()));

        assert_eq!(res.tools.len(), 4);

        let codex = res.tools.iter().find(|t| t.id == "codex").unwrap();
        assert_eq!(codex.installed, true);
        assert_eq!(codex.has_auth_marker, true);
        assert_eq!(codex.signal, LocalSubscriptionPresenceSignal::Detected);
        assert_eq!(
            codex.evidence,
            LocalSubscriptionEvidenceKind::BinaryAndMarker
        );
        assert_eq!(
            codex.mapped_oauth_provider_id.as_deref(),
            Some("openai-codex")
        );
        assert_eq!(codex.action_kind, LocalSubscriptionActionKind::OauthLogin);

        let agy = res.tools.iter().find(|t| t.id == "antigravity").unwrap();
        assert_eq!(agy.installed, true);
        assert_eq!(agy.has_auth_marker, true);
        assert_eq!(agy.signal, LocalSubscriptionPresenceSignal::Detected);
        assert_eq!(agy.evidence, LocalSubscriptionEvidenceKind::AppAndMarker);
        assert_eq!(
            agy.mapped_oauth_provider_id.as_deref(),
            Some("google-ai-ultra")
        );
        assert_eq!(agy.action_kind, LocalSubscriptionActionKind::OauthLogin);

        let gemini = res.tools.iter().find(|t| t.id == "gemini-cli").unwrap();
        assert_eq!(gemini.installed, false);
        assert_eq!(gemini.has_auth_marker, true);
        assert_eq!(gemini.evidence, LocalSubscriptionEvidenceKind::ConfigMarker);

        let claude = res.tools.iter().find(|t| t.id == "claude-code").unwrap();
        assert_eq!(claude.has_auth_marker, true);
        assert_eq!(claude.mapped_oauth_provider_id, None);
        assert_eq!(
            claude.action_kind,
            LocalSubscriptionActionKind::GuidanceOnly
        );
    }

    #[cfg(unix)]
    #[test]
    fn stat_only_succeeds_even_when_auth_file_is_unreadable_mode_000() {
        use std::os::unix::fs::PermissionsExt;

        let dir = TempDir::new().unwrap();
        let codex_dir = dir.path().join(".codex");
        fs::create_dir_all(&codex_dir).unwrap();
        let auth_path = codex_dir.join("auth.json");
        fs::write(&auth_path, r#"{"secret":"unreadable"}"#).unwrap();
        fs::set_permissions(&auth_path, fs::Permissions::from_mode(0o000)).unwrap();

        let res = discover_local_subscriptions_in(
            dir.path(),
            None,
            &SubscriptionEnvOverrides::default(),
            &[],
        );

        // Restore permissions so TempDir cleanup succeeds cleanly on all environments.
        let _ = fs::set_permissions(&auth_path, fs::Permissions::from_mode(0o600));

        let codex = res.tools.iter().find(|t| t.id == "codex").unwrap();
        assert_eq!(codex.has_auth_marker, true);
        assert_eq!(codex.evidence, LocalSubscriptionEvidenceKind::ConfigMarker);
    }

    #[test]
    fn rejects_relative_and_unc_path_overrides() {
        assert!(!is_safe_local_abs_path(Path::new("relative/codex")));
        assert!(!is_safe_local_abs_path(Path::new(r"\\server\share\codex")));
        assert!(!is_safe_local_abs_path(Path::new("//server/share/codex")));

        let dir = TempDir::new().unwrap();
        let custom_codex = dir.path().join("custom_codex");
        fs::create_dir_all(&custom_codex).unwrap();
        fs::write(custom_codex.join("auth.json"), "{}").unwrap();

        // Valid absolute override works.
        let overrides = SubscriptionEnvOverrides {
            codex_home: Some(custom_codex.as_os_str().to_os_string()),
            ..Default::default()
        };
        let res = discover_local_subscriptions_in(dir.path(), None, &overrides, &[]);
        assert_eq!(res.tools.len(), 1);
        assert_eq!(res.tools[0].id, "codex");

        // Relative override is ignored (falls back to home/.codex which doesn't exist).
        let bad_overrides = SubscriptionEnvOverrides {
            codex_home: Some(OsString::from("relative/path")),
            ..Default::default()
        };
        let res_bad = discover_local_subscriptions_in(dir.path(), None, &bad_overrides, &[]);
        assert!(res_bad.tools.is_empty());
    }

    #[test]
    fn empty_non_managed_result_marks_managed_false_and_returns_no_tools() {
        let res = empty_non_managed_result();
        assert!(!res.managed_local_mode);
        assert!(res.tools.is_empty());
    }
}
