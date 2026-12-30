//! 企业微信智能机器人扫码接入：`generate → query_result`，保存前按需通过 WebSocket
//! 发送一次 `aibot_subscribe` 预检凭据并立刻断开。
//!
//! `scode` 和 `WECOM_SECRET` 只留在本进程内存里：不返回给页面、不写日志，
//! 错误信息和 `Debug` 输出里也没有。

use super::*;
use futures_util::{SinkExt, StreamExt};
use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};
use tokio_tungstenite::tungstenite::Message;

const WECOM_BASE: &str = "https://work.weixin.qq.com";
const WECOM_WS_URL: &str = "wss://openws.work.weixin.qq.com";
const USER_AGENT: &str = "HermesAgent/1.0";
const DEFAULT_POLL_INTERVAL_SECS: u64 = 3;
const DEFAULT_QR_TTL_SECS: u64 = 300;
const WS_VERIFY_TIMEOUT: Duration = Duration::from_secs(12);
const GATEWAY_STATUS_TIMEOUT: Duration = Duration::from_secs(2);
const ERRCODE_BUSY: i64 = -1;

const NETWORK_ERROR: &str = "连不上企业微信，请检查网络或代理后重试。";

static VERIFY_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone)]
pub(super) struct WecomFlow {
    scode: String,
    interval_seconds: u64,
    expires_at: Instant,
    expires_at_ms: u64,
    credential: Option<WecomCredential>,
}

#[derive(Clone)]
struct WecomCredential {
    bot_id: String,
    secret: String,
    bot_name: Option<String>,
}

impl fmt::Debug for WecomFlow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("WecomFlow")
            .field("has_credential", &self.credential.is_some())
            .finish_non_exhaustive()
    }
}

fn qr_base() -> String {
    base_from_env("HERMES_IM_ONBOARDING_WECOM_URL", WECOM_BASE)
}

