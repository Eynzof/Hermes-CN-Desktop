//! 编程 Agent CLI（全量 15 款内置主流 CLI）的数据驱动深度检测：安装状态、版本、登录态。
//!
//! 与 `environment.rs` 的声明式工具体检互补：那边只做精简 PATH 快检，这里由
//! `coding_agents_registry::BUILTIN_CODING_AGENTS` 驱动，为「编程 Agent」设置页提供完整状态。
//!
//! 性能与隐私不变量：
//! - **PATH 短路快检**：先纯文件系统查找二进制（15 款未安装总耗时 <2ms），仅对本机真实存在的
//!   二进制进入有界并发池（最多 4 线程）执行 `--version` 与登录态元数据探测，避免 Windows 同时拉起
//!   大量 Node 子进程；
//! - **零密文读取**：凭据探测仅检查文件存在性/非空字节数、无敏元数据（如 Claude `expiresAt` 或
//!   Codex 登录方式）、环境变量非空或 macOS 钥匙串条目存在性（不带 `-w`），绝不读取或回传任何密钥。

use serde::Serialize;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use crate::coding_agents_registry::{
    AuthProbeRule, ConfigDirStrategy, JsonAuthParser, NoMatchLoginBehavior,
};
pub use crate::coding_agents_registry::{
    CodingAgentCategory, CodingAgentSpec, BUILTIN_CODING_AGENTS, CLAUDE_KEYCHAIN_SERVICE,
    CODEX_KEYCHAIN_SERVICE,
};
use crate::environment::{find_on_path, now_ms, CommandProbe};

/// 受限并发池线程上限：避免多款 Node CLI 在 Windows 上同时冷启动导致抖动。
pub(crate) const MAX_CONCURRENT_PROBES: usize = 4;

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
    pub brand_id: String,
    pub description: String,
    pub category: CodingAgentCategory,
    pub docs_url: String,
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

fn non_empty_env_path(env: &impl Fn(&str) -> Option<OsString>, key: &str) -> Option<PathBuf> {
    let value = env(key)?;
    let path = match value.to_str() {
        Some(s) => PathBuf::from(s.trim()),
        None => PathBuf::from(value),
    };
    (!path.as_os_str().is_empty()).then_some(path)
}

/// 解析编程 Agent 的配置目录，并返回是否由显式环境变量指定（显式指定时禁止回退旧目录）。
pub(crate) fn resolve_config_dir(
    strategy: ConfigDirStrategy,
    home: &Path,
    env: impl Fn(&str) -> Option<OsString>,
) -> (PathBuf, bool) {
    match strategy {
        ConfigDirStrategy::EnvChain { envs, default_rel } => {
            for key in envs {
                if let Some(dir) = non_empty_env_path(&env, key) {
                    return (dir, true);
                }
            }
            (home.join(default_rel), false)
        }
        ConfigDirStrategy::Antigravity => {
            // 桌面端只选定一个 AGY 配置目录。显式目录即使缺少凭据也不能串用默认档案。
            if let Some(dir) = non_empty_env_path(&env, "ANTIGRAVITY_CLI_CONFIG_DIR")
                .or_else(|| non_empty_env_path(&env, "ANTIGRAVITY_CLI_HOME"))
            {
                return (dir, true);
            }
            if let Some(gemini_home) = non_empty_env_path(&env, "GEMINI_CLI_HOME") {
                return (gemini_home.join(".gemini/antigravity-cli"), true);
            }
            (home.join(".gemini/antigravity-cli"), false)
        }
        ConfigDirStrategy::XdgConfig { subdir } => {
            if let Some(xdg) = non_empty_env_path(&env, "XDG_CONFIG_HOME") {
                return (xdg.join(subdir), true);
            }
            (home.join(".config").join(subdir), false)
        }
        ConfigDirStrategy::EnvWithLegacyFallback {
            envs,
            primary_rel,
            legacy_rel,
        } => {
            for key in envs {
                if let Some(dir) = non_empty_env_path(&env, key) {
                    return (dir, true);
                }
            }
            let primary = home.join(primary_rel);
            if primary.exists() {
                return (primary, false);
            }
            let legacy = home.join(legacy_rel);
            if legacy.exists() {
                return (legacy, false);
            }
            (primary, false)
        }
    }
}

