//! QQ 机器人扫码接入：`create_bind_task → poll_bind_result`（AES-256-GCM 内存解密），
//! 保存前按需执行两步无状态 HTTP 预检（`getAppAccessToken` + `/gateway`）。
//!
//! 随机 AES-256 密钥与解密后的 `QQ_CLIENT_SECRET` 只留在本进程内存里：不返回给前端、
//! 不写日志，错误信息和 `Debug` 输出里也没有。

use super::*;
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::Engine as _;
use std::fmt;

const QQ_PORTAL_BASE: &str = "https://q.qq.com";
const QQ_AUTH_URL: &str = "https://bots.qq.com/app/getAppAccessToken";
const QQ_API_BASE: &str = "https://api.sgroup.qq.com";
const ONBOARD_CREATE_PATH: &str = "/lite/create_bind_task";
const ONBOARD_POLL_PATH: &str = "/lite/poll_bind_result";
const QR_URL_PREFIX: &str = "https://q.qq.com/qqbot/openclaw/connect.html?task_id=";
const QR_URL_SUFFIX: &str = "&_wv=2&source=hermes";
const USER_AGENT: &str = "QQBotAdapter/1.1.0 (HermesDesktop)";
const DEFAULT_POLL_INTERVAL_SECS: u64 = 2;
const DEFAULT_QR_TTL_SECS: u64 = 300;

const BIND_STATUS_NONE: i64 = 0;
const BIND_STATUS_PENDING: i64 = 1;
const BIND_STATUS_COMPLETED: i64 = 2;
const BIND_STATUS_EXPIRED: i64 = 3;

const NETWORK_ERROR: &str = "连不上 QQ 开放平台，请检查网络或代理后重试。";

#[derive(Clone)]
pub(super) struct QqFlow {
    task_id: String,
    /// 32 字节 AES-256 密钥，仅留在 Rust 进程内存，永不返回前端或写入日志。
    aes_key: [u8; 32],
    interval_seconds: u64,
    expires_at: Instant,
    expires_at_ms: u64,
    credential: Option<QqCredential>,
}

#[derive(Clone)]
struct QqCredential {
    app_id: String,
    client_secret: String,
    /// 扫码人 OpenID；有效时自动加入/合并进 `QQ_ALLOWED_USERS`。
    user_openid: Option<String>,
}

impl fmt::Debug for QqFlow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("QqFlow")
            .field("has_credential", &self.credential.is_some())
            .finish_non_exhaustive()
    }
}

fn portal_base() -> String {
    base_from_env("HERMES_IM_ONBOARDING_QQ_PORTAL_URL", QQ_PORTAL_BASE)
}

fn auth_url() -> String {
    if let Ok(override_url) = std::env::var("HERMES_IM_ONBOARDING_QQ_AUTH_URL") {
        let trimmed = override_url.trim().trim_end_matches('/');
        if !trimmed.is_empty() {
            if let Ok(parsed) = Url::parse(trimmed) {
                if parsed.path().is_empty() || parsed.path() == "/" {
                    return format!("{trimmed}/app/getAppAccessToken");
                }
            }
            return trimmed.to_string();
        }
    }
    QQ_AUTH_URL.to_string()
}

fn gateway_url() -> String {
    let base = base_from_env("HERMES_IM_ONBOARDING_QQ_API_URL", QQ_API_BASE);
    if base.ends_with("/gateway") {
        base
    } else {
        format!("{base}/gateway")
    }
}

fn generate_bind_key() -> Result<([u8; 32], String), AppError> {
    let mut key = [0u8; 32];
    getrandom::fill(&mut key)
        .map_err(|_| AppError::Internal("无法生成安全加密密钥，请稍后重试。".to_string()))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(key);
    Ok((key, encoded))
}

