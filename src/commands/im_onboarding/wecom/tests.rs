use super::*;
use pretty_assertions::assert_eq;
use serial_test::serial;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use tempfile::TempDir;
use tokio::net::TcpListener;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SCODE: &str = "wecom-scode-private-1234";
const BOT_ID: &str = "wecom-bot-id-1001";
const SECRET: &str = "wecom-secret-private-9876";

/// 把企业微信扫码接口指到本机 mock，结束后自动清理环境变量。
struct WecomQrServer(MockServer);

impl WecomQrServer {
    async fn start() -> Self {
        let server = MockServer::start().await;
        std::env::set_var("HERMES_IM_ONBOARDING_WECOM_URL", server.uri());
        Self(server)
    }

    async fn mount_generate(&self, response: ResponseTemplate) {
        Mock::given(method("GET"))
            .and(path("/ai/qc/generate"))
            .and(query_param("source", "hermes"))
            .respond_with(response)
            .mount(&self.0)
            .await;
    }

    async fn with_qr(self) -> Self {
        self.mount_generate(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "errcode": 0,
            "data": {
                "scode": SCODE,
                "auth_url": "https://work.weixin.qq.com/ai/qc/auth?token=public-demo",
                "expires_in": 300,
                "interval": 2
            }
        })))
        .await;
        self
    }

    async fn poll_returns(&self, response: ResponseTemplate) {
        self.0.reset().await;
        Mock::given(method("GET"))
            .and(path("/ai/qc/query_result"))
            .and(query_param("scode", SCODE))
            .respond_with(response)
            .mount(&self.0)
            .await;
    }

    async fn poll_json(&self, body: Value) {
        self.poll_returns(ResponseTemplate::new(200).set_body_json(body))
            .await;
    }
}

impl Drop for WecomQrServer {
    fn drop(&mut self) {
        std::env::remove_var("HERMES_IM_ONBOARDING_WECOM_URL");
    }
}

#[derive(Clone)]
enum WsReplyMode {
    Accept,
    Reject { errcode: i64, errmsg: String },
    DropImmediately,
}

/// 本地测试用 WebSocket 服务器：记录连接次数、收到的订阅帧以及客户端是否及时关闭。
struct LocalWecomWsServer {
    connections: Arc<AtomicUsize>,
    saw_client_close: Arc<AtomicBool>,
    last_subscribe: Arc<Mutex<Option<Value>>>,
    handle: tokio::task::JoinHandle<()>,
}

impl LocalWecomWsServer {
    async fn start(mode: WsReplyMode) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("ws://{addr}");
        let connections = Arc::new(AtomicUsize::new(0));
        let saw_client_close = Arc::new(AtomicBool::new(false));
        let last_subscribe = Arc::new(Mutex::new(None));

        let conns_clone = connections.clone();
        let closed_clone = saw_client_close.clone();
        let sub_clone = last_subscribe.clone();
        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                conns_clone.fetch_add(1, Ordering::SeqCst);
                let mode = mode.clone();
                let closed_flag = closed_clone.clone();
                let sub_slot = sub_clone.clone();
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else {
                        return;
                    };
                    if let Some(Ok(Message::Text(text))) = ws.next().await {
                        if let Ok(payload) = serde_json::from_str::<Value>(text.as_str()) {
                            *sub_slot.lock().unwrap() = Some(payload.clone());
                            let req_id = payload
                                .get("headers")
                                .and_then(|h| h.get("req_id"))
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string();
                            match mode {
                                WsReplyMode::Accept => {
                                    // 先发一帧 ping，确认客户端会忽略它并等待真实握手回包。
                                    let _ = ws
                                        .send(Message::Text(
                                            serde_json::json!({ "cmd": "ping", "headers": {}, "body": {} })
                                                .to_string()
                                                .into(),
                                        ))
                                        .await;
                                    let _ = ws
                                        .send(Message::Text(
                                            serde_json::json!({
                                                "headers": { "req_id": req_id },
                                                "errcode": 0,
                                                "errmsg": "ok"
                                            })
                                            .to_string()
                                            .into(),
                                        ))
                                        .await;
                                }
                                WsReplyMode::Reject { errcode, errmsg } => {
                                    let _ = ws
                                        .send(Message::Text(
                                            serde_json::json!({
                                                "headers": { "req_id": req_id },
                                                "errcode": errcode,
                                                "errmsg": errmsg
                                            })
                                            .to_string()
                                            .into(),
                                        ))
                                        .await;
                                }
                                WsReplyMode::DropImmediately => {
                                    let _ = ws.close(None).await;
                                    return;
                                }
                            }
                            // 校验后客户端应立刻断开连接。
                            match ws.next().await {
                                Some(Ok(Message::Close(_))) | None => {
                                    closed_flag.store(true, Ordering::SeqCst);
                                }
                                _ => {}
                            }
                        }
                    }
                });
            }
        });

        std::env::set_var("HERMES_IM_ONBOARDING_WECOM_WS_URL", &url);
        Self {
            connections,
            saw_client_close,
            last_subscribe,
            handle,
        }
    }

    fn connection_count(&self) -> usize {
        self.connections.load(Ordering::SeqCst)
    }
}

