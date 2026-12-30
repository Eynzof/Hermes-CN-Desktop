//! 编程Agent CLI（DSH / Codex / Antigravity CLI / Claude Code）的深度检测：安装状态、版本、登录态。
//!
//! 与 environment.rs 的声明式工具体检互补：那边只做 PATH 快检行，这里为
//! 「编程Agent」设置页提供更完整的状态——覆盖 PATH 之外的常见安装点
//! （~/.claude/local/claude、~/.local/bin），并探测登录态（凭据文件存在性/元数据优先，
//! macOS 兜底查钥匙串条目的存在性）。
//!
//! 隐私边界：登录态探测**绝不读取 token 密文**——凭据文件只解析
//! `claudeAiOauth.expiresAt` 等元数据字段或只检查文件存在性与大小；
//! macOS `security` 查询不带 `-w`（只确认条目存在，不导出密码，也不会触发钥匙串 ACL 授权弹窗）。

use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};

use crate::environment::{find_on_path, now_ms, CommandProbe};

pub const CLAUDE_KEYCHAIN_SERVICE: &str = "Claude Code-credentials";
pub const CODEX_KEYCHAIN_SERVICE: &str = "Codex Auth";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CodingAgentLoginState {
    LoggedIn,
    Expired,
    NotLoggedIn,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingAgentStatus {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    pub login_state: CodingAgentLoginState,
    /// 人话补充（过期时间、凭据位置等），不含任何秘密。
    pub login_detail: Option<String>,
    pub config_dir: String,
    /// hermes 侧对应的委派技能名（用于设置页联动技能开关）。
    pub skill_name: String,
    pub install_hint: String,
    pub login_hint: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodingAgentsCheckResult {
    pub generated_at_ms: u64,
    pub platform: String,
    pub agents: Vec<CodingAgentStatus>,
}

// ── 纯函数（单测覆盖） ────────────────────────────────────────────────────

/// Claude Code 配置目录：CLAUDE_CONFIG_DIR 显式优先，否则 ~/.claude。
pub(crate) fn claude_config_dir(env_override: Option<&str>, home: &Path) -> PathBuf {
    match env_override.map(str::trim) {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => home.join(".claude"),
    }
}

/// Codex 配置目录：CODEX_HOME 显式优先，否则 ~/.codex。
pub(crate) fn codex_config_dir(env_override: Option<&str>, home: &Path) -> PathBuf {
    match env_override.map(str::trim) {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => home.join(".codex"),
    }
}

/// DSH (DeepSeek Harness) 配置目录：DSH_HOME 显式优先，否则 ~/.dsh。
pub(crate) fn dsh_config_dir(env_override: Option<&str>, home: &Path) -> PathBuf {
    match env_override.map(str::trim) {
        Some(value) if !value.is_empty() => PathBuf::from(value),
        _ => home.join(".dsh"),
    }
}

/// 桌面端只选定一个 AGY 配置目录。显式目录即使缺少凭据也不能串用默认档案。
fn antigravity_config_dir(home: &Path, env: impl Fn(&str) -> Option<OsString>) -> PathBuf {
    let configured = |key: &str| {
        let value = env(key)?;
        let path = match value.to_str() {
            Some(s) => PathBuf::from(s.trim()),
            None => PathBuf::from(value),
        };
        (!path.as_os_str().is_empty()).then_some(path)
    };
    configured("ANTIGRAVITY_CLI_CONFIG_DIR")
        .or_else(|| configured("ANTIGRAVITY_CLI_HOME"))
        .unwrap_or_else(|| {
            // GEMINI_CLI_HOME 指向主目录根，另外两个覆盖项直接指向 AGY 配置目录。
            configured("GEMINI_CLI_HOME")
                .as_deref()
                .unwrap_or(home)
                .join(".gemini/antigravity-cli")
        })
}

/// 解析 ~/.claude/.credentials.json（只读元数据字段，不触碰 token 本体）。
pub(crate) fn parse_claude_credentials(
    raw: &str,
    now_ms: u64,
) -> (CodingAgentLoginState, Option<String>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return (
            CodingAgentLoginState::Unknown,
            Some("凭据文件无法解析".into()),
        );
    };
    let oauth = value
        .get("claudeAiOauth")
        .or_else(|| value.get("claude.ai_oauth"));
    let Some(oauth) = oauth else {
        return (
            CodingAgentLoginState::Unknown,
            Some("凭据文件存在但格式未知".into()),
        );
    };
    match oauth.get("expiresAt").and_then(serde_json::Value::as_u64) {
        Some(expires_at) if expires_at > now_ms => {
            let remain_h = (expires_at - now_ms) / 3_600_000;
            (
                CodingAgentLoginState::LoggedIn,
                Some(format!(
                    "OAuth 凭据有效（约 {remain_h} 小时后过期，可自动刷新）"
                )),
            )
        }
        Some(_) => (
            CodingAgentLoginState::Expired,
            Some("OAuth 凭据已过期，运行 claude 重新登录".into()),
        ),
        None => (
            CodingAgentLoginState::LoggedIn,
            Some("发现 OAuth 凭据（未含过期时间）".into()),
        ),
    }
}

/// 解析 ~/.codex/auth.json：OPENAI_API_KEY 或 tokens 任一存在即视为已登录。
pub(crate) fn parse_codex_auth(raw: &str) -> (CodingAgentLoginState, Option<String>) {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return (
            CodingAgentLoginState::Unknown,
            Some("auth.json 无法解析".into()),
        );
    };
    let has_api_key = value
        .get("OPENAI_API_KEY")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let has_tokens = value.get("tokens").is_some_and(|t| !t.is_null());
    if has_api_key || has_tokens {
        let detail = if has_tokens {
            "已通过 ChatGPT 账号登录"
        } else {
            "已配置 API Key"
        };
        (CodingAgentLoginState::LoggedIn, Some(detail.into()))
    } else {
        (
            CodingAgentLoginState::NotLoggedIn,
            Some("auth.json 存在但没有可用凭据".into()),
        )
    }
}

