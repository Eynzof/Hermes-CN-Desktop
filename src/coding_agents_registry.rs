//! 声明式编程 Agent CLI 注册表（15 款主流 CLI 唯一真源）。
//!
//! 新增内置编程 Agent 只需在此处追加 `CodingAgentSpec` 条目；`coding_agents.rs` 的
//! PATH 短路快检、受限并发 `--version` 探测、零密文登录态探测与 `/guide` 引导页的
//! `collect_cli_presence_only()` 全部由本表驱动。

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CodingAgentCategory {
    Featured,
    Domestic,
    International,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JsonAuthParser {
    ClaudeOAuth,
    CodexAuth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigDirStrategy {
    /// 按环境变量顺序检查，未设置则回退 `$HOME/<default_rel>`。
    EnvChain {
        envs: &'static [&'static str],
        default_rel: &'static str,
    },
    /// AGY 专用：`ANTIGRAVITY_CLI_CONFIG_DIR` -> `ANTIGRAVITY_CLI_HOME` ->
    /// `$GEMINI_CLI_HOME/.gemini/antigravity-cli` -> `$HOME/.gemini/antigravity-cli`。
    Antigravity,
    /// XDG 配置目录：`$XDG_CONFIG_HOME/<subdir>`，否则 `$HOME/.config/<subdir>`。
    XdgConfig { subdir: &'static str },
    /// 优先检查显式环境变量（设置后绝不串用旧目录）；未设置时优先 `$HOME/<primary_rel>`，
    /// 若主目录不存在但旧版 `$HOME/<legacy_rel>` 存在则回退旧目录。
    EnvWithLegacyFallback {
        envs: &'static [&'static str],
        primary_rel: &'static str,
        legacy_rel: &'static str,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthProbeRule {
    /// 仅检查 `config_dir/<rel_path>` 文件存在且非空（`metadata`），绝不读取密文。
    NonEmptyFile {
        rel_path: &'static str,
        detail: &'static str,
    },
    /// 仅检查 `$XDG_DATA_HOME/<subdir>/<rel_path>`（或 `$HOME/.local/share/<subdir>/<rel_path>`）非空。
    NonEmptyXdgDataFile {
        subdir: &'static str,
        rel_path: &'static str,
        detail: &'static str,
    },
    /// 仅在未设置显式配置目录环境变量时，回退检查 `$HOME/<legacy_dir_rel>/<rel_path>` 非空。
    NonEmptyLegacyFile {
        legacy_dir_rel: &'static str,
        rel_path: &'static str,
        detail: &'static str,
    },
    /// 仅检查环境变量非空，绝不回传变量值。
    EnvVarNonEmpty {
        var: &'static str,
        detail: &'static str,
    },
    /// 解析已知 JSON 凭据文件的无敏元数据（如 Claude `expiresAt` 或 Codex 登录方式）。
    JsonMetadata {
        rel_path: &'static str,
        parser: JsonAuthParser,
    },
    /// macOS 钥匙串条目存在性检查（不带 `-w`，不导出密码、不弹窗）。
    MacosKeychain {
        service: &'static str,
        detail: &'static str,
        not_found_detail: &'static str,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NoMatchLoginBehavior {
    NotLoggedIn {
        detail: &'static str,
    },
    Unknown {
        detail: &'static str,
    },
    UnknownIfDirNonEmptyElseNotLoggedIn {
        unknown_detail: &'static str,
        not_logged_in_detail: &'static str,
    },
}

#[derive(Debug, Clone, Copy)]
pub struct CodingAgentSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub brand_id: &'static str,
    pub description: &'static str,
    pub category: CodingAgentCategory,
    pub skill_name: &'static str,
    /// 精确匹配的主二进制候选（支持 `$HOME/` 与 Windows `$LOCALAPPDATA/` 模板展开）。
    /// `collect_cli_presence_only()` 仅探测此列表，保证零误匹配、零子进程启动。
    pub binaries_unix: &'static [&'static str],
    pub binaries_windows: &'static [&'static str],
    /// 可选的通用名兜底候选（如 Cursor 的 `agent`），必须配合 `version_must_contain` 校验。
    pub fallback_binaries_unix: &'static [&'static str],
    pub fallback_binaries_windows: &'static [&'static str],
    pub version_args: &'static [&'static str],
    /// 当通过 `fallback_binaries_*` 命中时，要求 `--version` 输出包含此子串（大小写不敏感）。
    pub version_must_contain: Option<&'static str>,
    pub config_dir: ConfigDirStrategy,
    pub auth_rules: &'static [AuthProbeRule],
    pub no_match_login: NoMatchLoginBehavior,
    pub install_hint_unix: &'static str,
    pub install_hint_windows: &'static str,
    pub login_hint: &'static str,
    pub docs_url: &'static str,
}