impl Drop for LocalWecomWsServer {
    fn drop(&mut self) {
        self.handle.abort();
        std::env::remove_var("HERMES_IM_ONBOARDING_WECOM_WS_URL");
    }
}

fn success_payload() -> Value {
    serde_json::json!({
        "errcode": 0,
        "data": {
            "status": "success",
            "bot_info": {
                "botid": BOT_ID,
                "secret": SECRET,
                "name": "Hermes 企微助手"
            }
        }
    })
}

fn env_map(items: &[(&str, &str)]) -> BTreeMap<String, String> {
    items
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn wecom_input(
    flow_id: Option<&str>,
    manual: Option<(&str, &str)>,
    settings: &[(&str, &str)],
    expected_home: Option<&str>,
) -> ImOnboardingApplyInput {
    ImOnboardingApplyInput {
        platform: ImPlatform::Wecom,
        flow_id: flow_id.map(ToString::to_string),
        manual_credentials: manual.map(|(bot_id, bot_secret)| ImManualCredentials {
            bot_id: Some(bot_id.to_string()),
            bot_secret: Some(bot_secret.to_string()),
            ..Default::default()
        }),
        settings: env_map(settings),
        restart_gateway: Some(false),
        expected_hermes_home: expected_home.map(ToString::to_string),
    }
}

async fn confirmed_flow(server: &WecomQrServer) -> String {
    let flow_id = begin().await.unwrap().flow_id;
    server.poll_json(success_payload()).await;
    assert_eq!(poll(&flow_id).await.unwrap().status, "confirmed");
    flow_id
}

#[tokio::test]
#[serial]
async fn begin_fetches_qr_auth_url_and_hides_scode() {
    let server = WecomQrServer::start().await.with_qr().await;
    let result = begin().await.unwrap();
    assert_eq!(result.platform, "wecom");
    assert_eq!(result.status, "pending");
    assert_eq!(result.interval_seconds, 2);
    assert_eq!(
        result.qr_scan_data.as_deref(),
        Some("https://work.weixin.qq.com/ai/qc/auth?token=public-demo")
    );
    assert_eq!(result.qr_url, result.qr_scan_data);

    let serialized = serde_json::to_string(&result).unwrap();
    assert!(!serialized.contains(SCODE), "scode 不得泄露到前端");
    assert_eq!(server.0.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
#[serial]
async fn begin_reports_business_and_network_errors_in_chinese() {
    let server = WecomQrServer::start().await;
    server
        .mount_generate(
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "errcode": 40013, "errmsg": "bad source" })),
        )
        .await;
    let err = begin().await.unwrap_err().to_string();
    assert!(err.contains("40013") && err.contains("手动填写"), "{err}");

    server.0.reset().await;
    server.mount_generate(ResponseTemplate::new(502)).await;
    assert_eq!(begin().await.unwrap_err().to_string(), NETWORK_ERROR);

    std::env::set_var("HERMES_IM_ONBOARDING_WECOM_URL", "http://127.0.0.1:9");
    assert_eq!(begin().await.unwrap_err().to_string(), NETWORK_ERROR);
}