/// 展开二进制路径模板（`$HOME/` 与 Windows `$LOCALAPPDATA/`）。
pub(crate) fn expand_binary_templates(
    templates: &[&str],
    home: &Path,
    local_app_data: Option<&Path>,
) -> Vec<String> {
    let mut out = Vec::with_capacity(templates.len());
    for template in templates {
        if let Some(rest) = template.strip_prefix("$HOME/") {
            out.push(home.join(rest).to_string_lossy().into_owned());
        } else if let Some(rest) = template.strip_prefix("$LOCALAPPDATA/") {
            if let Some(local) = local_app_data.filter(|dir| dir.is_absolute()) {
                out.push(local.join(rest).to_string_lossy().into_owned());
            }
        } else {
            out.push((*template).to_string());
        }
    }
    out
}

pub(crate) fn spec_primary_candidates(
    spec: &CodingAgentSpec,
    home: &Path,
    local_app_data: Option<&Path>,
) -> Vec<String> {
    let templates = if cfg!(windows) {
        spec.binaries_windows
    } else {
        spec.binaries_unix
    };
    expand_binary_templates(templates, home, local_app_data)
}

pub(crate) fn spec_fallback_candidates(
    spec: &CodingAgentSpec,
    home: &Path,
    local_app_data: Option<&Path>,
) -> Vec<String> {
    let templates = if cfg!(windows) {
        spec.fallback_binaries_windows
    } else {
        spec.fallback_binaries_unix
    };
    expand_binary_templates(templates, home, local_app_data)
}

fn spec_install_hint(spec: &CodingAgentSpec) -> &'static str {
    if cfg!(windows) {
        spec.install_hint_windows
    } else {
        spec.install_hint_unix
    }
}

