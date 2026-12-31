use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::State;
use url::Url;

use crate::error::AppError;
use crate::state::AppState;

mod dingtalk;
mod qq;
mod wecom;

fn http() -> Result<Client, AppError> {
    crate::network_proxy::current()
        .map(|pool| pool.clients.im.clone())
        .map_err(|code| AppError::Internal(crate::network_proxy::describe_error(code).into()))
}

static FLOWS: LazyLock<Mutex<HashMap<String, FlowState>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Maps each `flow_id` to the canonical `HERMES_HOME` active when the QR /
/// onboarding flow was created so a stale flow from Profile A can never write
/// credentials into Profile B even if the frontend sends `expected_hermes_home = B`.
static FLOW_HOMES: LazyLock<Mutex<HashMap<String, String>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

const FEISHU_ACCOUNTS_BASE: &str = "https://accounts.feishu.cn";
const FEISHU_OPEN_BASE: &str = "https://open.feishu.cn";
const LARK_ACCOUNTS_BASE: &str = "https://accounts.larksuite.com";
const LARK_OPEN_BASE: &str = "https://open.larksuite.com";
const FEISHU_REGISTRATION_PATH: &str = "/oauth/v1/app/registration";
const WEIXIN_BASE_URL: &str = "https://ilinkai.weixin.qq.com";
const WEIXIN_CDN_BASE_URL: &str = "https://novac2c.cdn.weixin.qq.com/c2c";
const WEIXIN_CLIENT_VERSION: &str = "131584";
const WEIXIN_QR_REFRESH_LIMIT: u8 = 3;
const FEISHU_SCANNED_OPEN_ID_TOKEN: &str = "__HERMES_SCANNED_FEISHU_OPEN_ID__";
const WEIXIN_SCANNED_USER_ID_TOKEN: &str = "__HERMES_SCANNED_WEIXIN_USER_ID__";

const DINGTALK_SECRET_KEYS: &[&str] = &["DINGTALK_CLIENT_SECRET"];
const DINGTALK_ALLOWED_KEYS: &[&str] = &[
    "DINGTALK_CLIENT_ID",
    "DINGTALK_CLIENT_SECRET",
    "DINGTALK_ALLOW_ALL_USERS",
    "DINGTALK_ALLOWED_USERS",
    "DINGTALK_DM_POLICY",
    "DINGTALK_REACTIONS",
    "DINGTALK_REQUIRE_MENTION",
    "DINGTALK_HOME_CHANNEL",
];

const WECOM_SECRET_KEYS: &[&str] = &["WECOM_SECRET"];
const WECOM_ALLOWED_KEYS: &[&str] = &[
    "WECOM_BOT_ID",
    "WECOM_SECRET",
    "WECOM_WEBSOCKET_URL",
    "WECOM_DM_POLICY",
    "WECOM_GROUP_POLICY",
    "WECOM_ALLOW_ALL_USERS",
    "WECOM_ALLOWED_USERS",
    "WECOM_HOME_CHANNEL",
];

const QQ_SECRET_KEYS: &[&str] = &["QQ_CLIENT_SECRET"];
const QQ_ALLOWED_KEYS: &[&str] = &[
    "QQ_APP_ID",
    "QQ_CLIENT_SECRET",
    "QQ_DM_POLICY",
    "QQ_GROUP_POLICY",
    "QQ_ALLOWED_USERS",
    "QQ_ALLOW_ALL_USERS",
    "QQ_HOME_CHANNEL",
    "QQBOT_HOME_CHANNEL",
    "QQ_MARKDOWN_SUPPORT",
];

const FEISHU_SECRET_KEYS: &[&str] = &[
    "FEISHU_APP_SECRET",
    "FEISHU_ENCRYPT_KEY",
    "FEISHU_VERIFICATION_TOKEN",
];
const WEIXIN_SECRET_KEYS: &[&str] = &["WEIXIN_TOKEN"];