fn ws_url_for(
    patch: &BTreeMap<String, String>,
    existing_env: Option<&BTreeMap<String, String>>,
) -> String {
    if let Ok(override_url) = std::env::var("HERMES_IM_ONBOARDING_WECOM_WS_URL") {
        let trimmed = override_url.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let from_map = |map: &BTreeMap<String, String>| {
        map.get("WECOM_WEBSOCKET_URL")
            .map(|v| unquoted(dotenv_value(v)).to_string())
            .filter(|v| !v.is_empty())
    };
    from_map(patch)
        .or_else(|| existing_env.and_then(from_map))
        .unwrap_or_else(|| WECOM_WS_URL.to_string())
}

/// 只有网络不通、限流、5xx 或返回的不是 JSON 才是 `Err`；业务错误由调用方看 `errcode`。
async fn qr_get(url: String, step: &str) -> Result<Value, AppError> {
    let failed = |reason: &str| {
        log::warn!("[im-onboarding] 企业微信扫码接口 {step} 失败：{reason}");
        AppError::Internal(NETWORK_ERROR.to_string())
    };
    let res = http()?
        .get(url)
        .header(reqwest::header::USER_AGENT, USER_AGENT)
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
    let code = json_errcode(value);
    log::warn!("[im-onboarding] 企业微信没有给出二维码：errcode={code}");
    AppError::Internal(if code == ERRCODE_BUSY {
        "企业微信系统繁忙，请稍后再试。".to_string()
    } else if code != 0 {
        format!(
            "企业微信没有给出二维码（错误码 {code}），请重新点“开始扫码”，或在下方展开手动填写。"
        )
    } else {
        "企业微信没有返回有效的二维码信息，请重新点“开始扫码”，或在下方展开手动填写。".to_string()
    })
}

pub(super) async fn begin() -> Result<ImOnboardingBeginResult, AppError> {
    let url = format!("{}/ai/qc/generate?source=hermes", qr_base());
    let res = qr_get(url, "generate").await?;
    if json_errcode(&res) != 0 {
        return Err(begin_error(&res));
    }
    let data = res.get("data").unwrap_or(&Value::Null);
    let (Some(scode), Some(auth_url)) = (json_text(data, "scode"), json_text(data, "auth_url"))
    else {
        return Err(begin_error(&res));
    };

    let seconds =
        |key: &str, fallback: u64| data.get(key).and_then(Value::as_u64).unwrap_or(fallback);
    let interval_seconds = seconds("interval", DEFAULT_POLL_INTERVAL_SECS).max(1);
    let timeout = Duration::from_secs(seconds("expires_in", DEFAULT_QR_TTL_SECS).clamp(60, 1800));
    let expires_at_ms = expires_at_ms_from(timeout);
    let flow_id = new_flow_id(ImPlatform::Wecom);
    let flow = WecomFlow {
        scode,
        interval_seconds,
        expires_at: Instant::now() + timeout,
        expires_at_ms,
        credential: None,
    };
    FLOWS
        .lock()?
        .insert(flow_id.clone(), FlowState::Wecom(flow));

    Ok(ImOnboardingBeginResult {
        flow_id,
        platform: ImPlatform::Wecom.as_str().to_string(),
        status: "pending".to_string(),
        qr_url: Some(auth_url.clone()),
        qr_scan_data: Some(auth_url),
        user_code: None,
        interval_seconds,
        expires_at_ms,
        message: Some(
            "用手机企业微信扫码并确认创建智能机器人。二维码约 5 分钟有效，过期可点击刷新。"
                .to_string(),
        ),
    })
}

fn summary(value: &WecomCredential) -> CredentialSummary {
    CredentialSummary {
        bot_id: Some(redacted(Some(&value.bot_id), false)),
        bot_secret: Some(redacted(Some(&value.secret), true)),
        bot_name: value.bot_name.clone(),
        ..Default::default()
    }
}

fn update_flow(flow_id: &str, edit: impl FnOnce(&mut WecomFlow)) -> Result<(), AppError> {
    if let Some(FlowState::Wecom(flow)) = FLOWS.lock()?.get_mut(flow_id) {
        edit(flow);
    }
    Ok(())
}

pub(super) async fn poll(flow_id: &str) -> Result<ImOnboardingPollResult, AppError> {
    let flow = match FLOWS.lock()?.get(flow_id) {
        Some(FlowState::Wecom(flow)) => flow.clone(),
        _ => {
            return Err(AppError::Internal(
                "这个二维码已经失效，请重新生成。".to_string(),
            ))
        }
    };
    let result = |status: &str, message: String, credential: Option<&WecomCredential>| {
        ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Wecom.as_str().to_string(),
            status: status.to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: credential.map(summary),
            message: Some(message),
        }
    };
    let confirmed = |credential: &WecomCredential| {
        result(
            "confirmed",
            "智能机器人已经创建好，正在校验并保存。".to_string(),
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

    let url = format!(
        "{}/ai/qc/query_result?scode={}",
        qr_base(),
        urlencoding::encode(&flow.scode)
    );
    let res = qr_get(url, "query_result").await?;
    match json_errcode(&res) {
        0 => {}
        ERRCODE_BUSY => {
            return Err(AppError::Internal(
                "企业微信系统繁忙，正在自动重试。".to_string(),
            ))
        }
        code => {
            // 不带 errmsg：避免回显请求里的 scode。
            log::warn!("[im-onboarding] 企业微信扫码结果查询失败：errcode={code}");
            return Ok(result(
                "failed",
                format!("企业微信返回了错误（错误码 {code}），请重新扫码或在下方手动填写。"),
                None,
            ));
        }
    }

    let data = res.get("data").unwrap_or(&Value::Null);
    let status = json_text(data, "status")
        .unwrap_or_default()
        .to_ascii_lowercase();
    match status.as_str() {
        "success" | "confirmed" => {
            let bot_info = data.get("bot_info").unwrap_or(&Value::Null);
            let bot_id = json_text(bot_info, "botid").or_else(|| json_text(bot_info, "bot_id"));
            let secret = json_text(bot_info, "secret");
            let (Some(bot_id), Some(secret)) = (bot_id, secret) else {
                return Ok(result(
                    "failed",
                    "企业微信提示扫码成功，但没有返回 Bot ID 和 Secret。请重新扫码，或在下方展开手动填写。"
                        .to_string(),
                    None,
                ));
            };
            let credential = WecomCredential {
                bot_id,
                secret,
                bot_name: json_text(bot_info, "name").or_else(|| json_text(bot_info, "bot_name")),
            };
            let done = confirmed(&credential);
            update_flow(flow_id, |flow| flow.credential = Some(credential))?;
            Ok(done)
        }
        "expired" | "timeout" => Ok(result(
            "expired",
            "二维码已过期，请点击“重新扫码”刷新。".to_string(),
            None,
        )),
        "cancel" | "cancelled" | "canceled" | "denied" | "rejected" => Ok(result(
            "denied",
            "这次创建被取消或拒绝了。需要接入时，请重新扫码。".to_string(),
            None,
        )),
        "fail" | "failed" | "error" => Ok(result(
            "failed",
            "企业微信没有完成创建，请重新扫码或在下方手动填写。".to_string(),
            None,
        )),
        "scanned" | "scaned" | "confirming" => Ok(result(
            "scanned",
            "已扫码，请在手机企业微信上确认创建智能机器人。".to_string(),
            None,
        )),
        _ => Ok(result(
            "pending",
            "等待扫码，请用手机企业微信扫描二维码。".to_string(),
            None,
        )),
    }
}

/// 把扫码结果或手填的 Bot ID / Secret 变成要写入的配置。
///
/// 换了机器人（`WECOM_BOT_ID` 变了）时清空旧 `WECOM_ALLOWED_USERS` / `WECOM_ALLOW_ALL_USERS`
/// / `WECOM_HOME_CHANNEL`，并且不把旧密钥配给新机器人。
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
            Some(FlowState::Wecom(flow)) => flow.credential.clone(),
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
    let (bot_id, bot_secret) = match scanned {
        Some(value) => (Some(value.bot_id), Some(value.secret)),
        None => (
            manual(|value| &value.bot_id),
            manual(|value| &value.bot_secret),
        ),
    };
    let existing_bot_id = saved("WECOM_BOT_ID");
    let new_bot = bot_id.as_ref().is_some_and(|id| *id != existing_bot_id);
    for (key, value) in [("WECOM_BOT_ID", bot_id), ("WECOM_SECRET", bot_secret)] {
        // 只补没换机器人时缺的那一半，新机器人不能配旧密钥。
        let value = value.or_else(|| (!new_bot).then(|| raw(key).to_string()));
        patch.insert(key.to_string(), value.unwrap_or_default());
    }

    // 私聊默认走配对审批：扫码不返回个人账号，保存后私聊机器人发“你好”再点允许。
    patch.insert("WECOM_DM_POLICY".to_string(), "pairing".to_string());

    // 群聊策略：显式传入时按传入值标准化，否则沿用同机器人旧设置，默认安全保持 pairing。
    let requested_group_policy = patch
        .get("WECOM_GROUP_POLICY")
        .map(|value| unquoted(dotenv_value(value)).to_ascii_lowercase())
        .filter(|value| !value.is_empty());
    let group_policy = match requested_group_policy {
        Some(policy) => policy,
        None if !new_bot && !saved("WECOM_GROUP_POLICY").is_empty() => {
            saved("WECOM_GROUP_POLICY").to_ascii_lowercase()
        }
        None => "pairing".to_string(),
    };
    patch.insert("WECOM_GROUP_POLICY".to_string(), group_policy);

    if new_bot {
        for key in [
            "WECOM_ALLOWED_USERS",
            "WECOM_ALLOW_ALL_USERS",
            "WECOM_HOME_CHANNEL",
        ] {
            if !raw(key).is_empty() {
                patch.insert(key.to_string(), String::new());
            }
        }
    }
    Ok(())
}

fn read_env_value<'a>(map: &'a BTreeMap<String, String>, key: &str) -> &'a str {
    map.get(key)
        .map(|value| unquoted(dotenv_value(value)))
        .unwrap_or_default()
}