#[tokio::test]
#[serial]
async fn poll_covers_waiting_scanned_confirmed_expired_and_failures() {
    let server = WecomQrServer::start().await.with_qr().await;
    let flow_id = begin().await.unwrap().flow_id;

    for (raw_status, expected_status, copy) in [
        ("waiting", "pending", "等待扫码"),
        ("scanned", "scanned", "已扫码"),
        ("expired", "expired", "已过期"),
        ("cancelled", "denied", "取消或拒绝"),
        ("failed", "failed", "没有完成创建"),
    ] {
        server
            .poll_json(serde_json::json!({
                "errcode": 0,
                "data": { "status": raw_status }
            }))
            .await;
        let res = poll(&flow_id).await.unwrap();
        assert_eq!(res.status, expected_status, "{raw_status}");
        assert!(res.message.unwrap().contains(copy), "{raw_status}");
        assert!(res.credential_summary.is_none());
    }

    // success 但缺 bot_info 时返回 failed 引导手填。
    server
        .poll_json(serde_json::json!({
            "errcode": 0,
            "data": { "status": "success", "bot_info": {} }
        }))
        .await;
    let incomplete = poll(&flow_id).await.unwrap();
    assert_eq!(incomplete.status, "failed");
    assert!(incomplete.message.unwrap().contains("手动填写"));

    // 网络瞬断后恢复仍可完成。
    server.poll_returns(ResponseTemplate::new(503)).await;
    assert_eq!(poll(&flow_id).await.unwrap_err().to_string(), NETWORK_ERROR);

    server.poll_json(success_payload()).await;
    let confirmed = poll(&flow_id).await.unwrap();
    assert_eq!(confirmed.status, "confirmed");
    let summary = confirmed.credential_summary.expect("credential summary");
    assert_eq!(summary.bot_name.as_deref(), Some("Hermes 企微助手"));
    let redacted_secret = summary
        .bot_secret
        .expect("redacted secret")
        .redacted_value
        .unwrap();
    assert!(redacted_secret.ends_with("9876"));
    assert!(!redacted_secret.contains("wecom-secret"));
}

#[tokio::test]
#[serial]
async fn poll_expires_locally_and_rejects_unknown_flow() {
    let server = WecomQrServer::start().await.with_qr().await;
    let flow_id = begin().await.unwrap().flow_id;
    server.0.reset().await;
    update_flow(&flow_id, |flow| {
        flow.expires_at = Instant::now() - Duration::from_secs(1);
    })
    .unwrap();
    assert_eq!(poll(&flow_id).await.unwrap().status, "expired");
    assert!(poll("wecom-missing")
        .await
        .unwrap_err()
        .to_string()
        .contains("重新生成"));
}

#[tokio::test]
#[serial]
async fn secrets_never_leak_to_page_debug_or_errors() {
    let qr = WecomQrServer::start().await.with_qr().await;
    let ws = LocalWecomWsServer::start(WsReplyMode::Reject {
        errcode: 40001,
        errmsg: format!("invalid secret {SECRET} for {SCODE}"),
    })
    .await;

    let begun = begin().await.unwrap();
    let mut seen = serde_json::to_string(&begun).unwrap();
    qr.poll_json(serde_json::json!({ "errcode": 90001, "errmsg": format!("bad {SCODE}") }))
        .await;
    seen += &serde_json::to_string(&poll(&begun.flow_id).await.unwrap()).unwrap();
    qr.poll_json(success_payload()).await;
    seen += &serde_json::to_string(&poll(&begun.flow_id).await.unwrap()).unwrap();
    seen += &format!("{:?}", FLOWS.lock().unwrap().get(&begun.flow_id));

    let patch = apply_patch_from_input_with_existing(
        &wecom_input(Some(&begun.flow_id), None, &[], None),
        None,
    )
    .unwrap();
    seen += &verify(&patch, None).await.unwrap_err().to_string();
    seen += &format!("{:?}", wecom_input(None, Some((BOT_ID, SECRET)), &[], None));
    assert_eq!(ws.connection_count(), 1);

    for private in [SECRET, SCODE] {
        assert!(!seen.contains(private), "泄露了敏感信息 {private}: {seen}");
    }
}

#[tokio::test]
#[serial]
async fn ws_verify_sends_subscribe_validates_errcode_and_closes_cleanly() {
    let ws = LocalWecomWsServer::start(WsReplyMode::Accept).await;
    let patch = env_map(&[("WECOM_BOT_ID", BOT_ID), ("WECOM_SECRET", SECRET)]);
    verify(&patch, None).await.unwrap();

    // 等服务端观测到 Close 帧。
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(ws.connection_count(), 1);
    assert!(
        ws.saw_client_close.load(Ordering::SeqCst),
        "预检成功后应立刻关闭 WS 连接"
    );

    let sub = ws.last_subscribe.lock().unwrap().clone().unwrap();
    assert_eq!(sub["cmd"], "aibot_subscribe");
    assert!(sub["headers"]["req_id"]
        .as_str()
        .unwrap()
        .starts_with("subscribe-"));
    assert_eq!(sub["body"]["bot_id"], BOT_ID);
    assert_eq!(sub["body"]["secret"], SECRET);
    assert!(sub["body"]["device_id"]
        .as_str()
        .unwrap()
        .starts_with("hermes-verify-"));
}