const FEISHU_ALLOWED_KEYS: &[&str] = &[
    "FEISHU_DOMAIN",
    "FEISHU_APP_ID",
    "FEISHU_APP_SECRET",
    "FEISHU_CONNECTION_MODE",
    "FEISHU_WEBHOOK_HOST",
    "FEISHU_WEBHOOK_PORT",
    "FEISHU_WEBHOOK_PATH",
    "FEISHU_ENCRYPT_KEY",
    "FEISHU_VERIFICATION_TOKEN",
    "FEISHU_ALLOW_ALL_USERS",
    "FEISHU_ALLOWED_USERS",
    "FEISHU_GROUP_POLICY",
    "FEISHU_REQUIRE_MENTION",
    "FEISHU_HOME_CHANNEL",
];
const WEIXIN_ALLOWED_KEYS: &[&str] = &[
    "WEIXIN_ACCOUNT_ID",
    "WEIXIN_TOKEN",
    "WEIXIN_BASE_URL",
    "WEIXIN_CDN_BASE_URL",
    "WEIXIN_DM_POLICY",
    "WEIXIN_ALLOW_ALL_USERS",
    "WEIXIN_ALLOWED_USERS",
    "WEIXIN_GROUP_POLICY",
    "WEIXIN_GROUP_ALLOWED_USERS",
    "WEIXIN_HOME_CHANNEL",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImPlatform {
    Feishu,
    Weixin,
    Dingtalk,
    Wecom,
    Qqbot,
}

impl ImPlatform {
    fn as_str(self) -> &'static str {
        match self {
            ImPlatform::Feishu => "feishu",
            ImPlatform::Weixin => "weixin",
            ImPlatform::Dingtalk => "dingtalk",
            ImPlatform::Wecom => "wecom",
            ImPlatform::Qqbot => "qqbot",
        }
    }

    fn allowed_keys(self) -> &'static [&'static str] {
        match self {
            ImPlatform::Feishu => FEISHU_ALLOWED_KEYS,
            ImPlatform::Weixin => WEIXIN_ALLOWED_KEYS,
            ImPlatform::Dingtalk => DINGTALK_ALLOWED_KEYS,
            ImPlatform::Wecom => WECOM_ALLOWED_KEYS,
            ImPlatform::Qqbot => QQ_ALLOWED_KEYS,
        }
    }

    fn secret_keys(self) -> &'static [&'static str] {
        match self {
            ImPlatform::Feishu => FEISHU_SECRET_KEYS,
            ImPlatform::Weixin => WEIXIN_SECRET_KEYS,
            ImPlatform::Dingtalk => DINGTALK_SECRET_KEYS,
            ImPlatform::Wecom => WECOM_SECRET_KEYS,
            ImPlatform::Qqbot => QQ_SECRET_KEYS,
        }
    }

    /// 返回 `(platform_name, env_prefix)`，用于公共的 `platform_open_to_all` 检查。
    fn open_to_all_spec(self) -> Option<(&'static str, &'static str)> {
        match self {
            ImPlatform::Dingtalk => Some(("dingtalk", "DINGTALK")),
            ImPlatform::Wecom => Some(("wecom", "WECOM")),
            ImPlatform::Qqbot => Some(("qqbot", "QQ")),
            ImPlatform::Feishu | ImPlatform::Weixin => None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingStateInput {
    pub platform: ImPlatform,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingBeginInput {
    pub platform: ImPlatform,
    pub domain: Option<String>,
    pub bot_type: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingPollInput {
    pub platform: ImPlatform,
    pub flow_id: String,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImManualCredentials {
    pub app_id: Option<String>,
    pub app_secret: Option<String>,
    pub account_id: Option<String>,
    pub token: Option<String>,
    pub base_url: Option<String>,
    pub user_id: Option<String>,
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
    pub bot_id: Option<String>,
    pub bot_secret: Option<String>,
}

/// Holds secrets: never print the values.
impl std::fmt::Debug for ImManualCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImManualCredentials")
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingApplyInput {
    pub platform: ImPlatform,
    pub flow_id: Option<String>,
    pub manual_credentials: Option<ImManualCredentials>,
    pub settings: BTreeMap<String, String>,
    pub restart_gateway: Option<bool>,
    /// 页面以为自己在给哪个档案保存；必须非空并与当前档案一致，否则拒绝写入。
    pub expected_hermes_home: Option<String>,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RedactedValue {
    pub is_set: bool,
    pub redacted_value: Option<String>,
    pub fingerprint: Option<String>,
    /// Plain value, only for the enum-like settings in
    /// [`PLAIN_SETTING_KEYS`] (policies, modes, booleans).  The wizard needs
    /// them to show what is actually saved (Core #191); IDs and secrets stay
    /// redacted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// Non-identifying settings the onboarding pages read back verbatim.
const PLAIN_SETTING_KEYS: &[&str] = &[
    "FEISHU_DOMAIN",
    "FEISHU_CONNECTION_MODE",
    "FEISHU_ALLOW_ALL_USERS",
    "FEISHU_GROUP_POLICY",
    "FEISHU_REQUIRE_MENTION",
    "WEIXIN_DM_POLICY",
    "WEIXIN_ALLOW_ALL_USERS",
    "WEIXIN_GROUP_POLICY",
    "DINGTALK_ALLOW_ALL_USERS",
    "DINGTALK_DM_POLICY",
    "DINGTALK_REACTIONS",
    "WECOM_DM_POLICY",
    "WECOM_GROUP_POLICY",
    "WECOM_ALLOW_ALL_USERS",
    "QQ_DM_POLICY",
    "QQ_GROUP_POLICY",
    "QQ_ALLOW_ALL_USERS",
    "QQ_MARKDOWN_SUPPORT",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingStateResult {
    pub platform: String,
    pub current_profile: String,
    pub hermes_home: String,
    pub env_path: String,
    pub configured: BTreeMap<String, RedactedValue>,
    /// Non-secret policy; credential summaries remain redacted.
    pub feishu_group_policy: Option<String>,
    /// 钉钉现在是不是谁都能用；读不准时和其他平台一样为 `None`。
    pub dingtalk_open_to_all: Option<bool>,
    /// 当前平台现在是不是谁都能用（供钉钉 / 企业微信 / QQ 及后续平台复用）；读不准时为 `None`。
    pub open_to_all: Option<bool>,
    /// 只返回私聊策略是否缺少明确授权，不把全局开关或其他档案的值带到页面。
    pub open_policy_requires_allow_all: Option<bool>,
    /// 企业微信群聊策略（非敏感枚举，默认 pairing）。
    pub wecom_group_policy: Option<String>,
    /// QQ 群聊策略（非敏感枚举，默认 pairing）。
    pub qq_group_policy: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingBeginResult {
    pub flow_id: String,
    pub platform: String,
    pub status: String,
    pub qr_url: Option<String>,
    pub qr_scan_data: Option<String>,
    pub user_code: Option<String>,
    pub interval_seconds: u64,
    pub expires_at_ms: u64,
    pub message: Option<String>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CredentialSummary {
    pub app_id: Option<RedactedValue>,
    pub app_secret: Option<RedactedValue>,
    pub bot_id: Option<RedactedValue>,
    pub bot_secret: Option<RedactedValue>,
    pub account_id: Option<RedactedValue>,
    pub token: Option<RedactedValue>,
    pub base_url: Option<String>,
    pub domain: Option<String>,
    pub user_id: Option<RedactedValue>,
    pub bot_name: Option<String>,
    pub bot_open_id: Option<RedactedValue>,
    pub open_id: Option<RedactedValue>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingPollResult {
    pub flow_id: String,
    pub platform: String,
    pub status: String,
    pub qr_url: Option<String>,
    pub qr_scan_data: Option<String>,
    pub interval_seconds: u64,
    pub expires_at_ms: u64,
    pub credential_summary: Option<CredentialSummary>,
    pub message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImRestartResult {
    pub requested: bool,
    pub ok: bool,
    pub status: Option<u16>,
    pub message: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImOnboardingApplyResult {
    pub ok: bool,
    pub platform: String,
    pub current_profile: String,
    pub env_path: String,
    pub backup_path: Option<String>,
    pub written: BTreeMap<String, RedactedValue>,
    pub restart: ImRestartResult,
}

#[derive(Debug, Clone)]
enum FlowState {
    Feishu(FeishuFlow),
    Weixin(WeixinFlow),
    Dingtalk(dingtalk::DingtalkFlow),
    Wecom(wecom::WecomFlow),
    Qqbot(qq::QqFlow),
}

#[derive(Debug, Clone)]
struct FeishuFlow {
    device_code: String,
    domain: String,
    interval_seconds: u64,
    expires_at: Instant,
    expires_at_ms: u64,
    credential: Option<FeishuCredential>,
}

#[derive(Debug, Clone)]
struct FeishuCredential {
    app_id: String,
    app_secret: String,
    domain: String,
    open_id: Option<String>,
    bot_name: Option<String>,
    bot_open_id: Option<String>,
}

#[derive(Debug, Clone)]
struct WeixinFlow {
    qrcode_value: String,
    qrcode_url: Option<String>,
    current_base_url: String,
    refresh_count: u8,
    interval_seconds: u64,
    expires_at: Instant,
    expires_at_ms: u64,
    credential: Option<WeixinCredential>,
}

#[derive(Debug, Clone)]
struct WeixinCredential {
    account_id: String,
    token: String,
    base_url: String,
    user_id: Option<String>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn new_flow_id(platform: ImPlatform) -> String {
    let seed = format!("{}:{}:{}", platform.as_str(), std::process::id(), now_ms());
    let digest = Sha256::digest(seed.as_bytes());
    format!("{}-{}", platform.as_str(), bytes_to_lower_hex(&digest[..8]))
}

fn bytes_to_lower_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn same_path(left: &str, right: &str) -> bool {
    let left = fs::canonicalize(left).unwrap_or_else(|_| PathBuf::from(left));
    let right = fs::canonicalize(right).unwrap_or_else(|_| PathBuf::from(right));
    left == right
}

fn bind_flow_home(flow_id: &str, hermes_home: &str) {
    if let Ok(mut homes) = FLOW_HOMES.lock() {
        homes.insert(flow_id.to_string(), hermes_home.to_string());
    }
}

fn ensure_flow_matches_home(flow_id: Option<&str>, current: &str) -> Result<(), AppError> {
    let Some(flow_id) = flow_id.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    let origin = FLOW_HOMES.lock()?.get(flow_id).cloned();
    if let Some(origin) = origin {
        if !same_path(&origin, current) {
            return Err(AppError::InvalidRequest(
                "还没有保存：扫码流程属于其他档案，请切回原档案或重新扫码。".to_string(),
            ));
        }
    }
    Ok(())
}

fn ensure_local_onboarding_mode(mode: crate::connection::ConnectionMode) -> Result<(), AppError> {
    if mode == crate::connection::ConnectionMode::Remote {
        return Err(AppError::InvalidRequest(
            "当前已连接远程内核。请在远程主机上配置消息通道，或切回内置内核后再操作。".to_string(),
        ));
    }
    Ok(())
}

/// 扫码或验证密钥期间用户可能切了档案：必须明确指定目标档案，且不能写进另一个档案。
fn ensure_same_home(expected: Option<&str>, current: &str) -> Result<(), AppError> {
    let Some(expected) = expected.map(str::trim).filter(|value| !value.is_empty()) else {
        return Err(AppError::InvalidRequest(
            "还没有保存：缺少目标档案归属。请刷新接入页后重试。".to_string(),
        ));
    };
    if !same_path(expected, current) {
        return Err(AppError::InvalidRequest(
            "还没有保存：当前档案已经换了。请切回开始接入时的档案，再点一次保存。".to_string(),
        ));
    }
    Ok(())
}

fn expires_at_ms_from(timeout: Duration) -> u64 {
    now_ms() + timeout.as_millis() as u64
}

fn normalized_domain(value: Option<String>) -> String {
    match value
        .unwrap_or_else(|| "feishu".to_string())
        .trim()
        .to_lowercase()
        .as_str()
    {
        "lark" => "lark".to_string(),
        _ => "feishu".to_string(),
    }
}

fn feishu_accounts_base(domain: &str) -> String {
    if let Ok(base) = std::env::var("HERMES_IM_ONBOARDING_FEISHU_ACCOUNTS_URL") {
        return base.trim_end_matches('/').to_string();
    }
    match domain {
        "lark" => LARK_ACCOUNTS_BASE.to_string(),
        _ => FEISHU_ACCOUNTS_BASE.to_string(),
    }
}

fn feishu_open_base(domain: &str) -> String {
    if let Ok(base) = std::env::var("HERMES_IM_ONBOARDING_FEISHU_OPEN_URL") {
        return base.trim_end_matches('/').to_string();
    }
    match domain {
        "lark" => LARK_OPEN_BASE.to_string(),
        _ => FEISHU_OPEN_BASE.to_string(),
    }
}

fn weixin_base_url() -> String {
    std::env::var("HERMES_IM_ONBOARDING_WEIXIN_BASE_URL")
        .unwrap_or_else(|_| WEIXIN_BASE_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn redacted(value: Option<&str>, secret: bool) -> RedactedValue {
    let value = value.unwrap_or("");
    if value.is_empty() {
        return RedactedValue {
            is_set: false,
            redacted_value: None,
            fingerprint: None,
            value: None,
        };
    }
    let digest = Sha256::digest(value.as_bytes());
    let fingerprint = format!("sha256:{}", bytes_to_lower_hex(&digest[..4]));
    let chars: Vec<char> = value.chars().collect();
    let suffix_len = if secret { 4 } else { 6 }.min(chars.len());
    let suffix: String = chars[chars.len() - suffix_len..].iter().collect();
    let prefix: String = if !secret && chars.len() > suffix_len + 6 {
        chars[..6].iter().collect::<String>()
    } else {
        String::new()
    };
    let redacted_value = if secret {
        format!("••••{}", suffix)
    } else if prefix.is_empty() {
        format!("••{}", suffix)
    } else {
        format!("{}••••{}", prefix, suffix)
    };
    RedactedValue {
        is_set: true,
        redacted_value: Some(redacted_value),
        fingerprint: Some(fingerprint),
        value: None,
    }
}

fn base_from_env(key: &str, fallback: &str) -> String {
    std::env::var(key)
        .unwrap_or_else(|_| fallback.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn json_text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string)
}

fn json_errcode(value: &Value) -> i64 {
    value.get("errcode").and_then(Value::as_i64).unwrap_or(0)
}

fn allow_all_enabled(value: &str) -> bool {
    matches!(value.to_ascii_lowercase().as_str(), "true" | "1" | "yes")
}

// Core only bridges YAML's global switch into the default profile's environment.
fn yaml_allow_all(config: &serde_yaml::Value, current_profile: &str) -> String {
    if current_profile != "default" {
        return String::new();
    }
    yaml_text(&config["allow_all_users"])
        .or_else(|| yaml_text(&config["gateway"]["allow_all_users"]))
        .unwrap_or_default()
}

/// Core checks explicit opt-in before starting an open DM adapter. A wildcard
/// list can authorize senders, but does not satisfy that startup requirement.
/// Group mentions are independently gated by pairing and sender lists.
fn open_policy_requires_allow_all(
    platform: ImPlatform,
    current_profile: &str,
    env: &BTreeMap<String, String>,
    config: Option<&serde_yaml::Value>,
) -> Option<bool> {
    if !matches!(platform, ImPlatform::Wecom | ImPlatform::Qqbot) {
        return None;
    }
    let (name, prefix) = platform.open_to_all_spec()?;
    let value = |key: &str| dotenv_value(env.get(key).map(String::as_str).unwrap_or_default());
    let own = value(&format!("{prefix}_ALLOW_ALL_USERS"));
    let global = value("GATEWAY_ALLOW_ALL_USERS");
    if allow_all_enabled(own) || allow_all_enabled(global) {
        return Some(false);
    }
    let config = config?;
    // Explicit nested extra settings win over shorthand keys (Core config_loader).
    let blocks = [
        &config["gateway"][name],
        &config["platforms"][name],
        &config["gateway"]["platforms"][name],
    ];
    let env_dm = value(&format!("{prefix}_DM_POLICY"));
    let yaml_dm = blocks
        .iter()
        .find_map(|block| yaml_text(&block["extra"]["dm_policy"]))
        .or_else(|| yaml_text(&config[name]["extra"]["dm_policy"]))
        .or_else(|| yaml_text(&config[name]["dm_policy"]))
        .or_else(|| {
            blocks
                .iter()
                .find_map(|block| yaml_text(&block["dm_policy"]))
        })
        .filter(|policy| !policy.is_empty());
    // QQ takes a non-empty environment override. WeCom prefers the adapter config.
    let dm = if platform == ImPlatform::Qqbot && !env_dm.is_empty() {
        env_dm
    } else {
        yaml_dm.as_deref().unwrap_or(env_dm)
    };
    if dm.contains("${") {
        return None;
    }
    if !dm.eq_ignore_ascii_case("open") {
        return Some(false);
    }
    let global = if global.is_empty() {
        yaml_allow_all(config, current_profile)
    } else {
        global.to_owned()
    };
    if global.contains("${") || own.contains("${") {
        return None;
    }
    Some(!allow_all_enabled(&global))
}

/// 按内核的授权规则判断：某个消息平台现在是不是找得到机器人的人都能用。
///
/// 供 `dingtalk` / `wecom` 及后续平台（如 `qqbot`）复用。
/// `config` 是 `config.yaml` 的内容，读不出来时为 `None`。`.env` 里填了的以 `.env` 为准。
/// 返回 `None` 表示读不准，页面只能说“以内核设置为准”。
fn platform_open_to_all_for_profile(
    current_profile: &str,
    platform_name: &str,
    env_prefix: &str,
    env: &BTreeMap<String, String>,
    config: Option<&serde_yaml::Value>,
) -> Option<bool> {
    let value = |key: &str| dotenv_value(env.get(key).map(String::as_str).unwrap_or_default());
    let own_key = format!("{env_prefix}_ALLOWED_USERS");
    let own_switch_key = format!("{env_prefix}_ALLOW_ALL_USERS");
    let own = value(&own_key);
    let global = value("GATEWAY_ALLOWED_USERS");
    let own_switch = value(&own_switch_key);
    let global_switch = value("GATEWAY_ALLOW_ALL_USERS");
    if allow_all_enabled(own_switch) || names_everyone(own) || names_everyone(global) {
        return Some(true);
    }
    // `${变量}` 要到内核里才展开。
    if [own, global, own_switch, global_switch]
        .iter()
        .any(|value| value.contains("${"))
    {
        return None;
    }
    if !own.is_empty() {
        return Some(false);
    }

    let config = config?;
    let blocks = [
        &config[platform_name],
        &config["platforms"][platform_name],
        &config["gateway"]["platforms"][platform_name],
    ];
    let lists: Vec<String> = blocks
        .iter()
        .flat_map(|block| [&block["allowed_users"], &block["extra"]["allowed_users"]])
        .filter_map(yaml_text)
        .collect();
    // 同一项写在几处而且结果不同，哪处生效由内核决定。
    let kind = |list: &String| (list.is_empty(), names_everyone(list));
    if lists.iter().any(|list| list.contains("${"))
        || lists
            .windows(2)
            .any(|pair| kind(&pair[0]) != kind(&pair[1]))
    {
        return None;
    }
    if lists.iter().any(|list| names_everyone(list)) {
        return Some(true);
    }
    if !global.is_empty() || lists.iter().any(|list| !list.is_empty()) {
        return Some(false);
    }
    // 没有任何名单时，内核还会看适配器自己的名单，最后才看总开关。
    if blocks
        .iter()
        .flat_map(|block| {
            ["allow_from", "group_allow_from"].map(|key| [&block[key], &block["extra"][key]])
        })
        .flatten()
        .filter_map(yaml_text)
        .any(|list| names_everyone(&list) || list.contains("${"))
    {
        return None;
    }
    if !global_switch.is_empty() {
        return Some(allow_all_enabled(global_switch));
    }
    let switch = yaml_allow_all(config, current_profile);
    (!switch.contains("${")).then(|| allow_all_enabled(&switch))
}

/// `config.yaml` 不存在时为空配置；读不了或格式不对时为 `None`。
fn read_config(hermes_home: &str) -> Option<serde_yaml::Value> {
    match fs::read_to_string(Path::new(hermes_home).join("config.yaml")) {
        Ok(text) => serde_yaml::from_str(&text).ok(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some(serde_yaml::Value::Null),
        Err(_) => None,
    }
}

/// 名单里有没有 `*`。名单可以是逗号分隔，也可以是 JSON 列表。
fn names_everyone(list: &str) -> bool {
    match serde_json::from_str::<Vec<Value>>(list) {
        Ok(items) => items
            .iter()
            .any(|item| item.as_str().is_some_and(|item| item.trim() == "*")),
        Err(_) => list.split(',').any(|item| item.trim() == "*"),
    }
}

/// 把 YAML 的值写成 `.env` 里的样子；没填时为 `None`。
fn yaml_text(value: &serde_yaml::Value) -> Option<String> {
    use serde_yaml::Value as Yaml;
    match value {
        Yaml::Null => None,
        Yaml::Bool(value) => Some(value.to_string()),
        Yaml::Number(value) => Some(value.to_string()),
        Yaml::String(value) => Some(value.trim().to_string()),
        Yaml::Sequence(items) => Some(
            items
                .iter()
                .filter_map(yaml_text)
                .collect::<Vec<_>>()
                .join(","),
        ),
        // 不该出现的写法：当成读不准。
        _ => Some("${?}".to_string()),
    }
}

/// `.env` 里一个值的实际内容：去掉引号，没加引号时去掉行尾注释。
fn dotenv_value(raw: &str) -> &str {
    let raw = raw.trim();
    if let Some(quote @ ('"' | '\'')) = raw.chars().next() {
        if let Some((inside, _)) = raw[1..].split_once(quote) {
            return inside.trim();
        }
    }
    let end = raw
        .char_indices()
        .find(|(at, c)| *c == '#' && (*at == 0 || raw[..*at].ends_with([' ', '\t'])))
        .map_or(raw.len(), |(at, _)| at);
    raw[..end].trim()
}

/// 去掉 `.env` 里整个值外面成对的引号。
fn unquoted(value: &str) -> &str {
    ['"', '\'']
        .iter()
        .find_map(|quote| value.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(value)
}

fn credential_from_feishu(value: &FeishuCredential) -> CredentialSummary {
    CredentialSummary {
        app_id: Some(redacted(Some(&value.app_id), false)),
        app_secret: Some(redacted(Some(&value.app_secret), true)),
        domain: Some(value.domain.clone()),
        bot_name: value.bot_name.clone(),
        bot_open_id: value
            .bot_open_id
            .as_deref()
            .map(|v| redacted(Some(v), false)),
        open_id: value.open_id.as_deref().map(|v| redacted(Some(v), false)),
        ..Default::default()
    }
}

fn credential_from_weixin(value: &WeixinCredential) -> CredentialSummary {
    CredentialSummary {
        account_id: Some(redacted(Some(&value.account_id), false)),
        token: Some(redacted(Some(&value.token), true)),
        base_url: Some(value.base_url.clone()),
        user_id: value.user_id.as_deref().map(|v| redacted(Some(v), false)),
        ..Default::default()
    }
}

fn env_path(hermes_home: &str) -> PathBuf {
    Path::new(hermes_home).join(".env")
}

fn parse_env(path: &Path) -> Result<BTreeMap<String, String>, AppError> {
    let mut result = BTreeMap::new();
    if !path.exists() {
        return Ok(result);
    }
    let raw = fs::read_to_string(path)?;
    for line in raw.lines() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') || !line.contains('=') {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if is_valid_env_key(key) {
            result.insert(key.to_string(), value.to_string());
        }
    }
    Ok(result)
}

fn is_valid_env_key(key: &str) -> bool {
    let mut chars = key.chars();
    match chars.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn field_name(key: &str) -> &'static str {
    match key {
        "WEIXIN_ACCOUNT_ID" => "微信账号 ID",
        "WEIXIN_TOKEN" => "微信令牌",
        "FEISHU_APP_ID" => "飞书应用 ID",
        "FEISHU_APP_SECRET" => "飞书应用密钥",
        "WECOM_BOT_ID" => "企业微信机器人 ID",
        "WECOM_SECRET" => "企业微信机器人密钥",
        "QQ_APP_ID" => "QQ 机器人应用 ID",
        "QQ_CLIENT_SECRET" => "QQ 机器人应用密钥",
        "DINGTALK_CLIENT_ID" => "钉钉应用 ID",
        "DINGTALK_CLIENT_SECRET" => "钉钉应用密钥",
        _ if key.ends_with("_HOME_CHANNEL") => "默认接收会话",
        _ if key.ends_with("_ALLOWED_USERS") => "允许的用户列表",
        _ if key.ends_with("_DM_POLICY") => "私聊权限",
        _ if key.ends_with("_GROUP_POLICY") => "群聊权限",
        _ => "此设置项",
    }
}

fn validate_env_patch(
    platform: ImPlatform,
    patch: &BTreeMap<String, String>,
) -> Result<(), AppError> {
    for (key, value) in patch {
        if !is_valid_env_key(key) {
            return Err(AppError::InvalidRequest(
                "设置项名称无效，请重新填写".into(),
            ));
        }
        if !platform.allowed_keys().contains(&key.as_str()) {
            return Err(AppError::InvalidRequest(
                "当前消息平台不支持此设置项".into(),
            ));
        }
        if value.contains('\n') || value.contains('\r') || value.bytes().any(|b| b == 0) {
            return Err(AppError::InvalidRequest(format!(
                "{}不能包含换行符或空字符",
                field_name(key)
            )));
        }
    }
    Ok(())
}

fn backup_env(path: &Path) -> Result<Option<PathBuf>, AppError> {
    if !path.exists() {
        return Ok(None);
    }
    let Some(parent) = path.parent() else {
        return Ok(None);
    };
    let backup_dir = parent.join(".env.backups");
    fs::create_dir_all(&backup_dir)?;
    let backup_path = backup_dir.join(format!("im-onboarding-{}.bak", now_ms()));
    fs::copy(path, &backup_path)?;
    Ok(Some(backup_path))
}

fn write_env_patch(
    path: &Path,
    platform: ImPlatform,
    patch: &BTreeMap<String, String>,
) -> Result<Option<PathBuf>, AppError> {
    validate_env_patch(platform, patch)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let backup = backup_env(path)?;
    let original = if path.exists() {
        fs::read_to_string(path)?
    } else {
        String::new()
    };

    let mut seen = BTreeMap::<String, bool>::new();
    let mut lines = Vec::new();
    for line in original.lines() {
        if let Some((raw_key, _)) = line.split_once('=') {
            let key = raw_key.trim();
            if patch.contains_key(key) {
                lines.push(format!(
                    "{}={}",
                    key,
                    patch.get(key).cloned().unwrap_or_default()
                ));
                seen.insert(key.to_string(), true);
                continue;
            }
        }
        lines.push(line.to_string());
    }

    if !patch.is_empty() && !original.is_empty() && !original.ends_with('\n') {
        // `lines()` intentionally strips the trailing newline; this branch only
        // keeps the append block readable for hand-edited files without one.
    }
    for (key, value) in patch {
        if !seen.contains_key(key) {
            lines.push(format!("{}={}", key, value));
        }
    }
    let mut out = lines.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    tmp.write_all(out.as_bytes())?;
    tmp.into_temp_path()
        .persist(path)
        .map_err(|err| err.error)?;
    Ok(backup)
}

fn configured_for(
    platform: ImPlatform,
    env: &BTreeMap<String, String>,
) -> BTreeMap<String, RedactedValue> {
    let mut result = BTreeMap::new();
    for key in platform.allowed_keys() {
        if let Some(value) = env.get(*key) {
            // Normalize legal dotenv quoting before redaction/fingerprinting so before/after
            // comparisons (e.g. WEIXIN_ACCOUNT_ID="samebot" vs samebot) share one canonical identity.
            let canonical = unquoted(dotenv_value(value)).trim();
            let mut entry = redacted(Some(canonical), platform.secret_keys().contains(key));
            if entry.is_set && PLAIN_SETTING_KEYS.contains(key) {
                entry.value = Some(canonical.to_string());
            }
            result.insert(key.to_string(), entry);
        }
    }
    result
}

fn resolve_feishu_scanned_open_id_token(
    raw: &str,
    scanned_open_id: Option<&str>,
    key: &str,
) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed != FEISHU_SCANNED_OPEN_ID_TOKEN {
        return Ok(trimmed.to_string());
    }
    scanned_open_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            AppError::InvalidRequest(format!(
                "未能获取飞书扫码用户信息，请手动填写{}",
                field_name(key)
            ))
        })
}

fn normalize_feishu_allowed_users(
    raw: &str,
    scanned_open_id: Option<&str>,
) -> Result<String, AppError> {
    let mut result: Vec<String> = Vec::new();
    for item in raw
        .split([',', '，', '\n', '\r', '\t', ' '])
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let resolved =
            resolve_feishu_scanned_open_id_token(item, scanned_open_id, "FEISHU_ALLOWED_USERS")?;
        if !result.iter().any(|existing| existing == &resolved) {
            result.push(resolved);
        }
    }
    Ok(result.join(","))
}

fn resolve_weixin_scanned_user_id_token(
    raw: &str,
    scanned_user_id: Option<&str>,
    key: &str,
) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed != WEIXIN_SCANNED_USER_ID_TOKEN {
        return Ok(trimmed.to_string());
    }
    scanned_user_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            AppError::InvalidRequest(format!(
                "未能获取微信扫码用户信息，请手动填写{}",
                field_name(key)
            ))
        })
}

fn normalize_weixin_allowed_users(
    raw: &str,
    scanned_user_id: Option<&str>,
) -> Result<String, AppError> {
    let mut result: Vec<String> = Vec::new();
    for item in raw
        .split([',', '，', '\n', '\r', '\t', ' '])
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let resolved =
            resolve_weixin_scanned_user_id_token(item, scanned_user_id, "WEIXIN_ALLOWED_USERS")?;
        if !result.iter().any(|existing| existing == &resolved) {
            result.push(resolved);
        }
    }
    Ok(result.join(","))
}

async fn feishu_registration_post(domain: &str, body: &[(&str, &str)]) -> Result<Value, AppError> {
    let url = format!(
        "{}{}",
        feishu_accounts_base(domain),
        FEISHU_REGISTRATION_PATH
    );
    let res = http()?
        .post(url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .form(body)
        .send()
        .await?;
    let text = res.text().await.unwrap_or_default();
    serde_json::from_str(&text)
        .map_err(|e| AppError::ProxyError("无法解析飞书注册信息，请重新扫码".into()).with_raw(e))
}

async fn begin_feishu(input: &ImOnboardingBeginInput) -> Result<ImOnboardingBeginResult, AppError> {
    let domain = normalized_domain(input.domain.clone());
    let init = feishu_registration_post(&domain, &[("action", "init")]).await?;
    let supported = init
        .get("supported_auth_methods")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .any(|item| item.as_str() == Some("client_secret"))
        })
        .unwrap_or(false);
    if !supported {
        return Err(AppError::ProxyError(
            "飞书或 Lark 暂不支持使用应用密钥注册，请使用扫码授权".to_string(),
        ));
    }

    let begin = feishu_registration_post(
        &domain,
        &[
            ("action", "begin"),
            ("archetype", "PersonalAgent"),
            ("auth_method", "client_secret"),
            ("request_user_info", "open_id"),
        ],
    )
    .await?;
    let device_code = begin
        .get("device_code")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| AppError::ProxyError("未能获取飞书设备授权码，请重新扫码".to_string()))?
        .to_string();
    let mut qr_url = begin
        .get("verification_uri_complete")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if !qr_url.is_empty() {
        if qr_url.contains('?') {
            qr_url.push_str("&from=hermes&tp=hermes");
        } else {
            qr_url.push_str("?from=hermes&tp=hermes");
        }
    }
    let interval_seconds = begin
        .get("interval")
        .and_then(Value::as_u64)
        .unwrap_or(5)
        .max(1);
    let expire_in = begin
        .get("expire_in")
        .and_then(Value::as_u64)
        .unwrap_or(600)
        .min(600);
    let timeout = Duration::from_secs(expire_in);
    let expires_at_ms = expires_at_ms_from(timeout);
    let flow_id = new_flow_id(ImPlatform::Feishu);
    let flow = FeishuFlow {
        device_code,
        domain,
        interval_seconds,
        expires_at: Instant::now() + timeout,
        expires_at_ms,
        credential: None,
    };
    FLOWS
        .lock()?
        .insert(flow_id.clone(), FlowState::Feishu(flow));

    Ok(ImOnboardingBeginResult {
        flow_id,
        platform: ImPlatform::Feishu.as_str().to_string(),
        status: "pending".to_string(),
        qr_url: Some(qr_url.clone()).filter(|v| !v.is_empty()),
        qr_scan_data: Some(qr_url).filter(|v| !v.is_empty()),
        user_code: begin
            .get("user_code")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        interval_seconds,
        expires_at_ms,
        message: Some("请使用飞书或 Lark 手机端扫码并确认授权。".to_string()),
    })
}

async fn probe_feishu_bot(credential: &FeishuCredential) -> (Option<String>, Option<String>) {
    let token_url = format!(
        "{}/open-apis/auth/v3/tenant_access_token/internal",
        feishu_open_base(&credential.domain)
    );
    let Ok(client) = http() else {
        return (None, None);
    };
    let Ok(resp) = client
        .post(token_url)
        .json(&serde_json::json!({
            "app_id": credential.app_id,
            "app_secret": credential.app_secret,
        }))
        .send()
        .await
    else {
        return (None, None);
    };
    let Ok(token_json) = resp.json::<Value>().await else {
        return (None, None);
    };
    let Some(access_token) = token_json
        .get("tenant_access_token")
        .and_then(Value::as_str)
    else {
        return (None, None);
    };
    let bot_url = format!(
        "{}/open-apis/bot/v3/info",
        feishu_open_base(&credential.domain)
    );
    let Ok(resp) = client.get(bot_url).bearer_auth(access_token).send().await else {
        return (None, None);
    };
    let Ok(bot_json) = resp.json::<Value>().await else {
        return (None, None);
    };
    if bot_json.get("code").and_then(Value::as_i64) != Some(0) {
        return (None, None);
    }
    let bot = bot_json
        .get("bot")
        .or_else(|| bot_json.get("data").and_then(|v| v.get("bot")));
    let name = bot
        .and_then(|v| v.get("app_name").or_else(|| v.get("bot_name")))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let open_id = bot
        .and_then(|v| v.get("open_id"))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    (name, open_id)
}

async fn poll_feishu(flow_id: &str) -> Result<ImOnboardingPollResult, AppError> {
    let mut flow = {
        let flows = FLOWS.lock()?;
        match flows.get(flow_id) {
            Some(FlowState::Feishu(flow)) => flow.clone(),
            _ => {
                return Err(AppError::InvalidRequest(
                    "飞书扫码会话已失效，请重新扫码".into(),
                ))
            }
        }
    };
    if Instant::now() > flow.expires_at {
        return Ok(ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Feishu.as_str().to_string(),
            status: "expired".to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: flow.credential.as_ref().map(credential_from_feishu),
            message: Some("飞书二维码已过期，请重新生成。".to_string()),
        });
    }
    if let Some(credential) = &flow.credential {
        return Ok(ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Feishu.as_str().to_string(),
            status: "confirmed".to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: Some(credential_from_feishu(credential)),
            message: Some("飞书机器人已连接。".to_string()),
        });
    }

    let res = feishu_registration_post(
        &flow.domain,
        &[
            ("action", "poll"),
            ("device_code", &flow.device_code),
            ("tp", "ob_app"),
        ],
    )
    .await?;
    if let Some(tenant_brand) = res
        .get("user_info")
        .and_then(|v| v.get("tenant_brand"))
        .and_then(Value::as_str)
    {
        if tenant_brand == "lark" {
            flow.domain = "lark".to_string();
        }
    }
    if let (Some(app_id), Some(app_secret)) = (
        res.get("client_id").and_then(Value::as_str),
        res.get("client_secret").and_then(Value::as_str),
    ) {
        let mut credential = FeishuCredential {
            app_id: app_id.to_string(),
            app_secret: app_secret.to_string(),
            domain: flow.domain.clone(),
            open_id: res
                .get("user_info")
                .and_then(|v| v.get("open_id"))
                .and_then(Value::as_str)
                .map(ToString::to_string),
            bot_name: None,
            bot_open_id: None,
        };
        let (bot_name, bot_open_id) = probe_feishu_bot(&credential).await;
        credential.bot_name = bot_name;
        credential.bot_open_id = bot_open_id;
        flow.credential = Some(credential.clone());
        FLOWS
            .lock()?
            .insert(flow_id.to_string(), FlowState::Feishu(flow.clone()));
        return Ok(ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Feishu.as_str().to_string(),
            status: "confirmed".to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: Some(credential_from_feishu(&credential)),
            message: Some("飞书机器人已连接。".to_string()),
        });
    }
    let error = res.get("error").and_then(Value::as_str).unwrap_or("");
    let (status, message) = match error {
        "access_denied" => ("denied", "用户取消或拒绝了飞书授权。"),
        "expired_token" => ("expired", "飞书二维码已过期，请重新生成。"),
        _ => ("pending", "等待飞书扫码确认。"),
    };
    FLOWS
        .lock()?
        .insert(flow_id.to_string(), FlowState::Feishu(flow.clone()));
    Ok(ImOnboardingPollResult {
        flow_id: flow_id.to_string(),
        platform: ImPlatform::Feishu.as_str().to_string(),
        status: status.to_string(),
        qr_url: None,
        qr_scan_data: None,
        interval_seconds: flow.interval_seconds,
        expires_at_ms: flow.expires_at_ms,
        credential_summary: None,
        message: Some(message.to_string()),
    })
}

async fn weixin_get(base_url: &str, endpoint: &str) -> Result<Value, AppError> {
    let url = format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        endpoint.trim_start_matches('/')
    );
    let res = http()?
        .get(url)
        .timeout(Duration::from_secs(35))
        .header("iLink-App-Id", "bot")
        .header("iLink-App-ClientVersion", WEIXIN_CLIENT_VERSION)
        .send()
        .await?;
    let text = res.text().await.unwrap_or_default();
    serde_json::from_str(&text)
        .map_err(|e| AppError::ProxyError("无法解析微信二维码信息，请重试".into()).with_raw(e))
}

async fn refresh_weixin_qr(flow: &mut WeixinFlow) -> Result<(), AppError> {
    let qr_resp = weixin_get(&weixin_base_url(), "ilink/bot/get_bot_qrcode?bot_type=3").await?;
    let qrcode_value = qr_resp
        .get("qrcode")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| AppError::ProxyError("未能获取微信二维码，请重新生成".to_string()))?
        .to_string();
    let qrcode_url = qr_resp
        .get("qrcode_img_content")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string);
    flow.qrcode_value = qrcode_value;
    flow.qrcode_url = qrcode_url;
    flow.current_base_url = weixin_base_url();
    Ok(())
}