/// 判断待写入的 `WECOM_BOT_ID` / `WECOM_SECRET` 相对当前 `.env` 是否发生了变化。
pub(super) fn credentials_changed(
    existing_env: &BTreeMap<String, String>,
    patch: &BTreeMap<String, String>,
) -> bool {
    let (old_id, old_secret) = (
        read_env_value(existing_env, "WECOM_BOT_ID"),
        read_env_value(existing_env, "WECOM_SECRET"),
    );
    let (new_id, new_secret) = (
        read_env_value(patch, "WECOM_BOT_ID"),
        read_env_value(patch, "WECOM_SECRET"),
    );
    old_id.is_empty() || old_secret.is_empty() || new_id != old_id || new_secret != old_secret
}

/// 关键防互踢判断：仅当 `WECOM_BOT_ID` 或 `WECOM_SECRET` 发生变化、或网关当前未连该机器人时
/// 才执行 WS 预检；如果凭据未变且网关已在线连着同一个机器人，跳过预检避免把在线连接踢掉。
pub(super) fn should_verify(
    existing_env: &BTreeMap<String, String>,
    patch: &BTreeMap<String, String>,
    gateway_wecom_connected: bool,
) -> bool {
    credentials_changed(existing_env, patch) || !gateway_wecom_connected
}