/// 在 Rust 内存中用 AES-256-GCM 解密 `bot_encrypt_secret`：
/// base64(`IV(12) || ciphertext || tag(16)`)，无附加认证数据（AAD），UTF-8 解码。
pub(super) fn decrypt_secret(encrypted_base64: &str, key: &[u8; 32]) -> Result<String, AppError> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(encrypted_base64.trim())
        .map_err(|_| {
            log::warn!("[im-onboarding] QQ 扫码凭据解密失败：base64 格式无效");
            AppError::Internal(
                "QQ 返回的加密密钥格式异常，请重新扫码或在下方手动填写。".to_string(),
            )
        })?;
    // 12-byte IV + 16-byte GCM authentication tag.
    if raw.len() < 28 {
        log::warn!("[im-onboarding] QQ 扫码凭据解密失败：密文长度不足");
        return Err(AppError::Internal(
            "QQ 返回的加密密钥不完整，请重新扫码或在下方手动填写。".to_string(),
        ));
    }
    let cipher = Aes256Gcm::new(key.into());
    let nonce_bytes: [u8; 12] = raw[..12]
        .try_into()
        .map_err(|_| AppError::Internal("QQ 扫码凭据解密失败，请重新扫码。".to_string()))?;
    let nonce = Nonce::from(nonce_bytes);
    let plaintext = cipher.decrypt(&nonce, &raw[12..]).map_err(|_| {
        log::warn!("[im-onboarding] QQ 扫码凭据 AES-256-GCM 解密校验未通过");
        AppError::Internal("QQ 扫码凭据解密失败，请重新扫码或在下方手动填写。".to_string())
    })?;
    let secret = String::from_utf8(plaintext).map_err(|_| {
        log::warn!("[im-onboarding] QQ 扫码凭据解密结果非有效 UTF-8");
        AppError::Internal("QQ 扫码凭据内容异常，请重新扫码或在下方手动填写。".to_string())
    })?;
    let trimmed = secret.trim().to_string();
    if trimmed.is_empty() {
        return Err(AppError::Internal(
            "QQ 扫码解密后未获取到有效 AppSecret，请重新扫码或在下方手动填写。".to_string(),
        ));
    }
    Ok(trimmed)
}

fn json_retcode(value: &Value) -> Option<i64> {
    value.get("retcode").and_then(Value::as_i64)
}