async fn begin_weixin(input: &ImOnboardingBeginInput) -> Result<ImOnboardingBeginResult, AppError> {
    let bot_type = input.bot_type.clone().unwrap_or_else(|| "3".to_string());
    let base_url = weixin_base_url();
    let endpoint = format!(
        "ilink/bot/get_bot_qrcode?bot_type={}",
        urlencoding::encode(&bot_type)
    );
    let qr_resp = weixin_get(&base_url, &endpoint).await?;
    let qrcode_value = qr_resp
        .get("qrcode")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .ok_or_else(|| AppError::ProxyError("未能获取微信二维码，请重新生成".to_string()))?
        .to_string();
    let qrcode_url = qr_resp
        .get("qrcode_img_content")
        .and_then(Value::as_str)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string);
    let timeout = Duration::from_secs(480);
    let expires_at_ms = expires_at_ms_from(timeout);
    let flow_id = new_flow_id(ImPlatform::Weixin);
    let flow = WeixinFlow {
        qrcode_value: qrcode_value.clone(),
        qrcode_url: qrcode_url.clone(),
        current_base_url: base_url,
        refresh_count: 0,
        interval_seconds: 1,
        expires_at: Instant::now() + timeout,
        expires_at_ms,
        credential: None,
    };
    FLOWS
        .lock()?
        .insert(flow_id.clone(), FlowState::Weixin(flow));
    let scan_data = qrcode_url.clone().unwrap_or(qrcode_value);
    Ok(ImOnboardingBeginResult {
        flow_id,
        platform: ImPlatform::Weixin.as_str().to_string(),
        status: "pending".to_string(),
        qr_url: qrcode_url,
        qr_scan_data: Some(scan_data),
        user_code: None,
        interval_seconds: 1,
        expires_at_ms,
        message: Some("请使用微信扫码，并在手机上确认绑定。".to_string()),
    })
}

async fn poll_weixin(flow_id: &str) -> Result<ImOnboardingPollResult, AppError> {
    let mut flow = {
        let flows = FLOWS.lock()?;
        match flows.get(flow_id) {
            Some(FlowState::Weixin(flow)) => flow.clone(),
            _ => {
                return Err(AppError::InvalidRequest(
                    "微信扫码会话已失效，请重新扫码".into(),
                ))
            }
        }
    };
    if Instant::now() > flow.expires_at {
        return Ok(ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Weixin.as_str().to_string(),
            status: "expired".to_string(),
            qr_url: flow.qrcode_url.clone(),
            qr_scan_data: Some(
                flow.qrcode_url
                    .clone()
                    .unwrap_or_else(|| flow.qrcode_value.clone()),
            ),
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: flow.credential.as_ref().map(credential_from_weixin),
            message: Some("微信二维码已过期，请重新开始扫码。".to_string()),
        });
    }
    if let Some(credential) = &flow.credential {
        return Ok(ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Weixin.as_str().to_string(),
            status: "confirmed".to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: Some(credential_from_weixin(credential)),
            message: Some("微信已连接。".to_string()),
        });
    }
    let endpoint = format!(
        "ilink/bot/get_qrcode_status?qrcode={}",
        urlencoding::encode(&flow.qrcode_value)
    );
    let status_resp = weixin_get(&flow.current_base_url, &endpoint).await?;
    let status = status_resp
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("wait");
    match status {
        "scaned_but_redirect" => {
            if let Some(host) = status_resp.get("redirect_host").and_then(Value::as_str) {
                if !host.is_empty() {
                    flow.current_base_url = format!("https://{}", host.trim_end_matches('/'));
                }
            }
        }
        "expired" => {
            flow.refresh_count += 1;
            if flow.refresh_count <= WEIXIN_QR_REFRESH_LIMIT {
                refresh_weixin_qr(&mut flow).await?;
                FLOWS
                    .lock()?
                    .insert(flow_id.to_string(), FlowState::Weixin(flow.clone()));
                return Ok(ImOnboardingPollResult {
                    flow_id: flow_id.to_string(),
                    platform: ImPlatform::Weixin.as_str().to_string(),
                    status: "expired_refreshed".to_string(),
                    qr_url: flow.qrcode_url.clone(),
                    qr_scan_data: Some(
                        flow.qrcode_url
                            .clone()
                            .unwrap_or_else(|| flow.qrcode_value.clone()),
                    ),
                    interval_seconds: flow.interval_seconds,
                    expires_at_ms: flow.expires_at_ms,
                    credential_summary: None,
                    message: Some("微信二维码已过期，已自动刷新。".to_string()),
                });
            }
        }
        "confirmed" => {
            let account_id = status_resp
                .get("ilink_bot_id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let token = status_resp
                .get("bot_token")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if account_id.is_empty() || token.is_empty() {
                return Err(AppError::ProxyError(
                    "微信扫码已确认，但返回的凭证信息不完整".to_string(),
                ));
            }
            let credential = WeixinCredential {
                account_id,
                token,
                base_url: status_resp
                    .get("baseurl")
                    .and_then(Value::as_str)
                    .unwrap_or(WEIXIN_BASE_URL)
                    .to_string(),
                user_id: status_resp
                    .get("ilink_user_id")
                    .and_then(Value::as_str)
                    .filter(|v| !v.is_empty())
                    .map(ToString::to_string),
            };
            flow.credential = Some(credential.clone());
            FLOWS
                .lock()?
                .insert(flow_id.to_string(), FlowState::Weixin(flow.clone()));
            return Ok(ImOnboardingPollResult {
                flow_id: flow_id.to_string(),
                platform: ImPlatform::Weixin.as_str().to_string(),
                status: "confirmed".to_string(),
                qr_url: None,
                qr_scan_data: None,
                interval_seconds: flow.interval_seconds,
                expires_at_ms: flow.expires_at_ms,
                credential_summary: Some(credential_from_weixin(&credential)),
                message: Some("微信已连接。".to_string()),
            });
        }
        _ => {}
    }
    FLOWS
        .lock()?
        .insert(flow_id.to_string(), FlowState::Weixin(flow.clone()));
    let normalized = match status {
        "scaned" => "scanned",
        "expired" => "expired",
        "wait" => "pending",
        other => other,
    };
    let message = match status {
        "scaned" => "已扫码，请在微信手机端确认。",
        "expired" => "微信二维码多次过期，请重新开始扫码。",
        "scaned_but_redirect" => "微信扫码已跳转，继续等待确认。",
        _ => "等待微信扫码。",
    };
    Ok(ImOnboardingPollResult {
        flow_id: flow_id.to_string(),
        platform: ImPlatform::Weixin.as_str().to_string(),
        status: normalized.to_string(),
        qr_url: flow.qrcode_url.clone(),
        qr_scan_data: Some(
            flow.qrcode_url
                .clone()
                .unwrap_or_else(|| flow.qrcode_value.clone()),
        ),
        interval_seconds: flow.interval_seconds,
        expires_at_ms: flow.expires_at_ms,
        credential_summary: None,
        message: Some(message.to_string()),
    })
}