fn platform_list_reports_wecom_connected(body: &Value) -> Option<bool> {
    let platforms = body.get("platforms")?.as_array()?;
    let wecom = platforms
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some("wecom"))?;
    let gateway_running = wecom
        .get("gateway_running")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let state = wecom.get("state").and_then(Value::as_str);
    Some(gateway_running && state == Some("connected"))
}

fn status_reports_wecom_connected(body: &Value) -> bool {
    let gateway_running = body
        .get("gateway_running")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let state = body
        .get("gateway_platforms")
        .and_then(|platforms| platforms.get("wecom"))
        .and_then(|wecom| wecom.get("state"))
        .and_then(Value::as_str);
    gateway_running && state == Some("connected")
}

async fn get_dashboard_json(base: &str, path: &str, session_token: Option<&str>) -> Option<Value> {
    let mut req = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .ok()?
        .get(format!("{base}{path}"))
        .timeout(GATEWAY_STATUS_TIMEOUT);
    if let Some(token) = session_token.map(str::trim).filter(|t| !t.is_empty()) {
        req = req.bearer_auth(token);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    resp.json::<Value>().await.ok()
}

pub(super) enum Gateway<'a> {
    Native(
        &'a crate::process::gateway_control::NativeGatewayClient,
        &'a str,
    ),
    Local(&'a str, Option<&'a str>),
    Offline,
}

/// 查询当前档案的网关，确认是否已经在线连着企业微信机器人。
/// 查不到或接口报错时按 `false` 处理，确保未知状态下仍执行凭据校验。
pub(super) async fn is_gateway_connected(gateway: Gateway<'_>) -> bool {
    let (api_base_url, session_token) = match gateway {
        Gateway::Native(native, profile) => {
            return tokio::time::timeout(
                GATEWAY_STATUS_TIMEOUT,
                crate::gateway_telemetry::fetch_status(native, profile),
            )
            .await
            .is_ok_and(|reply| reply.is_ok_and(|body| status_reports_wecom_connected(&body)));
        }
        Gateway::Local(url, token) => (url, token),
        Gateway::Offline => return false,
    };
    let base = api_base_url.trim().trim_end_matches('/');
    if base.is_empty() || !(base.starts_with("http://") || base.starts_with("https://")) {
        return false;
    }

    if let Some(platforms) =
        get_dashboard_json(base, "/api/messaging/platforms", session_token).await
    {
        if let Some(connected) = platform_list_reports_wecom_connected(&platforms) {
            return connected;
        }
    }
    if let Some(status) = get_dashboard_json(base, "/api/status", session_token).await {
        return status_reports_wecom_connected(&status);
    }
    false
}

