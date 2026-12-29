//! 本机 AI 网关、环境变量 Key 与 CLI 工具的零密文自动发现引擎（Phase 1）。
//!
//! 隐私与安全边界：
//! - 被动发现（`discover_local_ecosystem`）**绝不读取或返回任何 API Key / OAuth Token 密文**；
//! - CC Switch（`~/.cc-switch/cc-switch.db`）以只读短连接打开，不拷贝整库，只读 `proxy_config` 与
//!   `providers` 的非敏感命名列（绝不查询 `settings_config`）；
//! - 所有本地环回 HTTP 探活均强制 `no_proxy()`，不受系统代理 / Clash / `HTTP_PROXY` 干扰；
//! - CLI 探测走 `collect_cli_presence_only()`，只查路径存在性，绝不执行 `--version`。

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::future::join_all;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;

use crate::coding_agents::{collect_cli_presence_only, LocalCliPresence};
use crate::environment::now_ms;
use crate::error::{AppError, AppResult};

pub const DEFAULT_MAGPIE_PORT: u16 = 3425;
pub const DEFAULT_OLLAMA_PORT: u16 = 11434;
pub const DEFAULT_LM_STUDIO_PORT: u16 = 1234;
pub const DEFAULT_CLIPROXYAPI_PORT: u16 = 8317;
/// Core `agent/model_metadata.py::MINIMUM_CONTEXT_LENGTH` 硬门槛。
pub const MIN_HERMES_CONTEXT_LENGTH: u64 = 64_000;