fn state_snapshot(
    platform: ImPlatform,
    hermes_home: &str,
    current_profile: &str,
) -> Result<ImOnboardingStateResult, AppError> {
    let path = env_path(hermes_home);
    let env = parse_env(&path)?;
    let spec = platform.open_to_all_spec();
    let config = spec.and_then(|_| read_config(hermes_home));
    let open_to_all = spec.and_then(|(name, prefix)| {
        platform_open_to_all_for_profile(current_profile, name, prefix, &env, config.as_ref())
    });
    Ok(ImOnboardingStateResult {
        platform: platform.as_str().to_string(),
        current_profile: current_profile.to_string(),
        hermes_home: hermes_home.to_string(),
        env_path: path.to_string_lossy().to_string(),
        configured: configured_for(platform, &env),
        feishu_group_policy: if matches!(platform, ImPlatform::Feishu) {
            env.get("FEISHU_GROUP_POLICY").cloned()
        } else {
            None
        },
        dingtalk_open_to_all: (platform == ImPlatform::Dingtalk)
            .then_some(open_to_all)
            .flatten(),
        open_to_all,
        open_policy_requires_allow_all: open_policy_requires_allow_all(
            platform,
            current_profile,
            &env,
            config.as_ref(),
        ),
        wecom_group_policy: (platform == ImPlatform::Wecom)
            .then(|| {
                env.get("WECOM_GROUP_POLICY")
                    .map(|value| unquoted(dotenv_value(value)).to_string())
                    .filter(|value| !value.is_empty())
            })
            .flatten(),
        qq_group_policy: (platform == ImPlatform::Qqbot)
            .then(|| {
                env.get("QQ_GROUP_POLICY")
                    .map(|value| unquoted(dotenv_value(value)).to_string())
                    .filter(|value| !value.is_empty())
            })
            .flatten(),
    })
}

#[cfg(test)]
fn platform_open_to_all(
    name: &str,
    prefix: &str,
    env: &BTreeMap<String, String>,
    config: Option<&serde_yaml::Value>,
) -> Option<bool> {
    platform_open_to_all_for_profile("default", name, prefix, env, config)
}

#[cfg(test)]
fn apply_patch_from_input(
    input: &ImOnboardingApplyInput,
) -> Result<BTreeMap<String, String>, AppError> {
    apply_patch_from_input_with_existing(input, None)
}

fn apply_patch_from_input_with_existing(
    input: &ImOnboardingApplyInput,
    existing_env: Option<&BTreeMap<String, String>>,
) -> Result<BTreeMap<String, String>, AppError> {
    let mut patch = input.settings.clone();
    match input.platform {
        ImPlatform::Feishu => {
            let mut scanned_open_id: Option<String> = None;
            let credential = if let Some(flow_id) = &input.flow_id {
                let flows = FLOWS.lock()?;
                match flows.get(flow_id) {
                    Some(FlowState::Feishu(flow)) => flow.credential.clone(),
                    _ => None,
                }
            } else {
                None
            };
            if let Some(credential) = credential {
                scanned_open_id = credential.open_id.clone();
                patch.insert("FEISHU_APP_ID".to_string(), credential.app_id);
                patch.insert("FEISHU_APP_SECRET".to_string(), credential.app_secret);
                patch.insert("FEISHU_DOMAIN".to_string(), credential.domain);
            } else if let Some(manual) = &input.manual_credentials {
                if let Some(app_id) = manual.app_id.as_ref().filter(|v| !v.trim().is_empty()) {
                    patch.insert("FEISHU_APP_ID".to_string(), app_id.trim().to_string());
                }
                if let Some(secret) = manual.app_secret.as_ref().filter(|v| !v.trim().is_empty()) {
                    patch.insert("FEISHU_APP_SECRET".to_string(), secret.trim().to_string());
                }
            }
            if patch
                .get("FEISHU_DOMAIN")
                .map(|v| unquoted(dotenv_value(v)).trim().is_empty())
                .unwrap_or(true)
            {
                let fallback = existing_env
                    .and_then(|env| env.get("FEISHU_DOMAIN"))
                    .map(|v| unquoted(dotenv_value(v)).trim().to_string())
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| "feishu".to_string());
                patch.insert("FEISHU_DOMAIN".to_string(), fallback);
            }
            if patch
                .get("FEISHU_CONNECTION_MODE")
                .map(|v| unquoted(dotenv_value(v)).trim().is_empty())
                .unwrap_or(true)
            {
                let fallback = existing_env
                    .and_then(|env| env.get("FEISHU_CONNECTION_MODE"))
                    .map(|v| unquoted(dotenv_value(v)).trim().to_string())
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| "websocket".to_string());
                patch.insert("FEISHU_CONNECTION_MODE".to_string(), fallback);
            }
            if let Some(connection_mode) = patch.get("FEISHU_CONNECTION_MODE").cloned() {
                patch.insert(
                    "FEISHU_CONNECTION_MODE".to_string(),
                    unquoted(dotenv_value(&connection_mode))
                        .trim()
                        .to_lowercase(),
                );
            }
            if let Some(allowed_users) = patch.get("FEISHU_ALLOWED_USERS").cloned() {
                patch.insert(
                    "FEISHU_ALLOWED_USERS".to_string(),
                    normalize_feishu_allowed_users(&allowed_users, scanned_open_id.as_deref())?,
                );
            }
            if let Some(home_channel) = patch.get("FEISHU_HOME_CHANNEL").cloned() {
                patch.insert(
                    "FEISHU_HOME_CHANNEL".to_string(),
                    resolve_feishu_scanned_open_id_token(
                        &home_channel,
                        scanned_open_id.as_deref(),
                        "FEISHU_HOME_CHANNEL",
                    )?,
                );
            }
        }
        ImPlatform::Weixin => {
            let mut scanned_user_id: Option<String> = None;
            let existing_account_id = existing_env
                .and_then(|env| env.get("WEIXIN_ACCOUNT_ID"))
                .map(|value| unquoted(dotenv_value(value)).trim().to_string())
                .filter(|value| !value.is_empty());
            let credential = if let Some(flow_id) = &input.flow_id {
                let flows = FLOWS.lock()?;
                match flows.get(flow_id) {
                    Some(FlowState::Weixin(flow)) => flow.credential.clone(),
                    _ => None,
                }
            } else {
                None
            };
            let settings_account_id = input
                .settings
                .get("WEIXIN_ACCOUNT_ID")
                .map(|value| unquoted(dotenv_value(value)).trim().to_string())
                .filter(|value| !value.is_empty());
            let incoming_account_id = if let Some(ref credential) = credential {
                Some(credential.account_id.trim().to_string())
            } else if let Some(manual_id) = input
                .manual_credentials
                .as_ref()
                .and_then(|manual| manual.account_id.as_deref())
                .map(|v| unquoted(dotenv_value(v)).trim())
                .filter(|v| !v.is_empty())
            {
                Some(manual_id.to_string())
            } else {
                settings_account_id
            };
            // Only reuse an existing WEIXIN_TOKEN when `.env` already proves a non-empty
            // canonical WEIXIN_ACCOUNT_ID and the incoming account ID matches it (or is omitted
            // for a policy-only save). An orphan WEIXIN_TOKEN without a matching prior account ID
            // must never be inherited by a newly supplied WEIXIN_ACCOUNT_ID.
            let same_existing_bot = match (
                incoming_account_id.as_deref(),
                existing_account_id.as_deref(),
            ) {
                (Some(next), Some(prev)) => next == prev,
                (None, Some(_)) => true,
                _ => false,
            };
            let new_bot = incoming_account_id.is_some() && !same_existing_bot;
            if let Some(credential) = credential {
                scanned_user_id = credential.user_id.clone();
                patch.insert("WEIXIN_ACCOUNT_ID".to_string(), credential.account_id);
                patch.insert("WEIXIN_TOKEN".to_string(), credential.token);
                patch.insert("WEIXIN_BASE_URL".to_string(), credential.base_url);
            } else if let Some(manual) = &input.manual_credentials {
                if let Some(account_id) =
                    manual.account_id.as_ref().filter(|v| !v.trim().is_empty())
                {
                    patch.insert(
                        "WEIXIN_ACCOUNT_ID".to_string(),
                        account_id.trim().to_string(),
                    );
                }
                if let Some(token) = manual.token.as_ref().filter(|v| !v.trim().is_empty()) {
                    patch.insert("WEIXIN_TOKEN".to_string(), token.trim().to_string());
                }
                if let Some(base_url) = manual.base_url.as_ref().filter(|v| !v.trim().is_empty()) {
                    patch.insert(
                        "WEIXIN_BASE_URL".to_string(),
                        base_url.trim().trim_end_matches('/').to_string(),
                    );
                }
            }
            if new_bot {
                for key in [
                    "WEIXIN_ALLOWED_USERS",
                    "WEIXIN_GROUP_ALLOWED_USERS",
                    "WEIXIN_ALLOW_ALL_USERS",
                    "WEIXIN_HOME_CHANNEL",
                ] {
                    if !patch.contains_key(key)
                        && existing_env
                            .and_then(|env| env.get(key))
                            .is_some_and(|v| !v.trim().is_empty())
                    {
                        patch.insert(key.to_string(), String::new());
                    }
                }
            }
            if patch
                .get("WEIXIN_BASE_URL")
                .map(|v| v.trim().is_empty())
                .unwrap_or(true)
            {
                let fallback = (!new_bot)
                    .then(|| {
                        existing_env
                            .and_then(|env| env.get("WEIXIN_BASE_URL"))
                            .filter(|v| !v.trim().is_empty())
                            .cloned()
                    })
                    .flatten()
                    .unwrap_or_else(|| WEIXIN_BASE_URL.to_string());
                patch.insert("WEIXIN_BASE_URL".to_string(), fallback);
            }
            if patch
                .get("WEIXIN_CDN_BASE_URL")
                .map(|v| v.trim().is_empty())
                .unwrap_or(true)
            {
                let fallback = (!new_bot)
                    .then(|| {
                        existing_env
                            .and_then(|env| env.get("WEIXIN_CDN_BASE_URL"))
                            .filter(|v| !v.trim().is_empty())
                            .cloned()
                    })
                    .flatten()
                    .unwrap_or_else(|| WEIXIN_CDN_BASE_URL.to_string());
                patch.insert("WEIXIN_CDN_BASE_URL".to_string(), fallback);
            }
            if let Some(dm_policy) = patch.get("WEIXIN_DM_POLICY").cloned() {
                patch.insert(
                    "WEIXIN_DM_POLICY".to_string(),
                    unquoted(dotenv_value(&dm_policy)).trim().to_lowercase(),
                );
            }
            if let Some(allowed_users) = patch.get("WEIXIN_ALLOWED_USERS").cloned() {
                patch.insert(
                    "WEIXIN_ALLOWED_USERS".to_string(),
                    normalize_weixin_allowed_users(&allowed_users, scanned_user_id.as_deref())?,
                );
            }
            if let Some(home_channel) = patch.get("WEIXIN_HOME_CHANNEL").cloned() {
                patch.insert(
                    "WEIXIN_HOME_CHANNEL".to_string(),
                    resolve_weixin_scanned_user_id_token(
                        &home_channel,
                        scanned_user_id.as_deref(),
                        "WEIXIN_HOME_CHANNEL",
                    )?,
                );
            }
            if !new_bot {
                merge_existing_platform_values(ImPlatform::Weixin, &mut patch, existing_env);
            }
        }
        ImPlatform::Dingtalk => {
            dingtalk::fill_patch(input, existing_env, &mut patch)?;
        }
        ImPlatform::Wecom => {
            wecom::fill_patch(input, existing_env, &mut patch)?;
        }
        ImPlatform::Qqbot => {
            qq::fill_patch(input, existing_env, &mut patch)?;
        }
    }
    // 微信（已在分支内按是否切换机器人处理）、钉钉、企业微信和 QQ 自己决定哪些旧值沿用
    // （换了机器人就不沿用旧密钥、旧名单与旧通知对象）。
    if matches!(input.platform, ImPlatform::Feishu) {
        merge_existing_platform_values(input.platform, &mut patch, existing_env);
    }
    // Scanned and previously saved IDs must match the account filename too (strip legal dotenv quotes).
    for key in [
        "WEIXIN_ACCOUNT_ID",
        "WEIXIN_TOKEN",
        "WEIXIN_BASE_URL",
        "WEIXIN_CDN_BASE_URL",
    ] {
        if let Some(value) = patch.get_mut(key) {
            *value = unquoted(dotenv_value(value)).trim().to_owned();
        }
    }
    validate_required(input.platform, &patch)?;
    Ok(patch)
}

fn allows_explicit_clear(key: &str) -> bool {
    matches!(
        key,
        "WEIXIN_ALLOWED_USERS" | "WEIXIN_GROUP_ALLOWED_USERS" | "FEISHU_ALLOWED_USERS"
    )
}

fn merge_existing_platform_values(
    platform: ImPlatform,
    patch: &mut BTreeMap<String, String>,
    existing_env: Option<&BTreeMap<String, String>>,
) {
    let Some(existing_env) = existing_env else {
        return;
    };
    for key in platform.allowed_keys() {
        if allows_explicit_clear(key) && patch.contains_key(*key) {
            continue;
        }
        let patch_is_missing = patch
            .get(*key)
            .map(|value| value.trim().is_empty())
            .unwrap_or(true);
        if !patch_is_missing {
            continue;
        }
        if let Some(value) = existing_env
            .get(*key)
            .filter(|value| !value.trim().is_empty())
        {
            patch.insert((*key).to_string(), value.clone());
        }
    }
}

fn validate_required(
    platform: ImPlatform,
    patch: &BTreeMap<String, String>,
) -> Result<(), AppError> {
    match platform {
        ImPlatform::Feishu => {
            if patch
                .get("FEISHU_APP_ID")
                .map(|v| unquoted(dotenv_value(v)).trim().is_empty())
                .unwrap_or(true)
                || patch
                    .get("FEISHU_APP_SECRET")
                    .map(|v| unquoted(dotenv_value(v)).trim().is_empty())
                    .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest(
                    "请填写飞书应用 ID 和应用密钥".to_string(),
                ));
            }
            let mode = patch
                .get("FEISHU_CONNECTION_MODE")
                .map(|v| unquoted(dotenv_value(v)).trim().to_lowercase())
                .unwrap_or_else(|| "websocket".to_string());
            if !matches!(mode.as_str(), "websocket" | "webhook") {
                return Err(AppError::InvalidRequest(
                    "飞书连接方式请选择长连接或回调地址".to_string(),
                ));
            }
            if mode == "webhook" {
                let has_verification_token = patch
                    .get("FEISHU_VERIFICATION_TOKEN")
                    .map(|v| !unquoted(dotenv_value(v)).trim().is_empty())
                    .unwrap_or(false);
                let has_encrypt_key = patch
                    .get("FEISHU_ENCRYPT_KEY")
                    .map(|v| !unquoted(dotenv_value(v)).trim().is_empty())
                    .unwrap_or(false);
                if !has_verification_token && !has_encrypt_key {
                    return Err(AppError::InvalidRequest(
                        "使用回调地址时，请填写飞书验证令牌或加密密钥".to_string(),
                    ));
                }
            }
        }
        ImPlatform::Weixin => {
            if patch
                .get("WEIXIN_ACCOUNT_ID")
                .map(|v| unquoted(dotenv_value(v)).trim().is_empty())
                .unwrap_or(true)
                || patch
                    .get("WEIXIN_TOKEN")
                    .map(|v| unquoted(dotenv_value(v)).trim().is_empty())
                    .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest(
                    "请填写微信账号 ID 和微信令牌".to_string(),
                ));
            }
            let dm_policy = patch
                .get("WEIXIN_DM_POLICY")
                .map(|v| unquoted(dotenv_value(v)).trim().to_lowercase())
                .unwrap_or_else(|| "open".to_string());
            if !matches!(
                dm_policy.as_str(),
                "open" | "allowlist" | "pairing" | "disabled"
            ) {
                return Err(AppError::InvalidRequest(
                    "微信私聊权限请选择开放、仅允许名单、配对或禁用".to_string(),
                ));
            }
        }
        ImPlatform::Dingtalk => {
            if patch
                .get("DINGTALK_CLIENT_ID")
                .map(|v| v.trim().is_empty())
                .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest("请填写钉钉应用 ID".to_string()));
            }
            if patch
                .get("DINGTALK_CLIENT_SECRET")
                .map(|v| v.trim().is_empty())
                .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest("请填写钉钉应用密钥".to_string()));
            }
        }
        ImPlatform::Wecom => {
            if patch
                .get("WECOM_BOT_ID")
                .map(|v| unquoted(dotenv_value(v)).is_empty())
                .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest(
                    "请填写企业微信机器人 ID".to_string(),
                ));
            }
            if patch
                .get("WECOM_SECRET")
                .map(|v| unquoted(dotenv_value(v)).is_empty())
                .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest(
                    "请填写企业微信机器人密钥".to_string(),
                ));
            }
            if let Some(group_policy) = patch
                .get("WECOM_GROUP_POLICY")
                .map(|v| unquoted(dotenv_value(v)).to_ascii_lowercase())
                .filter(|v| !v.is_empty())
            {
                if !matches!(
                    group_policy.as_str(),
                    "open" | "allowlist" | "pairing" | "disabled"
                ) {
                    return Err(AppError::InvalidRequest(
                        "企业微信群聊权限请选择开放、仅允许名单、配对或禁用".to_string(),
                    ));
                }
            }
        }
        ImPlatform::Qqbot => {
            if patch
                .get("QQ_APP_ID")
                .map(|v| unquoted(dotenv_value(v)).is_empty())
                .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest(
                    "请填写 QQ 机器人应用 ID".to_string(),
                ));
            }
            if patch
                .get("QQ_CLIENT_SECRET")
                .map(|v| unquoted(dotenv_value(v)).is_empty())
                .unwrap_or(true)
            {
                return Err(AppError::InvalidRequest(
                    "请填写 QQ 机器人应用密钥".to_string(),
                ));
            }
            for key in ["QQ_DM_POLICY", "QQ_GROUP_POLICY"] {
                if let Some(policy) = patch
                    .get(key)
                    .map(|v| unquoted(dotenv_value(v)).to_ascii_lowercase())
                    .filter(|v| !v.is_empty())
                {
                    if !matches!(
                        policy.as_str(),
                        "open" | "allowlist" | "pairing" | "disabled"
                    ) {
                        return Err(AppError::InvalidRequest(format!(
                            "QQ 机器人{}请选择开放、仅允许名单、配对或禁用",
                            field_name(key)
                        )));
                    }
                }
            }
        }
    }
    Ok(())
}