fn payload_req_id(payload: &Value) -> Option<&str> {
    payload
        .get("headers")
        .and_then(|h| h.get("req_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
}

fn payload_errcode(payload: &Value) -> i64 {
    payload
        .get("errcode")
        .or_else(|| payload.get("body").and_then(|body| body.get("errcode")))
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

fn evaluate_verify_payload(payload: &Value, req_id: &str) -> Option<Result<(), AppError>> {
    if payload.get("cmd").and_then(Value::as_str) == Some("ping") {
        return None;
    }
    let has_errcode = payload.get("errcode").is_some()
        || payload
            .get("body")
            .and_then(|body| body.get("errcode"))
            .is_some();
    match payload_req_id(payload) {
        Some(reply_id) if reply_id != req_id => return None,
        None if !has_errcode => return None,
        _ => {}
    }
    let code = payload_errcode(payload);
    if code == 0 {
        Some(Ok(()))
    } else {
        log::warn!("[im-onboarding] 企业微信密钥校验没有通过：errcode={code}");
        Some(Err(AppError::Internal(format!(
            "还没有保存：企业微信不认这组 Bot ID 和 Secret（错误码 {code}）。请重新扫码，或到企业微信「工作台 → 智能机器人」重新复制。"
        ))))
    }
}

/// 保存前连接企业微信 WebSocket 发一次 `aibot_subscribe` 验 `errcode == 0`，成功后立刻断开。
/// 验不过就不写 `.env`，也不重启网关；日志与错误里绝不包含明文 secret。
pub(super) async fn verify(
    patch: &BTreeMap<String, String>,
    existing_env: Option<&BTreeMap<String, String>>,
) -> Result<(), AppError> {
    let value = |key: &str| {
        unquoted(dotenv_value(
            patch.get(key).map(String::as_str).unwrap_or_default(),
        ))
    };
    let bot_id = value("WECOM_BOT_ID");
    let secret = value("WECOM_SECRET");
    let ws_url = ws_url_for(patch, existing_env);

    let (mut ws, _) =
        tokio::time::timeout(WS_VERIFY_TIMEOUT, tokio_tungstenite::connect_async(&ws_url))
            .await
            .map_err(|_| {
                log::warn!("[im-onboarding] 企业微信 WS 预检连接超时");
                AppError::Internal(
                    "还没有保存：企业微信连接超时，请检查网络或代理后重试。".to_string(),
                )
            })?
            .map_err(|_| {
                log::warn!("[im-onboarding] 企业微信 WS 预检连接失败");
                AppError::Internal(format!("还没有保存：{NETWORK_ERROR}"))
            })?;

    let seq = VERIFY_SEQ.fetch_add(1, Ordering::Relaxed);
    let req_id = format!("subscribe-{}-{seq}", now_ms());
    let device_id = format!("hermes-verify-{}-{seq}", std::process::id());
    let subscribe = serde_json::json!({
        "cmd": "aibot_subscribe",
        "headers": { "req_id": req_id },
        "body": {
            "bot_id": bot_id,
            "secret": secret,
            "device_id": device_id,
        }
    });

    if ws
        .send(Message::Text(subscribe.to_string().into()))
        .await
        .is_err()
    {
        let _ = ws.close(None).await;
        log::warn!("[im-onboarding] 企业微信 WS 预检发送订阅帧失败");
        return Err(AppError::Internal(format!("还没有保存：{NETWORK_ERROR}")));
    }

    let deadline = tokio::time::Instant::now() + WS_VERIFY_TIMEOUT;
    let outcome = loop {
        let Some(remaining) = deadline.checked_duration_since(tokio::time::Instant::now()) else {
            log::warn!("[im-onboarding] 企业微信 WS 预检等待握手回包超时");
            break Err(AppError::Internal(
                "还没有保存：企业微信校验超时，暂时没有响应，请稍后再试。".to_string(),
            ));
        };
        let next = match tokio::time::timeout(remaining, ws.next()).await {
            Ok(frame) => frame,
            Err(_) => {
                log::warn!("[im-onboarding] 企业微信 WS 预检等待握手回包超时");
                break Err(AppError::Internal(
                    "还没有保存：企业微信校验超时，暂时没有响应，请稍后再试。".to_string(),
                ));
            }
        };
        match next {
            Some(Ok(Message::Text(raw))) => {
                if let Ok(payload) = serde_json::from_str::<Value>(raw.as_str()) {
                    if let Some(res) = evaluate_verify_payload(&payload, &req_id) {
                        break res;
                    }
                }
            }
            Some(Ok(Message::Binary(raw))) => {
                if let Ok(payload) = serde_json::from_slice::<Value>(&raw) {
                    if let Some(res) = evaluate_verify_payload(&payload, &req_id) {
                        break res;
                    }
                }
            }
            Some(Ok(Message::Ping(data))) => {
                let _ = ws.send(Message::Pong(data)).await;
            }
            Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
            Some(Ok(Message::Close(_))) | None => {
                log::warn!("[im-onboarding] 企业微信 WS 预检握手前连接被关闭");
                break Err(AppError::Internal(
                    "还没有保存：企业微信在校验凭据时断开了连接。请检查 Bot ID 和 Secret 是否正确，或稍后重试。"
                        .to_string(),
                ));
            }
            Some(Err(_)) => {
                log::warn!("[im-onboarding] 企业微信 WS 预检读取帧出错");
                break Err(AppError::Internal(format!("还没有保存：{NETWORK_ERROR}")));
            }
        }
    };

    // 校验完成后立刻关闭连接，绝不长时间占用机器人的单连接配额。
    let _ = ws.close(None).await;
    outcome
}

#[cfg(test)]
mod tests;