/// macOS 钥匙串条目存在性检查（不带 -w：不读密文、不触发 ACL 弹窗）。
/// 强制 500ms 超时并回收超时子进程；非 macOS、超时或执行失败返回 None（调用方归 Unknown）。
fn keychain_entry_exists(service: &str) -> Option<bool> {
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("security");
        cmd.args(["find-generic-password", "-s", service]);
        match crate::probe_cache::run_command_with_timeout(
            &mut cmd,
            crate::probe_cache::KEYCHAIN_PROBE_TIMEOUT,
        ) {
            Ok(output) => Some(output.status.success()),
            Err(_) => None,
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = service;
        None
    }
}

fn detect_claude_login(config_dir: &Path) -> (CodingAgentLoginState, Option<String>) {
    let creds = config_dir.join(".credentials.json");
    if let Ok(raw) = std::fs::read_to_string(&creds) {
        return parse_claude_credentials(&raw, now_ms());
    }
    match keychain_entry_exists(CLAUDE_KEYCHAIN_SERVICE) {
        Some(true) => (
            CodingAgentLoginState::LoggedIn,
            Some("凭据保存在系统钥匙串".into()),
        ),
        Some(false) => (
            CodingAgentLoginState::NotLoggedIn,
            Some("未发现登录凭据（如使用 API Key 环境变量可忽略）".into()),
        ),
        None => (CodingAgentLoginState::Unknown, None),
    }
}

fn detect_codex_login(config_dir: &Path) -> (CodingAgentLoginState, Option<String>) {
    let auth = config_dir.join("auth.json");
    if let Ok(raw) = std::fs::read_to_string(&auth) {
        return parse_codex_auth(&raw);
    }
    match keychain_entry_exists(CODEX_KEYCHAIN_SERVICE) {
        Some(true) => (
            CodingAgentLoginState::LoggedIn,
            Some("凭据保存在系统钥匙串".into()),
        ),
        Some(false) => (
            CodingAgentLoginState::NotLoggedIn,
            Some("未发现登录凭据，运行 codex login 完成登录".into()),
        ),
        None => (CodingAgentLoginState::Unknown, None),
    }
}