const LOOPBACK_CONNECT_TIMEOUT: Duration = Duration::from_millis(600);
const LOOPBACK_REQUEST_TIMEOUT: Duration = Duration::from_millis(1200);
const CCSWITCH_BUSY_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_OLLAMA_SHOW_MODELS: usize = 6;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredGatewayModel {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredGatewayRoute {
    pub provider_id: String,
    pub label: String,
    pub base_url: String,
    /// `anthropic_messages` | `codex_responses` | `chat_completions`
    pub api_mode: String,
    pub models: Vec<DiscoveredGatewayModel>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CcSwitchCardSummary {
    pub id: String,
    pub app_type: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    pub is_current: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLocalGateway {
    pub id: String,
    /// `magpie` | `cc_switch` | `ollama` | `lm_studio` | `cliproxyapi`
    pub kind: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub base_url: String,
    /// `ready` | `stopped` | `context_too_small`
    pub status: String,
    pub detail: String,
    pub one_click_supported: bool,
    pub routes: Vec<DiscoveredGatewayRoute>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub detected_provider_cards: Vec<CcSwitchCardSummary>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredEnvKey {
    pub env_var: String,
    pub provider_id: String,
    pub provider_label: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalDiscoveryResult {
    pub generated_at_ms: u64,
    pub desktop_hermes_home: String,
    pub gateways: Vec<DiscoveredLocalGateway>,
    pub env_keys: Vec<DiscoveredEnvKey>,
    pub cli_tools: Vec<LocalCliPresence>,
}

/// 静态白名单：仅允许显式点击后读取这些常见模型 API Key 环境变量。
const ENV_KEY_ALLOWLIST: &[(&str, &str, &str)] = &[
    ("DEEPSEEK_API_KEY", "deepseek", "DeepSeek"),
    ("DASHSCOPE_API_KEY", "alibaba", "通义千问 (阿里云百炼)"),
    ("GLM_API_KEY", "zai", "智谱 GLM"),
    ("ZAI_API_KEY", "zai-global", "智谱 GLM (国际)"),
    ("KIMI_API_KEY", "kimi-for-coding", "Kimi"),
    ("MOONSHOT_API_KEY", "kimi-for-coding", "Kimi / Moonshot"),
    ("ARK_API_KEY", "volcengine-ark", "豆包 (火山方舟)"),
    ("MINIMAX_CN_API_KEY", "minimax-cn", "MiniMax"),
    ("MINIMAX_API_KEY", "minimax-cn", "MiniMax"),
    ("GEMINI_API_KEY", "gemini", "Google Gemini"),
    ("GOOGLE_API_KEY", "gemini", "Google Gemini"),
    ("OPENAI_API_KEY", "openai-api", "OpenAI"),
    ("OPENROUTER_API_KEY", "openrouter", "OpenRouter"),
    ("ANTHROPIC_API_KEY", "anthropic", "Anthropic"),
];

pub fn is_allowlisted_env_key(name: &str) -> bool {
    ENV_KEY_ALLOWLIST.iter().any(|(key, _, _)| *key == name)
}

/// 仅在用户显式点击「导入环境变量 Key」时调用；拒绝任何非白名单变量。
pub fn read_allowlisted_env_key(env_var: &str) -> AppResult<Option<String>> {
    let trimmed = env_var.trim();
    if !is_allowlisted_env_key(trimmed) {
        return Err(AppError::InvalidRequest(format!(
            "不允许读取非模型白名单环境变量: {trimmed}"
        )));
    }
    Ok(std::env::var(trimmed)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty()))
}

pub fn discover_present_env_keys() -> Vec<DiscoveredEnvKey> {
    discover_present_env_keys_with(|name| std::env::var_os(name).is_some_and(|v| !v.is_empty()))
}

fn discover_present_env_keys_with<F>(is_set: F) -> Vec<DiscoveredEnvKey>
where
    F: Fn(&str) -> bool,
{
    ENV_KEY_ALLOWLIST
        .iter()
        .filter(|(env_var, _, _)| is_set(env_var))
        .map(|(env_var, provider_id, label)| DiscoveredEnvKey {
            env_var: (*env_var).into(),
            provider_id: (*provider_id).into(),
            provider_label: (*label).into(),
        })
        .collect()
}

fn build_loopback_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(LOOPBACK_CONNECT_TIMEOUT)
        .timeout(LOOPBACK_REQUEST_TIMEOUT)
        .build()
        .map_err(|e| e.to_string())
}

// ── Magpie ───────────────────────────────────────────────────────────────────

pub(crate) fn magpie_settings_candidates(home: &Path, xdg_config: Option<&str>) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if let Some(xdg) = xdg_config.map(str::trim).filter(|s| !s.is_empty()) {
        paths.push(PathBuf::from(xdg).join("magpie").join("settings.json"));
    }
    paths.push(home.join(".config").join("magpie").join("settings.json"));
    #[cfg(target_os = "macos")]
    paths.push(
        home.join("Library")
            .join("Application Support")
            .join("magpie")
            .join("settings.json"),
    );
    #[cfg(target_os = "windows")]
    if let Some(appdata) = std::env::var_os("APPDATA") {
        paths.push(PathBuf::from(appdata).join("magpie").join("settings.json"));
    }
    paths
}

pub(crate) fn parse_magpie_port_from_json(raw: &str) -> Option<u16> {
    let value = serde_json::from_str::<Value>(raw).ok()?;
    let port = value.get("port")?.as_u64()?;
    u16::try_from(port).ok().filter(|p| *p > 0)
}

fn resolve_magpie_port(home: &Path) -> u16 {
    let xdg = std::env::var("XDG_CONFIG_HOME").ok();
    for path in magpie_settings_candidates(home, xdg.as_deref()) {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Some(port) = parse_magpie_port_from_json(&raw) {
                return port;
            }
        }
    }
    DEFAULT_MAGPIE_PORT
}

/// 按 `native_endpoints` 将 Magpie 的 `/v1/models` 拆分为协议专属的 Provider 路由，
/// 避免裸 localhost URL 全部退化为 `chat_completions` 导致 Claude 丢缓存标记或 Responses 丢推理。
pub fn split_magpie_routes(base_origin: &str, models_json: &Value) -> Vec<DiscoveredGatewayRoute> {
    let root = base_origin.trim_end_matches('/');
    let mut anthropic_models = Vec::new();
    let mut responses_models = Vec::new();
    let mut chat_models = Vec::new();

    if let Some(items) = models_json.get("data").and_then(Value::as_array) {
        for item in items {
            let Some(id) = item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            let context_length = item.get("context_length").and_then(Value::as_u64);
            let endpoints: Vec<&str> = item
                .get("native_endpoints")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();

            let model = DiscoveredGatewayModel {
                id: id.to_string(),
                context_length,
            };
            if endpoints.iter().any(|ep| ep.ends_with("/messages")) {
                anthropic_models.push(model);
            } else if endpoints.iter().any(|ep| ep.ends_with("/responses")) {
                responses_models.push(model);
            } else {
                chat_models.push(model);
            }
        }
    }

    let mut routes = Vec::new();
    if !anthropic_models.is_empty() {
        routes.push(DiscoveredGatewayRoute {
            provider_id: "custom:magpie-anthropic".into(),
            label: "Magpie (Anthropic)".into(),
            base_url: root.to_string(),
            api_mode: "anthropic_messages".into(),
            models: anthropic_models,
        });
    }
    if !responses_models.is_empty() {
        routes.push(DiscoveredGatewayRoute {
            provider_id: "custom:magpie-responses".into(),
            label: "Magpie (Responses)".into(),
            base_url: format!("{root}/v1"),
            api_mode: "codex_responses".into(),
            models: responses_models,
        });
    }
    if !chat_models.is_empty() {
        routes.push(DiscoveredGatewayRoute {
            provider_id: "custom:magpie-chat".into(),
            label: "Magpie (Chat)".into(),
            base_url: format!("{root}/v1"),
            api_mode: "chat_completions".into(),
            models: chat_models,
        });
    }
    routes
}

pub async fn probe_magpie_at(
    client: &reqwest::Client,
    base_origin: &str,
) -> Option<DiscoveredLocalGateway> {
    let root = base_origin.trim_end_matches('/');
    let hello_resp = client.get(format!("{root}/api/hello")).send().await.ok()?;
    if !hello_resp.status().is_success() {
        return None;
    }
    let hello = hello_resp.json::<Value>().await.ok()?;
    let name = hello.get("name").and_then(Value::as_str).unwrap_or("");
    if !name.eq_ignore_ascii_case("magpie") {
        return None;
    }
    let version = hello
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let models_json = match client.get(format!("{root}/v1/models")).send().await {
        Ok(resp) if resp.status().is_success() => resp.json::<Value>().await.unwrap_or(Value::Null),
        _ => Value::Null,
    };
    let routes = split_magpie_routes(root, &models_json);
    let total_models: usize = routes.iter().map(|r| r.models.len()).sum();
    let wire_count = routes.len();

    let (status, detail, one_click_supported) = if total_models > 0 {
        (
            "ready".to_string(),
            format!("运行中 · 发现 {total_models} 个模型，将按 {wire_count} 种原生协议拆分接入"),
            true,
        )
    } else {
        (
            "ready".to_string(),
            "运行中 · 暂未拉到可用模型，请先在 Magpie 中启用至少一个供应商".to_string(),
            false,
        )
    };

    Some(DiscoveredLocalGateway {
        id: "magpie".into(),
        kind: "magpie".into(),
        label: "Magpie 本机网关".into(),
        version,
        base_url: format!("{root}/v1"),
        status,
        detail,
        one_click_supported,
        routes,
        detected_provider_cards: Vec::new(),
    })
}

// ── CC Switch ────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CcSwitchDbSnapshot {
    pub proxy_ports: Vec<u16>,
    pub provider_cards: Vec<CcSwitchCardSummary>,
}