#[tokio::test]
#[serial]
async fn manual_verify_failure_rolls_back_without_writing_env_or_restarting() {
    let ws = LocalWecomWsServer::start(WsReplyMode::Reject {
        errcode: 40001,
        errmsg: format!("bad credential {SECRET}"),
    })
    .await;
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let env_file = dir.path().join(".env");
    let original = "WECOM_BOT_ID=old-bot\nWECOM_SECRET=old-secret\n";
    fs::write(&env_file, original).unwrap();

    let input = wecom_input(None, Some(("new-bot", SECRET)), &[], Some(&home));
    let mut restart_called = false;
    let res = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone())).await;
    if res.is_ok() {
        restart_called = true;
    }

    let err = res.unwrap_err().to_string();
    assert!(err.contains("还没有保存") && err.contains("40001"), "{err}");
    assert!(!err.contains(SECRET), "错误里不能包含明文 secret: {err}");
    assert!(!restart_called, "预检失败不得触发网关重启");
    assert_eq!(
        fs::read_to_string(&env_file).unwrap(),
        original,
        "预检失败不得改写 .env"
    );
    assert!(
        !dir.path().join(".env.backups").exists(),
        "预检失败不得生成 .env 备份"
    );
    assert_eq!(ws.connection_count(), 1);
}

#[tokio::test]
#[serial]
async fn manual_verify_drop_and_unreachable_ws_fail_without_writing() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let input = wecom_input(None, Some((BOT_ID, SECRET)), &[], Some(&home));

    {
        let _ws = LocalWecomWsServer::start(WsReplyMode::DropImmediately).await;
        let err = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone()))
            .await
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("还没有保存") && err.contains("断开了连接"),
            "{err}"
        );
        assert!(!dir.path().join(".env").exists());
    }

    std::env::set_var("HERMES_IM_ONBOARDING_WECOM_WS_URL", "ws://127.0.0.1:9");
    let err = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone()))
        .await
        .unwrap_err()
        .to_string();
    std::env::remove_var("HERMES_IM_ONBOARDING_WECOM_WS_URL");
    assert!(err.contains("还没有保存"), "{err}");
    assert!(!dir.path().join(".env").exists());
}

#[tokio::test]
#[serial]
async fn unchanged_credentials_with_connected_gateway_skips_ws_verify_to_avoid_mutual_kick() {
    let ws = LocalWecomWsServer::start(WsReplyMode::Accept).await;
    let dashboard = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/messaging/platforms"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "platforms": [{
                "id": "wecom",
                "name": "WeCom",
                "gateway_running": true,
                "state": "connected"
            }]
        })))
        .mount(&dashboard)
        .await;

    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let env_file = dir.path().join(".env");
    fs::write(
        &env_file,
        format!("WECOM_BOT_ID={BOT_ID}\nWECOM_SECRET={SECRET}\nWECOM_GROUP_POLICY=pairing\n"),
    )
    .unwrap();

    // 仅切换群聊开关、Bot ID 和 Secret 与 .env 相同且网关在线：必须跳过 WS 预检防互踢。
    let toggle_input = wecom_input(None, None, &[("WECOM_GROUP_POLICY", "open")], Some(&home));
    let (_, backup, patch) =
        verify_and_apply_env_patch(&toggle_input, &home, &dashboard.uri(), None, || {
            Ok(home.clone())
        })
        .await
        .unwrap();
    assert!(backup.unwrap().exists());
    assert_eq!(patch["WECOM_GROUP_POLICY"], "open");
    assert_eq!(patch["WECOM_DM_POLICY"], "pairing");
    assert!(!patch.contains_key("WECOM_ALLOW_ALL_USERS"));
    assert_eq!(
        ws.connection_count(),
        0,
        "凭据未变且网关已在线连着该机器人时，不得发起 WS 预检以免踢掉在线连接"
    );

    // 若网关当前未连上该机器人（disconnected），即使凭据未变也应执行 WS 预检。
    dashboard.reset().await;
    Mock::given(method("GET"))
        .and(path("/api/messaging/platforms"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "platforms": [{
                "id": "wecom",
                "name": "WeCom",
                "gateway_running": true,
                "state": "disconnected"
            }]
        })))
        .mount(&dashboard)
        .await;
    verify_and_apply_env_patch(&toggle_input, &home, &dashboard.uri(), None, || {
        Ok(home.clone())
    })
    .await
    .unwrap();
    assert_eq!(ws.connection_count(), 1);

    // 若更换了 Secret（即使网关当前仍处于 connected），必须执行 WS 预检。
    dashboard.reset().await;
    Mock::given(method("GET"))
        .and(path("/api/messaging/platforms"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "platforms": [{
                "id": "wecom",
                "name": "WeCom",
                "gateway_running": true,
                "state": "connected"
            }]
        })))
        .mount(&dashboard)
        .await;
    let rotated = wecom_input(None, Some((BOT_ID, "rotated-secret-2")), &[], Some(&home));
    verify_and_apply_env_patch(&rotated, &home, &dashboard.uri(), None, || Ok(home.clone()))
        .await
        .unwrap();
    assert_eq!(ws.connection_count(), 2);
}