fn json_id_text(value: &Value, key: &str) -> Option<String> {
    match value.get(key) {
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

/// 扫码人 OpenID 会写入逗号分隔的 `QQ_ALLOWED_USERS`，`*` 在其中代表放开所有人，
/// 因此过滤掉空白、控制字符、逗号和 `*`。
fn valid_openid(id: String) -> Option<String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let bad = |c: char| c.is_whitespace() || c.is_control() || matches!(c, ',' | '，' | '*');
    (!trimmed.contains(bad)).then(|| trimmed.to_string())
}

fn build_connect_url(task_id: &str) -> String {
    format!(
        "{QR_URL_PREFIX}{}{QR_URL_SUFFIX}",
        urlencoding::encode(task_id)
    )
}

/// 向 `q.qq.com/lite/*` 发 POST。`q.qq.com` 要求带 `Accept: application/json`，
/// 否则会返回防爬 JS 挑战页。
async fn portal_post(path: &str, body: &Value, step: &str) -> Result<Value, AppError> {
    let url = format!("{}{path}", portal_base());
    let failed = |reason: &str| {
        log::warn!("[im-onboarding] QQ 扫码接口 {step} 失败：{reason}");
        AppError::Internal(NETWORK_ERROR.to_string())
    };
    let res = http()?
        .post(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .json(body)
        .send()
        .await
        .map_err(|err| {
            failed(if err.is_timeout() {
                "超时"
            } else {
                "网络错误"
            })
        })?;
    let status = res.status();
    if status.is_server_error() || status.as_u16() == 429 {
        return Err(failed(&format!("HTTP {status}")));
    }
    res.json::<Value>()
        .await
        .map_err(|_| failed("返回内容无法解析"))
}

fn begin_error(value: &Value) -> AppError {
    match json_retcode(value) {
        Some(code) if code != 0 => {
            log::warn!("[im-onboarding] QQ 开放平台没有给出扫码任务：retcode={code}");
            AppError::Internal(format!(
                "QQ 开放平台没有给出二维码（错误码 {code}），请重新点“开始扫码”，或在下方展开手动填写。"
            ))
        }
        _ => {
            log::warn!("[im-onboarding] QQ 开放平台返回的扫码任务缺少 task_id");
            AppError::Internal(
                "QQ 开放平台没有返回有效的二维码信息，请重新点“开始扫码”，或在下方展开手动填写。"
                    .to_string(),
            )
        }
    }
}

pub(super) async fn begin() -> Result<ImOnboardingBeginResult, AppError> {
    let (aes_key, key_base64) = generate_bind_key()?;
    let res = portal_post(
        ONBOARD_CREATE_PATH,
        &serde_json::json!({ "key": key_base64 }),
        "create_bind_task",
    )
    .await?;
    if json_retcode(&res) != Some(0) {
        return Err(begin_error(&res));
    }
    let data = res.get("data").unwrap_or(&Value::Null);
    let Some(task_id) = json_text(data, "task_id") else {
        return Err(begin_error(&res));
    };

    let qr_url = build_connect_url(&task_id);
    let timeout = Duration::from_secs(DEFAULT_QR_TTL_SECS);
    let expires_at_ms = expires_at_ms_from(timeout);
    let flow_id = new_flow_id(ImPlatform::Qqbot);
    let flow = QqFlow {
        task_id,
        aes_key,
        interval_seconds: DEFAULT_POLL_INTERVAL_SECS,
        expires_at: Instant::now() + timeout,
        expires_at_ms,
        credential: None,
    };
    FLOWS
        .lock()?
        .insert(flow_id.clone(), FlowState::Qqbot(flow));

    Ok(ImOnboardingBeginResult {
        flow_id,
        platform: ImPlatform::Qqbot.as_str().to_string(),
        status: "pending".to_string(),
        qr_url: Some(qr_url.clone()),
        qr_scan_data: Some(qr_url),
        user_code: None,
        interval_seconds: DEFAULT_POLL_INTERVAL_SECS,
        expires_at_ms,
        message: Some("用手机 QQ 扫码并确认绑定机器人。二维码过期后可点击刷新。".to_string()),
    })
}

fn summary(value: &QqCredential) -> CredentialSummary {
    CredentialSummary {
        app_id: Some(redacted(Some(&value.app_id), false)),
        app_secret: Some(redacted(Some(&value.client_secret), true)),
        open_id: value
            .user_openid
            .as_deref()
            .map(|id| redacted(Some(id), false)),
        ..Default::default()
    }
}

fn update_flow(flow_id: &str, edit: impl FnOnce(&mut QqFlow)) -> Result<(), AppError> {
    if let Some(FlowState::Qqbot(flow)) = FLOWS.lock()?.get_mut(flow_id) {
        edit(flow);
    }
    Ok(())
}

pub(super) async fn poll(flow_id: &str) -> Result<ImOnboardingPollResult, AppError> {
    let flow = match FLOWS.lock()?.get(flow_id) {
        Some(FlowState::Qqbot(flow)) => flow.clone(),
        _ => {
            return Err(AppError::Internal(
                "这个二维码已经失效，请重新生成。".to_string(),
            ))
        }
    };
    let result =
        |status: &str, message: String, credential: Option<&QqCredential>| ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Qqbot.as_str().to_string(),
            status: status.to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: credential.map(summary),
            message: Some(message),
        };
    let confirmed = |credential: &QqCredential| {
        result(
            "confirmed",
            "QQ 机器人已扫码确认，正在校验并保存。".to_string(),
            Some(credential),
        )
    };
    if let Some(credential) = &flow.credential {
        return Ok(confirmed(credential));
    }
    if Instant::now() > flow.expires_at {
        return Ok(result(
            "expired",
            "二维码已过期，请点击“重新扫码”刷新。".to_string(),
            None,
        ));
    }

    let res = portal_post(
        ONBOARD_POLL_PATH,
        &serde_json::json!({ "task_id": flow.task_id }),
        "poll_bind_result",
    )
    .await?;
    if json_retcode(&res) != Some(0) {
        let code = json_retcode(&res).unwrap_or(-1);
        log::warn!("[im-onboarding] QQ 扫码结果查询失败：retcode={code}");
        return Ok(result(
            "failed",
            format!("QQ 开放平台返回了错误（错误码 {code}），请重新扫码或在下方手动填写。"),
            None,
        ));
    }

    let data = res.get("data").unwrap_or(&Value::Null);
    let bind_status = data
        .get("status")
        .and_then(Value::as_i64)
        .unwrap_or(BIND_STATUS_NONE);
    match bind_status {
        BIND_STATUS_COMPLETED => {
            let app_id = json_id_text(data, "bot_appid");
            let encrypted_secret = json_text(data, "bot_encrypt_secret");
            let (Some(app_id), Some(encrypted_secret)) = (app_id, encrypted_secret) else {
                return Ok(result(
                    "failed",
                    "QQ 提示扫码成功，但没有返回完整的机器人凭据。请重新扫码，或在下方展开手动填写。"
                        .to_string(),
                    None,
                ));
            };
            let client_secret = match decrypt_secret(&encrypted_secret, &flow.aes_key) {
                Ok(secret) => secret,
                Err(err) => return Ok(result("failed", err.to_string(), None)),
            };
            let user_openid = json_text(data, "user_openid").and_then(valid_openid);
            let credential = QqCredential {
                app_id,
                client_secret,
                user_openid,
            };
            let done = confirmed(&credential);
            update_flow(flow_id, |flow| flow.credential = Some(credential))?;
            Ok(done)
        }
        BIND_STATUS_EXPIRED => Ok(result(
            "expired",
            "二维码已过期，请点击“重新扫码”刷新。".to_string(),
            None,
        )),
        BIND_STATUS_NONE | BIND_STATUS_PENDING => Ok(result(
            "pending",
            "等待扫码，请用手机 QQ 扫描二维码并在手机上确认绑定。".to_string(),
            None,
        )),
        _ => Ok(result(
            "pending",
            "等待扫码确认，请在手机 QQ 上继续完成绑定。".to_string(),
            None,
        )),
    }
}

fn read_env_value<'a>(map: &'a BTreeMap<String, String>, key: &str) -> &'a str {
    map.get(key)
        .map(|value| unquoted(dotenv_value(value)))
        .unwrap_or_default()
}

