//! Anonymous feedback goes directly to the configured intake, never through Core.
//! Keep only bounded, reviewable snapshots and short-lived upload state in memory.

use super::api_proxy::is_blocked_external_ip;
use super::debug_bundle::cloud::{self, Bundle, Capture, DebugEntry};
use crate::identity::{AppIdentity, APP_IDENTITY, COMMUNITY_APP_IDENTIFIER};
use crate::state::AppState;
use regex::Regex;
use reqwest::{header, Client, RequestBuilder, StatusCode};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::VecDeque;
use std::io::Write;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::State;
use url::Url;

const OFFICIAL: &str = "https://desktop.hermesagent.org.cn";
const NETWORK: &str = "无法连接反馈服务，请检查网络或导出到本地";
const INVALID: &str = "反馈服务返回了无效数据";
const EXPIRED: &str = "预览已过期，请重新生成";
const DISABLED: &str = "当前版本未启用在线反馈";
const EXPORT_ERROR: &str = "无法保存到下载目录，请检查写入权限";
const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_JSON: usize = 64 * 1024;
static TICKET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^FB-[0-9]{8}-[A-Z0-9]{4}$").unwrap());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    enabled: bool,
    base_url: String,
}

fn blocked(ip: IpAddr) -> bool {
    is_blocked_external_ip(ip)
        || ip.is_multicast()
        || match ip {
            IpAddr::V4(ip) => {
                ip.octets()[0] >= 240
                    || ip.is_documentation()
                    || matches!(ip.octets(), [198, 18 | 19, ..])
            }
            IpAddr::V6(ip) => {
                !(0x2000..0x4000).contains(&ip.segments()[0])
                    || ip.segments()[0] == 0x2002
                    || matches!(ip.segments(), [0x2001, 0xdb8, ..])
            }
        }
}

fn endpoint(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || url.query().is_some()
        || raw.contains('\\')
    {
        return None;
    }
    match url.host()? {
        url::Host::Domain(name) => {
            let name = name.trim_end_matches('.');
            if !name.contains('.') || name.ends_with(".localhost") || name.ends_with(".local") {
                return None;
            }
        }
        url::Host::Ipv4(ip) if blocked(ip.into()) => return None,
        url::Host::Ipv6(ip) if blocked(ip.into()) => return None,
        _ => (),
    }
    Some(url)
}

fn config(identity: AppIdentity, custom: Option<&str>) -> Config {
    let official =
        identity.app_identifier == COMMUNITY_APP_IDENTIFIER && identity.site_base_url == OFFICIAL;
    let default = format!("{}/api/feedback", identity.site_base_url);
    let base_url = if official {
        endpoint(custom.unwrap_or(&default))
            .map(|u| u.as_str().trim_end_matches('/').to_owned())
            .unwrap_or_default()
    } else {
        String::new()
    };
    Config {
        enabled: !base_url.is_empty(),
        base_url,
    }
}

#[tauri::command]
pub fn feedback_get_config() -> Config {
    let custom = std::env::var("HERMES_DESKTOP_FEEDBACK_URL").ok();
    config(APP_IDENTITY, custom.as_deref())
}

#[derive(Deserialize, Serialize)]
pub struct Reply {
    id: u64,
    author: String,
    by_name: String,
    body: String,
    created_at: u64,
}

#[derive(Deserialize, Serialize)]
pub struct TicketStatus {
    ticket_id: String,
    status: String,
    category: String,
    created_at: u64,
    fixed_in_version: Option<String>,
    public_issue_url: Option<String>,
    has_bundle: bool,
    replies: Vec<Reply>,
}

struct UploadFailure {
    message: String,
    retryable: bool,
}

impl UploadFailure {
    fn permanent(message: &str) -> Self {
        Self {
            message: message.into(),
            retryable: false,
        }
    }

    fn transient(message: &str) -> Self {
        Self {
            message: message.into(),
            retryable: true,
        }
    }
}

struct Api {
    client: Client,
    base: String,
}

async fn resolve_host(domain: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    Ok(tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::lookup_host((domain, port)),
    )
    .await
    .map_err(|_| NETWORK)?
    .map_err(|_| NETWORK)?
    .collect())
}