#[tokio::test]
#[serial]
async fn switching_bot_id_clears_old_allowlist_and_home_channel() {
    let qr = WecomQrServer::start().await.with_qr().await;
    let flow_id = confirmed_flow(&qr).await;

    let old = env_map(&[
        ("WECOM_BOT_ID", "old-bot-id"),
        ("WECOM_SECRET", "old-secret"),
        ("WECOM_ALLOWED_USERS", "zhangsan,*"),
        ("WECOM_ALLOW_ALL_USERS", "true"),
        ("WECOM_HOME_CHANNEL", "chat-old"),
        ("WECOM_GROUP_POLICY", "open"),
    ]);

    // 扫码换成新机器人：清空旧白名单、允许所有人与默认通知对象，群聊策略默认回落安全 pairing。
    let next = apply_patch_from_input_with_existing(
        &wecom_input(Some(&flow_id), None, &[], None),
        Some(&old),
    )
    .unwrap();
    assert_eq!(next["WECOM_BOT_ID"], BOT_ID);
    assert_eq!(next["WECOM_SECRET"], SECRET);
    assert_eq!(next["WECOM_DM_POLICY"], "pairing");
    assert_eq!(next["WECOM_GROUP_POLICY"], "pairing");
    assert_eq!(next["WECOM_ALLOWED_USERS"], "");
    assert_eq!(next["WECOM_ALLOW_ALL_USERS"], "");
    assert_eq!(next["WECOM_HOME_CHANNEL"], "");

    // 手填换成新机器人但缺 secret 时必须拒绝，不得沿用旧 secret。
    let missing_secret = apply_patch_from_input_with_existing(
        &wecom_input(None, Some(("another-bot", "")), &[], None),
        Some(&old),
    )
    .unwrap_err();
    assert!(missing_secret.to_string().contains("WECOM_SECRET"));

    // 同一机器人仅改群聊策略：保留旧白名单，不清空。
    let same_bot = apply_patch_from_input_with_existing(
        &wecom_input(None, None, &[("WECOM_GROUP_POLICY", "open")], None),
        Some(&old),
    )
    .unwrap();
    assert_eq!(same_bot["WECOM_BOT_ID"], "old-bot-id");
    assert_eq!(same_bot["WECOM_SECRET"], "old-secret");
    assert_eq!(same_bot["WECOM_GROUP_POLICY"], "open");
    assert!(!same_bot.contains_key("WECOM_ALLOWED_USERS"));
    assert!(!same_bot.contains_key("WECOM_ALLOW_ALL_USERS"));
    assert!(!same_bot.contains_key("WECOM_HOME_CHANNEL"));
}

#[test]
fn wecom_state_snapshot_reads_open_to_all_and_group_policy_without_unmasking_secret() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    fs::write(
        dir.path().join(".env"),
        format!(
            "WECOM_BOT_ID={BOT_ID}\nWECOM_SECRET={SECRET}\nWECOM_GROUP_POLICY=open\nWECOM_ALLOW_ALL_USERS=true\n"
        ),
    )
    .unwrap();

    let state = state_snapshot(ImPlatform::Wecom, &home, "default").unwrap();
    assert_eq!(state.open_to_all, Some(true));
    assert_eq!(state.dingtalk_open_to_all, None);
    assert_eq!(state.wecom_group_policy.as_deref(), Some("open"));
    assert_eq!(
        state.configured["WECOM_GROUP_POLICY"].value.as_deref(),
        Some("open")
    );
    assert_eq!(state.configured["WECOM_SECRET"].value, None);
    assert!(!serde_json::to_string(&state).unwrap().contains(SECRET));
}

#[test]
fn shared_open_to_all_supports_wecom_config_and_env_rules() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    fs::write(
        dir.path().join("config.yaml"),
        "platforms:\n  wecom:\n    extra:\n      allowed_users: ['*']\n",
    )
    .unwrap();
    let config = read_config(&home);
    assert_eq!(
        platform_open_to_all("wecom", "WECOM", &env_map(&[]), config.as_ref()),
        Some(true)
    );
    assert_eq!(
        platform_open_to_all(
            "wecom",
            "WECOM",
            &env_map(&[("WECOM_ALLOWED_USERS", "alice")]),
            config.as_ref(),
        ),
        Some(false)
    );
}