/// 把扫码结果或手填的 AppID / AppSecret 变成要写入 `.env` 的配置。
///
/// - 换了机器人（`QQ_APP_ID` 变了）时清空旧 `QQ_ALLOWED_USERS` / `QQ_ALLOW_ALL_USERS`
///   / `QQ_HOME_CHANNEL` / `QQBOT_HOME_CHANNEL`，并且绝不把旧密钥配给新机器人；
/// - 扫码拿到 `user_openid` 时自动写入/合并进 `QQ_ALLOWED_USERS`（让扫码人立即可用，
///   陌生人仍走 `QQ_DM_POLICY=pairing` 审批），且绝不覆盖已有非空 `QQ_HOME_CHANNEL`；
/// - `QQ_GROUP_POLICY` 默认 `"pairing"`，未切换机器人时保留已有有效值，支持页面显式切换。
pub(super) fn fill_patch(
    input: &ImOnboardingApplyInput,
    existing_env: Option<&BTreeMap<String, String>>,
    patch: &mut BTreeMap<String, String>,
) -> Result<(), AppError> {
    let raw = |key: &str| {
        existing_env
            .and_then(|env| env.get(key))
            .map(|value| value.trim())
            .unwrap_or_default()
    };
    let saved = |key: &str| unquoted(dotenv_value(raw(key))).to_string();
    let scanned = match &input.flow_id {
        Some(flow_id) => match FLOWS.lock()?.get(flow_id) {
            Some(FlowState::Qqbot(flow)) => flow.credential.clone(),
            _ => None,
        },
        None => None,
    };
    let manual = |pick: fn(&ImManualCredentials) -> &Option<String>| {
        input
            .manual_credentials
            .as_ref()
            .and_then(|value| pick(value).as_deref())
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string)
    };
    let user_openid = scanned.as_ref().and_then(|value| value.user_openid.clone());
    let (app_id, client_secret) = match scanned {
        Some(value) => (Some(value.app_id), Some(value.client_secret)),
        None => (
            manual(|value| &value.app_id).or_else(|| manual(|value| &value.client_id)),
            manual(|value| &value.app_secret).or_else(|| manual(|value| &value.client_secret)),
        ),
    };

    let existing_app_id = saved("QQ_APP_ID");
    let new_bot = app_id.as_ref().is_some_and(|id| *id != existing_app_id);
    for (key, value) in [("QQ_APP_ID", app_id), ("QQ_CLIENT_SECRET", client_secret)] {
        // 只补没换机器人时缺的那一半，新机器人不能配旧密钥。
        let value = value.or_else(|| (!new_bot).then(|| raw(key).to_string()));
        patch.insert(key.to_string(), value.unwrap_or_default());
    }

    // 私聊默认走配对审批：扫码人通过 QQ_ALLOWED_USERS 立即可用，陌生人走配对。
    patch.insert("QQ_DM_POLICY".to_string(), "pairing".to_string());

    // 群聊策略：显式传入时按传入值标准化；未换机器人时保留已有有效值；否则默认 pairing。
    let requested_group_policy = patch
        .get("QQ_GROUP_POLICY")
        .map(|value| unquoted(dotenv_value(value)).to_ascii_lowercase())
        .filter(|value| !value.is_empty());
    let existing_group_policy = saved("QQ_GROUP_POLICY").to_ascii_lowercase();
    let valid_existing_group_policy = matches!(
        existing_group_policy.as_str(),
        "open" | "allowlist" | "pairing" | "disabled"
    )
    .then_some(existing_group_policy);
    let group_policy = match requested_group_policy {
        Some(policy) => policy,
        None if !new_bot => valid_existing_group_policy.unwrap_or_else(|| "pairing".to_string()),
        None => "pairing".to_string(),
    };
    patch.insert("QQ_GROUP_POLICY".to_string(), group_policy);

    if new_bot {
        if let Some(openid) = user_openid {
            patch.insert("QQ_ALLOWED_USERS".to_string(), openid);
        } else if !raw("QQ_ALLOWED_USERS").is_empty() {
            patch.insert("QQ_ALLOWED_USERS".to_string(), String::new());
        }
        for key in [
            "QQ_ALLOW_ALL_USERS",
            "QQ_HOME_CHANNEL",
            "QQBOT_HOME_CHANNEL",
        ] {
            if !raw(key).is_empty() {
                patch.insert(key.to_string(), String::new());
            }
        }
    } else if let Some(openid) = user_openid {
        let allowed = saved("QQ_ALLOWED_USERS");
        if !allowed.split(',').any(|item| item.trim() == openid) {
            let joined = if allowed.is_empty() {
                openid
            } else {
                format!("{allowed},{openid}")
            };
            let old = raw("QQ_ALLOWED_USERS");
            let quote = if old.len() >= allowed.len() {
                let candidate = &old[..(old.len() - allowed.len()) / 2];
                if matches!(candidate, "\"" | "'") {
                    candidate
                } else {
                    ""
                }
            } else {
                ""
            };
            patch.insert(
                "QQ_ALLOWED_USERS".to_string(),
                format!("{quote}{joined}{quote}"),
            );
        }
    }
    Ok(())
}