impl Api {
    async fn connect() -> Result<Self, String> {
        Self::connect_with(feedback_get_config().base_url, resolve_host, || {
            crate::network_proxy::current()
                .map(|pool| pool.clients.feedback.clone())
                .map_err(|_| NETWORK.to_owned())
        })
        .await
    }

    async fn connect_with(
        base: String,
        lookup: impl AsyncFnOnce(&str, u16) -> Result<Vec<SocketAddr>, String>,
        official_client: impl FnOnce() -> Result<Client, String>,
    ) -> Result<Self, String> {
        let url = endpoint(&base).ok_or(DISABLED)?;
        let mut builder = client_builder().https_only(true);
        // Only the authenticated fixed intake uses the global pool.
        if base == format!("{OFFICIAL}/api/feedback") {
            return Ok(Self {
                client: official_client()?,
                base,
            });
        }
        builder = builder.no_proxy();
        if let Some(domain) = url.domain() {
            let addrs = lookup(domain, url.port_or_known_default().unwrap_or(443)).await?;
            if addrs.is_empty() || addrs.iter().any(|a| blocked(a.ip())) {
                return Err(NETWORK.into());
            }
            builder = builder.resolve_to_addrs(domain, &addrs);
        }
        Ok(Self {
            client: builder.build().map_err(|_| NETWORK)?,
            base,
        })
    }

    async fn status(&self, id: &str, token: &str) -> Result<TicketStatus, String> {
        validate_ticket(id, token)?;
        let data: TicketStatus = receive(
            self.client
                .get(format!("{}/reports/{id}/status", self.base))
                .bearer_auth(token),
            1024 * 1024,
        )
        .await?;
        if data.ticket_id != id {
            return Err(INVALID.into());
        }
        Ok(data)
    }

    async fn reply(&self, id: &str, token: &str, body: &str) -> Result<Reply, String> {
        validate_ticket(id, token)?;
        validate_text(body, 1, 4000)?;
        receive(
            self.client
                .post(format!("{}/reports/{id}/reply", self.base))
                .bearer_auth(token)
                .json(&json!({"body": body.trim()})),
            MAX_JSON,
        )
        .await
    }

    async fn report(
        &self,
        input: &Submission,
        summary: &Value,
        key: &str,
    ) -> Result<Ticket, String> {
        let challenge: Challenge =
            receive(self.client.get(format!("{}/challenge", self.base)), 4096).await?;
        let proof = blocking(move || solve(challenge)).await?;
        // reports.js reads summary_json or diagnostics_summary. "summary" alone is ignored.
        let manifest = &summary["manifest"];
        let body = json!({
            "category": input.category,
            "reproducibility": input.reproducibility,
            "description": input.description.trim(),
            "contact": input.contact.trim(),
            "app_version": manifest["app_version"],
            "core_version": manifest["core_version"],
            "os": manifest["os"],
            "arch": manifest["arch"],
            "install_kind": manifest["install_kind"],
            "connection_mode": manifest["connection_mode"],
            "summary_json": summary,
            "expect_bundle": input.include_bundle,
            "idempotency_key": key,
            "pow": proof,
        })
        .to_string();
        if body.len() > MAX_JSON {
            return Err("反馈数据超过 64 KiB".into());
        }
        let ticket: Ticket = receive(
            self.client
                .post(format!("{}/reports", self.base))
                .header(header::CONTENT_TYPE, "application/json")
                .body(body),
            MAX_JSON,
        )
        .await?;
        if !TICKET.is_match(&ticket.ticket_id)
            || (!ticket.duplicate
                && !ticket
                    .ticket_token
                    .as_deref()
                    .is_some_and(|t| valid_token(t, "fbt_")))
        {
            return Err(INVALID.into());
        }
        Ok(ticket)
    }