fn read_existing_weixin_account_user_id(hermes_home: &str, account_id: &str) -> Option<String> {
    let segment = validate_path_segment(account_id, "WEIXIN_ACCOUNT_ID").ok()?;
    let path = Path::new(hermes_home)
        .join("weixin")
        .join("accounts")
        .join(format!("{segment}.json"));
    let raw = fs::read_to_string(path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    parsed
        .get("user_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToString::to_string)
}

/// 解析写入 `weixin/accounts/<account_id>.json` 的微信扫码账号身份（`user_id`）。
///
/// 彻底与通知对象 `WEIXIN_HOME_CHANNEL` 解耦：优先取本次 QR 扫码返回的 `ilink_user_id`，
/// 其次取手动传入的 `manual_credentials.user_id`，同机器人仅改设置时沿用原 `account.json`
/// 中已保存的 `user_id`；绝不把 `WEIXIN_HOME_CHANNEL` 当作账号身份。
fn resolve_weixin_account_user_id(
    input: &ImOnboardingApplyInput,
    hermes_home: &str,
    existing_env: &BTreeMap<String, String>,
    next_account_id: &str,
) -> Result<Option<String>, AppError> {
    let qr_user_id = if let Some(flow_id) = &input.flow_id {
        let flows = FLOWS.lock()?;
        match flows.get(flow_id) {
            Some(FlowState::Weixin(flow)) => flow
                .credential
                .as_ref()
                .and_then(|cred| cred.user_id.as_deref())
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(ToString::to_string),
            _ => None,
        }
    } else {
        None
    };
    if qr_user_id.is_some() {
        return Ok(qr_user_id);
    }
    if let Some(manual_user_id) = input
        .manual_credentials
        .as_ref()
        .and_then(|m| m.user_id.as_deref())
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        return Ok(Some(manual_user_id.to_string()));
    }
    let existing_account_id = existing_env
        .get("WEIXIN_ACCOUNT_ID")
        .map(|value| unquoted(dotenv_value(value)).trim().to_string())
        .filter(|value| !value.is_empty());
    let same_bot = existing_account_id
        .as_deref()
        .is_some_and(|prev| prev == next_account_id.trim());
    if same_bot {
        return Ok(read_existing_weixin_account_user_id(
            hermes_home,
            next_account_id,
        ));
    }
    Ok(None)
}

fn stage_weixin_account_store(
    hermes_home: &str,
    patch: &BTreeMap<String, String>,
    account_user_id: Option<&str>,
) -> Result<(tempfile::TempPath, PathBuf), AppError> {
    let account_id = validate_path_segment(
        patch.get("WEIXIN_ACCOUNT_ID").map_or("", String::as_str),
        "WEIXIN_ACCOUNT_ID",
    )?;
    let token = patch
        .get("WEIXIN_TOKEN")
        .filter(|v| !v.trim().is_empty())
        .ok_or_else(|| AppError::InvalidRequest("请填写微信令牌".into()))?;
    let account_dir = Path::new(hermes_home).join("weixin").join("accounts");
    fs::create_dir_all(&account_dir)?;
    let account_path = account_dir.join(format!("{}.json", account_id));
    let payload = serde_json::json!({
        "token": token,
        "base_url": patch.get("WEIXIN_BASE_URL").cloned().unwrap_or_else(|| WEIXIN_BASE_URL.to_string()),
        "user_id": account_user_id.map(str::trim).unwrap_or(""),
        "saved_at": now_ms().to_string(),
    });
    let mut tmp = tempfile::NamedTempFile::new_in(&account_dir)?;
    serde_json::to_writer_pretty(&mut tmp, &payload)
        .map_err(|_| AppError::FileError("无法写入微信账号文件".into()))?;
    Ok((tmp.into_temp_path(), account_path))
}

fn validate_path_segment<'a>(value: &'a str, label: &str) -> Result<&'a str, AppError> {
    let trimmed = value.trim();
    // A profile may later be restored on Windows. Device names remain
    // reserved with an extension, including the .json we append.
    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            stem.as_bytes(),
            [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
        );

    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || (cfg!(windows) && trimmed.contains([':', '*', '?', '"', '<', '>', '|']))
        || trimmed.chars().any(char::is_control)
        || reserved
    {
        return Err(AppError::InvalidRequest(format!(
            "{}格式无效，请检查后重试",
            field_name(label)
        )));
    }
    Ok(trimmed)
}

async fn restart_gateway(state: &AppState, home: &str, requested: bool) -> ImRestartResult {
    let result = if requested {
        crate::gateway_telemetry::restart_for_messaging(state, home).await
    } else {
        Ok("未请求应用消息平台配置。".into())
    };
    ImRestartResult {
        requested,
        ok: result.is_ok(),
        status: None,
        message: Some(result.unwrap_or_else(|error| error.to_string())),
    }
}

#[tauri::command]
pub async fn im_onboarding_state(
    input: ImOnboardingStateInput,
    state: State<'_, AppState>,
) -> Result<ImOnboardingStateResult, AppError> {
    let (hermes_home, current_profile, connection_mode) = {
        let inner = state.inner.lock()?;
        (
            inner.hermes_home.clone(),
            inner.current_profile.clone(),
            inner.connection_mode,
        )
    };
    ensure_local_onboarding_mode(connection_mode)?;
    tokio::task::spawn_blocking(move || {
        state_snapshot(input.platform, &hermes_home, &current_profile)
    })
    .await
    .map_err(|err| AppError::Internal("无法获取消息通道接入状态，请重试".into()).with_raw(err))?
}

#[tauri::command]
pub async fn im_onboarding_begin(
    input: ImOnboardingBeginInput,
    state: State<'_, AppState>,
) -> Result<ImOnboardingBeginResult, AppError> {
    let (origin_home, connection_mode) = {
        let inner = state.inner.lock()?;
        (inner.hermes_home.clone(), inner.connection_mode)
    };
    ensure_local_onboarding_mode(connection_mode)?;
    let result = match input.platform {
        ImPlatform::Feishu => begin_feishu(&input).await,
        ImPlatform::Weixin => begin_weixin(&input).await,
        ImPlatform::Dingtalk => dingtalk::begin().await,
        ImPlatform::Wecom => wecom::begin().await,
        ImPlatform::Qqbot => qq::begin().await,
    }?;
    bind_flow_home(&result.flow_id, &origin_home);
    Ok(result)
}

#[tauri::command]
pub async fn im_onboarding_poll(
    input: ImOnboardingPollInput,
) -> Result<ImOnboardingPollResult, AppError> {
    match input.platform {
        ImPlatform::Feishu => poll_feishu(&input.flow_id).await,
        ImPlatform::Weixin => poll_weixin(&input.flow_id).await,
        ImPlatform::Dingtalk => dingtalk::poll(&input.flow_id).await,
        ImPlatform::Wecom => wecom::poll(&input.flow_id).await,
        ImPlatform::Qqbot => qq::poll(&input.flow_id).await,
    }
}

/// 校验凭据并原子写入 `.env`（含远程模式门禁、档案防串写核对与备份）。
///
/// 抽成独立辅助以便单元测试不依赖 `tauri::State` 就能验证远程拒绝、失败回滚与防互踢逻辑。
#[cfg(test)]
async fn verify_and_apply_env_patch<F>(
    input: &ImOnboardingApplyInput,
    hermes_home: &str,
    api_base_url: &str,
    session_token: Option<&str>,
    current_home: F,
) -> Result<(PathBuf, Option<PathBuf>, BTreeMap<String, String>), AppError>
where
    F: Fn() -> Result<String, AppError>,
{
    verify_and_apply_env_patch_in_mode(
        input,
        hermes_home,
        wecom::Gateway::Local(api_base_url, session_token),
        crate::connection::ConnectionMode::Local,
        current_home,
        || Ok(crate::connection::ConnectionMode::Local),
    )
    .await
}

async fn verify_and_apply_env_patch_in_mode<FH, FM>(
    input: &ImOnboardingApplyInput,
    hermes_home: &str,
    gateway: wecom::Gateway<'_>,
    connection_mode: crate::connection::ConnectionMode,
    current_home: FH,
    current_mode: FM,
) -> Result<(PathBuf, Option<PathBuf>, BTreeMap<String, String>), AppError>
where
    FH: Fn() -> Result<String, AppError>,
    FM: Fn() -> Result<crate::connection::ConnectionMode, AppError>,
{
    ensure_local_onboarding_mode(connection_mode)?;
    let expected_home = input.expected_hermes_home.as_deref();
    ensure_same_home(expected_home, hermes_home)?;
    ensure_flow_matches_home(input.flow_id.as_deref(), hermes_home)?;
    let path = env_path(hermes_home);
    let existing_env = parse_env(&path)?;
    let patch = apply_patch_from_input_with_existing(input, Some(&existing_env))?;
    validate_env_patch(input.platform, &patch)?;

    if input.platform == ImPlatform::Dingtalk
        && (input.flow_id.is_some() || input.manual_credentials.is_some())
    {
        dingtalk::verify(&patch).await?;
        // 验证要联网，等的这几秒里也可能切档案或切远程模式。
        ensure_local_onboarding_mode(current_mode()?)?;
        ensure_same_home(expected_home, &current_home()?)?;
    } else if input.platform == ImPlatform::Wecom {
        let gateway_connected = wecom::is_gateway_connected(gateway).await;
        if wecom::should_verify(&existing_env, &patch, gateway_connected) {
            wecom::verify(&patch, Some(&existing_env)).await?;
            // 验证要连 WS，等的这几秒里也可能切档案或切远程模式。
            ensure_local_onboarding_mode(current_mode()?)?;
            ensure_same_home(expected_home, &current_home()?)?;
        }
    } else if input.platform == ImPlatform::Qqbot {
        let need_verify = qq::credentials_changed(&existing_env, &patch);
        if need_verify {
            qq::verify(&patch).await?;
            // 预检需要请求 QQ 开放平台接口，等的这几秒里也可能切档案或切远程模式。
            ensure_local_onboarding_mode(current_mode()?)?;
            ensure_same_home(expected_home, &current_home()?)?;
        }
    }

    // Serialize the two publishes with other onboarding saves so a rollback
    // cannot undo another platform's concurrent .env update.
    static SAVE: Mutex<()> = Mutex::new(());
    let _save = SAVE.lock()?;
    ensure_local_onboarding_mode(current_mode()?)?;
    ensure_same_home(expected_home, &current_home()?)?;
    ensure_flow_matches_home(input.flow_id.as_deref(), &current_home()?)?;
    let weixin_account_user_id = if input.platform == ImPlatform::Weixin {
        let next_account_id = patch
            .get("WEIXIN_ACCOUNT_ID")
            .map(String::as_str)
            .unwrap_or_default();
        resolve_weixin_account_user_id(input, hermes_home, &existing_env, next_account_id)?
    } else {
        None
    };
    let account = (input.platform == ImPlatform::Weixin)
        .then(|| stage_weixin_account_store(hermes_home, &patch, weixin_account_user_id.as_deref()))
        .transpose()?;
    let backup = write_env_patch(&path, input.platform, &patch)?;
    if let Some((pending, target)) = account {
        if pending.persist(&target).is_err() {
            match &backup {
                Some(original) => fs::rename(original, &path),
                None => fs::remove_file(&path),
            }
            .map_err(|_| {
                AppError::FileError("微信账号保存失败，无法还原原有设置，请检查档案目录权限".into())
            })?;
            return Err(AppError::FileError(
                "微信账号保存失败，已还原原有设置".into(),
            ));
        }
        // Best-effort cleanup of the previous bot's account file after switching Weixin bots.
        // Skip deletion on case-insensitive / same-file aliases (e.g. APFS/NTFS `Bot -> bot`)
        // so we never remove the newly persisted account file.
        if let (Some(old_id), Some(new_id)) = (
            existing_env
                .get("WEIXIN_ACCOUNT_ID")
                .map(|v| unquoted(dotenv_value(v)).trim())
                .filter(|v| !v.is_empty()),
            patch
                .get("WEIXIN_ACCOUNT_ID")
                .map(|v| unquoted(dotenv_value(v)).trim())
                .filter(|v| !v.is_empty()),
        ) {
            if old_id != new_id && !old_id.eq_ignore_ascii_case(new_id) {
                if let Ok(segment) = validate_path_segment(old_id, "WEIXIN_ACCOUNT_ID") {
                    let old_path = Path::new(hermes_home)
                        .join("weixin")
                        .join("accounts")
                        .join(format!("{segment}.json"));
                    let same_file = match (fs::canonicalize(&old_path), fs::canonicalize(&target)) {
                        (Ok(a), Ok(b)) => a == b,
                        _ => false,
                    } || {
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::MetadataExt;
                            match (fs::metadata(&old_path), fs::metadata(&target)) {
                                (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
                                _ => false,
                            }
                        }
                        #[cfg(not(unix))]
                        {
                            false
                        }
                    };
                    if !same_file {
                        let _ = fs::remove_file(old_path);
                    }
                }
            }
        }
    }
    Ok((path, backup, patch))
}