fn detect_dsh_login(config_dir: &Path) -> (CodingAgentLoginState, Option<String>) {
    // 严格只检查文件存在性与非空大小，绝不读取 .credentials.yaml 密文。
    let creds = config_dir.join(".credentials.yaml");
    if std::fs::metadata(&creds).is_ok_and(|meta| meta.is_file() && meta.len() > 0) {
        return (
            CodingAgentLoginState::LoggedIn,
            Some("已检测到 $DSH_HOME/.credentials.yaml 凭据文件".into()),
        );
    }
    if std::env::var_os("DEEPSEEK_API_KEY").is_some_and(|v| !v.is_empty()) {
        return (
            CodingAgentLoginState::LoggedIn,
            Some("已检测到 DEEPSEEK_API_KEY 环境变量".into()),
        );
    }
    (
        CodingAgentLoginState::NotLoggedIn,
        Some("未发现 DSH 凭据，运行 dsh 按提示完成配置".into()),
    )
}

fn detect_antigravity_login(config_dir: &Path) -> (CodingAgentLoginState, Option<String>) {
    // AGY 使用独立的 OAuth 登录。只检查所选目录下的文件元数据，不打开 token。
    if std::fs::metadata(config_dir.join("antigravity-oauth-token"))
        .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
    {
        return (
            CodingAgentLoginState::LoggedIn,
            Some("已检测到 Antigravity 登录凭据".into()),
        );
    }
    (
        CodingAgentLoginState::NotLoggedIn,
        Some("未发现登录凭据，运行 agy 完成登录".into()),
    )
}

/// PATH 之外的常见安装点（find_on_path 对含分隔符的路径直接短路判存在）。
pub(crate) fn claude_binary_candidates(home: &Path) -> Vec<String> {
    vec![
        "claude".to_string(),
        home.join(".claude/local/claude")
            .to_string_lossy()
            .into_owned(),
        home.join(".local/bin/claude")
            .to_string_lossy()
            .into_owned(),
    ]
}

pub(crate) fn codex_binary_candidates(home: &Path) -> Vec<String> {
    vec![
        "codex".to_string(),
        home.join(".local/bin/codex").to_string_lossy().into_owned(),
    ]
}

pub(crate) fn dsh_binary_candidates(home: &Path) -> Vec<String> {
    vec![
        "dsh".to_string(),
        home.join(".local/bin/dsh").to_string_lossy().into_owned(),
    ]
}

#[cfg(not(windows))]
fn antigravity_binary_candidates(home: &Path) -> Vec<String> {
    vec![
        "agy".into(),
        home.join(".local/bin/agy").to_string_lossy().into_owned(),
        home.join(".gemini/antigravity-cli/bin/agy")
            .to_string_lossy()
            .into_owned(),
        "/usr/bin/agy".into(),
    ]
}

#[cfg(windows)]
fn antigravity_binary_candidates(home: &Path) -> Vec<String> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    windows_agy_candidates(home, local.as_deref())
}

#[cfg(any(windows, test))]
fn windows_agy_candidates(home: &Path, local_app_data: Option<&Path>) -> Vec<String> {
    // 不传裸 agy 给 PATH 探测，否则也会匹配无扩展名的脚本。
    let names = ["agy.exe", "agy.cmd"];
    let mut candidates = Vec::from(names.map(String::from));
    let mut dirs = vec![
        home.join(".local/bin"),
        home.join(".gemini/antigravity-cli/bin"),
    ];
    if let Some(local) = local_app_data.filter(|dir| dir.is_absolute()) {
        dirs.push(local.join("agy/bin"));
    }
    for dir in dirs {
        candidates.extend(names.map(|name| dir.join(name).to_string_lossy().into_owned()));
    }
    candidates
}

/// 纯路径存在性探测：仅查 PATH 与常见安装点，绝不执行 `--version`。
/// 供 `/guide` 首次引导页安全探测本机已装 CLI 使用。
pub(crate) fn find_first_binary_path_only(candidates: &[String]) -> Option<PathBuf> {
    candidates.iter().find_map(|cand| find_on_path(cand))
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalCliPresence {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub path: Option<String>,
}

/// 仅供 `/guide` 引导页的纯存在性 CLI 探测（不执行外部二进制、不读密文）。
pub fn collect_cli_presence_only() -> Vec<LocalCliPresence> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let specs: [(&str, &str, Vec<String>); 4] = [
        (
            "dsh",
            "DeepSeek Harness (DSH)",
            dsh_binary_candidates(&home),
        ),
        ("codex", "Codex", codex_binary_candidates(&home)),
        (
            "antigravity",
            "Antigravity CLI (AGY)",
            antigravity_binary_candidates(&home),
        ),
        (
            "claude-code",
            "Claude Code",
            claude_binary_candidates(&home),
        ),
    ];
    specs
        .into_iter()
        .map(|(id, label, candidates)| {
            let found = find_first_binary_path_only(&candidates);
            LocalCliPresence {
                id: id.into(),
                label: label.into(),
                installed: found.is_some(),
                path: found.map(|p| p.to_string_lossy().into_owned()),
            }
        })
        .collect()
}

