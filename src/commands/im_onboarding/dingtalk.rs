//! 钉钉扫码接入：`init → begin → poll`（Device Flow），保存前验一次密钥。
//!
//! `device_code` 和 Client Secret 只留在本进程内存里：不返回给页面、不写日志，
//! 错误信息和 `Debug` 输出里也没有。

use super::*;
use std::fmt;

/// 扫码页显示哪个产品的品牌由“来源标识”决定。留空 = 不传，走钉钉的默认渠道。
/// 在钉钉后台登记并启用自己的来源后，只改这一处。
const REGISTRATION_SOURCE: &str = "";
const DEFAULT_ROBOT_NAME: &str = "Hermes";
const REGISTRATION_BASE: &str = "https://oapi.dingtalk.com";
const OPEN_API_BASE: &str = "https://api.dingtalk.com";
/// 钉钉的“系统繁忙”，是唯一值得自动重试的业务错误码。
const ERRCODE_BUSY: i64 = -1;

const NETWORK_ERROR: &str = "连不上钉钉，请检查网络或代理后重试。";

#[derive(Clone)]
pub(super) struct DingtalkFlow {
    device_code: String,
    interval_seconds: u64,
    expires_at: Instant,
    expires_at_ms: u64,
    /// 上一次查到的状态，过期时用来区分“没人扫”和“还在审批”。
    last_status: &'static str,
    credential: Option<DingtalkCredential>,
}

#[derive(Clone)]
struct DingtalkCredential {
    client_id: String,
    client_secret: String,
    /// 扫码人的员工号；钉钉没返回时为空，此时扫码人也要在桌面端点允许。
    staff_id: Option<String>,
    robot_name: Option<String>,
}

impl fmt::Debug for DingtalkFlow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("DingtalkFlow")
            .field("last_status", &self.last_status)
            .field("has_credential", &self.credential.is_some())
            .finish_non_exhaustive()
    }
}

fn base_from_env(key: &str, fallback: &str) -> String {
    std::env::var(key)
        .unwrap_or_else(|_| fallback.to_string())
        .trim_end_matches('/')
        .to_string()
}

fn registration_base() -> String {
    base_from_env("HERMES_IM_ONBOARDING_DINGTALK_URL", REGISTRATION_BASE)
}

fn open_api_base() -> String {
    base_from_env("HERMES_IM_ONBOARDING_DINGTALK_OPEN_URL", OPEN_API_BASE)
}

fn text(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string)
}

fn errcode(value: &Value) -> i64 {
    value.get("errcode").and_then(Value::as_i64).unwrap_or(0)
}