/// 判断待写入的 `QQ_APP_ID` / `QQ_CLIENT_SECRET` 相对当前 `.env` 是否发生了变化（或尚未配置）。
/// 仅切换 `QQ_GROUP_POLICY` 时返回 `false`，跳过无意义外网预检。
pub(super) fn credentials_changed(
    existing_env: &BTreeMap<String, String>,
    patch: &BTreeMap<String, String>,
) -> bool {
    let (old_id, old_secret) = (
        read_env_value(existing_env, "QQ_APP_ID"),
        read_env_value(existing_env, "QQ_CLIENT_SECRET"),
    );
    let (new_id, new_secret) = (
        read_env_value(patch, "QQ_APP_ID"),
        read_env_value(patch, "QQ_CLIENT_SECRET"),
    );
    old_id.is_empty() || old_secret.is_empty() || new_id != old_id || new_secret != old_secret
}

fn body_code(body: &Value) -> Option<i64> {
    body.get("code")
        .or_else(|| body.get("retcode"))
        .and_then(Value::as_i64)
}

fn body_msg_lower(body: &Value) -> String {
    body.get("message")
        .or_else(|| body.get("msg"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn looks_like_ip_whitelist_error(code: Option<i64>, msg_lower: &str) -> bool {
    code == Some(11298)
        || msg_lower.contains("whitelist")
        || msg_lower.contains("white list")
        || msg_lower.contains("白名单")
        || (msg_lower.contains("ip")
            && (msg_lower.contains("not allow")
                || msg_lower.contains("illegal")
                || msg_lower.contains("forbidden")
                || msg_lower.contains("limit")
                || msg_lower.contains("denied")))
}

fn looks_like_bot_banned_error(code: Option<i64>, msg_lower: &str) -> bool {
    matches!(code, Some(4914 | 4915))
        || msg_lower.contains("banned")
        || msg_lower.contains("封禁")
        || msg_lower.contains("停用")
        || msg_lower.contains("已下线")
        || msg_lower.contains("suspended")
        || msg_lower.contains("frozen")
        || msg_lower.contains("bot is disabled")
}

/// 保存前两步无状态 HTTP 预检：
/// 1. `POST /app/getAppAccessToken` 验证 `appId` + `clientSecret` 获取有效 `access_token`；
/// 2. `GET /gateway` 带 `Authorization: QQBot <access_token>` 验证 200 且含有效 `url`。
///
/// 任一步失败均返回可读中文提示并严格回滚（绝不写 `.env`、绝不生成备份、绝不重启网关），
/// 日志与错误文本绝不包含明文 `clientSecret` 或 `access_token`。
pub(super) async fn verify(patch: &BTreeMap<String, String>) -> Result<(), AppError> {
    let app_id = read_env_value(patch, "QQ_APP_ID");
    let client_secret = read_env_value(patch, "QQ_CLIENT_SECRET");

    // Step 1: getAppAccessToken
    let token_res = http()?
        .post(auth_url())
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .json(&serde_json::json!({
            "appId": app_id,
            "clientSecret": client_secret,
        }))
        .send()
        .await
        .map_err(|err| {
            log::warn!(
                "[im-onboarding] QQ 凭据预检 Step 1 失败：{}",
                if err.is_timeout() {
                    "超时"
                } else {
                    "网络错误"
                }
            );
            AppError::Internal(format!("还没有保存：{NETWORK_ERROR}"))
        })?;
    let token_status = token_res.status();
    if token_status.is_server_error() || token_status.as_u16() == 429 {
        log::warn!("[im-onboarding] QQ 凭据预检 Step 1 服务端繁忙：HTTP {token_status}");
        return Err(AppError::Internal(
            "还没有保存：QQ 开放平台认证服务暂时繁忙，请稍后再试。".to_string(),
        ));
    }
    let token_body = token_res.json::<Value>().await.unwrap_or(Value::Null);
    let access_token = token_status
        .is_success()
        .then(|| json_text(&token_body, "access_token"))
        .flatten();
    let Some(access_token) = access_token else {
        let code = body_code(&token_body);
        let msg_lower = body_msg_lower(&token_body);
        log::warn!("[im-onboarding] QQ 凭据预检 Step 1 未通过：HTTP {token_status}, code={code:?}");
        if looks_like_ip_whitelist_error(code, &msg_lower) {
            return Err(AppError::Internal(
                "还没有保存：当前出口公网 IP 未加入 QQ 开放平台 IP 白名单。请前往 QQ 开放平台（q.qq.com → 开发管理 → IP 白名单）添加当前公网 IP 后重试。"
                    .to_string(),
            ));
        }
        if looks_like_bot_banned_error(code, &msg_lower) {
            return Err(AppError::Internal(
                "还没有保存：该 QQ 机器人可能已被封禁、停用或下线，请前往 QQ 开放平台（q.qq.com）查看机器人状态。"
                    .to_string(),
            ));
        }
        return Err(AppError::Internal(
            "还没有保存：QQ 开放平台不认这组 AppID 和 AppSecret（凭据无效或已重置）。请重新扫码，或前往 QQ 开放平台（q.qq.com）重新复制后再试；若刚配置过，请同时确认当前出口公网 IP 已加入 IP 白名单。"
                .to_string(),
        ));
    };

    // Step 2: GET /gateway
    let gw_res = http()?
        .get(gateway_url())
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .header(
            reqwest::header::AUTHORIZATION,
            format!("QQBot {access_token}"),
        )
        .send()
        .await
        .map_err(|err| {
            log::warn!(
                "[im-onboarding] QQ 凭据预检 Step 2 失败：{}",
                if err.is_timeout() {
                    "超时"
                } else {
                    "网络错误"
                }
            );
            AppError::Internal(
                "还没有保存：连不上 QQ 机器人网关接口，请检查网络或代理后重试。".to_string(),
            )
        })?;
    let gw_status = gw_res.status();
    if gw_status.is_server_error() || gw_status.as_u16() == 429 {
        log::warn!("[im-onboarding] QQ 凭据预检 Step 2 服务端繁忙：HTTP {gw_status}");
        return Err(AppError::Internal(
            "还没有保存：QQ 机器人网关接口暂时繁忙，请稍后再试。".to_string(),
        ));
    }
    let gw_body = gw_res.json::<Value>().await.unwrap_or(Value::Null);
    let valid_gateway_url = gw_status.is_success()
        && json_text(&gw_body, "url")
            .is_some_and(|url| url.starts_with("wss://") || url.starts_with("ws://"));
    if valid_gateway_url {
        return Ok(());
    }

    let code = body_code(&gw_body);
    let msg_lower = body_msg_lower(&gw_body);
    log::warn!("[im-onboarding] QQ 凭据预检 Step 2 未通过：HTTP {gw_status}, code={code:?}");
    if looks_like_bot_banned_error(code, &msg_lower) {
        return Err(AppError::Internal(
            "还没有保存：该 QQ 机器人可能已被封禁、停用或已下线，无法获取网关地址。请前往 QQ 开放平台（q.qq.com）查看状态。"
                .to_string(),
        ));
    }
    if gw_status.as_u16() == 403 || looks_like_ip_whitelist_error(code, &msg_lower) {
        return Err(AppError::Internal(
            "还没有保存：AppID 和 AppSecret 已通过认证，但获取 QQ 网关地址被拒绝（常见原因是当前出口公网 IP 未加入 QQ 开放平台 IP 白名单）。请前往 QQ 开放平台（q.qq.com → 开发管理 → IP 白名单）添加当前公网 IP 后重试。"
                .to_string(),
        ));
    }
    if gw_status.as_u16() == 401 {
        return Err(AppError::Internal(
            "还没有保存：QQ 网关拒绝了当前凭据（HTTP 401）。请确认 AppID / AppSecret 未被重置，且机器人处于正常启用状态。"
                .to_string(),
        ));
    }
    Err(AppError::Internal(
        "还没有保存：QQ 网关接口返回异常（未返回有效连接地址）。请前往 QQ 开放平台（q.qq.com）确认机器人状态与 IP 白名单后重试。"
            .to_string(),
    ))
}

#[cfg(test)]
mod tests;