pub fn collect_coding_agents_check() -> CodingAgentsCheckResult {
    collect_coding_agents_check_with(crate::environment::probe_commands)
}

fn collect_coding_agents_check_with(
    probe_commands: impl Fn(&[&str], &[&str]) -> CommandProbe + Sync,
) -> CodingAgentsCheckResult {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));

    let claude_dir = claude_config_dir(std::env::var("CLAUDE_CONFIG_DIR").ok().as_deref(), &home);
    let codex_dir = codex_config_dir(std::env::var("CODEX_HOME").ok().as_deref(), &home);
    let dsh_dir = dsh_config_dir(std::env::var("DSH_HOME").ok().as_deref(), &home);
    let agy_dir = antigravity_config_dir(&home, |key| std::env::var_os(key));

    let probe_version = |candidates: Vec<String>| {
        let refs: Vec<&str> = candidates.iter().map(String::as_str).collect();
        probe_commands(&refs, &["--version"])
    };

    // Run all 4 CLI `--version` probes and conditional Keychain / credential
    // metadata checks in parallel so aggregate latency is bounded by the
    // slowest single agent rather than the sum of all 4.
    let agents = std::thread::scope(|scope| {
        let claude_handle = scope.spawn(|| {
            let probe = probe_version(claude_binary_candidates(&home));
            let (login_state, login_detail) = if probe.found {
                detect_claude_login(&claude_dir)
            } else {
                (CodingAgentLoginState::Unknown, None)
            };
            CodingAgentStatus {
                id: "claude-code".into(),
                label: "Claude Code".into(),
                installed: probe.found,
                version: probe.version.or(probe.error),
                path: probe.path.map(|p| p.to_string_lossy().into_owned()),
                login_state,
                login_detail,
                config_dir: claude_dir.to_string_lossy().into_owned(),
                skill_name: "claude-code".into(),
                install_hint: "npm install -g @anthropic-ai/claude-code".into(),
                login_hint: "运行 claude 按提示完成 OAuth 登录（或配置 ANTHROPIC_API_KEY）".into(),
            }
        });

        let codex_handle = scope.spawn(|| {
            let probe = probe_version(codex_binary_candidates(&home));
            let (login_state, login_detail) = if probe.found {
                detect_codex_login(&codex_dir)
            } else {
                (CodingAgentLoginState::Unknown, None)
            };
            CodingAgentStatus {
                id: "codex".into(),
                label: "Codex".into(),
                installed: probe.found,
                version: probe.version.or(probe.error),
                path: probe.path.map(|p| p.to_string_lossy().into_owned()),
                login_state,
                login_detail,
                config_dir: codex_dir.to_string_lossy().into_owned(),
                skill_name: "codex".into(),
                install_hint: "npm install -g @openai/codex".into(),
                login_hint: "运行 codex login 完成登录（或在 ~/.codex/auth.json 配置 API Key）"
                    .into(),
            }
        });

        let dsh_handle = scope.spawn(|| {
            let probe = probe_version(dsh_binary_candidates(&home));
            let (login_state, login_detail) = if probe.found {
                detect_dsh_login(&dsh_dir)
            } else {
                (CodingAgentLoginState::Unknown, None)
            };
            CodingAgentStatus {
                id: "dsh".into(),
                label: "DeepSeek Harness (DSH)".into(),
                installed: probe.found,
                version: probe.version.or(probe.error),
                path: probe.path.map(|p| p.to_string_lossy().into_owned()),
                login_state,
                login_detail,
                config_dir: dsh_dir.to_string_lossy().into_owned(),
                skill_name: "dsh".into(),
                install_hint: "npm install -g @deepseek-ai/dsh".into(),
                login_hint: "运行 dsh 按提示完成模型密钥配置（保存在 $DSH_HOME/.credentials.yaml）"
                    .into(),
            }
        });

        let agy_handle = scope.spawn(|| {
            let probe = probe_version(antigravity_binary_candidates(&home));
            let (login_state, login_detail) = if probe.found {
                detect_antigravity_login(&agy_dir)
            } else {
                (CodingAgentLoginState::Unknown, None)
            };
            CodingAgentStatus {
                id: "antigravity".into(),
                label: "Antigravity CLI (AGY)".into(),
                installed: probe.found,
                version: probe.version.or(probe.error),
                path: probe.path.map(|p| p.to_string_lossy().into_owned()),
                login_state,
                login_detail,
                config_dir: agy_dir.to_string_lossy().into_owned(),
                skill_name: "antigravity-cli".into(),
                install_hint: if cfg!(windows) {
                    "irm https://antigravity.google/cli/install.ps1 | iex"
                } else {
                    "curl -fsSL https://antigravity.google/cli/install.sh | bash"
                }
                .into(),
                login_hint: "运行 agy 按提示完成 Google 账号登录".into(),
            }
        });

        vec![
            dsh_handle.join().expect("dsh agent probe panicked"),
            codex_handle.join().expect("codex agent probe panicked"),
            agy_handle.join().expect("agy agent probe panicked"),
            claude_handle.join().expect("claude agent probe panicked"),
        ]
    });

    CodingAgentsCheckResult {
        generated_at_ms: now_ms(),
        platform: std::env::consts::OS.to_string(),
        agents,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn claude_config_dir_prefers_env_override() {
        let home = Path::new("/home/u");
        assert_eq!(
            claude_config_dir(Some("/custom/claude"), home),
            PathBuf::from("/custom/claude")
        );
        assert_eq!(claude_config_dir(Some("  "), home), home.join(".claude"));
        assert_eq!(claude_config_dir(None, home), home.join(".claude"));
    }

    #[test]
    fn codex_config_dir_prefers_env_override() {
        let home = Path::new("/home/u");
        assert_eq!(
            codex_config_dir(Some("/custom/codex"), home),
            PathBuf::from("/custom/codex")
        );
        assert_eq!(codex_config_dir(None, home), home.join(".codex"));
    }

    #[test]
    fn claude_credentials_valid_expired_and_unknown() {
        let now = 1_000_000_000_000u64;
        let valid = format!(r#"{{"claudeAiOauth":{{"expiresAt":{}}}}}"#, now + 7_200_000);
        let (state, detail) = parse_claude_credentials(&valid, now);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains("小时"));

        let expired = format!(r#"{{"claudeAiOauth":{{"expiresAt":{}}}}}"#, now - 1_000);
        let (state, _) = parse_claude_credentials(&expired, now);
        assert_eq!(state, CodingAgentLoginState::Expired);

        let no_expiry = r#"{"claudeAiOauth":{"scopes":["user:inference"]}}"#;
        let (state, _) = parse_claude_credentials(no_expiry, now);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);

        let (state, _) = parse_claude_credentials("not json", now);
        assert_eq!(state, CodingAgentLoginState::Unknown);

        let (state, _) = parse_claude_credentials(r#"{"other":{}}"#, now);
        assert_eq!(state, CodingAgentLoginState::Unknown);
    }

    #[test]
    fn codex_auth_states() {
        let (state, detail) = parse_codex_auth(r#"{"OPENAI_API_KEY":"sk-xxx"}"#);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains("API Key"));

        let (state, detail) = parse_codex_auth(r#"{"tokens":{"id_token":"…"}}"#);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains("ChatGPT"));

        let (state, _) = parse_codex_auth(r#"{"OPENAI_API_KEY":"", "tokens": null}"#);
        assert_eq!(state, CodingAgentLoginState::NotLoggedIn);

        let (state, _) = parse_codex_auth("{broken");
        assert_eq!(state, CodingAgentLoginState::Unknown);
    }

    #[test]
    fn detect_login_reads_files_from_config_dirs() {
        let dir = tempfile::TempDir::new().unwrap();
        let claude_dir = dir.path().join("claude-cfg");
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::fs::write(
            claude_dir.join(".credentials.json"),
            format!(
                r#"{{"claudeAiOauth":{{"expiresAt":{}}}}}"#,
                now_ms() + 3_600_000
            ),
        )
        .unwrap();
        let (state, _) = detect_claude_login(&claude_dir);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);

        let codex_dir = dir.path().join("codex-cfg");
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::write(
            codex_dir.join("auth.json"),
            r#"{"tokens":{"access_token":"x"}}"#,
        )
        .unwrap();
        let (state, _) = detect_codex_login(&codex_dir);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
    }

    #[test]
    fn binary_candidates_include_known_install_points() {
        let home = Path::new("/home/u");
        let claude = claude_binary_candidates(home);
        assert!(claude.iter().any(|c| c.ends_with(".claude/local/claude")));
        let codex = codex_binary_candidates(home);
        assert_eq!(codex[0], "codex");
        let dsh = dsh_binary_candidates(home);
        assert_eq!(dsh[0], "dsh");
    }

    #[test]
    #[serial_test::serial]
    fn coding_agents_and_presence_share_product_order() {
        let expected = [
            ("dsh", "DeepSeek Harness (DSH)"),
            ("codex", "Codex"),
            ("antigravity", "Antigravity CLI (AGY)"),
            ("claude-code", "Claude Code"),
        ];
        // 不调用测试机的真实 CLI，也不访问其凭据。
        let result = collect_coding_agents_check_with(|_, args| {
            assert_eq!(args, ["--version"]);
            crate::environment::probe_commands(&[], args)
        });
        assert_eq!(
            result
                .agents
                .iter()
                .map(|a| (a.id.as_str(), a.label.as_str()))
                .collect::<Vec<_>>(),
            expected
        );
        let agy = &result.agents[2];
        assert_eq!(agy.skill_name, "antigravity-cli");
        assert_eq!(agy.login_hint, "运行 agy 按提示完成 Google 账号登录");
        #[cfg(windows)]
        assert_eq!(
            agy.install_hint,
            "irm https://antigravity.google/cli/install.ps1 | iex"
        );
        #[cfg(unix)]
        assert_eq!(
            agy.install_hint,
            "curl -fsSL https://antigravity.google/cli/install.sh | bash"
        );
        let presence = collect_cli_presence_only();
        assert_eq!(
            presence
                .iter()
                .map(|a| (a.id.as_str(), a.label.as_str()))
                .collect::<Vec<_>>(),
            expected
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn agy_binary_candidates_cover_path_and_common_install_locations() {
        assert_eq!(
            antigravity_binary_candidates(Path::new("/home/u")),
            [
                "agy",
                "/home/u/.local/bin/agy",
                "/home/u/.gemini/antigravity-cli/bin/agy",
                "/usr/bin/agy"
            ]
        );
    }

    #[test]
    fn agy_windows_candidates_use_executable_suffixes_and_local_app_data() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let local = home.join("AppData/Local");
        let candidates = windows_agy_candidates(home, Some(&local));
        assert_eq!(&candidates[..2], ["agy.exe", "agy.cmd"]);
        for name in ["agy.exe", "agy.cmd"] {
            for bin in [
                home.join(".local/bin"),
                home.join(".gemini/antigravity-cli/bin"),
                local.join("agy/bin"),
            ] {
                assert!(candidates
                    .iter()
                    .any(|path| Path::new(path) == bin.join(name)));
            }
        }
        assert!(candidates
            .iter()
            .all(|path| path.ends_with("agy.exe") || path.ends_with("agy.cmd")));
    }

    #[test]
    fn agy_config_dir_prefers_explicit_home() {
        let home = Path::new("/home/u");
        let resolve = |config: &str, agy: &str, gemini: &str| {
            antigravity_config_dir(home, |key| match key {
                "ANTIGRAVITY_CLI_CONFIG_DIR" => Some(config.into()),
                "ANTIGRAVITY_CLI_HOME" => Some(agy.into()),
                "GEMINI_CLI_HOME" => Some(gemini.into()),
                _ => None,
            })
        };
        assert_eq!(
            resolve(" /config ", "/agy", "/google"),
            PathBuf::from("/config")
        );
        assert_eq!(resolve("  ", "/agy", "/google"), PathBuf::from("/agy"));
        assert_eq!(
            resolve("", " ", "/google"),
            Path::new("/google").join(".gemini/antigravity-cli")
        );
        assert_eq!(resolve("", "", "  "), home.join(".gemini/antigravity-cli"));
    }

    #[test]
    fn agy_explicit_config_never_falls_back_to_default_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let default = home.join(".gemini/antigravity-cli");
        std::fs::create_dir_all(&default).unwrap();
        std::fs::write(default.join("antigravity-oauth-token"), "default").unwrap();
        assert_eq!(
            detect_antigravity_login(&default).0,
            CodingAgentLoginState::LoggedIn
        );
        for key in [
            "ANTIGRAVITY_CLI_CONFIG_DIR",
            "ANTIGRAVITY_CLI_HOME",
            "GEMINI_CLI_HOME",
        ] {
            let custom = home.join(key);
            let config = antigravity_config_dir(home, |name| {
                (key == name).then(|| custom.clone().into_os_string())
            });
            assert!(config.starts_with(&custom));
            assert_eq!(
                detect_antigravity_login(&config).0,
                CodingAgentLoginState::NotLoggedIn
            );
            std::fs::create_dir_all(&config).unwrap();
            std::fs::write(config.join("antigravity-oauth-token"), "custom").unwrap();
            assert_eq!(
                detect_antigravity_login(&config).0,
                CodingAgentLoginState::LoggedIn
            );
        }
    }

    #[test]
    fn agy_login_uses_only_nonempty_token_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("custom");
        let token = config.join("antigravity-oauth-token");
        std::fs::create_dir_all(&token).unwrap();
        let login = || detect_antigravity_login(&config);
        assert_eq!(login().0, CodingAgentLoginState::NotLoggedIn);
        assert!(login().1.unwrap().contains("agy"));
        std::fs::remove_dir(&token).unwrap();
        std::fs::write(&token, []).unwrap();
        assert_eq!(login().0, CodingAgentLoginState::NotLoggedIn);

        std::fs::write(&token, b"\xffAGY_TEST_MARKER").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&token, std::fs::Permissions::from_mode(0o000)).unwrap();
        }
        let (state, detail) = login();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&token, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(!detail.unwrap_or_default().contains("AGY_TEST_MARKER"));
    }

    #[cfg(unix)]
    #[test]
    fn agy_login_follows_nonempty_file_symlink_and_rejects_dangling_link() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("test-marker");
        let link = dir.path().join("antigravity-oauth-token");
        std::fs::write(&target, "mock").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let login = || detect_antigravity_login(dir.path()).0;
        assert_eq!(login(), CodingAgentLoginState::LoggedIn);
        std::fs::remove_file(target).unwrap();
        assert_eq!(login(), CodingAgentLoginState::NotLoggedIn);
    }

    #[test]
    fn agy_login_rejects_legacy_google_files_and_api_key_variables() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let config = antigravity_config_dir(home, |key| {
            assert!(!matches!(key, "GEMINI_API_KEY" | "GOOGLE_API_KEY"));
            None
        });
        assert_eq!(config, home.join(".gemini/antigravity-cli"));
        std::fs::create_dir_all(&config).unwrap();
        for filename in ["oauth_creds.json", "google_accounts.json"] {
            std::fs::write(home.join(".gemini").join(filename), "{}").unwrap();
            std::fs::write(config.join(filename), "{}").unwrap();
        }
        assert_eq!(
            detect_antigravity_login(&config).0,
            CodingAgentLoginState::NotLoggedIn
        );
    }

    #[test]
    #[serial_test::serial]
    fn dsh_config_dir_and_zero_secret_login_detection() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();

        assert_eq!(
            dsh_config_dir(Some("/custom/dsh"), home),
            PathBuf::from("/custom/dsh")
        );
        assert_eq!(dsh_config_dir(None, home), home.join(".dsh"));

        let dsh_dir = home.join("dsh-cfg");
        std::fs::create_dir_all(&dsh_dir).unwrap();
        std::fs::write(dsh_dir.join(".credentials.yaml"), "deepseek: sk-dummy\n").unwrap();
        let (state, detail) = detect_dsh_login(&dsh_dir);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains(".credentials.yaml"));

        // Path-only probe finds an existing file without executing it.
        let fake_bin = home.join("fake-dsh");
        std::fs::write(&fake_bin, "not-an-executable").unwrap();
        let found = find_first_binary_path_only(&[fake_bin.to_string_lossy().into_owned()]);
        assert_eq!(found, Some(fake_bin));
    }
}