fn is_nonempty_file(path: &Path) -> bool {
    std::fs::metadata(path).is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

fn dir_has_any_entry(path: &Path) -> bool {
    std::fs::read_dir(path)
        .ok()
        .and_then(|mut entries| entries.next())
        .is_some()
}

pub(crate) fn version_matches_required(version: Option<&str>, required: Option<&str>) -> bool {
    let Some(needle) = required else {
        return true;
    };
    let needle_lower = needle.to_ascii_lowercase();
    version.is_some_and(|v| v.to_ascii_lowercase().contains(&needle_lower))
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

pub(crate) fn detect_spec_login_with(
    spec: &CodingAgentSpec,
    config_dir: &Path,
    home: &Path,
    explicit_env_override: bool,
    env: impl Fn(&str) -> Option<OsString>,
    keychain_probe: impl Fn(&str) -> Option<bool>,
) -> (CodingAgentLoginState, Option<String>) {
    for rule in spec.auth_rules {
        match *rule {
            AuthProbeRule::NonEmptyFile { rel_path, detail } => {
                if is_nonempty_file(&config_dir.join(rel_path)) {
                    return (CodingAgentLoginState::LoggedIn, Some(detail.into()));
                }
            }
            AuthProbeRule::NonEmptyXdgDataFile {
                subdir,
                rel_path,
                detail,
            } => {
                let data_root = non_empty_env_path(&env, "XDG_DATA_HOME")
                    .unwrap_or_else(|| home.join(".local/share"));
                if is_nonempty_file(&data_root.join(subdir).join(rel_path)) {
                    return (CodingAgentLoginState::LoggedIn, Some(detail.into()));
                }
            }
            AuthProbeRule::NonEmptyLegacyFile {
                legacy_dir_rel,
                rel_path,
                detail,
            } => {
                if !explicit_env_override
                    && is_nonempty_file(&home.join(legacy_dir_rel).join(rel_path))
                {
                    return (CodingAgentLoginState::LoggedIn, Some(detail.into()));
                }
            }
            AuthProbeRule::EnvVarNonEmpty { var, detail } => {
                if env(var).is_some_and(|v| !v.is_empty()) {
                    return (CodingAgentLoginState::LoggedIn, Some(detail.into()));
                }
            }
            AuthProbeRule::JsonMetadata { rel_path, parser } => {
                let path = config_dir.join(rel_path);
                if let Ok(raw) = std::fs::read_to_string(&path) {
                    return match parser {
                        JsonAuthParser::ClaudeOAuth => parse_claude_credentials(&raw, now_ms()),
                        JsonAuthParser::CodexAuth => parse_codex_auth(&raw),
                    };
                }
            }
            AuthProbeRule::MacosKeychain {
                service,
                detail,
                not_found_detail,
            } => {
                return match keychain_probe(service) {
                    Some(true) => (CodingAgentLoginState::LoggedIn, Some(detail.into())),
                    Some(false) => (
                        CodingAgentLoginState::NotLoggedIn,
                        Some(not_found_detail.into()),
                    ),
                    None => (CodingAgentLoginState::Unknown, None),
                };
            }
        }
    }

    match spec.no_match_login {
        NoMatchLoginBehavior::NotLoggedIn { detail } => {
            (CodingAgentLoginState::NotLoggedIn, Some(detail.into()))
        }
        NoMatchLoginBehavior::Unknown { detail } => {
            (CodingAgentLoginState::Unknown, Some(detail.into()))
        }
        NoMatchLoginBehavior::UnknownIfDirNonEmptyElseNotLoggedIn {
            unknown_detail,
            not_logged_in_detail,
        } => {
            if dir_has_any_entry(config_dir) {
                (CodingAgentLoginState::Unknown, Some(unknown_detail.into()))
            } else {
                (
                    CodingAgentLoginState::NotLoggedIn,
                    Some(not_logged_in_detail.into()),
                )
            }
        }
    }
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
/// 仅检查精确命名的 `binaries_*` 主候选，绝不误匹配通用名（如 `agent`）。
pub fn collect_cli_presence_only() -> Vec<LocalCliPresence> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    collect_cli_presence_only_with(
        &home,
        local_app_data.as_deref(),
        find_first_binary_path_only,
    )
}

fn collect_cli_presence_only_with(
    home: &Path,
    local_app_data: Option<&Path>,
    find_binary: impl Fn(&[String]) -> Option<PathBuf>,
) -> Vec<LocalCliPresence> {
    BUILTIN_CODING_AGENTS
        .iter()
        .map(|spec| {
            let candidates = spec_primary_candidates(spec, home, local_app_data);
            let found = find_binary(&candidates);
            LocalCliPresence {
                id: spec.id.into(),
                label: spec.label.into(),
                installed: found.is_some(),
                path: found.map(|p| p.to_string_lossy().into_owned()),
            }
        })
        .collect()
}

fn uninstalled_status(spec: &CodingAgentSpec, config_dir: &Path) -> CodingAgentStatus {
    CodingAgentStatus {
        id: spec.id.into(),
        label: spec.label.into(),
        brand_id: spec.brand_id.into(),
        description: spec.description.into(),
        category: spec.category,
        docs_url: spec.docs_url.into(),
        installed: false,
        version: None,
        path: None,
        login_state: CodingAgentLoginState::Unknown,
        login_detail: None,
        config_dir: config_dir.to_string_lossy().into_owned(),
        skill_name: spec.skill_name.into(),
        install_hint: spec_install_hint(spec).into(),
        login_hint: spec.login_hint.into(),
    }
}

pub fn collect_coding_agents_check() -> CodingAgentsCheckResult {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let local_app_data = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    collect_coding_agents_check_with(
        &home,
        local_app_data.as_deref(),
        |key| std::env::var_os(key),
        find_first_binary_path_only,
        |binary, args| {
            let path_str = binary.to_string_lossy();
            crate::environment::probe_commands(&[path_str.as_ref()], args)
        },
        keychain_entry_exists,
    )
}

struct PendingProbe<'a> {
    index: usize,
    spec: &'a CodingAgentSpec,
    binary_path: PathBuf,
    is_fallback: bool,
    config_dir: PathBuf,
    explicit_env_override: bool,
}

fn collect_coding_agents_check_with(
    home: &Path,
    local_app_data: Option<&Path>,
    env: impl Fn(&str) -> Option<OsString> + Sync,
    find_binary: impl Fn(&[String]) -> Option<PathBuf>,
    probe_version: impl Fn(&Path, &[&str]) -> CommandProbe + Sync,
    keychain_probe: impl Fn(&str) -> Option<bool> + Sync,
) -> CodingAgentsCheckResult {
    let total = BUILTIN_CODING_AGENTS.len();
    let mut results: Vec<Option<CodingAgentStatus>> = vec![None; total];
    let mut pending: Vec<PendingProbe<'_>> = Vec::new();

    // 阶段 1：纯文件系统 PATH 短路快检。未安装的 CLI 不创建线程、不启动子进程、不查钥匙串。
    for (index, spec) in BUILTIN_CODING_AGENTS.iter().enumerate() {
        let (config_dir, explicit_env_override) = resolve_config_dir(spec.config_dir, home, &env);
        let primary = spec_primary_candidates(spec, home, local_app_data);
        if let Some(binary_path) = find_binary(&primary) {
            pending.push(PendingProbe {
                index,
                spec,
                binary_path,
                is_fallback: false,
                config_dir,
                explicit_env_override,
            });
            continue;
        }

        let fallback = spec_fallback_candidates(spec, home, local_app_data);
        if !fallback.is_empty() {
            if let Some(binary_path) = find_binary(&fallback) {
                pending.push(PendingProbe {
                    index,
                    spec,
                    binary_path,
                    is_fallback: true,
                    config_dir,
                    explicit_env_override,
                });
                continue;
            }
        }

        results[index] = Some(uninstalled_status(spec, &config_dir));
    }

    // 阶段 2：仅对磁盘上真实存在的二进制使用有界并发池（上限 MAX_CONCURRENT_PROBES）探测版本与登录态。
    if !pending.is_empty() {
        let cursor = AtomicUsize::new(0);
        let results_mutex = Mutex::new(results);
        let worker_count = pending.len().min(MAX_CONCURRENT_PROBES);

        std::thread::scope(|scope| {
            for _ in 0..worker_count {
                scope.spawn(|| loop {
                    let job_idx = cursor.fetch_add(1, Ordering::Relaxed);
                    let Some(job) = pending.get(job_idx) else {
                        break;
                    };

                    let probe = probe_version(&job.binary_path, job.spec.version_args);
                    let accepted = if !probe.found {
                        false
                    } else if job.is_fallback {
                        // 通用名兜底（如 Cursor `agent`）必须零错误退出且输出包含要求标识。
                        probe.error.is_none()
                            && version_matches_required(
                                probe.version.as_deref(),
                                job.spec.version_must_contain,
                            )
                    } else {
                        true
                    };

                    let status = if accepted {
                        let (login_state, login_detail) = detect_spec_login_with(
                            job.spec,
                            &job.config_dir,
                            home,
                            job.explicit_env_override,
                            &env,
                            &keychain_probe,
                        );
                        let resolved_path = probe
                            .path
                            .unwrap_or_else(|| job.binary_path.clone())
                            .to_string_lossy()
                            .into_owned();
                        CodingAgentStatus {
                            id: job.spec.id.into(),
                            label: job.spec.label.into(),
                            brand_id: job.spec.brand_id.into(),
                            description: job.spec.description.into(),
                            category: job.spec.category,
                            docs_url: job.spec.docs_url.into(),
                            installed: true,
                            version: probe.version.or(probe.error),
                            path: Some(resolved_path),
                            login_state,
                            login_detail,
                            config_dir: job.config_dir.to_string_lossy().into_owned(),
                            skill_name: job.spec.skill_name.into(),
                            install_hint: spec_install_hint(job.spec).into(),
                            login_hint: job.spec.login_hint.into(),
                        }
                    } else {
                        uninstalled_status(job.spec, &job.config_dir)
                    };

                    let mut guard = results_mutex.lock().expect("coding agents results lock");
                    guard[job.index] = Some(status);
                });
            }
        });

        results = results_mutex
            .into_inner()
            .expect("coding agents results unwrap");
    }

    let agents = results
        .into_iter()
        .map(|slot| slot.expect("every registered coding agent must produce a status"))
        .collect();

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
    use std::collections::HashSet;

    fn spec_by_id(id: &str) -> &'static CodingAgentSpec {
        BUILTIN_CODING_AGENTS
            .iter()
            .find(|spec| spec.id == id)
            .unwrap_or_else(|| panic!("missing spec {id}"))
    }

    #[test]
    fn registry_has_15_verified_unique_agents_with_safety_invariants() {
        assert_eq!(BUILTIN_CODING_AGENTS.len(), 15);

        let expected_ids = [
            "dsh",
            "codex",
            "antigravity",
            "claude-code",
            "gemini-cli",
            "opencode",
            "pi",
            "zcode",
            "qwen-code",
            "kimi-code",
            "qoder",
            "codebuddy",
            "traecli",
            "mcode",
            "cursor-agent",
        ];
        assert_eq!(
            BUILTIN_CODING_AGENTS
                .iter()
                .map(|s| s.id)
                .collect::<Vec<_>>(),
            expected_ids
        );

        let ids: HashSet<_> = BUILTIN_CODING_AGENTS.iter().map(|s| s.id).collect();
        let skills: HashSet<_> = BUILTIN_CODING_AGENTS.iter().map(|s| s.skill_name).collect();
        let brands: HashSet<_> = BUILTIN_CODING_AGENTS.iter().map(|s| s.brand_id).collect();
        assert_eq!(ids.len(), 15, "all 15 ids must be unique");
        assert_eq!(skills.len(), 15, "all 15 skill_name values must be unique");
        assert_eq!(brands.len(), 15, "all 15 brand_id values must be unique");

        for spec in BUILTIN_CODING_AGENTS {
            assert!(!spec.label.trim().is_empty(), "{} label", spec.id);
            assert!(
                !spec.description.trim().is_empty(),
                "{} description",
                spec.id
            );
            assert!(
                spec.docs_url.starts_with("https://"),
                "{} docs_url must be https",
                spec.id
            );
            assert!(
                !spec.binaries_unix.is_empty() && !spec.binaries_windows.is_empty(),
                "{} binaries must be defined on both Unix and Windows",
                spec.id
            );
            assert!(
                spec.binaries_windows
                    .iter()
                    .chain(spec.fallback_binaries_windows.iter())
                    .all(|b| b.ends_with(".exe") || b.ends_with(".cmd")),
                "{} Windows binary candidates must carry explicit .exe/.cmd suffix",
                spec.id
            );
            if !spec.fallback_binaries_unix.is_empty() || !spec.fallback_binaries_windows.is_empty()
            {
                assert!(
                    spec.version_must_contain.is_some(),
                    "{} fallback binary must enforce version_must_contain",
                    spec.id
                );
            }
        }

        // TRAE CLI 严禁匹配 IDE 启动命令 `trae`。
        let trae = spec_by_id("traecli");
        assert!(trae
            .binaries_unix
            .iter()
            .all(|b| *b != "trae" && !b.ends_with("/trae")));
        assert!(trae
            .binaries_windows
            .iter()
            .all(|b| !b.ends_with("trae.exe") && !b.ends_with("trae.cmd")));

        // MiniMax Code CLI 严禁匹配媒体工具 `mmx`。
        let mcode = spec_by_id("mcode");
        assert!(mcode
            .binaries_unix
            .iter()
            .chain(mcode.binaries_windows.iter())
            .all(|b| !b.contains("mmx")));

        // Z Code 安装指引不得将非官方社区 npm 封装标为官方命令。
        let zcode = spec_by_id("zcode");
        assert_eq!(zcode.install_hint_unix, "https://zcode.z.ai");
        assert_eq!(zcode.install_hint_windows, "https://zcode.z.ai");
        assert!(!zcode.install_hint_unix.contains("zcode-app-cli"));
        assert!(!zcode.install_hint_unix.contains("zcode-community-cli"));

        // Cursor CLI 兜底 `agent` 必须强制要求 version 包含 "cursor"。
        let cursor = spec_by_id("cursor-agent");
        assert_eq!(cursor.version_must_contain, Some("cursor"));
    }

    #[test]
    fn path_short_circuit_skips_version_probes_for_uninstalled_agents() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();

        // 0 款安装 -> probe_version 调用次数严格为 0。
        let probe_calls = AtomicUsize::new(0);
        let empty = collect_coding_agents_check_with(
            home,
            None,
            |_| None,
            |_| None,
            |_, _| {
                probe_calls.fetch_add(1, Ordering::SeqCst);
                unreachable!("uninstalled CLIs must never spawn --version");
            },
            |_| unreachable!("uninstalled CLIs must never probe keychain"),
        );
        assert_eq!(probe_calls.load(Ordering::SeqCst), 0);
        assert_eq!(empty.agents.len(), 15);
        assert!(empty.agents.iter().all(|a| !a.installed));

        // 仅安装 2 款（dsh 与 pi）-> probe_version 仅调用 2 次，且返回顺序严格与注册表一致。
        let probe_calls = AtomicUsize::new(0);
        let partial = collect_coding_agents_check_with(
            home,
            None,
            |_| None,
            |cands| {
                if cands.iter().any(|c| c.starts_with("dsh")) {
                    Some(PathBuf::from("/usr/local/bin/dsh"))
                } else if cands.iter().any(|c| c.starts_with("pi")) {
                    Some(PathBuf::from("/usr/local/bin/pi"))
                } else {
                    None
                }
            },
            |bin, args| {
                assert_eq!(args, ["--version"]);
                probe_calls.fetch_add(1, Ordering::SeqCst);
                CommandProbe {
                    found: true,
                    path: Some(bin.to_path_buf()),
                    version: Some(format!(
                        "{} 1.0.0",
                        bin.file_name().unwrap().to_string_lossy()
                    )),
                    error: None,
                }
            },
            |_| Some(false),
        );
        assert_eq!(probe_calls.load(Ordering::SeqCst), 2);
        assert_eq!(partial.agents.len(), 15);
        let installed_ids: Vec<&str> = partial
            .agents
            .iter()
            .filter(|a| a.installed)
            .map(|a| a.id.as_str())
            .collect();
        assert_eq!(installed_ids, vec!["dsh", "pi"]);
        assert_eq!(
            partial
                .agents
                .iter()
                .map(|a| a.id.as_str())
                .collect::<Vec<_>>(),
            BUILTIN_CODING_AGENTS
                .iter()
                .map(|s| s.id)
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn cursor_agent_fallback_rejects_unrelated_agent_and_accepts_cursor_agent() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();

        // 场景 1：仅存在无关 `agent`（输出不包含 "cursor"）-> 必须拒绝，不得误判安装。
        let rejected = collect_coding_agents_check_with(
            home,
            None,
            |_| None,
            |cands| {
                if cands.iter().any(|c| c == "agent" || c == "agent.exe") {
                    Some(PathBuf::from("/usr/local/bin/agent"))
                } else {
                    None
                }
            },
            |bin, _| CommandProbe {
                found: true,
                path: Some(bin.to_path_buf()),
                version: Some("vault-agent 1.18.0".into()),
                error: None,
            },
            |_| None,
        );
        let cursor = rejected
            .agents
            .iter()
            .find(|a| a.id == "cursor-agent")
            .unwrap();
        assert!(!cursor.installed);
        assert_eq!(cursor.path, None);
        assert_eq!(cursor.version, None);
        assert_eq!(cursor.login_state, CodingAgentLoginState::Unknown);

        // 场景 2：兜底 `agent` 输出包含 "Cursor"（大小写不敏感）且退出码 0 -> 正常识别。
        let accepted = collect_coding_agents_check_with(
            home,
            None,
            |_| None,
            |cands| {
                if cands.iter().any(|c| c == "agent" || c == "agent.exe") {
                    Some(PathBuf::from("/usr/local/bin/agent"))
                } else {
                    None
                }
            },
            |bin, _| CommandProbe {
                found: true,
                path: Some(bin.to_path_buf()),
                version: Some("Cursor Agent 0.49.1".into()),
                error: None,
            },
            |_| None,
        );
        let cursor = accepted
            .agents
            .iter()
            .find(|a| a.id == "cursor-agent")
            .unwrap();
        assert!(cursor.installed);
        assert_eq!(cursor.path.as_deref(), Some("/usr/local/bin/agent"));
        assert_eq!(cursor.version.as_deref(), Some("Cursor Agent 0.49.1"));

        // 场景 3：主二进制 `cursor-agent` 即便版本行只含日期哈希也直接接受。
        let primary = collect_coding_agents_check_with(
            home,
            None,
            |_| None,
            |cands| {
                if cands
                    .iter()
                    .any(|c| c == "cursor-agent" || c == "cursor-agent.exe")
                {
                    Some(PathBuf::from("/usr/local/bin/cursor-agent"))
                } else {
                    None
                }
            },
            |bin, _| CommandProbe {
                found: true,
                path: Some(bin.to_path_buf()),
                version: Some("2026.05.01-8ab1234".into()),
                error: None,
            },
            |_| None,
        );
        let cursor = primary
            .agents
            .iter()
            .find(|a| a.id == "cursor-agent")
            .unwrap();
        assert!(cursor.installed);
        assert_eq!(cursor.version.as_deref(), Some("2026.05.01-8ab1234"));

        // 场景 4：`collect_cli_presence_only` 不执行 `--version`，因此绝不匹配裸 `agent`。
        let presence = collect_cli_presence_only_with(home, None, |cands| {
            if cands.iter().any(|c| c == "agent" || c == "agent.exe") {
                Some(PathBuf::from("/usr/local/bin/agent"))
            } else {
                None
            }
        });
        let cursor_presence = presence.iter().find(|p| p.id == "cursor-agent").unwrap();
        assert!(!cursor_presence.installed);
    }

    #[test]
    fn kimi_code_prefers_kimi_code_dir_and_falls_back_to_legacy_kimi() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let spec = spec_by_id("kimi-code");

        // 1. 两个目录都不存在 -> 默认报告 ~/.kimi-code，状态未登录。
        let (cfg, explicit) = resolve_config_dir(spec.config_dir, home, |_| None);
        assert_eq!(cfg, home.join(".kimi-code"));
        assert!(!explicit);
        assert_eq!(
            detect_spec_login_with(spec, &cfg, home, explicit, |_| None, |_| None).0,
            CodingAgentLoginState::NotLoggedIn
        );

        // 2. 只有旧版 ~/.kimi/credentials.json -> 目录和登录态都回退到 ~/.kimi。
        let legacy = home.join(".kimi");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("credentials.json"), "legacy-token").unwrap();
        let (cfg, explicit) = resolve_config_dir(spec.config_dir, home, |_| None);
        assert_eq!(cfg, legacy);
        assert!(!explicit);
        let (state, detail) =
            detect_spec_login_with(spec, &cfg, home, explicit, |_| None, |_| None);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains("Kimi") || cfg == legacy);

        // 3. 新版 ~/.kimi-code 目录存在但尚无新版凭据 -> 目录显示 ~/.kimi-code，仍兼容旧 ~/.kimi 凭据。
        let primary = home.join(".kimi-code");
        std::fs::create_dir_all(&primary).unwrap();
        let (cfg, explicit) = resolve_config_dir(spec.config_dir, home, |_| None);
        assert_eq!(cfg, primary);
        let (state, detail) =
            detect_spec_login_with(spec, &cfg, home, explicit, |_| None, |_| None);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains("~/.kimi"));

        // 4. 新版 ~/.kimi-code/credentials/kimi-code.json 存在 -> 优先命中新版凭据。
        std::fs::create_dir_all(primary.join("credentials")).unwrap();
        std::fs::write(primary.join("credentials/kimi-code.json"), "v2-token").unwrap();
        let (state, detail) =
            detect_spec_login_with(spec, &cfg, home, explicit, |_| None, |_| None);
        assert_eq!(state, CodingAgentLoginState::LoggedIn);
        assert!(detail.unwrap().contains(".kimi-code"));

        // 5. 显式设置 KIMI_CODE_HOME 指向空目录 -> 严禁串用 ~/.kimi 旧凭据。
        let custom = home.join("custom-kimi");
        std::fs::create_dir_all(&custom).unwrap();
        let env = |key: &str| (key == "KIMI_CODE_HOME").then(|| custom.clone().into_os_string());
        let (cfg, explicit) = resolve_config_dir(spec.config_dir, home, env);
        assert_eq!(cfg, custom);
        assert!(explicit);
        assert_eq!(
            detect_spec_login_with(spec, &cfg, home, explicit, env, |_| None).0,
            CodingAgentLoginState::NotLoggedIn
        );
    }

    #[test]
    fn non_json_credential_probes_never_read_secret_file_contents() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();

        // 对所有走 NonEmptyFile 规则的 Agent 写入不可读（Unix 0o000）且含非法 UTF-8 哨兵的文件，
        // 确认仅通过 metadata 识别为 LoggedIn 且绝不泄露文件内容。
        let cases = [
            ("dsh", ".credentials.yaml"),
            ("antigravity", "antigravity-oauth-token"),
            ("gemini-cli", "oauth_creds.json"),
            ("pi", "auth.json"),
            ("zcode", "v2/provider_config.json"),
            ("qwen-code", "oauth_creds.json"),
            ("kimi-code", "credentials/kimi-code.json"),
            ("qoder", "auth.json"),
            ("codebuddy", "auth.json"),
            ("traecli", "auth.json"),
            ("mcode", "auth"),
            ("cursor-agent", "cli-config.json"),
        ];

        for (id, rel_path) in cases {
            let spec = spec_by_id(id);
            let cfg = home.join(format!("cfg-{id}"));
            let target = cfg.join(rel_path);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(&target, b"\xffSECRET_DO_NOT_READ_MARKER").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o000)).unwrap();
            }
            let (state, detail) =
                detect_spec_login_with(spec, &cfg, home, true, |_| None, |_| None);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o600)).unwrap();
            }
            assert_eq!(state, CodingAgentLoginState::LoggedIn, "agent {id}");
            assert!(
                !detail
                    .unwrap_or_default()
                    .contains("SECRET_DO_NOT_READ_MARKER"),
                "agent {id} leaked secret marker"
            );
        }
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
    fn agy_config_dir_and_windows_candidates_preserve_strict_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let spec = spec_by_id("antigravity");

        // Windows candidates preserve LOCALAPPDATA and explicit suffixes.
        let local = home.join("AppData/Local");
        let win_cands = expand_binary_templates(spec.binaries_windows, home, Some(&local));
        assert_eq!(&win_cands[..2], ["agy.exe", "agy.cmd"]);
        assert!(win_cands
            .iter()
            .any(|p| Path::new(p) == local.join("agy/bin/agy.exe")));

        // Explicit config overrides never fall back to default credentials.
        let default_dir = home.join(".gemini/antigravity-cli");
        std::fs::create_dir_all(&default_dir).unwrap();
        std::fs::write(default_dir.join("antigravity-oauth-token"), "default").unwrap();
        for key in [
            "ANTIGRAVITY_CLI_CONFIG_DIR",
            "ANTIGRAVITY_CLI_HOME",
            "GEMINI_CLI_HOME",
        ] {
            let custom = home.join(key);
            let env = |name: &str| (name == key).then(|| custom.clone().into_os_string());
            let (cfg, explicit) = resolve_config_dir(spec.config_dir, home, env);
            assert!(explicit);
            assert!(cfg.starts_with(&custom));
            assert_eq!(
                detect_spec_login_with(spec, &cfg, home, explicit, env, |_| None).0,
                CodingAgentLoginState::NotLoggedIn
            );
        }

        // Legacy Google files & GEMINI_API_KEY never mark AGY logged in.
        let empty_cfg = home.join("isolated-agy");
        std::fs::create_dir_all(&empty_cfg).unwrap();
        std::fs::write(empty_cfg.join("oauth_creds.json"), "{}").unwrap();
        let (state, _) = detect_spec_login_with(
            spec,
            &empty_cfg,
            home,
            true,
            |k| (k == "GEMINI_API_KEY").then(|| OsString::from("sk-test")),
            |_| None,
        );
        assert_eq!(state, CodingAgentLoginState::NotLoggedIn);
    }

    #[test]
    fn presence_and_check_share_exact_15_agent_order() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let check = collect_coding_agents_check_with(
            home,
            None,
            |_| None,
            |_| None,
            |_, _| unreachable!(),
            |_| None,
        );
        let presence = collect_cli_presence_only_with(home, None, |_| None);
        assert_eq!(check.agents.len(), 15);
        assert_eq!(presence.len(), 15);
        assert_eq!(
            check
                .agents
                .iter()
                .map(|a| (a.id.as_str(), a.label.as_str()))
                .collect::<Vec<_>>(),
            presence
                .iter()
                .map(|p| (p.id.as_str(), p.label.as_str()))
                .collect::<Vec<_>>()
        );
    }
}