#[tauri::command]
pub async fn im_onboarding_apply(
    input: ImOnboardingApplyInput,
    state: State<'_, AppState>,
) -> Result<ImOnboardingApplyResult, AppError> {
    let (hermes_home, current_profile, api_base_url, auth, connection_mode) = {
        let inner = state.inner.lock()?;
        (
            inner.hermes_home.clone(),
            inner.current_profile.clone(),
            inner.api_base_url.clone(),
            inner.dashboard_auth(),
            inner.connection_mode,
        )
    };
    use crate::state::DashboardAuth;
    let gateway = match &auth {
        DashboardAuth::NativeGateway(native) => wecom::Gateway::Native(native, &current_profile),
        DashboardAuth::Token(token) => wecom::Gateway::Local(&api_base_url, token.as_deref()),
        DashboardAuth::Unavailable | DashboardAuth::Oauth(_) => wecom::Gateway::Offline,
    };
    let (path, backup, patch) = verify_and_apply_env_patch_in_mode(
        &input,
        &hermes_home,
        gateway,
        connection_mode,
        || Ok(state.inner.lock()?.hermes_home.clone()),
        || Ok(state.inner.lock()?.connection_mode),
    )
    .await?;
    let restart =
        restart_gateway(&state, &hermes_home, input.restart_gateway.unwrap_or(true)).await;
    let mut written = BTreeMap::new();
    for (key, value) in &patch {
        written.insert(
            key.clone(),
            redacted(
                Some(value),
                input.platform.secret_keys().contains(&key.as_str()),
            ),
        );
    }
    Ok(ImOnboardingApplyResult {
        ok: true,
        platform: input.platform.as_str().to_string(),
        current_profile,
        env_path: path.to_string_lossy().to_string(),
        backup_path: backup.map(|p| p.to_string_lossy().to_string()),
        written,
        restart,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use serial_test::serial;
    use tempfile::TempDir;
    use wiremock::matchers::{body_string_contains, method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn clear_im_env_overrides() {
        for key in [
            "HERMES_IM_ONBOARDING_FEISHU_ACCOUNTS_URL",
            "HERMES_IM_ONBOARDING_FEISHU_OPEN_URL",
            "HERMES_IM_ONBOARDING_WEIXIN_BASE_URL",
        ] {
            std::env::remove_var(key);
        }
    }

    #[test]
    fn saving_is_refused_after_the_profile_changed() {
        let (scanned, other) = (TempDir::new().unwrap(), TempDir::new().unwrap());
        let home = |dir: &TempDir| dir.path().to_string_lossy().to_string();
        ensure_same_home(Some(&home(&scanned)), &home(&scanned)).unwrap();
        let err = ensure_same_home(Some(&home(&scanned)), &home(&other)).unwrap_err();
        assert!(err.to_string().contains("还没有保存"), "{err}");
        // 缺少或空白 expected_hermes_home 一律拒绝，防止跨档案误写（#1/#11）。
        let missing = ensure_same_home(None, &home(&other)).unwrap_err();
        assert!(
            missing.to_string().contains("缺少目标档案归属"),
            "{missing}"
        );
        let blank = ensure_same_home(Some("   "), &home(&other)).unwrap_err();
        assert!(blank.to_string().contains("缺少目标档案归属"), "{blank}");
        let feishu: ImOnboardingApplyInput =
            serde_json::from_value(serde_json::json!({ "platform": "feishu", "settings": {} }))
                .unwrap();
        assert_eq!(feishu.expected_hermes_home, None);
    }

    #[test]
    fn redaction_does_not_expose_secret() {
        let value = redacted(Some("secret-abcdef"), true);
        assert!(value.is_set);
        let shown = value.redacted_value.unwrap();
        assert!(shown.ends_with("cdef"));
        assert!(!shown.contains("secret-ab"));
    }

    #[test]
    fn env_patch_preserves_comments_and_updates_keys() {
        let dir = TempDir::new().unwrap();
        let env_path = dir.path().join(".env");
        fs::write(
            &env_path,
            "# hello\nFEISHU_APP_ID=old\nOTHER=value\nFEISHU_APP_SECRET=old-secret\n",
        )
        .unwrap();
        let patch = BTreeMap::from([
            ("FEISHU_APP_ID".to_string(), "cli_new".to_string()),
            ("FEISHU_APP_SECRET".to_string(), "new-secret".to_string()),
            (
                "FEISHU_CONNECTION_MODE".to_string(),
                "websocket".to_string(),
            ),
        ]);
        let backup = write_env_patch(&env_path, ImPlatform::Feishu, &patch).unwrap();
        assert!(backup.unwrap().exists());
        let out = fs::read_to_string(&env_path).unwrap();
        assert!(out.contains("# hello"));
        assert!(out.contains("OTHER=value"));
        assert!(out.contains("FEISHU_APP_ID=cli_new"));
        assert!(out.contains("FEISHU_APP_SECRET=new-secret"));
        assert!(out.contains("FEISHU_CONNECTION_MODE=websocket"));
    }

    #[test]
    fn validation_names_the_field_without_echoing_the_env_key_or_value() {
        let patch = BTreeMap::from([(
            "FEISHU_APP_SECRET".to_string(),
            "private\nvalue".to_string(),
        )]);
        let error = validate_env_patch(ImPlatform::Feishu, &patch).unwrap_err();
        pretty_assertions::assert_eq!(
            error.to_string(),
            "请求参数无效：飞书应用密钥不能包含换行符或空字符"
        );
    }

    #[test]
    fn env_patch_rejects_cross_platform_keys() {
        let dir = TempDir::new().unwrap();
        let env_path = dir.path().join(".env");
        let patch = BTreeMap::from([("WEIXIN_TOKEN".to_string(), "x".to_string())]);
        let err = write_env_patch(&env_path, ImPlatform::Feishu, &patch).unwrap_err();
        assert!(err.to_string().contains("不支持此设置项"));
    }

    #[test]
    fn env_state_returns_only_platform_keys() {
        let dir = TempDir::new().unwrap();
        fs::write(
            dir.path().join(".env"),
            "FEISHU_APP_ID=cli_abc123\nWEIXIN_TOKEN=wx-secret\n",
        )
        .unwrap();
        let state =
            state_snapshot(ImPlatform::Feishu, dir.path().to_str().unwrap(), "default").unwrap();
        assert!(state.configured.contains_key("FEISHU_APP_ID"));
        assert!(!state.configured.contains_key("WEIXIN_TOKEN"));
    }

    #[test]
    fn offline_policy_distinguishes_group_mentions_from_open_direct_messages() {
        let dir = TempDir::new().unwrap();
        for (platform, prefix) in [(ImPlatform::Wecom, "WECOM"), (ImPlatform::Qqbot, "QQ")] {
            for (dm, extra, blocked) in [
                ("pairing", "", false),
                ("open", "", true),
                ("'OPEN'", "_ALLOW_ALL_USERS=on", true),
                ("open", "_ALLOWED_USERS=*", true),
                ("open", "_ALLOW_ALL_USERS=1", false),
                ("open", "_ALLOW_ALL_USERS='YES' # explicit", false),
                ("open", "GATEWAY_ALLOW_ALL_USERS=true", false),
            ] {
                let switch = if extra.starts_with('_') {
                    format!("{prefix}{extra}")
                } else {
                    extra.to_owned()
                };
                fs::write(
                    dir.path().join(".env"),
                    format!("{prefix}_GROUP_POLICY=open\n{prefix}_DM_POLICY={dm}\n{switch}\n"),
                )
                .unwrap();
                let state =
                    state_snapshot(platform, dir.path().to_str().unwrap(), "default").unwrap();
                let json = serde_json::to_value(state).unwrap();
                assert_eq!(
                    json["openPolicyRequiresAllowAll"], blocked,
                    "{prefix} {dm} {switch}"
                );
                assert!(json["configured"].get("GATEWAY_ALLOW_ALL_USERS").is_none());
            }
        }
    }

    #[test]
    fn offline_policy_respects_platform_dm_precedence() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        for (env_dm, yaml_dm, wecom_blocked, qq_blocked) in [
            ("pairing", "open", true, false),
            ("'OPEN'", "pairing", false, true),
            ("'  '", "open", true, true),
            ("", "pairing", false, false),
        ] {
            let settings = format!("extra:\n      dm_policy: {yaml_dm}");
            fs::write(
                dir.path().join("config.yaml"),
                format!("platforms:\n  wecom:\n    {settings}\n  qqbot:\n    {settings}\n"),
            )
            .unwrap();
            fs::write(
                dir.path().join(".env"),
                format!("WECOM_DM_POLICY={env_dm}\nQQ_DM_POLICY={env_dm}\n"),
            )
            .unwrap();
            for (platform, blocked) in [
                (ImPlatform::Wecom, wecom_blocked),
                (ImPlatform::Qqbot, qq_blocked),
            ] {
                let state = state_snapshot(platform, home, "default").unwrap();
                assert_eq!(
                    state.open_policy_requires_allow_all,
                    Some(blocked),
                    "{platform:?} env={env_dm}, yaml={yaml_dm}"
                );
            }
        }
    }

    #[test]
    fn offline_policy_requires_explicit_env_opt_in_for_secondary_profiles() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        for config in [
            "allow_all_users: true\n",
            "gateway:\n  allow_all_users: true\n",
        ] {
            fs::write(dir.path().join("config.yaml"), config).unwrap();
            for (platform, prefix) in [(ImPlatform::Wecom, "WECOM"), (ImPlatform::Qqbot, "QQ")] {
                for (profile, switch, blocked) in [
                    ("default", "", Some(false)),
                    ("default", "GATEWAY_ALLOW_ALL_USERS=no", Some(true)),
                    ("default", "GATEWAY_ALLOW_ALL_USERS=${ALLOW}", None),
                    ("work", "", Some(true)),
                    ("work", "GATEWAY_ALLOW_ALL_USERS=YES", Some(false)),
                    ("work", "GATEWAY_ALLOW_ALL_USERS=${ALLOW}", None),
                ] {
                    fs::write(
                        dir.path().join(".env"),
                        format!("{prefix}_DM_POLICY=open\n{switch}\n"),
                    )
                    .unwrap();
                    let state = state_snapshot(platform, home, profile).unwrap();
                    assert_eq!(
                        state.open_policy_requires_allow_all, blocked,
                        "{profile} {switch}"
                    );
                    assert_eq!(state.open_to_all, blocked.map(|blocked| !blocked));
                }
                fs::write(
                    dir.path().join(".env"),
                    format!("{prefix}_DM_POLICY=open\n{prefix}_ALLOW_ALL_USERS=1\n"),
                )
                .unwrap();
                let state = state_snapshot(platform, home, "work").unwrap();
                assert_eq!(state.open_policy_requires_allow_all, Some(false));
            }
        }
    }

    #[test]
    fn feishu_state_reads_group_policy_without_unmasking_credentials() {
        let dir = TempDir::new().unwrap();
        for policy in ["open", "allowlist", "disabled"] {
            fs::write(
                dir.path().join(".env"),
                format!("FEISHU_GROUP_POLICY={policy}\nFEISHU_APP_SECRET=private-credential\n"),
            )
            .unwrap();
            let state = state_snapshot(ImPlatform::Feishu, dir.path().to_str().unwrap(), "default")
                .unwrap();
            assert_eq!(state.feishu_group_policy.as_deref(), Some(policy));
            assert!(!serde_json::to_string(&state)
                .unwrap()
                .contains("private-credential"));
            let other = state_snapshot(ImPlatform::Weixin, dir.path().to_str().unwrap(), "default")
                .unwrap();
            assert_eq!(other.feishu_group_policy, None);
        }
    }

    #[test]
    fn apply_patch_requires_core_credentials() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let err = apply_patch_from_input(&input).unwrap_err();
        assert!(err.to_string().contains("微信账号 ID"));
    }

    #[test]
    fn feishu_apply_expands_scanned_open_id_tokens() {
        let flow_id = "feishu-test-allowlist-token".to_string();
        {
            let mut flows = FLOWS.lock().unwrap();
            flows.insert(
                flow_id.clone(),
                FlowState::Feishu(FeishuFlow {
                    device_code: "device-test".to_string(),
                    domain: "feishu".to_string(),
                    interval_seconds: 5,
                    expires_at: Instant::now() + Duration::from_secs(60),
                    expires_at_ms: now_ms() + 60_000,
                    credential: Some(FeishuCredential {
                        app_id: "cli_test".to_string(),
                        app_secret: "secret-test".to_string(),
                        domain: "feishu".to_string(),
                        open_id: Some("ou_scanner_123456".to_string()),
                        bot_name: None,
                        bot_open_id: None,
                    }),
                }),
            );
        }
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Feishu,
            flow_id: Some(flow_id.clone()),
            manual_credentials: None,
            settings: BTreeMap::from([
                ("FEISHU_ALLOW_ALL_USERS".to_string(), "false".to_string()),
                (
                    "FEISHU_ALLOWED_USERS".to_string(),
                    format!(
                        "{FEISHU_SCANNED_OPEN_ID_TOKEN}, ou_extra_1, {FEISHU_SCANNED_OPEN_ID_TOKEN}"
                    ),
                ),
                (
                    "FEISHU_HOME_CHANNEL".to_string(),
                    FEISHU_SCANNED_OPEN_ID_TOKEN.to_string(),
                ),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };

        let patch = apply_patch_from_input(&input).unwrap();

        assert_eq!(
            patch.get("FEISHU_ALLOWED_USERS").map(String::as_str),
            Some("ou_scanner_123456,ou_extra_1")
        );
        assert_eq!(
            patch.get("FEISHU_HOME_CHANNEL").map(String::as_str),
            Some("ou_scanner_123456")
        );
        FLOWS.lock().unwrap().remove(&flow_id);
    }

    #[test]
    fn feishu_apply_rejects_scanned_token_without_open_id() {
        let flow_id = "feishu-test-missing-open-id".to_string();
        {
            let mut flows = FLOWS.lock().unwrap();
            flows.insert(
                flow_id.clone(),
                FlowState::Feishu(FeishuFlow {
                    device_code: "device-test".to_string(),
                    domain: "feishu".to_string(),
                    interval_seconds: 5,
                    expires_at: Instant::now() + Duration::from_secs(60),
                    expires_at_ms: now_ms() + 60_000,
                    credential: Some(FeishuCredential {
                        app_id: "cli_test".to_string(),
                        app_secret: "secret-test".to_string(),
                        domain: "feishu".to_string(),
                        open_id: None,
                        bot_name: None,
                        bot_open_id: None,
                    }),
                }),
            );
        }
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Feishu,
            flow_id: Some(flow_id.clone()),
            manual_credentials: None,
            settings: BTreeMap::from([(
                "FEISHU_ALLOWED_USERS".to_string(),
                FEISHU_SCANNED_OPEN_ID_TOKEN.to_string(),
            )]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };

        let err = apply_patch_from_input(&input).unwrap_err();

        assert!(err.to_string().contains("未能获取飞书扫码用户信息"));
        FLOWS.lock().unwrap().remove(&flow_id);
    }

    #[test]
    fn feishu_webhook_mode_requires_callback_secret() {
        let base = ImManualCredentials {
            app_id: Some("cli_test".to_string()),
            app_secret: Some("secret-test".to_string()),
            ..Default::default()
        };
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Feishu,
            flow_id: None,
            manual_credentials: Some(base),
            settings: BTreeMap::from([(
                "FEISHU_CONNECTION_MODE".to_string(),
                "webhook".to_string(),
            )]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };

        let err = apply_patch_from_input(&input).unwrap_err();
        assert!(err.to_string().contains("飞书验证令牌"));

        let ok_input = ImOnboardingApplyInput {
            platform: ImPlatform::Feishu,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                app_id: Some("cli_test".to_string()),
                app_secret: Some("secret-test".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::from([
                ("FEISHU_CONNECTION_MODE".to_string(), "Webhook".to_string()),
                (
                    "FEISHU_VERIFICATION_TOKEN".to_string(),
                    "verify-token".to_string(),
                ),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let patch = apply_patch_from_input(&ok_input).unwrap();
        assert_eq!(
            patch.get("FEISHU_CONNECTION_MODE").map(String::as_str),
            Some("webhook")
        );
    }

    #[test]
    fn weixin_apply_expands_scanned_user_tokens() {
        let flow_id = "weixin-test-allowlist-token".to_string();
        {
            let mut flows = FLOWS.lock().unwrap();
            flows.insert(
                flow_id.clone(),
                FlowState::Weixin(WeixinFlow {
                    qrcode_value: "qr-test".to_string(),
                    qrcode_url: Some("https://example.test/qr.png".to_string()),
                    current_base_url: WEIXIN_BASE_URL.to_string(),
                    refresh_count: 0,
                    interval_seconds: 1,
                    expires_at: Instant::now() + Duration::from_secs(60),
                    expires_at_ms: now_ms() + 60_000,
                    credential: Some(WeixinCredential {
                        account_id: "wx_bot_123456".to_string(),
                        token: "token-test".to_string(),
                        base_url: "https://mock.weixin.test".to_string(),
                        user_id: Some("wxid_scanner_123456".to_string()),
                    }),
                }),
            );
        }
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: Some(flow_id.clone()),
            manual_credentials: None,
            settings: BTreeMap::from([
                ("WEIXIN_DM_POLICY".to_string(), "allowlist".to_string()),
                (
                    "WEIXIN_ALLOWED_USERS".to_string(),
                    format!(
                        "{WEIXIN_SCANNED_USER_ID_TOKEN}, wxid_extra_1, {WEIXIN_SCANNED_USER_ID_TOKEN}"
                    ),
                ),
                (
                    "WEIXIN_HOME_CHANNEL".to_string(),
                    WEIXIN_SCANNED_USER_ID_TOKEN.to_string(),
                ),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };

        let patch = apply_patch_from_input(&input).unwrap();

        assert_eq!(
            patch.get("WEIXIN_ALLOWED_USERS").map(String::as_str),
            Some("wxid_scanner_123456,wxid_extra_1")
        );
        assert_eq!(
            patch.get("WEIXIN_HOME_CHANNEL").map(String::as_str),
            Some("wxid_scanner_123456")
        );
        FLOWS.lock().unwrap().remove(&flow_id);
    }

    #[test]
    fn weixin_apply_accepts_pairing_policy() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                account_id: Some("wx_bot_123456".to_string()),
                token: Some("token-test".to_string()),
                base_url: Some(WEIXIN_BASE_URL.to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::from([("WEIXIN_DM_POLICY".to_string(), "pairing".to_string())]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };

        let patch = apply_patch_from_input(&input).unwrap();

        assert_eq!(
            patch.get("WEIXIN_DM_POLICY").map(String::as_str),
            Some("pairing")
        );
        assert_eq!(
            patch.get("WEIXIN_ACCOUNT_ID").map(String::as_str),
            Some("wx_bot_123456")
        );
    }

    #[test]
    fn weixin_apply_can_reuse_existing_saved_credentials() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let existing = BTreeMap::from([
            ("WEIXIN_ACCOUNT_ID".to_string(), "wx_bot_saved".to_string()),
            ("WEIXIN_TOKEN".to_string(), "token-saved".to_string()),
            ("WEIXIN_DM_POLICY".to_string(), "open".to_string()),
            ("WEIXIN_ALLOW_ALL_USERS".to_string(), "true".to_string()),
        ]);

        let patch = apply_patch_from_input_with_existing(&input, Some(&existing)).unwrap();

        assert_eq!(
            patch.get("WEIXIN_ACCOUNT_ID").map(String::as_str),
            Some("wx_bot_saved")
        );
        assert_eq!(
            patch.get("WEIXIN_TOKEN").map(String::as_str),
            Some("token-saved")
        );
        assert_eq!(
            patch.get("WEIXIN_DM_POLICY").map(String::as_str),
            Some("open")
        );
    }

    #[test]
    fn weixin_saved_credentials_policy_update_preserves_custom_base_url_and_clears_allowlist() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([
                ("WEIXIN_DM_POLICY".to_string(), "pairing".to_string()),
                ("WEIXIN_ALLOW_ALL_USERS".to_string(), "false".to_string()),
                ("WEIXIN_ALLOWED_USERS".to_string(), "".to_string()),
                ("WEIXIN_GROUP_POLICY".to_string(), "disabled".to_string()),
                ("WEIXIN_GROUP_ALLOWED_USERS".to_string(), "".to_string()),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let existing = BTreeMap::from([
            ("WEIXIN_ACCOUNT_ID".to_string(), "wx_bot_saved".to_string()),
            ("WEIXIN_TOKEN".to_string(), "token-saved".to_string()),
            (
                "WEIXIN_BASE_URL".to_string(),
                "https://custom.weixin.internal".to_string(),
            ),
            (
                "WEIXIN_CDN_BASE_URL".to_string(),
                "https://custom.cdn.internal/c2c".to_string(),
            ),
            ("WEIXIN_DM_POLICY".to_string(), "allowlist".to_string()),
            (
                "WEIXIN_ALLOWED_USERS".to_string(),
                "wxid_old_user".to_string(),
            ),
            ("WEIXIN_HOME_CHANNEL".to_string(), "wxid_owner".to_string()),
        ]);

        let patch = apply_patch_from_input_with_existing(&input, Some(&existing)).unwrap();

        assert_eq!(
            patch.get("WEIXIN_ACCOUNT_ID").map(String::as_str),
            Some("wx_bot_saved")
        );
        assert_eq!(
            patch.get("WEIXIN_TOKEN").map(String::as_str),
            Some("token-saved")
        );
        assert_eq!(
            patch.get("WEIXIN_BASE_URL").map(String::as_str),
            Some("https://custom.weixin.internal")
        );
        assert_eq!(
            patch.get("WEIXIN_CDN_BASE_URL").map(String::as_str),
            Some("https://custom.cdn.internal/c2c")
        );
        assert_eq!(
            patch.get("WEIXIN_DM_POLICY").map(String::as_str),
            Some("pairing")
        );
        assert_eq!(
            patch.get("WEIXIN_ALLOWED_USERS").map(String::as_str),
            Some("")
        );
        assert_eq!(
            patch.get("WEIXIN_HOME_CHANNEL").map(String::as_str),
            Some("wxid_owner")
        );
    }

    #[test]
    fn parse_env_ignores_comments() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join(".env");
        fs::write(&path, "# A=B\nGOOD=value\nBAD LINE\n").unwrap();
        let parsed = parse_env(&path).unwrap();
        assert_eq!(parsed.get("GOOD").map(String::as_str), Some("value"));
        assert!(!parsed.contains_key("A"));
    }

    async fn save_weixin(home: &Path, account_id: &str) -> Result<(), AppError> {
        let home = home.to_str().unwrap();
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                account_id: Some(account_id.into()),
                token: Some("test-new-token".into()),
                ..Default::default()
            }),
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.into()),
        };
        verify_and_apply_env_patch(&input, home, "", None, || Ok(home.into())).await?;
        Ok(())
    }

    async fn assert_invalid_weixin_account(account: &str) {
        let tmp = TempDir::new().unwrap();
        let env = tmp.path().join(".env");
        fs::write(&env, "EXISTING=1\n").unwrap();
        let err = save_weixin(tmp.path(), account).await.unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(_)));
        assert!(err.to_string().contains("微信账号 ID"));
        assert!(!err.to_string().contains("test-new-token"));
        assert!(!tmp.path().join(".env.backups").exists());
        assert!(!tmp.path().join("weixin").exists());
        assert_eq!(fs::read(&env).unwrap(), b"EXISTING=1\n");
    }

    #[tokio::test]
    async fn weixin_invalid_account_leaves_env_untouched() {
        for account in ["team/demo", "demo\x07", "demo\t1", "demo\x7f"] {
            assert_invalid_weixin_account(account).await;
        }
    }

    #[tokio::test]
    async fn weixin_rejects_reserved_device_names_before_backup() {
        for account in [
            "CON",
            "nul",
            "Aux.bot",
            "prn.x.y",
            " COM1 ",
            "com9.wx",
            "LPT1",
            "lPt9.json",
        ] {
            assert_invalid_weixin_account(account).await;
        }
    }

    #[tokio::test]
    async fn weixin_uses_the_trimmed_saved_account_for_both_files() {
        let tmp = TempDir::new().unwrap();
        let env = tmp.path().join(".env");
        fs::write(&env, "WEIXIN_ACCOUNT_ID=  com10.test  \n").unwrap();
        save_weixin(tmp.path(), "").await.unwrap();
        assert!(tmp.path().join("weixin/accounts/com10.test.json").is_file());
        assert_eq!(parse_env(&env).unwrap()["WEIXIN_ACCOUNT_ID"], "com10.test");
    }

    #[tokio::test]
    async fn weixin_failed_account_save_restores_or_removes_env() {
        for existing in [true, false] {
            for block_directory in [true, false] {
                let tmp = TempDir::new().unwrap();
                let env = tmp.path().join(".env");
                let original = b"# keep\r\nWEIXIN_TOKEN=test-old-token";
                if existing {
                    fs::write(&env, original).unwrap();
                }
                let accounts = tmp.path().join("weixin/accounts");
                fs::create_dir_all(accounts.parent().unwrap()).unwrap();
                if block_directory {
                    fs::write(&accounts, b"blocked").unwrap();
                } else {
                    // Force the final rename to fail even on machines running as root.
                    fs::create_dir_all(accounts.join("demo.json")).unwrap();
                }
                let err = save_weixin(tmp.path(), "demo").await.unwrap_err();
                assert!(!err.to_string().contains("test-new-token"));
                assert!(!err.to_string().contains("test-old-token"));
                if existing {
                    assert!(fs::read(&env).unwrap() == original);
                } else {
                    assert!(!env.exists());
                }
                if !block_directory {
                    assert_eq!(fs::read_dir(accounts).unwrap().count(), 1);
                }
            }
        }
    }

    #[tokio::test]
    async fn weixin_success_publishes_both_files() {
        let tmp = TempDir::new().unwrap();
        save_weixin(tmp.path(), "demo").await.unwrap();
        let env = parse_env(&tmp.path().join(".env")).unwrap();
        let account: Value = serde_json::from_slice(
            &fs::read(tmp.path().join("weixin/accounts/demo.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(env["WEIXIN_ACCOUNT_ID"], "demo");
        assert_eq!(account["token"], env["WEIXIN_TOKEN"]);
    }

    #[test]
    fn weixin_account_store_rejects_path_segments() {
        let dir = TempDir::new().unwrap();
        let patch = BTreeMap::from([
            ("WEIXIN_ACCOUNT_ID".to_string(), "../escape".to_string()),
            ("WEIXIN_TOKEN".to_string(), "secret".to_string()),
        ]);
        let err =
            stage_weixin_account_store(dir.path().to_str().unwrap(), &patch, None).unwrap_err();
        assert!(err.to_string().contains("微信账号 ID"));
    }

    #[tokio::test]
    async fn weixin_qr_save_decouples_account_user_id_from_home_channel() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        let flow_id = "weixin-decouple-qr-test".to_string();
        {
            FLOWS.lock().unwrap().insert(
                flow_id.clone(),
                FlowState::Weixin(WeixinFlow {
                    qrcode_value: "qr-decouple".to_string(),
                    qrcode_url: Some("https://example.test/qr.png".to_string()),
                    current_base_url: WEIXIN_BASE_URL.to_string(),
                    refresh_count: 0,
                    interval_seconds: 1,
                    expires_at: Instant::now() + Duration::from_secs(60),
                    expires_at_ms: now_ms() + 60_000,
                    credential: Some(WeixinCredential {
                        account_id: "wx_bot_decouple".to_string(),
                        token: "tok-decouple".to_string(),
                        base_url: "https://mock.weixin.test".to_string(),
                        user_id: Some("wxid_owner_decouple".to_string()),
                    }),
                }),
            );
            bind_flow_home(&flow_id, home);
        }
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: Some(flow_id.clone()),
            manual_credentials: None,
            settings: BTreeMap::from([
                ("WEIXIN_DM_POLICY".to_string(), "allowlist".to_string()),
                (
                    "WEIXIN_ALLOWED_USERS".to_string(),
                    WEIXIN_SCANNED_USER_ID_TOKEN.to_string(),
                ),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .unwrap();

        let env = parse_env(&tmp.path().join(".env")).unwrap();
        assert_eq!(
            env.get("WEIXIN_ALLOWED_USERS").map(String::as_str),
            Some("wxid_owner_decouple")
        );
        // QR scan without explicit WEIXIN_HOME_CHANNEL must not write WEIXIN_HOME_CHANNEL
        // just to feed account.json.
        assert_eq!(env.get("WEIXIN_HOME_CHANNEL"), None);
        let account: Value = serde_json::from_slice(
            &fs::read(tmp.path().join("weixin/accounts/wx_bot_decouple.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(account["user_id"], "wxid_owner_decouple");

        FLOWS.lock().unwrap().remove(&flow_id);
        FLOW_HOMES.lock().unwrap().remove(&flow_id);
    }

    #[tokio::test]
    async fn weixin_policy_update_after_clearing_home_channel_preserves_account_user_id() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        // Simulate a profile whose WEIXIN_HOME_CHANNEL was cleared via DELETE /api/messaging/home-channel
        // while account.json still holds the scanned owner's user_id.
        fs::write(
            tmp.path().join(".env"),
            "WEIXIN_ACCOUNT_ID=wx_bot_keep\nWEIXIN_TOKEN=tok-keep\nWEIXIN_DM_POLICY=allowlist\n",
        )
        .unwrap();
        let accounts_dir = tmp.path().join("weixin/accounts");
        fs::create_dir_all(&accounts_dir).unwrap();
        fs::write(
            accounts_dir.join("wx_bot_keep.json"),
            serde_json::json!({
                "token": "tok-keep",
                "base_url": WEIXIN_BASE_URL,
                "user_id": "wxid_owner_keep",
                "saved_at": "1",
            })
            .to_string(),
        )
        .unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([
                ("WEIXIN_DM_POLICY".to_string(), "pairing".to_string()),
                ("WEIXIN_ALLOW_ALL_USERS".to_string(), "false".to_string()),
                ("WEIXIN_ALLOWED_USERS".to_string(), "".to_string()),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .unwrap();

        let env = parse_env(&tmp.path().join(".env")).unwrap();
        assert_eq!(env.get("WEIXIN_HOME_CHANNEL"), None);
        let account: Value =
            serde_json::from_slice(&fs::read(accounts_dir.join("wx_bot_keep.json")).unwrap())
                .unwrap();
        assert_eq!(account["user_id"], "wxid_owner_keep");
    }

    #[tokio::test]
    async fn weixin_explicit_home_channel_does_not_overwrite_account_user_id() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            "WEIXIN_ACCOUNT_ID=wx_bot_home\nWEIXIN_TOKEN=tok-home\n",
        )
        .unwrap();
        let accounts_dir = tmp.path().join("weixin/accounts");
        fs::create_dir_all(&accounts_dir).unwrap();
        fs::write(
            accounts_dir.join("wx_bot_home.json"),
            serde_json::json!({
                "token": "tok-home",
                "base_url": WEIXIN_BASE_URL,
                "user_id": "wxid_real_owner",
                "saved_at": "1",
            })
            .to_string(),
        )
        .unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([
                ("WEIXIN_HOME_CHANNEL".to_string(), "filehelper".to_string()),
                ("WEIXIN_DM_POLICY".to_string(), "pairing".to_string()),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .unwrap();

        let env = parse_env(&tmp.path().join(".env")).unwrap();
        assert_eq!(
            env.get("WEIXIN_HOME_CHANNEL").map(String::as_str),
            Some("filehelper")
        );
        let account: Value =
            serde_json::from_slice(&fs::read(accounts_dir.join("wx_bot_home.json")).unwrap())
                .unwrap();
        assert_eq!(account["user_id"], "wxid_real_owner");
    }

    #[tokio::test]
    async fn weixin_switching_bot_clears_old_credentials_home_allowlist_and_old_account_file() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            concat!(
                "WEIXIN_ACCOUNT_ID=wx_bot_old\n",
                "WEIXIN_TOKEN=tok-old\n",
                "WEIXIN_ALLOWED_USERS=wxid_old_user\n",
                "WEIXIN_ALLOW_ALL_USERS=true\n",
                "WEIXIN_HOME_CHANNEL=wxid_old_home\n",
            ),
        )
        .unwrap();
        let accounts_dir = tmp.path().join("weixin/accounts");
        fs::create_dir_all(&accounts_dir).unwrap();
        fs::write(
            accounts_dir.join("wx_bot_old.json"),
            serde_json::json!({
                "token": "tok-old",
                "base_url": WEIXIN_BASE_URL,
                "user_id": "wxid_old_owner",
                "saved_at": "1",
            })
            .to_string(),
        )
        .unwrap();

        // 1. Switching account_id without providing a new token must be rejected (never pair old token with new bot).
        let incomplete_switch = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                account_id: Some("wx_bot_new".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };
        let err =
            verify_and_apply_env_patch(&incomplete_switch, home, "", None, || Ok(home.to_string()))
                .await
                .unwrap_err();
        assert!(err.to_string().contains("微信令牌"), "{err}");

        // 2. Switching to a new bot with fresh credentials clears old home/allowlist/allow_all and removes old account file.
        let flow_id = "weixin-switch-bot-test".to_string();
        {
            FLOWS.lock().unwrap().insert(
                flow_id.clone(),
                FlowState::Weixin(WeixinFlow {
                    qrcode_value: "qr-new".to_string(),
                    qrcode_url: Some("https://example.test/qr-new.png".to_string()),
                    current_base_url: WEIXIN_BASE_URL.to_string(),
                    refresh_count: 0,
                    interval_seconds: 1,
                    expires_at: Instant::now() + Duration::from_secs(60),
                    expires_at_ms: now_ms() + 60_000,
                    credential: Some(WeixinCredential {
                        account_id: "wx_bot_new".to_string(),
                        token: "tok-new".to_string(),
                        base_url: "https://new.weixin.test".to_string(),
                        user_id: Some("wxid_new_owner".to_string()),
                    }),
                }),
            );
            bind_flow_home(&flow_id, home);
        }
        let switch_input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: Some(flow_id.clone()),
            manual_credentials: None,
            settings: BTreeMap::from([("WEIXIN_DM_POLICY".to_string(), "pairing".to_string())]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        verify_and_apply_env_patch(&switch_input, home, "", None, || Ok(home.to_string()))
            .await
            .unwrap();

        let env = parse_env(&tmp.path().join(".env")).unwrap();
        assert_eq!(
            env.get("WEIXIN_ACCOUNT_ID").map(String::as_str),
            Some("wx_bot_new")
        );
        assert_eq!(env.get("WEIXIN_TOKEN").map(String::as_str), Some("tok-new"));
        assert_eq!(env.get("WEIXIN_HOME_CHANNEL").map(String::as_str), Some(""));
        assert_eq!(
            env.get("WEIXIN_ALLOWED_USERS").map(String::as_str),
            Some("")
        );
        assert_eq!(
            env.get("WEIXIN_ALLOW_ALL_USERS").map(String::as_str),
            Some("")
        );
        assert!(!accounts_dir.join("wx_bot_old.json").exists());
        let new_account: Value =
            serde_json::from_slice(&fs::read(accounts_dir.join("wx_bot_new.json")).unwrap())
                .unwrap();
        assert_eq!(new_account["token"], "tok-new");
        assert_eq!(new_account["user_id"], "wxid_new_owner");

        FLOWS.lock().unwrap().remove(&flow_id);
        FLOW_HOMES.lock().unwrap().remove(&flow_id);
    }

    #[tokio::test]
    #[serial]
    async fn feishu_qr_mock_state_machine_confirms_credentials() {
        clear_im_env_overrides();
        let server = MockServer::start().await;
        Mock::given(method("POST"))
            .and(path(FEISHU_REGISTRATION_PATH))
            .and(body_string_contains("action=init"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "supported_auth_methods": ["client_secret"]
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path(FEISHU_REGISTRATION_PATH))
            .and(body_string_contains("action=begin"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "device_code": "device-1",
                "verification_uri_complete": "https://example.test/scan",
                "interval": 1,
                "expire_in": 600,
                "user_code": "ABC123"
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path(FEISHU_REGISTRATION_PATH))
            .and(body_string_contains("action=poll"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "client_id": "cli_mock_123456",
                "client_secret": "secret-feishu-123456",
                "user_info": { "tenant_brand": "feishu", "open_id": "ou_mock_123456" }
            })))
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path("/open-apis/auth/v3/tenant_access_token/internal"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "tenant_access_token": "tenant-token"
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/open-apis/bot/v3/info"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "code": 0,
                "bot": { "app_name": "Hermes Bot", "open_id": "ou_bot_123456" }
            })))
            .mount(&server)
            .await;
        std::env::set_var("HERMES_IM_ONBOARDING_FEISHU_ACCOUNTS_URL", server.uri());
        std::env::set_var("HERMES_IM_ONBOARDING_FEISHU_OPEN_URL", server.uri());

        let flow = begin_feishu(&ImOnboardingBeginInput {
            platform: ImPlatform::Feishu,
            domain: Some("feishu".to_string()),
            bot_type: None,
        })
        .await
        .unwrap();
        let result = poll_feishu(&flow.flow_id).await.unwrap();

        assert_eq!(result.status, "confirmed");
        let credential = result.credential_summary.expect("credential summary");
        assert_eq!(credential.bot_name.as_deref(), Some("Hermes Bot"));
        let app_secret = credential.app_secret.expect("redacted app secret");
        assert!(app_secret.is_set);
        assert!(!app_secret.redacted_value.unwrap().contains("secret-feishu"));

        clear_im_env_overrides();
    }

    #[tokio::test]
    #[serial]
    async fn weixin_qr_mock_state_machine_confirms_credentials() {
        clear_im_env_overrides();
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/ilink/bot/get_bot_qrcode"))
            .and(query_param("bot_type", "3"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "qrcode": "qr-one",
                "qrcode_img_content": "https://example.test/qr.png"
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/ilink/bot/get_qrcode_status"))
            .and(query_param("qrcode", "qr-one"))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "status": "confirmed",
                "ilink_bot_id": "bot_123456",
                "bot_token": "token-weixin-123456",
                "baseurl": "https://mock.weixin.test",
                "ilink_user_id": "wxid_mock"
            })))
            .mount(&server)
            .await;
        std::env::set_var("HERMES_IM_ONBOARDING_WEIXIN_BASE_URL", server.uri());

        let flow = begin_weixin(&ImOnboardingBeginInput {
            platform: ImPlatform::Weixin,
            domain: None,
            bot_type: None,
        })
        .await
        .unwrap();
        let result = poll_weixin(&flow.flow_id).await.unwrap();

        assert_eq!(result.status, "confirmed");
        let credential = result.credential_summary.expect("credential summary");
        assert_eq!(
            credential.base_url.as_deref(),
            Some("https://mock.weixin.test")
        );
        let token = credential.token.expect("redacted token");
        assert!(token.is_set);
        assert!(!token.redacted_value.unwrap().contains("token-weixin"));

        clear_im_env_overrides();
    }

    // ── Dingtalk ────────────────────────────────────────────────────────

    #[test]
    fn dingtalk_apply_patch_populates_credentials() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Dingtalk,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                client_id: Some("dingtalk-client-id-123".to_string()),
                client_secret: Some("dingtalk-client-secret-456".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let patch = apply_patch_from_input(&input).unwrap();
        assert_eq!(
            patch.get("DINGTALK_CLIENT_ID").map(String::as_str),
            Some("dingtalk-client-id-123")
        );
        assert_eq!(
            patch.get("DINGTALK_CLIENT_SECRET").map(String::as_str),
            Some("dingtalk-client-secret-456")
        );
    }

    #[test]
    fn dingtalk_apply_patch_rejects_empty_client_id() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Dingtalk,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                client_id: Some("   ".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let err = apply_patch_from_input(&input).unwrap_err();
        assert!(
            err.to_string().contains("钉钉应用 ID"),
            "should reject empty client_id: {}",
            err
        );
    }

    #[test]
    fn dingtalk_apply_patch_rejects_missing_client_id() {
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Dingtalk,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::new(),
            restart_gateway: Some(false),
            expected_hermes_home: None,
        };
        let err = apply_patch_from_input(&input).unwrap_err();
        assert!(
            err.to_string().contains("钉钉应用 ID"),
            "should reject missing client_id: {}",
            err
        );
    }

    #[tokio::test]
    async fn verify_and_apply_rejects_flow_bound_to_another_profile_even_if_expected_home_matches_current(
    ) {
        let home_a = TempDir::new().unwrap();
        let home_b = TempDir::new().unwrap();
        let home_a_str = home_a.path().to_string_lossy().to_string();
        let home_b_str = home_b.path().to_string_lossy().to_string();
        let flow_id = "feishu-cross-profile-flow-test".to_string();
        {
            FLOWS.lock().unwrap().insert(
                flow_id.clone(),
                FlowState::Feishu(FeishuFlow {
                    device_code: "dev-a".to_string(),
                    domain: "feishu".to_string(),
                    interval_seconds: 5,
                    expires_at: Instant::now() + Duration::from_secs(600),
                    expires_at_ms: expires_at_ms_from(Duration::from_secs(600)),
                    credential: Some(FeishuCredential {
                        app_id: "cli_profile_a".to_string(),
                        app_secret: "secret_profile_a".to_string(),
                        domain: "feishu".to_string(),
                        open_id: Some("ou_profile_a".to_string()),
                        bot_name: Some("Bot A".to_string()),
                        bot_open_id: None,
                    }),
                }),
            );
            bind_flow_home(&flow_id, &home_a_str);
        }

        // Simulate a buggy or raced caller on Profile B submitting Profile A's
        // flow_id together with expected_hermes_home = B while current home is B.
        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Feishu,
            flow_id: Some(flow_id.clone()),
            manual_credentials: None,
            settings: BTreeMap::from([("FEISHU_ALLOW_ALL_USERS".to_string(), "false".to_string())]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home_b_str.clone()),
        };

        let err =
            verify_and_apply_env_patch(&input, &home_b_str, "", None, || Ok(home_b_str.clone()))
                .await
                .expect_err("flow created on Profile A must be rejected on Profile B");
        assert!(
            err.to_string().contains("属于其他档案"),
            "unexpected error: {err}"
        );
        assert!(
            !home_b.path().join(".env").exists(),
            "Profile B .env must not be written by Profile A's flow"
        );

        FLOWS.lock().unwrap().remove(&flow_id);
        FLOW_HOMES.lock().unwrap().remove(&flow_id);
    }

    #[tokio::test]
    async fn remote_mode_rejects_im_onboarding_before_touching_local_env() {
        let home = TempDir::new().unwrap();
        let home_str = home.path().to_string_lossy().to_string();
        let env_file = home.path().join(".env");
        fs::write(&env_file, "ORIGINAL=keep\n").unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                account_id: Some("wx_remote_test".to_string()),
                token: Some("tok_remote_test".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::from([("WEIXIN_DM_POLICY".to_string(), "open".to_string())]),
            restart_gateway: Some(true),
            expected_hermes_home: Some(home_str.clone()),
        };

        let err = verify_and_apply_env_patch_in_mode(
            &input,
            &home_str,
            wecom::Gateway::Offline,
            crate::connection::ConnectionMode::Remote,
            || Ok(home_str.clone()),
            || Ok(crate::connection::ConnectionMode::Remote),
        )
        .await
        .expect_err("Remote mode must reject IM onboarding writes to local disk");

        assert!(
            err.to_string().contains("远程"),
            "error should clearly mention remote mode: {err}"
        );
        assert_eq!(
            fs::read_to_string(&env_file).unwrap(),
            "ORIGINAL=keep\n",
            "local .env must stay untouched in Remote mode"
        );
        assert!(
            !home.path().join("weixin").exists(),
            "local weixin account store must not be created in Remote mode"
        );
        assert!(
            !home.path().join(".env.backups").exists(),
            "local .env backup must not be created in Remote mode"
        );
    }

    #[test]
    fn feishu_state_populates_plain_connection_mode_while_redacting_preview() {
        let dir = TempDir::new().unwrap();
        for mode in ["websocket", "webhook"] {
            fs::write(
                dir.path().join(".env"),
                format!("FEISHU_CONNECTION_MODE={mode}\nFEISHU_APP_SECRET=top-secret\n"),
            )
            .unwrap();
            let state = state_snapshot(ImPlatform::Feishu, dir.path().to_str().unwrap(), "default")
                .unwrap();
            let entry = &state.configured["FEISHU_CONNECTION_MODE"];
            assert!(entry.is_set);
            assert_eq!(entry.value.as_deref(), Some(mode));
            // Preview remains redacted, proving why frontend must read `.value`.
            assert_ne!(entry.redacted_value.as_deref(), Some(mode));
        }
    }

    #[tokio::test]
    async fn weixin_settings_only_account_change_cannot_inherit_old_token() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            "WEIXIN_ACCOUNT_ID=wx_old_bot\nWEIXIN_TOKEN=tok-old-secret\nWEIXIN_DM_POLICY=pairing\n",
        )
        .unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([("WEIXIN_ACCOUNT_ID".to_string(), "wx_new_bot".to_string())]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        let err = verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .expect_err(
                "changing WEIXIN_ACCOUNT_ID via settings alone must never inherit old token",
            );
        assert!(err.to_string().contains("微信令牌"), "{err}");
    }

    #[tokio::test]
    async fn weixin_quoted_account_id_preserves_canonical_file_on_policy_save() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            "WEIXIN_ACCOUNT_ID=\"wx_quoted_bot\"\nWEIXIN_TOKEN=\"tok-quoted\"\nWEIXIN_DM_POLICY=\"allowlist\"\n",
        )
        .unwrap();
        let accounts_dir = tmp.path().join("weixin/accounts");
        fs::create_dir_all(&accounts_dir).unwrap();
        fs::write(
            accounts_dir.join("wx_quoted_bot.json"),
            serde_json::json!({
                "token": "tok-quoted",
                "base_url": WEIXIN_BASE_URL,
                "user_id": "wxid_quoted_owner",
                "saved_at": "1",
            })
            .to_string(),
        )
        .unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([
                ("WEIXIN_DM_POLICY".to_string(), "pairing".to_string()),
                ("WEIXIN_ALLOW_ALL_USERS".to_string(), "false".to_string()),
                ("WEIXIN_ALLOWED_USERS".to_string(), "".to_string()),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .unwrap();

        assert!(
            accounts_dir.join("wx_quoted_bot.json").exists(),
            "canonical wx_quoted_bot.json must remain on disk"
        );
        assert!(
            !accounts_dir.join("\"wx_quoted_bot\".json").exists(),
            "must never write literal-quote filename"
        );
        let account: Value =
            serde_json::from_slice(&fs::read(accounts_dir.join("wx_quoted_bot.json")).unwrap())
                .unwrap();
        assert_eq!(account["user_id"], "wxid_quoted_owner");
        assert_eq!(account["token"], "tok-quoted");
    }

    #[tokio::test]
    async fn weixin_case_only_account_switch_preserves_newly_written_account_file() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            "WEIXIN_ACCOUNT_ID=Bot\nWEIXIN_TOKEN=tok-old\n",
        )
        .unwrap();
        let accounts_dir = tmp.path().join("weixin/accounts");
        fs::create_dir_all(&accounts_dir).unwrap();
        fs::write(
            accounts_dir.join("Bot.json"),
            serde_json::json!({
                "token": "tok-old",
                "base_url": WEIXIN_BASE_URL,
                "user_id": "wxid_old",
                "saved_at": "1",
            })
            .to_string(),
        )
        .unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                account_id: Some("bot".to_string()),
                token: Some("tok-new".to_string()),
                user_id: Some("wxid_new".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::from([("WEIXIN_DM_POLICY".to_string(), "pairing".to_string())]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .unwrap();

        let new_file = accounts_dir.join("bot.json");
        assert!(
            new_file.exists(),
            "case-only switch Bot -> bot must not delete newly persisted account file"
        );
        let account: Value = serde_json::from_slice(&fs::read(&new_file).unwrap()).unwrap();
        assert_eq!(account["token"], "tok-new");
        assert_eq!(account["user_id"], "wxid_new");
    }

    #[tokio::test]
    async fn feishu_accepts_quoted_connection_mode_on_saved_policy_update() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            concat!(
                "FEISHU_APP_ID=\"cli_quoted_1\"\n",
                "FEISHU_APP_SECRET=\"sec_quoted_1\"\n",
                "FEISHU_CONNECTION_MODE=\"webhook\"\n",
                "FEISHU_VERIFICATION_TOKEN=\"vt_quoted_1\"\n",
                "FEISHU_GROUP_POLICY=\"disabled\"\n",
            ),
        )
        .unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Feishu,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([
                ("FEISHU_ALLOW_ALL_USERS".to_string(), "false".to_string()),
                ("FEISHU_GROUP_POLICY".to_string(), "open".to_string()),
            ]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        let (_, _, patch) =
            verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
                .await
                .expect("quoted FEISHU_CONNECTION_MODE=\"webhook\" must be accepted");
        assert_eq!(
            patch.get("FEISHU_CONNECTION_MODE").map(String::as_str),
            Some("webhook")
        );
        assert_eq!(
            patch.get("FEISHU_GROUP_POLICY").map(String::as_str),
            Some("open")
        );
    }

    #[tokio::test]
    async fn weixin_quoted_account_id_state_fingerprint_matches_canonical_written_fingerprint() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        fs::write(
            tmp.path().join(".env"),
            "WEIXIN_ACCOUNT_ID=\"samebot\"\nWEIXIN_TOKEN=\"tok-same\"\n",
        )
        .unwrap();

        let before = state_snapshot(ImPlatform::Weixin, home, "default").unwrap();
        let before_fp = before
            .configured
            .get("WEIXIN_ACCOUNT_ID")
            .and_then(|v| v.fingerprint.clone())
            .expect("before fingerprint");

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: Some(ImManualCredentials {
                account_id: Some("samebot".to_string()),
                token: Some("tok-same-2".to_string()),
                ..Default::default()
            }),
            settings: BTreeMap::from([("WEIXIN_DM_POLICY".to_string(), "pairing".to_string())]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        let (_, _, patch) =
            verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
                .await
                .unwrap();
        let written_fp = redacted(patch.get("WEIXIN_ACCOUNT_ID").map(String::as_str), false)
            .fingerprint
            .expect("written fingerprint");

        assert_eq!(
            before_fp, written_fp,
            "quoted WEIXIN_ACCOUNT_ID=\"samebot\" must produce the same canonical fingerprint as unquoted samebot"
        );
    }

    #[tokio::test]
    async fn weixin_orphan_token_without_existing_account_id_cannot_be_inherited_via_settings() {
        let tmp = TempDir::new().unwrap();
        let home = tmp.path().to_str().unwrap();
        // Orphan WEIXIN_TOKEN without any WEIXIN_ACCOUNT_ID in .env:
        fs::write(tmp.path().join(".env"), "WEIXIN_TOKEN=orphan-secret-tok\n").unwrap();

        let input = ImOnboardingApplyInput {
            platform: ImPlatform::Weixin,
            flow_id: None,
            manual_credentials: None,
            settings: BTreeMap::from([(
                "WEIXIN_ACCOUNT_ID".to_string(),
                "wx_orphan_target".to_string(),
            )]),
            restart_gateway: Some(false),
            expected_hermes_home: Some(home.to_string()),
        };

        let err = verify_and_apply_env_patch(&input, home, "", None, || Ok(home.to_string()))
            .await
            .expect_err(
                "orphan WEIXIN_TOKEN without proven matching account ID must never be inherited",
            );
        assert!(err.to_string().contains("微信令牌"), "{err}");
    }
}

#[cfg(test)]
mod plain_setting_tests {
    use super::*;

    #[test]
    fn group_policy_is_read_back_but_ids_and_secrets_stay_redacted() {
        let mut env = BTreeMap::new();
        env.insert("FEISHU_GROUP_POLICY".to_string(), "open".to_string());
        env.insert(
            "FEISHU_ALLOWED_USERS".to_string(),
            "ou_1234567890abcdef".to_string(),
        );
        env.insert("FEISHU_APP_SECRET".to_string(), "secret-abcdef".to_string());
        let configured = configured_for(ImPlatform::Feishu, &env);
        assert_eq!(
            configured["FEISHU_GROUP_POLICY"].value.as_deref(),
            Some("open")
        );
        assert_eq!(configured["FEISHU_ALLOWED_USERS"].value, None);
        assert_eq!(configured["FEISHU_APP_SECRET"].value, None);
        let json = serde_json::to_value(&configured["FEISHU_APP_SECRET"]).unwrap();
        assert!(json.get("value").is_none());
    }
}