    async fn upload(&self, ticket: &Ticket, bytes: bytes::Bytes) -> Result<(), UploadFailure> {
        let token = ticket
            .upload_token
            .as_deref()
            .filter(|t| valid_token(t, "fbu_"))
            .ok_or_else(|| UploadFailure::permanent("服务未签发上传凭据，可导出后手动分享"))?;
        if bytes.len() > cloud::MAX_ZIP.min(ticket.upload_max_bytes.unwrap_or(cloud::MAX_ZIP)) {
            return Err(UploadFailure::permanent("附件超过服务允许的大小"));
        }
        for attempt in 0..=1 {
            let result = self
                .client
                .put(format!("{}/reports/{}/bundle", self.base, ticket.ticket_id))
                .timeout(Duration::from_secs(45))
                .bearer_auth(token)
                .header(header::CONTENT_TYPE, "application/zip")
                .header(header::CONTENT_LENGTH, bytes.len())
                .body(bytes.clone())
                .send()
                .await;
            match result {
                Ok(r) if r.status().is_success() => return Ok(()),
                Ok(r)
                    if r.status().is_server_error()
                        || r.status() == StatusCode::REQUEST_TIMEOUT =>
                {
                    if attempt > 0 {
                        return Err(UploadFailure::transient(&response_error(r.status())));
                    }
                }
                Ok(r) => return Err(UploadFailure::permanent(&response_error(r.status()))),
                Err(e) if attempt == 0 && (e.is_timeout() || e.is_connect() || e.is_request()) => {}
                Err(_) => return Err(UploadFailure::transient(NETWORK)),
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        Err(UploadFailure::transient(NETWORK))
    }
}

pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
}

fn response_error(status: StatusCode) -> String {
    match status.as_u16() {
        404 => "回执无效或上传凭据已失效".into(),
        429 => "已达提交次数或附件额度上限，请稍后重试".into(),
        413 => "反馈内容过大".into(),
        300..=399 => "已拒绝反馈服务重定向".into(),
        _ => format!("反馈服务暂不可用（HTTP {}）", status.as_u16()),
    }
}

async fn receive<T: DeserializeOwned>(request: RequestBuilder, limit: usize) -> Result<T, String> {
    let mut response = request.send().await.map_err(|_| NETWORK)?;
    if !response.status().is_success() {
        return Err(response_error(response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| NETWORK)? {
        if bytes.len() + part.len() > limit {
            return Err(INVALID.into());
        }
        bytes.extend_from_slice(&part);
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID.into())
}

fn valid_token(token: &str, prefix: &str) -> bool {
    token
        .strip_prefix(prefix)
        .is_some_and(|v| v.len() == 64 && v.bytes().all(|c| c.is_ascii_hexdigit()))
}

fn validate_ticket(id: &str, token: &str) -> Result<(), String> {
    if !TICKET.is_match(id) || !valid_token(token, "fbt_") {
        return Err("本机回执无效".into());
    }
    Ok(())
}

fn validate_text(value: &str, min: usize, max: usize) -> Result<(), String> {
    if value.contains('\0') || value.trim().chars().count() < min || value.chars().count() > max {
        return Err(format!("请输入 {min}–{max} 个字符"));
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
struct Challenge {
    nonce: String,
    difficulty: u32,
    exp: u64,
    sig: String,
    #[serde(skip_deserializing)]
    counter: u32,
}

fn solve(mut challenge: Challenge) -> Result<Challenge, String> {
    if !(1..=24).contains(&challenge.difficulty)
        || challenge.nonce.len() != 32
        || challenge.sig.len() != 64
        || !challenge
            .nonce
            .bytes()
            .chain(challenge.sig.bytes())
            .all(|b| b.is_ascii_hexdigit())
    {
        return Err(INVALID.into());
    }
    let start = Instant::now();
    let prefix = Sha256::new()
        .chain_update(challenge.nonce.as_bytes())
        .chain_update(b":");
    for counter in 0..u32::MAX {
        if counter % 4096 == 0 && start.elapsed() > TIMEOUT {
            break;
        }
        let hash = prefix.clone().chain_update(counter.to_string()).finalize();
        if u32::from_be_bytes(hash[..4].try_into().unwrap()).leading_zeros() >= challenge.difficulty
        {
            challenge.counter = counter;
            return Ok(challenge);
        }
    }
    Err("提交验证超时，请稍后重试".into())
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "反馈处理失败")?
}

#[derive(Deserialize)]
struct Ticket {
    ticket_id: String,
    ticket_token: Option<String>,
    upload_token: Option<String>,
    upload_max_bytes: Option<usize>,
    duplicate: bool,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PreviewInput {
    #[serde(default)]
    frontend_debug: Vec<DebugEntry>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    preview_id: String,
    category: String,
    reproducibility: Option<String>,
    description: String,
    #[serde(default)]
    contact: String,
    include_bundle: bool,
    selected_files: Vec<String>,
    retry_ticket_id: Option<String>,
}

impl Submission {
    fn validate(&self) -> Result<(), String> {
        validate_text(&self.description, 10, 4000)?;
        validate_text(&self.contact, 0, 120)?;
        if !matches!(
            self.category.as_str(),
            "startup_failure"
                | "model_connection"
                | "ui_freeze_or_bug"
                | "update_failure"
                | "feature_request"
        ) || !matches!(
            self.reproducibility.as_deref(),
            None | Some("first" | "intermittent" | "always")
        ) {
            return Err("反馈类型或复现频率无效".into());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    ok: bool,
    ticket_id: String,
    ticket_token: Option<String>,
    duplicate: bool,
    bundle_uploaded: bool,
    bundle_error: Option<String>,
    can_retry: bool,
}

struct Pending {
    ticket: Ticket,
    zip: Option<bytes::Bytes>,
    uploaded: bool,
}

struct Preview {
    id: String,
    created: Instant,
    data: Bundle,
    pending: tokio::sync::Mutex<Option<Pending>>,
}

// StrictMode and multiple windows can request previews concurrently. A late
// completion can never overwrite a different window's reviewed content.
static PREVIEWS: Mutex<VecDeque<Arc<Preview>>> = Mutex::new(VecDeque::new());

fn preview_by_id(id: &str) -> Result<Arc<Preview>, String> {
    PREVIEWS
        .lock()
        .map_err(|_| EXPIRED)?
        .iter()
        .find(|p| p.id == id && p.created.elapsed() < Duration::from_secs(1800))
        .cloned()
        .ok_or_else(|| EXPIRED.into())
}

#[tauri::command]
pub async fn prepare_feedback_preview(
    state: State<'_, AppState>,
    input: PreviewInput,
) -> Result<Value, String> {
    let capture = Capture::from_state(&state)?;
    blocking(move || {
        let data = capture.prepare(input.frontend_debug);
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| "无法创建反馈预览")?;
        let id = format!("{:032x}", u128::from_be_bytes(random));
        let estimated = data.zip(&data.defaults(), None)?.len();
        let view = json!({
            "previewId": id,
            "summaryJson": data.summary.to_string(),
            "files": data.entries,
            "estimatedZipBytes": estimated,
            "warnings": data.warnings,
        });
        let mut cache = PREVIEWS.lock().map_err(|_| EXPIRED)?;
        cache.truncate(3);
        cache.push_front(Arc::new(Preview {
            id,
            created: Instant::now(),
            data,
            pending: Default::default(),
        }));
        Ok(view)
    })
    .await
}

async fn submit(api: &Api, preview: Arc<Preview>, input: Submission) -> Result<Receipt, String> {
    input.validate()?;
    let mut pending = preview
        .pending
        .try_lock()
        .map_err(|_| "正在提交，请勿重复操作")?;
    if let Some(id) = &input.retry_ticket_id {
        if pending.as_ref().is_none_or(|p| p.ticket.ticket_id != *id) {
            return Err(EXPIRED.into());
        }
    } else if pending.is_none() {
        let zip = if input.include_bundle {
            let snapshot = preview.clone();
            let files = input.selected_files.clone();
            Some(
                blocking(move || snapshot.data.zip(&files, None))
                    .await?
                    .into(),
            )
        } else {
            None
        };
        let ticket = api
            .report(&input, &preview.data.summary, &preview.id)
            .await?;
        *pending = Some(Pending {
            ticket,
            zip,
            uploaded: false,
        });
    }
    let pending = pending.as_mut().ok_or(EXPIRED)?;
    let ticket = &pending.ticket;
    let mut bundle_error = None;
    let mut can_retry = false;
    if let Some(zip) = &pending.zip {
        match api.upload(ticket, zip.clone()).await {
            Ok(()) => pending.uploaded = true,
            Err(e) => {
                // A lost PUT response can leave a consumed token and a complete bundle.
                pending.uploaded =
                    if let (Some(token), Some(_)) = (&ticket.ticket_token, &ticket.upload_token) {
                        api.status(&ticket.ticket_id, token)
                            .await
                            .is_ok_and(|v| v.has_bundle)
                    } else {
                        false
                    };
                if !pending.uploaded {
                    can_retry = e.retryable;
                    bundle_error = Some(e.message);
                }
            }
        }
        if pending.uploaded {
            pending.zip = None;
        }
    }
    Ok(Receipt {
        ok: true,
        ticket_id: ticket.ticket_id.clone(),
        ticket_token: ticket.ticket_token.clone(),
        duplicate: ticket.duplicate,
        bundle_uploaded: pending.uploaded,
        can_retry,
        bundle_error,
    })
}

#[tauri::command]
pub async fn submit_feedback(input: Submission) -> Result<Receipt, String> {
    let preview = preview_by_id(&input.preview_id)?;
    submit(&Api::connect().await?, preview, input).await
}

fn export_to(dir: &std::path::Path, data: &Bundle, input: &Submission) -> Result<String, String> {
    input.validate()?;
    let files = if input.include_bundle {
        input.selected_files.as_slice()
    } else {
        &[]
    };
    let contact = input.contact.trim();
    let description = if contact.is_empty() {
        input.description.clone()
    } else {
        input.description.replace(contact, "[已隐藏]")
    };
    let report = json!({
        "category": input.category,
        "reproducibility": input.reproducibility,
        "description": cloud::scrub(&description),
        "summary_json": data.summary,
    });
    let bytes = data.zip(files, Some(report))?;
    std::fs::create_dir_all(dir).map_err(|_| EXPORT_ERROR)?;
    let mut file = tempfile::Builder::new()
        .prefix("hermes-feedback-")
        .suffix(".zip")
        .tempfile_in(dir)
        .map_err(|_| EXPORT_ERROR)?;
    file.write_all(&bytes).map_err(|_| EXPORT_ERROR)?;
    let (_, path) = file.keep().map_err(|_| EXPORT_ERROR)?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn export_feedback_fallback(input: Submission) -> Result<String, String> {
    let preview = preview_by_id(&input.preview_id)?;
    blocking(move || {
        let dir = dirs::download_dir().ok_or(EXPORT_ERROR)?;
        export_to(&dir, &preview.data, &input)
    })
    .await
}

#[tauri::command]
pub async fn feedback_get_status(
    ticket_id: String,
    ticket_token: String,
) -> Result<TicketStatus, String> {
    Api::connect()
        .await?
        .status(&ticket_id, &ticket_token)
        .await
}

#[tauri::command]
pub async fn feedback_post_reply(
    ticket_id: String,
    ticket_token: String,
    body: String,
) -> Result<Reply, String> {
    Api::connect()
        .await?
        .reply(&ticket_id, &ticket_token, &body)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use wiremock::{
        matchers::{header as has_header, method, path},
        Mock, MockServer, ResponseTemplate,
    };

    const ID: &str = "FB-20261230-2ABC";
    const NONCE: &str = "0123456789abcdef0123456789abcdef";

    fn challenge(difficulty: u32) -> Value {
        json!({"nonce":NONCE,"difficulty":difficulty,"sig":"e".repeat(64),"exp":2000000000})
    }

    #[test]
    fn proof_matches_worker_utf8_and_big_endian_bits() {
        // Independently computed with Node's SHA-256 and Math.clz32.
        let proof = solve(serde_json::from_value(challenge(16)).unwrap()).unwrap();
        assert_eq!(proof.counter, 111324);
        for bits in [0, 25, u32::MAX] {
            assert!(solve(serde_json::from_value(challenge(bits)).unwrap()).is_err());
        }
    }

    #[test]
    fn official_identity_and_public_https_are_both_required() {
        let official = AppIdentity {
            app_identifier: COMMUNITY_APP_IDENTIFIER,
            site_base_url: OFFICIAL,
            ..APP_IDENTITY
        };
        assert_eq!(
            config(official, None).base_url,
            format!("{OFFICIAL}/api/feedback")
        );
        for identity in [
            AppIdentity {
                app_identifier: "org.private",
                ..official
            },
            AppIdentity {
                site_base_url: "",
                ..official
            },
        ] {
            let result = config(identity, None);
            assert!(!result.enabled && result.base_url.is_empty());
            assert!(!config(identity, Some("https://example.org")).enabled);
        }
        assert!(config(official, Some("https://feedback.example.org/api")).enabled);
        for raw in [
            "http://example.org",
            "https://user@example.org",
            "https://localhost",
            "https://10.0.0.1",
            "https://[::1]",
            "https://[::ffff:192.168.1.1]",
            "https://169.254.169.254",
            "https://2130706433",
            "https://example.org/?query",
            "https://example.org/#fragment",
        ] {
            assert!(!config(official, Some(raw)).enabled, "{raw}");
        }
        assert!(validate_ticket("../admin", "fbt_123").is_err());
    }

    #[tokio::test]
    async fn only_the_exact_official_intake_skips_dns_pinning() {
        let base = format!("{OFFICIAL}/api/feedback");
        let api = Api::connect_with(
            base.clone(),
            async |_, _| panic!("the official intake must use the system resolver or proxy"),
            || {
                Ok(client_builder()
                    .https_only(true)
                    .no_proxy()
                    .build()
                    .unwrap())
            },
        )
        .await
        .unwrap();
        assert_eq!(api.base, base);
        let server = MockServer::start().await;
        assert!(api
            .client
            .get(server.uri())
            .send()
            .await
            .unwrap_err()
            .is_builder());
        assert!(server.received_requests().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn custom_intakes_reject_fake_ips_and_mixed_dns_answers() {
        for base in [
            "https://feedback.example.org/v1",
            "https://desktop.hermesagent.org.cn.example.org/api/feedback",
            "https://desktop.hermesagent.org.cn:8443/api/feedback",
            "https://desktop.hermesagent.org.cn/api/feedback/custom",
        ] {
            for bad in [
                "198.18.0.1:443",
                "198.19.254.20:443",
                "[fc00::abcd]:443",
                "127.0.0.1:443",
            ] {
                let result = Api::connect_with(
                    base.into(),
                    async |_, _| Ok(vec!["1.1.1.1:443".parse().unwrap(), bad.parse().unwrap()]),
                    || panic!("a custom intake must never use a proxy"),
                )
                .await;
                assert_eq!(result.err().as_deref(), Some(NETWORK), "{base} {bad}");
            }
        }
    }

    #[tokio::test]
    async fn official_client_tunnels_https_through_the_configured_proxy() {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = reqwest::Proxy::https(listener.local_addr().unwrap().to_string()).unwrap();
        let api = Api::connect_with(
            format!("{OFFICIAL}/api/feedback"),
            async |_, _| panic!(),
            || {
                Ok(client_builder()
                    .https_only(true)
                    .no_proxy()
                    .proxy(proxy)
                    .build()
                    .unwrap())
            },
        )
        .await
        .unwrap();
        let tunnel = async {
            let (stream, _) = listener.accept().await.unwrap();
            BufReader::new(stream)
                .lines()
                .next_line()
                .await
                .unwrap()
                .unwrap()
        };
        // Only a loopback target, even if the client accidentally bypasses the proxy.
        let target = MockServer::start().await;
        let address = target.address();
        let request = api
            .client
            .get(format!("https://{address}/challenge"))
            .send();
        let (result, line) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(request, tunnel)
        })
        .await
        .unwrap();
        assert!(result.is_err()); // The test proxy closes after receiving CONNECT.
        assert_eq!(line, format!("CONNECT {address} HTTP/1.1"));
    }

    fn token() -> String {
        format!("fbt_{}", "a".repeat(64))
    }
    fn upload_token() -> String {
        format!("fbu_{}", "b".repeat(64))
    }
    fn api(server: &MockServer) -> Api {
        Api {
            client: client_builder().no_proxy().build().unwrap(),
            base: server.uri(),
        }
    }
    fn fixture() -> (Arc<Preview>, Submission) {
        let mut data = Bundle {
            summary: json!({"manifest":{"app_version":"1.0.8","core_version":"unknown","os":"macos",
            "arch":"aarch64","connection_mode":"managed","install_kind":"installer"}}),
            entries: vec![],
            warnings: vec![],
        };
        data.add(
            "diagnostics/manifest.json",
            data.summary["manifest"].to_string(),
            true,
        );
        data.add("errors.log", "deselected".into(), true);
        let preview = Arc::new(Preview {
            id: "abc".into(),
            created: Instant::now(),
            data,
            pending: Default::default(),
        });
        let input = Submission {
            preview_id: preview.id.clone(),
            category: "startup_failure".into(),
            reproducibility: Some("first".into()),
            description: "启动时内置内核一直没有响应".into(),
            contact: String::new(),
            include_bundle: true,
            selected_files: vec!["diagnostics/manifest.json".into()],
            retry_ticket_id: None,
        };
        (preview, input)
    }

    #[test]
    fn local_feedback_zip_contains_only_reviewed_data_without_contact_or_credentials() {
        use std::io::Read;
        let output = tempfile::TempDir::new().unwrap();
        let (preview, mut input) = fixture();
        input.contact = "my-contact".into();
        input
            .description
            .push_str(" macOS/Windows disk-space my-contact Bearer abcdefgh");
        for include in [true, false] {
            input.include_bundle = include;
            let path = export_to(output.path(), &preview.data, &input).unwrap();
            let mut zip = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
            assert_eq!(zip.len(), if include { 2 } else { 1 });
            assert!(zip.by_name("errors.log").is_err());
            let mut report = String::new();
            zip.by_name("feedback.json")
                .unwrap()
                .read_to_string(&mut report)
                .unwrap();
            assert!(!report.contains("my-contact") && !report.contains("abcdefgh"));
            let report: Value = serde_json::from_str(&report).unwrap();
            assert_eq!(report["summary_json"], preview.data.summary);
            assert!(report["description"].as_str().unwrap().contains("启动时"));
            assert!(report["description"]
                .as_str()
                .unwrap()
                .contains("macOS/Windows disk-space"));
        }
    }

    async fn mount_report(server: &MockServer, duplicate: bool) {
        Mock::given(method("GET"))
            .and(path("/challenge"))
            .respond_with(ResponseTemplate::new(200).set_body_json(challenge(9)))
            .expect(1)
            .mount(server)
            .await;
        let ticket = if duplicate {
            json!({"ticket_id":ID,"duplicate":true})
        } else {
            json!({"ticket_id":ID,"ticket_token":token(),"duplicate":false,"upload_token":upload_token(),"upload_max_bytes":cloud::MAX_ZIP})
        };
        Mock::given(method("POST"))
            .and(path("/reports"))
            .and(has_header("content-type", "application/json"))
            .respond_with(
                ResponseTemplate::new(if duplicate { 200 } else { 201 }).set_body_json(ticket),
            )
            .expect(1)
            .mount(server)
            .await;
    }

    #[tokio::test]
    async fn submission_matches_worker_contract_and_selected_snapshot() {
        let server = MockServer::start().await;
        mount_report(&server, false).await;
        Mock::given(method("PUT"))
            .and(path(format!("/reports/{ID}/bundle")))
            .and(has_header(
                "authorization",
                format!("Bearer {}", upload_token()).as_str(),
            ))
            .and(has_header("content-type", "application/zip"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let (preview, input) = fixture();
        let receipt = submit(&api(&server), preview.clone(), input).await.unwrap();
        assert!(receipt.ok && receipt.bundle_uploaded && !receipt.can_retry);
        assert_eq!(receipt.ticket_token.unwrap(), token());
        let requests = server.received_requests().await.unwrap();
        assert_eq!(requests.len(), 3);
        let body: Value = requests[1].body_json().unwrap();
        assert_eq!(body["summary_json"], preview.data.summary);
        assert_eq!(body["idempotency_key"], preview.id);
        assert_eq!(body["expect_bundle"], true);
        assert!(requests[1].body.len() <= MAX_JSON);
        let counter = body["pow"]["counter"].as_u64().unwrap();
        let digest = Sha256::digest(format!("{NONCE}:{counter}"));
        assert_eq!(digest[0], 0);
        assert!(digest[1] < 128);
        let put = &requests[2];
        assert_eq!(put.headers["content-length"], put.body.len().to_string());
        assert!(put.body.starts_with(b"PK\x03\x04"));
        let zip = zip::ZipArchive::new(Cursor::new(&put.body)).unwrap();
        assert_eq!(
            zip.file_names().collect::<Vec<_>>(),
            vec!["diagnostics/manifest.json"]
        );
    }

    #[tokio::test]
    async fn transient_failure_retries_once_then_can_retry_original_ticket_only() {
        let server = MockServer::start().await;
        mount_report(&server, false).await;
        Mock::given(method("PUT"))
            .respond_with(ResponseTemplate::new(503))
            .up_to_n_times(2)
            .expect(2)
            .mount(&server)
            .await;
        Mock::given(method("PUT"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let (preview, input) = fixture();
        let client = api(&server);
        let result = submit(&client, preview.clone(), input).await.unwrap();
        assert!(
            result.ok
                && !result.bundle_uploaded
                && result.can_retry
                && result.bundle_error.is_some()
        );
        assert_eq!(result.ticket_id, ID);
        assert_eq!(result.ticket_token.unwrap(), token());
        let (_, mut retry) = fixture();
        retry.retry_ticket_id = Some(ID.into());
        assert!(
            submit(&client, preview, retry)
                .await
                .unwrap()
                .bundle_uploaded
        );
    }

    #[tokio::test]
    async fn expired_upload_token_keeps_the_ticket_without_offering_a_dead_retry() {
        let server = MockServer::start().await;
        mount_report(&server, false).await;
        Mock::given(method("PUT"))
            .respond_with(ResponseTemplate::new(404))
            .expect(1)
            .mount(&server)
            .await;
        let (preview, input) = fixture();
        let receipt = submit(&api(&server), preview, input).await.unwrap();
        assert!(receipt.ok && receipt.bundle_error.is_some() && !receipt.can_retry);
        assert_eq!(receipt.ticket_token.unwrap(), token());
    }

    #[tokio::test]
    async fn consumed_upload_token_checks_status_after_a_lost_success_response() {
        let server = MockServer::start().await;
        mount_report(&server, false).await;
        Mock::given(method("PUT"))
            .respond_with(ResponseTemplate::new(404))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(path(format!("/reports/{ID}/status")))
            .and(has_header(
                "authorization",
                format!("Bearer {}", token()).as_str(),
            ))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "ticket_id": ID, "status": "new", "category": "startup_failure",
                "created_at": 123, "replies": [], "has_bundle": true
            })))
            .expect(1)
            .mount(&server)
            .await;
        let (preview, input) = fixture();
        let receipt = submit(&api(&server), preview, input).await.unwrap();
        assert!(receipt.bundle_uploaded && receipt.bundle_error.is_none() && !receipt.can_retry);
    }

    #[tokio::test]
    async fn duplicates_have_no_token_and_never_put_or_invent_a_receipt() {
        let server = MockServer::start().await;
        mount_report(&server, true).await;
        let (preview, input) = fixture();
        let result = submit(&api(&server), preview, input).await.unwrap();
        assert!(result.duplicate && result.ticket_token.is_none() && !result.can_retry);
        assert_eq!(server.received_requests().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn status_and_reply_are_bearer_only_and_redirects_are_refused() {
        let server = MockServer::start().await;
        let client = api(&server);
        let auth = format!("Bearer {}", token());
        Mock::given(method("GET"))
            .and(path(format!("/reports/{ID}/status")))
            .and(has_header("authorization", auth.as_str()))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!({"ticket_id":ID,"status":"new","category":"startup_failure","created_at":123,"replies":[],"has_bundle":false})),
            )
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("POST"))
            .and(path(format!("/reports/{ID}/reply")))
            .and(has_header("authorization", auth.as_str()))
            .and(wiremock::matchers::body_json(json!({"body":"补充说明"})))
            .respond_with(ResponseTemplate::new(201).set_body_json(json!({"id":12, "author":"reporter", "by_name":"反馈者","body":"补充说明","created_at":456})))
            .expect(1)
            .mount(&server)
            .await;
        assert_eq!(client.status(ID, &token()).await.unwrap().ticket_id, ID);
        assert_eq!(client.reply(ID, &token(), "补充说明").await.unwrap().id, 12);
        Mock::given(path("/challenge"))
            .respond_with(ResponseTemplate::new(302).insert_header("Location", "/other"))
            .mount(&server)
            .await;
        let (preview, input) = fixture();
        assert!(submit(&client, preview, input)
            .await
            .err()
            .unwrap()
            .contains("重定向"));
        assert_eq!(server.received_requests().await.unwrap().len(), 3);
    }
}