pub const CLAUDE_KEYCHAIN_SERVICE: &str = "Claude Code-credentials";
pub const CODEX_KEYCHAIN_SERVICE: &str = "Codex Auth";

pub const BUILTIN_CODING_AGENTS: &[CodingAgentSpec] = &[
    // ── Featured (Core 4) ──────────────────────────────────────────────────
    CodingAgentSpec {
        id: "dsh",
        label: "DeepSeek Harness (DSH)",
        brand_id: "deepseek",
        description: "DeepSeek 官方命令行编程 Agent",
        category: CodingAgentCategory::Featured,
        skill_name: "dsh",
        binaries_unix: &["dsh", "$HOME/.local/bin/dsh"],
        binaries_windows: &[
            "dsh.exe",
            "dsh.cmd",
            "$HOME/.local/bin/dsh.exe",
            "$HOME/.local/bin/dsh.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["DSH_HOME"],
            default_rel: ".dsh",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: ".credentials.yaml",
                detail: "已检测到 $DSH_HOME/.credentials.yaml 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "DEEPSEEK_API_KEY",
                detail: "已检测到 DEEPSEEK_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现 DSH 凭据，运行 dsh 按提示完成配置",
        },
        install_hint_unix: "npm install -g @deepseek-ai/dsh",
        install_hint_windows: "npm install -g @deepseek-ai/dsh",
        login_hint: "运行 dsh 按提示完成模型密钥配置（保存在 $DSH_HOME/.credentials.yaml）",
        docs_url: "https://github.com/deepseek-ai/dsh",
    },
    CodingAgentSpec {
        id: "codex",
        label: "Codex",
        brand_id: "openai",
        description: "OpenAI 出品的命令行编程 Agent",
        category: CodingAgentCategory::Featured,
        skill_name: "codex",
        binaries_unix: &["codex", "$HOME/.local/bin/codex"],
        binaries_windows: &[
            "codex.exe",
            "codex.cmd",
            "$HOME/.local/bin/codex.exe",
            "$HOME/.local/bin/codex.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["CODEX_HOME"],
            default_rel: ".codex",
        },
        auth_rules: &[
            AuthProbeRule::JsonMetadata {
                rel_path: "auth.json",
                parser: JsonAuthParser::CodexAuth,
            },
            AuthProbeRule::MacosKeychain {
                service: CODEX_KEYCHAIN_SERVICE,
                detail: "凭据保存在系统钥匙串",
                not_found_detail: "未发现登录凭据，运行 codex login 完成登录",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据，运行 codex login 完成登录",
        },
        install_hint_unix: "npm install -g @openai/codex",
        install_hint_windows: "npm install -g @openai/codex",
        login_hint: "运行 codex login 完成登录（或在 ~/.codex/auth.json 配置 API Key）",
        docs_url: "https://github.com/openai/codex",
    },
    CodingAgentSpec {
        id: "antigravity",
        label: "Antigravity CLI (AGY)",
        brand_id: "antigravity",
        description: "Google Antigravity 命令行编程 Agent",
        category: CodingAgentCategory::Featured,
        skill_name: "antigravity-cli",
        binaries_unix: &[
            "agy",
            "$HOME/.local/bin/agy",
            "$HOME/.gemini/antigravity-cli/bin/agy",
            "/usr/bin/agy",
        ],
        binaries_windows: &[
            "agy.exe",
            "agy.cmd",
            "$HOME/.local/bin/agy.exe",
            "$HOME/.local/bin/agy.cmd",
            "$HOME/.gemini/antigravity-cli/bin/agy.exe",
            "$HOME/.gemini/antigravity-cli/bin/agy.cmd",
            "$LOCALAPPDATA/agy/bin/agy.exe",
            "$LOCALAPPDATA/agy/bin/agy.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::Antigravity,
        auth_rules: &[AuthProbeRule::NonEmptyFile {
            rel_path: "antigravity-oauth-token",
            detail: "已检测到 Antigravity 登录凭据",
        }],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据，运行 agy 完成登录",
        },
        install_hint_unix: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        install_hint_windows: "irm https://antigravity.google/cli/install.ps1 | iex",
        login_hint: "运行 agy 按提示完成 Google 账号登录",
        docs_url: "https://antigravity.google",
    },
    CodingAgentSpec {
        id: "claude-code",
        label: "Claude Code",
        brand_id: "claude",
        description: "Anthropic 出品的命令行编程 Agent",
        category: CodingAgentCategory::Featured,
        skill_name: "claude-code",
        binaries_unix: &[
            "claude",
            "$HOME/.claude/local/claude",
            "$HOME/.local/bin/claude",
        ],
        binaries_windows: &[
            "claude.exe",
            "claude.cmd",
            "$HOME/.claude/local/claude.exe",
            "$HOME/.claude/local/claude.cmd",
            "$HOME/.local/bin/claude.exe",
            "$HOME/.local/bin/claude.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["CLAUDE_CONFIG_DIR"],
            default_rel: ".claude",
        },
        auth_rules: &[
            AuthProbeRule::JsonMetadata {
                rel_path: ".credentials.json",
                parser: JsonAuthParser::ClaudeOAuth,
            },
            AuthProbeRule::MacosKeychain {
                service: CLAUDE_KEYCHAIN_SERVICE,
                detail: "凭据保存在系统钥匙串",
                not_found_detail: "未发现登录凭据（如使用 API Key 环境变量可忽略）",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据（如使用 API Key 环境变量可忽略）",
        },
        install_hint_unix: "npm install -g @anthropic-ai/claude-code",
        install_hint_windows: "npm install -g @anthropic-ai/claude-code",
        login_hint: "运行 claude 按提示完成 OAuth 登录（或配置 ANTHROPIC_API_KEY）",
        docs_url: "https://docs.anthropic.com/en/docs/claude-code",
    },
    // ── Tier 1 (6 verified mainstream CLIs) ───────────────────────────────
    CodingAgentSpec {
        id: "gemini-cli",
        label: "Gemini CLI",
        brand_id: "gemini",
        description: "Google 开源命令行编程 Agent",
        category: CodingAgentCategory::International,
        skill_name: "gemini-cli",
        binaries_unix: &["gemini", "$HOME/.local/bin/gemini"],
        binaries_windows: &[
            "gemini.exe",
            "gemini.cmd",
            "$HOME/.local/bin/gemini.exe",
            "$HOME/.local/bin/gemini.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["GEMINI_CONFIG_DIR"],
            default_rel: ".gemini",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "oauth_creds.json",
                detail: "已检测到 ~/.gemini/oauth_creds.json 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "GEMINI_API_KEY",
                detail: "已检测到 GEMINI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "GOOGLE_API_KEY",
                detail: "已检测到 GOOGLE_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据，运行 gemini 完成 Google 登录或配置 GEMINI_API_KEY",
        },
        install_hint_unix: "npm install -g @google/gemini-cli",
        install_hint_windows: "npm install -g @google/gemini-cli",
        login_hint: "运行 gemini 按提示完成 Google 登录（或配置 GEMINI_API_KEY）",
        docs_url: "https://github.com/google-gemini/gemini-cli",
    },
    CodingAgentSpec {
        id: "opencode",
        label: "OpenCode",
        brand_id: "opencode",
        description: "多模型开源终端编程 Agent",
        category: CodingAgentCategory::International,
        skill_name: "opencode",
        binaries_unix: &[
            "opencode",
            "$HOME/.opencode/bin/opencode",
            "$HOME/.local/bin/opencode",
        ],
        binaries_windows: &[
            "opencode.exe",
            "opencode.cmd",
            "$HOME/.opencode/bin/opencode.exe",
            "$HOME/.opencode/bin/opencode.cmd",
            "$HOME/.local/bin/opencode.exe",
            "$HOME/.local/bin/opencode.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::XdgConfig { subdir: "opencode" },
        auth_rules: &[
            AuthProbeRule::NonEmptyXdgDataFile {
                subdir: "opencode",
                rel_path: "auth.json",
                detail: "已检测到 OpenCode 本地 auth.json 凭据",
            },
            AuthProbeRule::NonEmptyXdgDataFile {
                subdir: "opencode",
                rel_path: "opencode.db",
                detail: "已检测到 OpenCode 本地数据存储",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 OpenCode 配置目录凭据",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "ANTHROPIC_API_KEY",
                detail: "已检测到 ANTHROPIC_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "OPENAI_API_KEY",
                detail: "已检测到 OPENAI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "GEMINI_API_KEY",
                detail: "已检测到 GEMINI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "DEEPSEEK_API_KEY",
                detail: "已检测到 DEEPSEEK_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "OPENROUTER_API_KEY",
                detail: "已检测到 OPENROUTER_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::Unknown {
            detail: "无法确认登录态（如已在 OpenCode 内配置模型提供商可直接使用）",
        },
        install_hint_unix: "curl -fsSL https://opencode.ai/v2/install | bash",
        install_hint_windows: "npm install -g @opencode/cli",
        login_hint: "运行 opencode auth login 或配置模型提供商 API Key",
        docs_url: "https://opencode.ai",
    },
    CodingAgentSpec {
        id: "pi",
        label: "Pi Coding Agent",
        brand_id: "pi",
        description: "极简可扩展的多模型编程 Agent",
        category: CodingAgentCategory::International,
        skill_name: "pi",
        binaries_unix: &["pi", "$HOME/.local/bin/pi"],
        binaries_windows: &[
            "pi.exe",
            "pi.cmd",
            "$HOME/.local/bin/pi.exe",
            "$HOME/.local/bin/pi.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["PI_CODING_AGENT_DIR"],
            default_rel: ".pi/agent",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 ~/.pi/agent/auth.json 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "ANTHROPIC_API_KEY",
                detail: "已检测到 ANTHROPIC_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "OPENAI_API_KEY",
                detail: "已检测到 OPENAI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "GEMINI_API_KEY",
                detail: "已检测到 GEMINI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "DEEPSEEK_API_KEY",
                detail: "已检测到 DEEPSEEK_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据，运行 pi 登录或配置模型 API Key 环境变量",
        },
        install_hint_unix: "npm install -g @earendil-works/pi-coding-agent",
        install_hint_windows: "npm install -g @earendil-works/pi-coding-agent",
        login_hint: "运行 pi 按提示完成登录，或配置对应模型 API Key 环境变量",
        docs_url: "https://pi.dev",
    },
    CodingAgentSpec {
        id: "zcode",
        label: "Z Code",
        brand_id: "zcode",
        description: "智谱 AI / Z.ai 编程智能体（桌面端与 CLI）",
        category: CodingAgentCategory::Domestic,
        skill_name: "zcode",
        binaries_unix: &["zcode", "$HOME/.local/bin/zcode"],
        binaries_windows: &[
            "zcode.exe",
            "zcode.cmd",
            "$HOME/.local/bin/zcode.exe",
            "$HOME/.local/bin/zcode.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["ZCODE_HOME"],
            default_rel: ".zcode",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "v2/provider_config.json",
                detail: "已检测到 ~/.zcode/v2/provider_config.json 配置",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "ZAI_API_KEY",
                detail: "已检测到 ZAI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "ZHIPU_API_KEY",
                detail: "已检测到 ZHIPU_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现 Z Code 凭据，请登录 Z Code 或配置 ZAI_API_KEY",
        },
        install_hint_unix: "https://zcode.z.ai",
        install_hint_windows: "https://zcode.z.ai",
        login_hint: "在 Z Code 完成智谱账号登录，或配置 ZAI_API_KEY / ZHIPU_API_KEY",
        docs_url: "https://zcode.z.ai",
    },
    CodingAgentSpec {
        id: "qwen-code",
        label: "Qwen Code",
        brand_id: "qwen",
        description: "阿里通义千问开源命令行编程 Agent",
        category: CodingAgentCategory::Domestic,
        skill_name: "qwen-code",
        binaries_unix: &["qwen", "$HOME/.local/bin/qwen"],
        binaries_windows: &[
            "qwen.exe",
            "qwen.cmd",
            "$HOME/.local/bin/qwen.exe",
            "$HOME/.local/bin/qwen.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["QWEN_CONFIG_DIR"],
            default_rel: ".qwen",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "oauth_creds.json",
                detail: "已检测到 ~/.qwen/oauth_creds.json 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "DASHSCOPE_API_KEY",
                detail: "已检测到 DASHSCOPE_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "OPENAI_API_KEY",
                detail: "已检测到 OPENAI_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据，运行 qwen 完成登录或配置 DASHSCOPE_API_KEY",
        },
        install_hint_unix: "npm install -g @qwen-code/qwen-code@latest",
        install_hint_windows: "npm install -g @qwen-code/qwen-code@latest",
        login_hint: "运行 qwen 完成通义千问 OAuth 登录（或配置 DASHSCOPE_API_KEY）",
        docs_url: "https://github.com/QwenLM/qwen-code",
    },
    CodingAgentSpec {
        id: "kimi-code",
        label: "Kimi Code CLI",
        brand_id: "kimi",
        description: "月之暗面 Kimi 官方命令行编程 Agent",
        category: CodingAgentCategory::Domestic,
        skill_name: "kimi-code",
        binaries_unix: &[
            "kimi",
            "kimi-code",
            "$HOME/.local/bin/kimi",
            "$HOME/.local/bin/kimi-code",
        ],
        binaries_windows: &[
            "kimi.exe",
            "kimi.cmd",
            "kimi-code.exe",
            "kimi-code.cmd",
            "$HOME/.local/bin/kimi.exe",
            "$HOME/.local/bin/kimi.cmd",
            "$HOME/.local/bin/kimi-code.exe",
            "$HOME/.local/bin/kimi-code.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvWithLegacyFallback {
            envs: &["KIMI_CODE_HOME"],
            primary_rel: ".kimi-code",
            legacy_rel: ".kimi",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials/kimi-code.json",
                detail: "已检测到 ~/.kimi-code/credentials/kimi-code.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials.json",
                detail: "已检测到 Kimi 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 Kimi 登录凭据",
            },
            AuthProbeRule::NonEmptyLegacyFile {
                legacy_dir_rel: ".kimi",
                rel_path: "credentials/kimi-code.json",
                detail: "已检测到旧版 ~/.kimi 目录凭据文件",
            },
            AuthProbeRule::NonEmptyLegacyFile {
                legacy_dir_rel: ".kimi",
                rel_path: "credentials.json",
                detail: "已检测到旧版 ~/.kimi 凭据文件",
            },
            AuthProbeRule::NonEmptyLegacyFile {
                legacy_dir_rel: ".kimi",
                rel_path: "auth.json",
                detail: "已检测到旧版 ~/.kimi 登录凭据",
            },
            AuthProbeRule::NonEmptyLegacyFile {
                legacy_dir_rel: ".kimi",
                rel_path: "config.toml",
                detail: "已检测到旧版 ~/.kimi/config.toml 配置",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "KIMI_API_KEY",
                detail: "已检测到 KIMI_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "MOONSHOT_API_KEY",
                detail: "已检测到 MOONSHOT_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现 Kimi 凭据，运行 kimi 完成登录或配置 KIMI_API_KEY",
        },
        install_hint_unix: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
        install_hint_windows: "irm https://code.kimi.com/kimi-code/install.ps1 | iex",
        login_hint: "运行 kimi 按提示完成月之暗面账号登录（或配置 KIMI_API_KEY）",
        docs_url: "https://code.kimi.com",
    },
    // ── Tier 2 (5 verified high-frequency vendor CLIs) ────────────────────
    CodingAgentSpec {
        id: "qoder",
        label: "Qoder CLI",
        brand_id: "qoder",
        description: "阿里云 Qoder 命令行编程 Agent",
        category: CodingAgentCategory::Domestic,
        skill_name: "qoder",
        binaries_unix: &[
            "qodercli",
            "qoder",
            "$HOME/.local/bin/qodercli",
            "$HOME/.local/bin/qoder",
        ],
        binaries_windows: &[
            "qodercli.exe",
            "qodercli.cmd",
            "qoder.exe",
            "qoder.cmd",
            "$HOME/.local/bin/qodercli.exe",
            "$HOME/.local/bin/qodercli.cmd",
            "$HOME/.local/bin/qoder.exe",
            "$HOME/.local/bin/qoder.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["QODER_CONFIG_DIR"],
            default_rel: ".qoder",
        },
        auth_rules: &[
            AuthProbeRule::EnvVarNonEmpty {
                var: "QODER_PERSONAL_ACCESS_TOKEN",
                detail: "已检测到 QODER_PERSONAL_ACCESS_TOKEN 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "QODERCN_PERSONAL_ACCESS_TOKEN",
                detail: "已检测到 QODERCN_PERSONAL_ACCESS_TOKEN 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "QODER_PERSONAL_ACCESS_TOKEN_FILE",
                detail: "已检测到 QODER_PERSONAL_ACCESS_TOKEN_FILE 凭据路径",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 ~/.qoder/auth.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials.json",
                detail: "已检测到 ~/.qoder/credentials.json 凭据文件",
            },
        ],
        no_match_login: NoMatchLoginBehavior::Unknown {
            detail: "无法确认登录态，运行 qodercli login 或配置个人访问令牌",
        },
        install_hint_unix: "curl -fsSL https://qoder.com.cn/install | bash",
        install_hint_windows: "irm https://qoder.com/install.ps1 | iex",
        login_hint: "运行 qodercli login 登录阿里云 Qoder，或配置 QODER_PERSONAL_ACCESS_TOKEN",
        docs_url: "https://qoder.com",
    },
    CodingAgentSpec {
        id: "codebuddy",
        label: "CodeBuddy CLI",
        brand_id: "codebuddy",
        description: "腾讯云 CodeBuddy 命令行编程 Agent",
        category: CodingAgentCategory::Domestic,
        skill_name: "codebuddy",
        binaries_unix: &["codebuddy", "$HOME/.local/bin/codebuddy"],
        binaries_windows: &[
            "codebuddy.exe",
            "codebuddy.cmd",
            "$HOME/.local/bin/codebuddy.exe",
            "$HOME/.local/bin/codebuddy.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["CODEBUDDY_CONFIG_DIR"],
            default_rel: ".codebuddy",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 ~/.codebuddy/auth.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials.json",
                detail: "已检测到 ~/.codebuddy/credentials.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "token.json",
                detail: "已检测到 ~/.codebuddy/token.json 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "CODEBUDDY_API_KEY",
                detail: "已检测到 CODEBUDDY_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::UnknownIfDirNonEmptyElseNotLoggedIn {
            unknown_detail: "已检测到 ~/.codebuddy 目录，运行 codebuddy 确认登录态",
            not_logged_in_detail: "未发现登录凭据，运行 codebuddy 完成登录",
        },
        install_hint_unix: "npm install -g @tencent-ai/codebuddy-code",
        install_hint_windows: "npm install -g @tencent-ai/codebuddy-code",
        login_hint: "运行 codebuddy 按提示完成微信或腾讯云账号登录",
        docs_url: "https://copilot.tencent.com",
    },
    CodingAgentSpec {
        id: "traecli",
        label: "TRAE CLI",
        brand_id: "trae",
        description: "字节跳动 TRAE 官方商业版编程 CLI",
        category: CodingAgentCategory::Domestic,
        skill_name: "traecli",
        // 严格只匹配商业版 CLI 二进制 `traecli`，绝不匹配 IDE 启动命令 `trae`。
        binaries_unix: &["traecli", "$HOME/.local/bin/traecli"],
        binaries_windows: &[
            "traecli.exe",
            "traecli.cmd",
            "$HOME/.local/bin/traecli.exe",
            "$HOME/.local/bin/traecli.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["TRAECLI_HOME"],
            default_rel: ".trae/cli",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 ~/.trae/cli/auth.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials.json",
                detail: "已检测到 ~/.trae/cli/credentials.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "token.json",
                detail: "已检测到 ~/.trae/cli/token.json 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "TRAE_API_KEY",
                detail: "已检测到 TRAE_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::UnknownIfDirNonEmptyElseNotLoggedIn {
            unknown_detail: "已检测到 ~/.trae/cli 目录，运行 traecli login status 确认登录态",
            not_logged_in_detail: "未发现登录凭据，运行 traecli login 完成登录",
        },
        install_hint_unix: "sh -c \"$(curl -fsSL https://trae.cn/trae-cli/install.sh)\"",
        install_hint_windows: "irm https://trae.cn/trae-cli/install.ps1 | iex",
        login_hint: "运行 traecli login 完成 TRAE 账号登录",
        docs_url: "https://www.trae.cn",
    },
    CodingAgentSpec {
        id: "mcode",
        label: "MiniMax Code CLI",
        brand_id: "minimax",
        description: "MiniMax 官方命令行编程 Agent",
        category: CodingAgentCategory::Domestic,
        skill_name: "mcode",
        // 严格只匹配编程 Agent 二进制 `mcode`，绝不匹配媒体/搜索 CLI `mmx`。
        binaries_unix: &["mcode", "$HOME/.local/bin/mcode"],
        binaries_windows: &[
            "mcode.exe",
            "mcode.cmd",
            "$HOME/.local/bin/mcode.exe",
            "$HOME/.local/bin/mcode.cmd",
        ],
        fallback_binaries_unix: &[],
        fallback_binaries_windows: &[],
        version_args: &["--version"],
        version_must_contain: None,
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["MINIMAX_DATA_DIR"],
            default_rel: ".minimax",
        },
        auth_rules: &[
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth",
                detail: "已检测到 ~/.minimax/auth 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 ~/.minimax/auth.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials.json",
                detail: "已检测到 ~/.minimax/credentials.json 凭据文件",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "MINIMAX_API_KEY",
                detail: "已检测到 MINIMAX_API_KEY 环境变量",
            },
            AuthProbeRule::EnvVarNonEmpty {
                var: "MINIMAX_CN_API_KEY",
                detail: "已检测到 MINIMAX_CN_API_KEY 环境变量",
            },
        ],
        no_match_login: NoMatchLoginBehavior::NotLoggedIn {
            detail: "未发现登录凭据，运行 mcode login 完成登录",
        },
        install_hint_unix: "curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash",
        install_hint_windows: "irm https://filecdn.minimax.chat/public/install.ps1 | iex",
        login_hint: "运行 mcode login 完成登录（国际站运行 mcode login --region global）",
        docs_url: "https://github.com/MiniMax-AI/minimax-code",
    },
    CodingAgentSpec {
        id: "cursor-agent",
        label: "Cursor CLI",
        brand_id: "cursor",
        description: "Cursor 官方命令行编程 Agent",
        category: CodingAgentCategory::International,
        skill_name: "cursor-agent",
        binaries_unix: &["cursor-agent", "$HOME/.local/bin/cursor-agent"],
        binaries_windows: &[
            "cursor-agent.exe",
            "cursor-agent.cmd",
            "$HOME/.local/bin/cursor-agent.exe",
            "$HOME/.local/bin/cursor-agent.cmd",
        ],
        // 新版 Cursor CLI 也可能安装为 `agent`，但必须校验 `--version` 输出含 "cursor"，
        // 严禁误匹配 PATH 上其他无关 `agent` 二进制。
        fallback_binaries_unix: &["agent", "$HOME/.local/bin/agent"],
        fallback_binaries_windows: &[
            "agent.exe",
            "agent.cmd",
            "$HOME/.local/bin/agent.exe",
            "$HOME/.local/bin/agent.cmd",
        ],
        version_args: &["--version"],
        version_must_contain: Some("cursor"),
        config_dir: ConfigDirStrategy::EnvChain {
            envs: &["CURSOR_CONFIG_DIR"],
            default_rel: ".cursor",
        },
        auth_rules: &[
            AuthProbeRule::EnvVarNonEmpty {
                var: "CURSOR_API_KEY",
                detail: "已检测到 CURSOR_API_KEY 环境变量",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "cli-config.json",
                detail: "已检测到 ~/.cursor/cli-config.json 配置",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "auth.json",
                detail: "已检测到 ~/.cursor/auth.json 凭据文件",
            },
            AuthProbeRule::NonEmptyFile {
                rel_path: "credentials.json",
                detail: "已检测到 ~/.cursor/credentials.json 凭据文件",
            },
        ],
        no_match_login: NoMatchLoginBehavior::UnknownIfDirNonEmptyElseNotLoggedIn {
            unknown_detail: "已检测到 ~/.cursor 目录，运行 cursor-agent status 确认登录态",
            not_logged_in_detail: "未发现登录凭据，运行 cursor-agent login 或配置 CURSOR_API_KEY",
        },
        install_hint_unix: "curl https://cursor.com/install -fsS | bash",
        install_hint_windows: "irm https://cursor.com/install.ps1 | iex",
        login_hint: "运行 cursor-agent login 完成 Cursor 登录（或配置 CURSOR_API_KEY）",
        docs_url: "https://cursor.com/cli",
    },
];