/// 只有网络不通、限流、5xx 或返回的不是 JSON 才是 `Err`；业务错误由调用方看 `errcode`。
async fn registration_post(step: &str, body: &Value) -> Result<Value, AppError> {
    let url = format!("{}/app/registration/{step}", registration_base());
    let failed = |reason: &str| {
        log::warn!("[im-onboarding] 钉钉扫码接口 {step} 失败：{reason}");
        AppError::Internal(NETWORK_ERROR.to_string())
    };
    let res = HTTP.post(url).json(body).send().await.map_err(|err| {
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
    let code = errcode(value);
    log::warn!("[im-onboarding] 钉钉没有给出二维码：errcode={code}");
    AppError::Internal(if code == ERRCODE_BUSY {
        "钉钉系统繁忙，请稍后再试。".to_string()
    } else {
        format!("钉钉没有给出二维码（错误码 {code}），请重新点“开始扫码”。")
    })
}

pub(super) async fn begin() -> Result<ImOnboardingBeginResult, AppError> {
    let init_body = if REGISTRATION_SOURCE.is_empty() {
        serde_json::json!({})
    } else {
        serde_json::json!({ "source": REGISTRATION_SOURCE })
    };
    let init = registration_post("init", &init_body).await?;
    let Some(nonce) = text(&init, "nonce").filter(|_| errcode(&init) == 0) else {
        return Err(begin_error(&init));
    };
    let begin = registration_post(
        "begin",
        &serde_json::json!({
            "nonce": nonce,
            "mode": "STREAM",
            // 这个字段要的是 JSON 字符串，不是嵌套对象。
            "settings": serde_json::json!({ "defaultRobotName": DEFAULT_ROBOT_NAME }).to_string(),
        }),
    )
    .await?;
    let (Some(device_code), Some(qr_url)) = (
        text(&begin, "device_code"),
        text(&begin, "verification_uri_complete"),
    ) else {
        return Err(begin_error(&begin));
    };
    if errcode(&begin) != 0 {
        return Err(begin_error(&begin));
    }

    let seconds =
        |key: &str, fallback: u64| begin.get(key).and_then(Value::as_u64).unwrap_or(fallback);
    let interval_seconds = seconds("interval", 3).max(1);
    let timeout = Duration::from_secs(seconds("expires_in", 7200).clamp(60, 7200));
    let expires_at_ms = expires_at_ms_from(timeout);
    let flow_id = new_flow_id(ImPlatform::Dingtalk);
    let flow = DingtalkFlow {
        device_code,
        interval_seconds,
        expires_at: Instant::now() + timeout,
        expires_at_ms,
        last_status: "pending",
        credential: None,
    };
    FLOWS
        .lock()?
        .insert(flow_id.clone(), FlowState::Dingtalk(flow));

    Ok(ImOnboardingBeginResult {
        flow_id,
        platform: ImPlatform::Dingtalk.as_str().to_string(),
        status: "pending".to_string(),
        qr_url: Some(qr_url.clone()),
        qr_scan_data: Some(qr_url),
        user_code: text(&begin, "user_code"),
        interval_seconds,
        expires_at_ms,
        message: Some("用手机钉钉扫码，选好组织，再按提示创建机器人。".to_string()),
    })
}

fn summary(value: &DingtalkCredential) -> CredentialSummary {
    CredentialSummary {
        app_id: Some(redacted(Some(&value.client_id), false)),
        app_secret: Some(redacted(Some(&value.client_secret), true)),
        account_id: None,
        token: None,
        base_url: None,
        domain: None,
        user_id: value
            .staff_id
            .as_deref()
            .map(|id| redacted(Some(id), false)),
        bot_name: value.robot_name.clone(),
        bot_open_id: None,
        open_id: None,
    }
}

/// 员工号会写进逗号分隔的白名单，`*` 在那里表示所有人：不像单个编号的一律不要。
fn valid_staff_id(id: String) -> Option<String> {
    let bad = |c: char| c.is_whitespace() || c.is_control() || matches!(c, ',' | '，' | '*');
    (!id.contains(bad)).then_some(id)
}

/// 钉钉的状态 → 页面状态和说明。`SUCCESS` 另行处理。
fn progress(status: &str) -> Option<(&'static str, &'static str)> {
    Some(match status {
        "WAITING" => ("pending", "等待扫码。"),
        "SCANNED" => (
            "scanned",
            "已扫码，请在手机上选好组织，再选“一键创建新机器人”。",
        ),
        "CREATING" => ("creating", "正在创建机器人，请稍等，不要重复扫码。"),
        "SELECTING" => ("selecting", "正在选择已有的应用，请在手机上完成。"),
        "PUBLISHING" => ("publishing", "正在发布机器人，请稍等。"),
        "APPROVING" => (
            "approving",
            "已提交，等待企业管理员在钉钉里审批。请保持 Hermes 打开，通过后会自动继续。",
        ),
        _ => return None,
    })
}

fn expired_message(last_status: &str) -> &'static str {
    if last_status == "approving" {
        "等待审批超过了二维码的有效期。请先让管理员审批，通过后重新扫码，选择刚才创建的应用。"
    } else {
        "二维码已过期，请重新生成。"
    }
}

/// 钉钉没有公布失败原因的固定写法：分不清是谁拒绝时，不说是用户自己取消的。
fn fail_status(reason: Option<&str>, last_status: &str) -> (&'static str, String) {
    let says = |words: &[&str]| reason.is_some_and(|r| words.iter().any(|word| r.contains(word)));
    match reason {
        Some(reason) if says(&["拒绝", "取消", "驳回", "不通过", "未通过"]) => {
            let by_admin =
                says(&["管理员", "审批"]) || (last_status == "approving" && !says(&["用户"]));
            let message = if by_admin {
                format!("企业管理员没有通过这次申请。请联系管理员，通过后再重新扫码。钉钉的说明：{reason}")
            } else {
                format!("这次授权被取消或拒绝了。需要接入时，请重新扫码。钉钉的说明：{reason}")
            };
            ("denied", message)
        }
        Some(reason) => ("failed", format!("钉钉没有完成创建：{reason}")),
        None => (
            "failed",
            "钉钉没有完成创建，也没有说明原因。请重新扫码。".to_string(),
        ),
    }
}

pub(super) async fn poll(flow_id: &str) -> Result<ImOnboardingPollResult, AppError> {
    let flow = match FLOWS.lock()?.get(flow_id) {
        Some(FlowState::Dingtalk(flow)) => flow.clone(),
        _ => {
            return Err(AppError::Internal(
                "这个二维码已经失效，请重新生成。".to_string(),
            ))
        }
    };
    let result = |status: &str, message: String, credential: Option<&DingtalkCredential>| {
        ImOnboardingPollResult {
            flow_id: flow_id.to_string(),
            platform: ImPlatform::Dingtalk.as_str().to_string(),
            status: status.to_string(),
            qr_url: None,
            qr_scan_data: None,
            interval_seconds: flow.interval_seconds,
            expires_at_ms: flow.expires_at_ms,
            credential_summary: credential.map(summary),
            message: Some(message),
        }
    };
    let confirmed = |credential: &DingtalkCredential| {
        result(
            "confirmed",
            "机器人已经创建好。".to_string(),
            Some(credential),
        )
    };
    if let Some(credential) = &flow.credential {
        return Ok(confirmed(credential));
    }
    if Instant::now() > flow.expires_at {
        return Ok(result(
            "expired",
            expired_message(flow.last_status).to_string(),
            None,
        ));
    }

    let res = registration_post(
        "poll",
        &serde_json::json!({ "device_code": flow.device_code }),
    )
    .await?;
    match errcode(&res) {
        0 => {}
        ERRCODE_BUSY => {
            return Err(AppError::Internal(
                "钉钉系统繁忙，正在自动重试。".to_string(),
            ))
        }
        // 不带 errmsg：其他业务错误的文字可能回显请求内容。
        code => {
            log::warn!("[im-onboarding] 钉钉扫码结果查询失败：errcode={code}");
            return Ok(result(
                "failed",
                format!("钉钉返回了错误（错误码 {code}），请重新扫码。"),
                None,
            ));
        }
    }

    let status = text(&res, "status").unwrap_or_default().to_uppercase();
    match status.as_str() {
        "SUCCESS" => {
            let (Some(client_id), Some(client_secret)) =
                (text(&res, "client_id"), text(&res, "client_secret"))
            else {
                return Ok(result(
                    "failed",
                    "钉钉说创建成功，但没有给出密钥。请重新扫码，选择刚才创建的应用。".to_string(),
                    None,
                ));
            };
            let credential = DingtalkCredential {
                client_id,
                client_secret,
                staff_id: text(&res, "user_id").and_then(valid_staff_id),
                robot_name: text(&res, "robot_name"),
            };
            let done = confirmed(&credential);
            update_flow(flow_id, |flow| flow.credential = Some(credential))?;
            Ok(done)
        }
        "FAIL" => {
            let (status, message) =
                fail_status(text(&res, "fail_reason").as_deref(), flow.last_status);
            Ok(result(status, message, None))
        }
        "EXPIRED" => Ok(result(
            "expired",
            expired_message(flow.last_status).to_string(),
            None,
        )),
        other => {
            // 没见过的状态当作“还在进行”，不要中断用户手机上的操作。
            let (status, message) =
                progress(other).unwrap_or(("pending", "请在手机上继续完成操作。"));
            update_flow(flow_id, |flow| flow.last_status = status)?;
            Ok(result(status, message.to_string(), None))
        }
    }
}

fn update_flow(flow_id: &str, edit: impl FnOnce(&mut DingtalkFlow)) -> Result<(), AppError> {
    if let Some(FlowState::Dingtalk(flow)) = FLOWS.lock()?.get_mut(flow_id) {
        edit(flow);
    }
    Ok(())
}

/// 把扫码结果或手填的密钥变成要写入的配置。
///
/// 员工号只在一个组织内有意义，所以换了机器人（Client ID 变了）就不沿用旧名单和
/// 旧的通知对象，免得别的组织里同号的人直接被放行。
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
    let saved = |key: &str| unquoted(raw(key)).to_string();
    let scanned = match &input.flow_id {
        Some(flow_id) => match FLOWS.lock()?.get(flow_id) {
            Some(FlowState::Dingtalk(flow)) => flow.credential.clone(),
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
    let staff_id = scanned.as_ref().and_then(|value| value.staff_id.clone());
    let (client_id, client_secret) = match scanned {
        Some(value) => (Some(value.client_id), Some(value.client_secret)),
        None => (
            manual(|value| &value.client_id),
            manual(|value| &value.client_secret),
        ),
    };
    let new_bot = client_id
        .as_ref()
        .is_some_and(|id| *id != saved("DINGTALK_CLIENT_ID"));
    for (key, value) in [
        ("DINGTALK_CLIENT_ID", client_id),
        ("DINGTALK_CLIENT_SECRET", client_secret),
    ] {
        // 只补没换机器人时缺的那一半，新机器人不能配旧密钥。
        let value = value.or_else(|| (!new_bot).then(|| raw(key).to_string()));
        patch.insert(key.to_string(), value.unwrap_or_default());
    }

    // 名单以外的人可以申请，由桌面端逐个点允许。
    patch.insert("DINGTALK_DM_POLICY".to_string(), "pairing".to_string());
    if new_bot {
        patch.insert(
            "DINGTALK_ALLOWED_USERS".to_string(),
            staff_id.unwrap_or_default(),
        );
        for key in ["DINGTALK_ALLOW_ALL_USERS", "DINGTALK_HOME_CHANNEL"] {
            if !raw(key).is_empty() {
                patch.insert(key.to_string(), String::new());
            }
        }
    } else if let Some(id) = staff_id {
        let allowed = saved("DINGTALK_ALLOWED_USERS");
        if !allowed.split(',').any(|item| item.trim() == id) {
            let joined = if allowed.is_empty() {
                id
            } else {
                format!("{allowed},{id}")
            };
            // 内核写回名单时可能加了引号，照原样加回去。
            let old = raw("DINGTALK_ALLOWED_USERS");
            let quote = &old[..(old.len() - allowed.len()) / 2];
            patch.insert(
                "DINGTALK_ALLOWED_USERS".to_string(),
                format!("{quote}{joined}{quote}"),
            );
        }
    }
    Ok(())
}

/// 按内核的授权规则判断：现在是不是找得到机器人的人都能用。
///
/// `config` 是 config.yaml 的内容，读不出来时为 `None`。`.env` 里填了的以 `.env` 为准。
/// 返回 `None` 表示读不准，页面只能说“以内核设置为准”。
pub(super) fn open_to_all(
    env: &BTreeMap<String, String>,
    config: Option<&serde_yaml::Value>,
) -> Option<bool> {
    let value = |key: &str| dotenv_value(env.get(key).map(String::as_str).unwrap_or_default());
    // 内核只认这三个词，不认 on。
    let on = |value: &str| matches!(value.to_ascii_lowercase().as_str(), "true" | "1" | "yes");
    let own = value("DINGTALK_ALLOWED_USERS");
    let global = value("GATEWAY_ALLOWED_USERS");
    let own_switch = value("DINGTALK_ALLOW_ALL_USERS");
    let global_switch = value("GATEWAY_ALLOW_ALL_USERS");
    if on(own_switch) || names_everyone(own) || names_everyone(global) {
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
        &config["dingtalk"],
        &config["platforms"]["dingtalk"],
        &config["gateway"]["platforms"]["dingtalk"],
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
        return Some(on(global_switch));
    }
    let switch = yaml_text(&config["allow_all_users"])
        .or_else(|| yaml_text(&config["gateway"]["allow_all_users"]))
        .unwrap_or_default();
    (!switch.contains("${")).then(|| on(&switch))
}

/// config.yaml 不存在时为空配置；读不了或格式不对时为 `None`。
pub(super) fn read_config(hermes_home: &str) -> Option<serde_yaml::Value> {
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

/// 保存前用官方接口验一次密钥。验不过就不写配置，也不重启网关。
pub(super) async fn verify(patch: &BTreeMap<String, String>) -> Result<(), AppError> {
    let value = |key: &str| unquoted(patch.get(key).map(String::as_str).unwrap_or_default());
    let res = HTTP
        .post(format!("{}/v1.0/oauth2/accessToken", open_api_base()))
        .json(&serde_json::json!({
            "appKey": value("DINGTALK_CLIENT_ID"),
            "appSecret": value("DINGTALK_CLIENT_SECRET"),
        }))
        .send()
        .await
        .map_err(|_| AppError::Internal(format!("还没有保存：{NETWORK_ERROR}")))?;
    let status = res.status();
    if status.is_server_error() || status.as_u16() == 429 {
        return Err(AppError::Internal(
            "还没有保存：钉钉暂时没有响应，请稍后再试。".to_string(),
        ));
    }
    let body = res.json::<Value>().await.unwrap_or(Value::Null);
    if status.is_success() && text(&body, "accessToken").is_some() {
        return Ok(());
    }
    log::warn!("[im-onboarding] 钉钉密钥校验没有通过：HTTP {status}");
    Err(AppError::Internal(
        "还没有保存：钉钉不认这组 Client ID 和 Client Secret。请重新扫码，或到钉钉开发者后台重新复制。"
            .to_string(),
    ))
}

#[cfg(test)]
mod tests;