fn is_loopback_bind_address(addr: &str) -> bool {
    let trimmed = addr.trim().to_ascii_lowercase();
    trimmed.is_empty()
        || trimmed == "127.0.0.1"
        || trimmed == "localhost"
        || trimmed == "::1"
        || trimmed == "0.0.0.0"
        || trimmed == "::"
}

fn table_columns(conn: &Connection, table: &str) -> BTreeSet<String> {
    let pragma = format!("PRAGMA table_info({table})");
    let Ok(mut stmt) = conn.prepare(&pragma) else {
        return BTreeSet::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) else {
        return BTreeSet::new();
    };
    rows.filter_map(Result::ok).collect()
}

/// 以只读短连接读取 `~/.cc-switch/cc-switch.db` 的非敏感元数据：
/// 1. `proxy_config` 中启用的本机代理端口；
/// 2. `providers` 的命名元数据列（绝不查询 `settings_config`）。
pub fn read_cc_switch_snapshot(db_path: &Path) -> Option<CcSwitchDbSnapshot> {
    if !db_path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let _ = conn.busy_timeout(CCSWITCH_BUSY_TIMEOUT);

    let mut proxy_ports = BTreeSet::new();
    let proxy_cols = table_columns(&conn, "proxy_config");
    if proxy_cols.contains("listen_port") {
        let enabled_expr = match (
            proxy_cols.contains("proxy_enabled"),
            proxy_cols.contains("enabled"),
        ) {
            (true, true) => "(COALESCE(proxy_enabled, 0) != 0 OR COALESCE(enabled, 0) != 0)",
            (true, false) => "COALESCE(proxy_enabled, 0) != 0",
            (false, true) => "COALESCE(enabled, 0) != 0",
            (false, false) => "1 = 1",
        };
        let addr_col = if proxy_cols.contains("listen_address") {
            "COALESCE(listen_address, '127.0.0.1')"
        } else {
            "'127.0.0.1'"
        };
        let sql = format!(
            "SELECT {addr_col}, listen_port FROM proxy_config WHERE {enabled_expr} AND listen_port > 0"
        );
        if let Ok(mut stmt) = conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            }) {
                for row in rows.flatten() {
                    if is_loopback_bind_address(&row.0) {
                        if let Ok(port) = u16::try_from(row.1) {
                            if port > 0 {
                                proxy_ports.insert(port);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut provider_cards = Vec::new();
    let prov_cols = table_columns(&conn, "providers");
    if prov_cols.contains("id") && prov_cols.contains("app_type") && prov_cols.contains("name") {
        let cat_col = if prov_cols.contains("category") {
            "category"
        } else {
            "NULL"
        };
        let cur_col = if prov_cols.contains("is_current") {
            "COALESCE(is_current, 0)"
        } else {
            "0"
        };
        let order_col = if prov_cols.contains("sort_index") {
            "is_current DESC, sort_index ASC, name ASC"
        } else {
            "is_current DESC, name ASC"
        };
        let sql = format!(
            "SELECT id, app_type, name, {cat_col}, {cur_col} FROM providers ORDER BY {order_col} LIMIT 30"
        );
        if let Ok(mut stmt) = conn.prepare(&sql) {
            if let Ok(rows) = stmt.query_map([], |row| {
                Ok(CcSwitchCardSummary {
                    id: row.get::<_, String>(0)?,
                    app_type: row.get::<_, String>(1)?,
                    name: row.get::<_, String>(2)?,
                    category: row.get::<_, Option<String>>(3)?,
                    is_current: row.get::<_, i64>(4)? != 0,
                })
            }) {
                provider_cards.extend(rows.flatten());
            }
        }
    }

    Some(CcSwitchDbSnapshot {
        proxy_ports: proxy_ports.into_iter().collect(),
        provider_cards,
    })
}

async fn probe_cc_switch_proxy_origin(
    client: &reqwest::Client,
    origin: &str,
) -> Option<Vec<DiscoveredGatewayModel>> {
    let root = origin.trim_end_matches('/');
    let resp = client.get(format!("{root}/v1/models")).send().await.ok()?;
    let status = resp.status();
    if status.is_success() {
        let json = resp.json::<Value>().await.unwrap_or(Value::Null);
        return Some(parse_openai_models_list(&json));
    }
    // CC Switch 代理在某些路由下对裸 /v1/models 可能返回 401/404，只要有 HTTP 响应即表明端口在监听。
    if status.as_u16() == 401 || status.as_u16() == 403 || status.as_u16() == 404 {
        return Some(Vec::new());
    }
    None
}

async fn probe_cc_switch(
    client: &reqwest::Client,
    snapshot: Option<CcSwitchDbSnapshot>,
) -> Option<DiscoveredLocalGateway> {
    let snap = snapshot?;
    let port_probes = join_all(snap.proxy_ports.iter().map(|&port| async move {
        let origin = format!("http://127.0.0.1:{port}");
        let models = probe_cc_switch_proxy_origin(client, &origin).await;
        (port, origin, models)
    }))
    .await;

    for (port, origin, models) in port_probes {
        if let Some(models) = models {
            let base_url = format!("{origin}/v1");
            let route = DiscoveredGatewayRoute {
                provider_id: format!("custom:cc-switch-{port}"),
                label: format!("CC Switch 本地代理 (:{port})"),
                base_url: base_url.clone(),
                api_mode: "chat_completions".into(),
                models: models.clone(),
            };
            let detail = if models.is_empty() {
                format!(
                    "本地代理监听中 (127.0.0.1:{port}) · 已检测到 {} 张供应商卡片",
                    snap.provider_cards.len()
                )
            } else {
                format!(
                    "本地代理运行中 (127.0.0.1:{port}) · 发现 {} 个模型，库内共 {} 张供应商卡片",
                    models.len(),
                    snap.provider_cards.len()
                )
            };
            return Some(DiscoveredLocalGateway {
                id: "cc-switch-proxy".into(),
                kind: "cc_switch".into(),
                label: "CC Switch 本地代理".into(),
                version: None,
                base_url,
                status: "ready".into(),
                detail,
                one_click_supported: true,
                routes: vec![route],
                detected_provider_cards: snap.provider_cards,
            });
        }
    }

    if snap.provider_cards.is_empty() {
        return None;
    }

    Some(DiscoveredLocalGateway {
        id: "cc-switch-proxy".into(),
        kind: "cc_switch".into(),
        label: "CC Switch".into(),
        version: None,
        base_url: String::new(),
        status: "stopped".into(),
        detail: format!(
            "已检测到 {} 张供应商卡片，但本地代理未启动。可在 CC Switch 中开启本地代理，或复制桌面端 hermes-home 路径填入 CC Switch 的 hermesConfigDir",
            snap.provider_cards.len()
        ),
        one_click_supported: false,
        routes: Vec::new(),
        detected_provider_cards: snap.provider_cards,
    })
}

// ── Ollama / LM Studio / CLIProxyAPI ─────────────────────────────────────────

pub(crate) fn parse_openai_models_list(json: &Value) -> Vec<DiscoveredGatewayModel> {
    json.get("data")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?;
                    let context_length = item
                        .get("context_length")
                        .or_else(|| item.get("context_window"))
                        .and_then(Value::as_u64);
                    Some(DiscoveredGatewayModel {
                        id: id.to_string(),
                        context_length,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// 从 Ollama `/api/show` 响应解析上下文长度：
/// 1. 若 `parameters` 中显式设置了 `num_ctx`，以它为准（实际运行时窗口）；
/// 2. 否则读取 `model_info` 中 `*.context_length` 字段。
pub fn parse_ollama_context_length(show_json: &Value) -> Option<u64> {
    if let Some(params) = show_json.get("parameters").and_then(Value::as_str) {
        for line in params.lines() {
            let mut parts = line.split_whitespace();
            if parts.next() == Some("num_ctx") {
                if let Some(val) = parts.next().and_then(|s| s.parse::<u64>().ok()) {
                    if val > 0 {
                        return Some(val);
                    }
                }
            }
        }
    }
    if let Some(info) = show_json.get("model_info").and_then(Value::as_object) {
        for (key, value) in info {
            if key.ends_with(".context_length") || key == "context_length" {
                if let Some(val) = value.as_u64().filter(|v| *v > 0) {
                    return Some(val);
                }
            }
        }
    }
    None
}

pub async fn probe_ollama_at(
    client: &reqwest::Client,
    base_origin: &str,
) -> Option<DiscoveredLocalGateway> {
    let root = base_origin.trim_end_matches('/');
    let tags_resp = client.get(format!("{root}/api/tags")).send().await.ok()?;
    if !tags_resp.status().is_success() {
        return None;
    }
    let tags_json = tags_resp.json::<Value>().await.ok()?;
    let names: Vec<String> = tags_json
        .get("models")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|m| {
                    m.get("name")
                        .or_else(|| m.get("model"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned)
                })
                .take(MAX_OLLAMA_SHOW_MODELS)
                .collect()
        })
        .unwrap_or_default();

    if names.is_empty() {
        return Some(DiscoveredLocalGateway {
            id: "ollama".into(),
            kind: "ollama".into(),
            label: "Ollama 本机服务".into(),
            version: None,
            base_url: format!("{root}/v1"),
            status: "stopped".into(),
            detail: "Ollama 服务已启动，但尚未拉取任何本地模型".into(),
            one_click_supported: false,
            routes: Vec::new(),
            detected_provider_cards: Vec::new(),
        });
    }

    let show_url = format!("{root}/api/show");
    let show_results = join_all(names.iter().map(|name| {
        let url = show_url.clone();
        async move {
            let show_json = match client
                .post(&url)
                .json(&serde_json::json!({ "name": name }))
                .send()
                .await
            {
                Ok(resp) if resp.status().is_success() => {
                    resp.json::<Value>().await.unwrap_or(Value::Null)
                }
                _ => Value::Null,
            };
            (name, parse_ollama_context_length(&show_json))
        }
    }))
    .await;

    let mut qualifying = Vec::new();
    let mut max_seen_ctx: Option<u64> = None;

    for (name, ctx) in show_results {
        if let Some(c) = ctx {
            max_seen_ctx = Some(max_seen_ctx.map_or(c, |prev| prev.max(c)));
            if c >= MIN_HERMES_CONTEXT_LENGTH {
                qualifying.push(DiscoveredGatewayModel {
                    id: name.clone(),
                    context_length: Some(c),
                });
            }
        }
    }

    let base_url = format!("{root}/v1");
    if qualifying.is_empty() {
        let ctx_hint = max_seen_ctx
            .map(|c| format!("当前探测到的最大上下文为 {c} tokens"))
            .unwrap_or_else(|| "未能确认模型上下文长度".to_string());
        return Some(DiscoveredLocalGateway {
            id: "ollama".into(),
            kind: "ollama".into(),
            label: "Ollama 本机服务".into(),
            version: None,
            base_url,
            status: "context_too_small".into(),
            detail: format!(
                "检测到 {} 个模型，但 Hermes 要求上下文窗口 ≥ 64,000（{ctx_hint}）。请先在 Modelfile 设置 num_ctx 65536 后再接入",
                names.len()
            ),
            one_click_supported: false,
            routes: Vec::new(),
            detected_provider_cards: Vec::new(),
        });
    }

    let detail = format!(
        "运行中 · 发现 {} 个满足 ≥ 64K 上下文的可用模型",
        qualifying.len()
    );
    Some(DiscoveredLocalGateway {
        id: "ollama".into(),
        kind: "ollama".into(),
        label: "Ollama 本机服务".into(),
        version: None,
        base_url: base_url.clone(),
        status: "ready".into(),
        detail,
        one_click_supported: true,
        routes: vec![DiscoveredGatewayRoute {
            provider_id: "custom:ollama-local".into(),
            label: "Ollama 本机模型".into(),
            base_url,
            api_mode: "chat_completions".into(),
            models: qualifying,
        }],
        detected_provider_cards: Vec::new(),
    })
}

async fn probe_openai_local_gateway(
    client: &reqwest::Client,
    id: &str,
    kind: &str,
    label: &str,
    provider_id: &str,
    base_origin: &str,
) -> Option<DiscoveredLocalGateway> {
    let root = base_origin.trim_end_matches('/');
    let resp = client.get(format!("{root}/v1/models")).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json = resp.json::<Value>().await.ok()?;
    let models = parse_openai_models_list(&json);
    if models.is_empty() {
        return None;
    }
    let base_url = format!("{root}/v1");
    let detail = format!("运行中 · 发现 {} 个可用模型", models.len());
    Some(DiscoveredLocalGateway {
        id: id.into(),
        kind: kind.into(),
        label: label.into(),
        version: None,
        base_url: base_url.clone(),
        status: "ready".into(),
        detail,
        one_click_supported: true,
        routes: vec![DiscoveredGatewayRoute {
            provider_id: provider_id.into(),
            label: label.into(),
            base_url,
            api_mode: "chat_completions".into(),
            models,
        }],
        detected_provider_cards: Vec::new(),
    })
}

/// 并发执行全部本机网关、环境变量存在性与 CLI 存在性探测。
pub async fn discover_local_ecosystem(desktop_hermes_home: Option<String>) -> LocalDiscoveryResult {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let hermes_home = desktop_hermes_home
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            crate::process::managed_env::fallback_home()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        });

    let cc_switch_db = home.join(".cc-switch").join("cc-switch.db");
    let magpie_home = home.clone();

    // 阻塞型文件 / SQLite / 路径检查放进 spawn_blocking，与网络环回探活并发。
    let fs_task = tokio::task::spawn_blocking(move || {
        let cc_snap = read_cc_switch_snapshot(&cc_switch_db);
        let env_keys = discover_present_env_keys();
        let cli_tools = collect_cli_presence_only();
        (cc_snap, env_keys, cli_tools)
    });

    let client = match build_loopback_http_client() {
        Ok(c) => c,
        Err(_) => {
            let (_, env_keys, cli_tools) = fs_task.await.unwrap_or_default();
            return LocalDiscoveryResult {
                generated_at_ms: now_ms(),
                desktop_hermes_home: hermes_home,
                gateways: Vec::new(),
                env_keys,
                cli_tools,
            };
        }
    };

    let magpie_task = async {
        let magpie_port = tokio::task::spawn_blocking(move || resolve_magpie_port(&magpie_home))
            .await
            .unwrap_or(DEFAULT_MAGPIE_PORT);
        let magpie_origin = format!("http://127.0.0.1:{magpie_port}");
        probe_magpie_at(&client, &magpie_origin).await
    };
    let ollama_origin = format!("http://127.0.0.1:{DEFAULT_OLLAMA_PORT}");
    let lmstudio_origin = format!("http://127.0.0.1:{DEFAULT_LM_STUDIO_PORT}");
    let cpa_origin = format!("http://127.0.0.1:{DEFAULT_CLIPROXYAPI_PORT}");

    let (magpie_res, ollama_res, lmstudio_res, cpa_res, fs_res) = tokio::join!(
        magpie_task,
        probe_ollama_at(&client, &ollama_origin),
        probe_openai_local_gateway(
            &client,
            "lm-studio",
            "lm_studio",
            "LM Studio 本机服务",
            "custom:lm-studio-local",
            &lmstudio_origin,
        ),
        probe_openai_local_gateway(
            &client,
            "cliproxyapi",
            "cliproxyapi",
            "CLIProxyAPI 本机网关",
            "custom:cliproxyapi-local",
            &cpa_origin,
        ),
        fs_task,
    );

    let (cc_snap, env_keys, cli_tools) = fs_res.unwrap_or_default();
    let cc_switch_res = probe_cc_switch(&client, cc_snap).await;

    let mut gateways = Vec::new();
    for item in [magpie_res, cc_switch_res, ollama_res, lmstudio_res, cpa_res]
        .into_iter()
        .flatten()
    {
        gateways.push(item);
    }

    LocalDiscoveryResult {
        generated_at_ms: now_ms(),
        desktop_hermes_home: hermes_home,
        gateways,
        env_keys,
        cli_tools,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    #[test]
    fn parse_magpie_port_extracts_valid_u16() {
        assert_eq!(parse_magpie_port_from_json(r#"{"port":3425}"#), Some(3425));
        assert_eq!(parse_magpie_port_from_json(r#"{"port":0}"#), None);
        assert_eq!(parse_magpie_port_from_json(r#"{"port":70000}"#), None);
        assert_eq!(parse_magpie_port_from_json("invalid"), None);
    }

    #[test]
    fn split_magpie_routes_separates_anthropic_responses_and_chat() {
        let payload = serde_json::json!({
            "data": [
                { "id": "claude/claude-opus-5-6", "context_length": 200000, "native_endpoints": ["/v1/messages"] },
                { "id": "codex/gpt-6.3-astra", "context_length": 272000, "native_endpoints": ["/v1/responses"] },
                { "id": "gemini/gemini-2.5-pro", "context_length": 1048576, "native_endpoints": null }
            ]
        });

        let routes = split_magpie_routes("http://127.0.0.1:3425", &payload);
        assert_eq!(routes.len(), 3);
        assert_eq!(routes[0].provider_id, "custom:magpie-anthropic");
        assert_eq!(routes[0].api_mode, "anthropic_messages");
        assert_eq!(routes[0].base_url, "http://127.0.0.1:3425");
        assert_eq!(routes[0].models[0].id, "claude/claude-opus-5-6");

        assert_eq!(routes[1].provider_id, "custom:magpie-responses");
        assert_eq!(routes[1].api_mode, "codex_responses");
        assert_eq!(routes[1].base_url, "http://127.0.0.1:3425/v1");
        assert_eq!(routes[1].models[0].id, "codex/gpt-6.3-astra");

        assert_eq!(routes[2].provider_id, "custom:magpie-chat");
        assert_eq!(routes[2].api_mode, "chat_completions");
        assert_eq!(routes[2].base_url, "http://127.0.0.1:3425/v1");
        assert_eq!(routes[2].models[0].id, "gemini/gemini-2.5-pro");
    }

    #[test]
    fn parse_ollama_context_prefers_explicit_num_ctx_then_model_info() {
        let with_num_ctx = serde_json::json!({
            "parameters": "temperature 0.7\nnum_ctx 65536\n",
            "model_info": { "qwen2.context_length": 32768 }
        });
        assert_eq!(parse_ollama_context_length(&with_num_ctx), Some(65536));

        let info_only = serde_json::json!({
            "parameters": "temperature 0.7\n",
            "model_info": { "llama.context_length": 131072 }
        });
        assert_eq!(parse_ollama_context_length(&info_only), Some(131072));

        let tiny = serde_json::json!({
            "model_info": { "gemma.context_length": 8192 }
        });
        assert_eq!(parse_ollama_context_length(&tiny), Some(8192));
    }

    #[test]
    fn read_cc_switch_snapshot_reads_dynamic_ports_and_non_secret_cards_only() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("cc-switch.db");
        let conn = Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE proxy_config (
                app_type TEXT PRIMARY KEY,
                proxy_enabled INTEGER NOT NULL DEFAULT 0,
                enabled INTEGER NOT NULL DEFAULT 0,
                listen_address TEXT NOT NULL DEFAULT '127.0.0.1',
                listen_port INTEGER NOT NULL DEFAULT 15721
            );
            CREATE TABLE providers (
                id TEXT NOT NULL,
                app_type TEXT NOT NULL,
                name TEXT NOT NULL,
                settings_config TEXT NOT NULL,
                category TEXT,
                sort_index INTEGER DEFAULT 0,
                is_current INTEGER DEFAULT 0,
                PRIMARY KEY (id, app_type)
            );
            INSERT INTO proxy_config (app_type, proxy_enabled, enabled, listen_address, listen_port)
            VALUES ('claude', 1, 0, '127.0.0.1', 7899),
                   ('codex', 0, 1, '127.0.0.1', 15721),
                   ('remote', 1, 1, '203.0.113.9', 9999);
            INSERT INTO providers (id, app_type, name, settings_config, category, sort_index, is_current)
            VALUES ('p1', 'hermes', 'My Relay', '{\"apiKey\":\"sk-top-secret-must-not-appear\"}', 'relay', 0, 1),
                   ('p2', 'codex', 'Official', '{\"apiKey\":\"sk-secret-2\"}', 'official', 1, 0);",
        )
        .unwrap();
        drop(conn);

        let snap = read_cc_switch_snapshot(&db_path).expect("snapshot");
        // Non-loopback bind address (203.0.113.9) must be ignored.
        assert_eq!(snap.proxy_ports, vec![7899, 15721]);
        assert_eq!(snap.provider_cards.len(), 2);
        assert_eq!(snap.provider_cards[0].name, "My Relay");
        assert_eq!(snap.provider_cards[0].app_type, "hermes");
        let serialized = serde_json::to_string(&snap.provider_cards).unwrap();
        assert!(!serialized.contains("sk-top-secret"));
        assert!(!serialized.contains("sk-secret-2"));
    }

    #[test]
    fn env_key_allowlist_blocks_arbitrary_vars_and_discovers_only_present_names() {
        assert!(read_allowlisted_env_key("PATH").is_err());
        assert!(read_allowlisted_env_key("HOME").is_err());
        assert!(read_allowlisted_env_key("AWS_SECRET_ACCESS_KEY").is_err());

        let found = discover_present_env_keys_with(|var| {
            matches!(var, "DEEPSEEK_API_KEY" | "GEMINI_API_KEY")
        });
        assert_eq!(found.len(), 2);
        assert_eq!(found[0].env_var, "DEEPSEEK_API_KEY");
        assert_eq!(found[1].env_var, "GEMINI_API_KEY");
    }

    #[tokio::test]
    async fn probe_magpie_at_splits_wires_from_mock_server() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/hello"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "name": "magpie",
                "version": "0.1.7576"
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "data": [
                    { "id": "claude/claude-opus-5-6", "context_length": 200000, "native_endpoints": ["/v1/messages"] },
                    { "id": "codex/gpt-6.3-astra", "context_length": 272000, "native_endpoints": ["/v1/responses"] }
                ]
            })))
            .mount(&server)
            .await;

        let client = build_loopback_http_client().unwrap();
        let gw = probe_magpie_at(&client, &server.uri())
            .await
            .expect("magpie discovered");
        assert_eq!(gw.status, "ready");
        assert_eq!(gw.version.as_deref(), Some("0.1.7576"));
        assert!(gw.one_click_supported);
        assert_eq!(gw.routes.len(), 2);
    }

    #[tokio::test]
    async fn probe_ollama_rejects_models_under_64k_context_threshold() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/tags"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "models": [{ "name": "qwen2.5-coder:7b" }]
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/show"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "model_info": { "qwen2.context_length": 32768 }
            })))
            .mount(&server)
            .await;

        let client = build_loopback_http_client().unwrap();
        let gw = probe_ollama_at(&client, &server.uri())
            .await
            .expect("ollama discovered");
        assert_eq!(gw.status, "context_too_small");
        assert!(!gw.one_click_supported);
        assert!(gw.routes.is_empty());
    }

    #[tokio::test]
    async fn probe_ollama_runs_show_requests_in_parallel() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/api/tags"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "models": [
                    { "name": "model-1" },
                    { "name": "model-2" },
                    { "name": "model-3" },
                    { "name": "model-4" }
                ]
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/api/show"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_delay(Duration::from_millis(150))
                    .set_body_json(serde_json::json!({
                        "model_info": { "llama.context_length": 131072 }
                    })),
            )
            .mount(&server)
            .await;

        let client = build_loopback_http_client().unwrap();
        let started = std::time::Instant::now();
        let gw = probe_ollama_at(&client, &server.uri())
            .await
            .expect("ollama discovered");
        let elapsed = started.elapsed();

        assert_eq!(gw.status, "ready");
        assert_eq!(gw.routes.len(), 1);
        assert_eq!(gw.routes[0].models.len(), 4);
        assert!(
            elapsed < Duration::from_millis(500),
            "4 parallel /api/show calls (150ms each) took {:?}, expected < 500ms (serial would be >= 600ms)",
            elapsed
        );
    }
}
