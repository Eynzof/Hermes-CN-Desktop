use super::*;
use pretty_assertions::assert_eq;
use serial_test::serial;
use tempfile::TempDir;
use wiremock::matchers::{body_partial_json, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const SECRET: &str = "ding-secret-value-9876";
const DEVICE_CODE: &str = "device-code-private-1234";

/// 测试期间把钉钉的两个地址指到本机，结束后还原。
struct DingtalkServer(MockServer);

impl DingtalkServer {
    async fn start() -> Self {
        let server = MockServer::start().await;
        std::env::set_var("HERMES_IM_ONBOARDING_DINGTALK_URL", server.uri());
        std::env::set_var("HERMES_IM_ONBOARDING_DINGTALK_OPEN_URL", server.uri());
        Self(server)
    }

    async fn reply(&self, step: &str, response: ResponseTemplate) {
        Mock::given(method("POST"))
            .and(path(step))
            .respond_with(response)
            .mount(&self.0)
            .await;
    }

    async fn json(&self, step: &str, body: Value) {
        self.reply(step, ResponseTemplate::new(200).set_body_json(body))
            .await;
    }

    async fn with_qr(self) -> Self {
        self.json(
            "/app/registration/init",
            serde_json::json!({ "errcode": 0, "nonce": "nr_1" }),
        )
        .await;
        self.json(
            "/app/registration/begin",
            serde_json::json!({
                "errcode": 0,
                "device_code": DEVICE_CODE,
                "user_code": "AAAA-BBBB",
                "verification_uri_complete": "https://open-dev.dingtalk.com/scan?user_code=AAAA-BBBB",
                "expires_in": 7200,
                "interval": 2
            }),
        )
        .await;
        self
    }

    /// 之后的 poll 都返回 `body`。
    async fn poll_returns(&self, response: ResponseTemplate) {
        self.0.reset().await;
        self.reply("/app/registration/poll", response).await;
    }

    async fn poll_json(&self, body: Value) {
        self.poll_returns(ResponseTemplate::new(200).set_body_json(body))
            .await;
    }
}

impl Drop for DingtalkServer {
    fn drop(&mut self) {
        std::env::remove_var("HERMES_IM_ONBOARDING_DINGTALK_URL");
        std::env::remove_var("HERMES_IM_ONBOARDING_DINGTALK_OPEN_URL");
    }
}

fn success() -> Value {
    serde_json::json!({
        "errcode": 0, "status": "SUCCESS",
        "client_id": "ding-client-1", "client_secret": SECRET,
        "user_id": "manager1234", "robot_name": "Hermes"
    })
}

fn input(flow_id: Option<&str>, manual: Option<(&str, &str)>) -> ImOnboardingApplyInput {
    ImOnboardingApplyInput {
        platform: ImPlatform::Dingtalk,
        flow_id: flow_id.map(ToString::to_string),
        manual_credentials: manual.map(|(id, secret)| {
            serde_json::from_value(serde_json::json!({ "clientId": id, "clientSecret": secret }))
                .unwrap()
        }),
        settings: BTreeMap::new(),
        restart_gateway: Some(false),
        expected_hermes_home: None,
    }
}

fn env(items: &[(&str, &str)]) -> BTreeMap<String, String> {
    items
        .iter()
        .map(|(key, value)| (key.to_string(), value.to_string()))
        .collect()
}

fn patch(
    input: &ImOnboardingApplyInput,
    existing: &[(&str, &str)],
) -> Result<BTreeMap<String, String>, AppError> {
    apply_patch_from_input_with_existing(input, Some(&env(existing)))
}

async fn confirmed_flow(server: &DingtalkServer) -> String {
    let flow_id = begin().await.unwrap().flow_id;
    server.poll_json(success()).await;
    assert_eq!(poll(&flow_id).await.unwrap().status, "confirmed");
    flow_id
}

#[tokio::test]
#[serial]
async fn begin_asks_for_a_stream_bot_named_hermes() {
    let server = DingtalkServer::start().await.with_qr().await;
    let result = begin().await.unwrap();
    assert_eq!(result.status, "pending");
    assert_eq!(result.interval_seconds, 2);
    assert!(result.qr_url.unwrap().contains("open-dev.dingtalk.com"));

    let requests = server.0.received_requests().await.unwrap();
    let bodies: Vec<Value> = requests.iter().map(|r| r.body_json().unwrap()).collect();
    // 默认渠道：不传来源标识。
    assert_eq!(bodies[0], serde_json::json!({}));
    assert_eq!(bodies[1]["mode"], "STREAM");
    assert_eq!(bodies[1]["settings"], r#"{"defaultRobotName":"Hermes"}"#);
}

#[tokio::test]
#[serial]
async fn begin_reports_business_errors_and_network_errors_in_chinese() {
    let server = DingtalkServer::start().await;
    server
        .json(
            "/app/registration/init",
            serde_json::json!({ "errcode": 40035, "errmsg": "bad" }),
        )
        .await;
    let err = begin().await.unwrap_err().to_string();
    assert!(err.contains("40035"), "{err}");

    server.0.reset().await;
    server
        .reply("/app/registration/init", ResponseTemplate::new(502))
        .await;
    assert_eq!(begin().await.unwrap_err().to_string(), NETWORK_ERROR);

    std::env::set_var("HERMES_IM_ONBOARDING_DINGTALK_URL", "http://127.0.0.1:9");
    assert_eq!(begin().await.unwrap_err().to_string(), NETWORK_ERROR);
}

#[tokio::test]
#[serial]
async fn poll_covers_every_documented_status() {
    let server = DingtalkServer::start().await.with_qr().await;
    let flow_id = begin().await.unwrap().flow_id;
    for (status, reason, expected, copy) in [
        ("WAITING", None, "pending", "等待扫码"),
        ("SCANNED", None, "scanned", "选好组织"),
        ("CREATING", None, "creating", "正在创建"),
        ("SELECTING", None, "selecting", "已有的应用"),
        ("PUBLISHING", None, "publishing", "正在发布"),
        ("EXPIRED", None, "expired", "重新生成"),
        ("APPROVING", None, "approving", "企业管理员"),
        // 审批拖过有效期：告诉用户通过后再扫一次，而不是只说过期。
        ("EXPIRED", None, "expired", "先让管理员审批"),
        ("FAIL", Some("用户拒绝授权"), "denied", "被取消或拒绝"),
        // 审批中被拒绝，是管理员拒的，不能说成用户自己取消。
        ("FAIL", Some("已拒绝"), "denied", "管理员没有通过"),
        ("FAIL", Some("组织应用数已满"), "failed", "组织应用数已满"),
        ("FAIL", None, "failed", "没有说明原因"),
        ("SOMETHING_NEW", None, "pending", "继续完成"),
        ("SUCCESS", None, "failed", "没有给出密钥"),
    ] {
        let mut body = serde_json::json!({ "errcode": 0, "status": status });
        if let Some(reason) = reason {
            body["fail_reason"] = reason.into();
        }
        server.poll_json(body).await;
        let result = poll(&flow_id).await.unwrap();
        assert_eq!(result.status, expected, "{status}");
        let message = result.message.unwrap();
        assert!(message.contains(copy), "{status}: {message}");
        assert!(result.credential_summary.is_none());
    }
}

#[tokio::test]
#[serial]
async fn poll_keeps_going_after_network_trouble_but_stops_on_business_errors() {
    let server = DingtalkServer::start().await.with_qr().await;
    let flow_id = begin().await.unwrap().flow_id;
    for response in [
        ResponseTemplate::new(503),
        ResponseTemplate::new(429),
        ResponseTemplate::new(200).set_body_string("<html>"),
    ] {
        server.poll_returns(response).await;
        assert_eq!(poll(&flow_id).await.unwrap_err().to_string(), NETWORK_ERROR);
    }
    server
        .poll_json(serde_json::json!({ "errcode": -1, "errmsg": "busy" }))
        .await;
    assert!(poll(&flow_id)
        .await
        .unwrap_err()
        .to_string()
        .contains("自动重试"));
    server
        .poll_json(serde_json::json!({ "errcode": 400002, "errmsg": DEVICE_CODE }))
        .await;
    let failed = poll(&flow_id).await.unwrap();
    assert_eq!(failed.status, "failed");
    assert!(failed.message.unwrap().contains("400002"));

    // 网络恢复后，同一个二维码还能走完。
    server.poll_json(success()).await;
    assert_eq!(poll(&flow_id).await.unwrap().status, "confirmed");
}

#[tokio::test]
#[serial]
async fn poll_expires_locally_and_rejects_unknown_flows() {
    let server = DingtalkServer::start().await.with_qr().await;
    let flow_id = begin().await.unwrap().flow_id;
    server.0.reset().await;
    update_flow(&flow_id, |flow| {
        flow.expires_at = Instant::now() - Duration::from_secs(1)
    })
    .unwrap();
    assert_eq!(poll(&flow_id).await.unwrap().status, "expired");
    assert!(poll("dingtalk-missing")
        .await
        .unwrap_err()
        .to_string()
        .contains("重新生成"));
}

#[tokio::test]
#[serial]
async fn secrets_never_reach_the_page_debug_output_or_errors() {
    let server = DingtalkServer::start().await.with_qr().await;
    let begun = begin().await.unwrap();
    let mut seen = serde_json::to_string(&begun).unwrap();
    server
        .poll_json(serde_json::json!({ "errcode": 1, "errmsg": format!("bad {DEVICE_CODE}") }))
        .await;
    seen += &serde_json::to_string(&poll(&begun.flow_id).await.unwrap()).unwrap();
    server.poll_json(success()).await;
    seen += &serde_json::to_string(&poll(&begun.flow_id).await.unwrap()).unwrap();
    seen += &format!("{:?}", FLOWS.lock().unwrap().get(&begun.flow_id));
    server
        .reply(
            "/v1.0/oauth2/accessToken",
            ResponseTemplate::new(400).set_body_string(SECRET),
        )
        .await;
    let ready = patch(&input(Some(&begun.flow_id), None), &[]).unwrap();
    seen += &verify(&ready).await.unwrap_err().to_string();
    seen += &format!("{:?}", input(None, Some(("ding-client-1", SECRET))));

    for private in [SECRET, DEVICE_CODE, "manager1234"] {
        assert!(!seen.contains(private), "泄露了 {private}: {seen}");
    }
}

#[tokio::test]
#[serial]
async fn scanning_admits_the_scanner_and_lets_others_ask() {
    let server = DingtalkServer::start().await.with_qr().await;
    let flow_id = confirmed_flow(&server).await;
    let scanned = input(Some(&flow_id), None);
    assert_eq!(
        patch(&scanned, &[]).unwrap(),
        env(&[
            ("DINGTALK_CLIENT_ID", "ding-client-1"),
            ("DINGTALK_CLIENT_SECRET", SECRET),
            ("DINGTALK_ALLOWED_USERS", "manager1234"),
            ("DINGTALK_DM_POLICY", "pairing"),
        ])
    );

    // 同一个机器人再扫一次：保留已经允许的人。
    let same = patch(
        &scanned,
        &[
            ("DINGTALK_CLIENT_ID", "ding-client-1"),
            ("DINGTALK_ALLOWED_USERS", "'$:LWCP_v1:$abc'"),
        ],
    )
    .unwrap();
    assert_eq!(
        same["DINGTALK_ALLOWED_USERS"],
        "'$:LWCP_v1:$abc,manager1234'"
    );
    let unchanged = patch(
        &scanned,
        &[
            ("DINGTALK_CLIENT_ID", "ding-client-1"),
            ("DINGTALK_ALLOWED_USERS", "manager1234, other"),
        ],
    )
    .unwrap();
    assert!(!unchanged.contains_key("DINGTALK_ALLOWED_USERS"));
}

#[tokio::test]
#[serial]
async fn a_new_bot_does_not_inherit_access_from_the_old_one() {
    let server = DingtalkServer::start().await.with_qr().await;
    let flow_id = confirmed_flow(&server).await;
    let old = [
        ("DINGTALK_CLIENT_ID", "ding-old"),
        ("DINGTALK_CLIENT_SECRET", "old-secret"),
        ("DINGTALK_ALLOWED_USERS", "001,*"),
        ("DINGTALK_ALLOW_ALL_USERS", "true"),
        ("DINGTALK_HOME_CHANNEL", "cid-old"),
    ];
    let next = patch(&input(Some(&flow_id), None), &old).unwrap();
    assert_eq!(next["DINGTALK_ALLOWED_USERS"], "manager1234");
    assert_eq!(next["DINGTALK_ALLOW_ALL_USERS"], "");
    assert_eq!(next["DINGTALK_HOME_CHANNEL"], "");

    let typed = patch(&input(None, Some(("ding-new", "new-secret"))), &old).unwrap();
    assert_eq!(typed["DINGTALK_ALLOWED_USERS"], "");
    assert_eq!(typed["DINGTALK_CLIENT_SECRET"], "new-secret");
}

#[test]
fn manual_credentials_need_both_halves_for_a_new_bot() {
    let old = [
        ("DINGTALK_CLIENT_ID", "ding-old"),
        ("DINGTALK_CLIENT_SECRET", "old-secret"),
    ];
    let err = patch(&input(None, Some(("ding-new", ""))), &old).unwrap_err();
    assert!(err.to_string().contains("DINGTALK_CLIENT_SECRET"));
    // 只换密钥，或者什么都不填（重新启动）：沿用已保存的。
    let rotated = patch(&input(None, Some(("ding-old", "next"))), &old).unwrap();
    assert_eq!(rotated["DINGTALK_CLIENT_SECRET"], "next");
    let saved = patch(&input(None, None), &old).unwrap();
    assert_eq!(saved["DINGTALK_CLIENT_SECRET"], "old-secret");
}

#[test]
fn odd_staff_ids_never_reach_the_allowlist() {
    for id in ["*", "a,b", "a b", "a，b", "a\nb"] {
        assert_eq!(valid_staff_id(id.to_string()), None, "{id:?}");
    }
    assert_eq!(
        valid_staff_id("manager1234".to_string()).as_deref(),
        Some("manager1234")
    );
}

#[tokio::test]
#[serial]
async fn credentials_are_checked_before_saving() {
    let server = DingtalkServer::start().await;
    let ready = env(&[
        ("DINGTALK_CLIENT_ID", "ding-client-1"),
        ("DINGTALK_CLIENT_SECRET", SECRET),
    ]);
    Mock::given(method("POST"))
        .and(path("/v1.0/oauth2/accessToken"))
        .and(body_partial_json(
            serde_json::json!({ "appKey": "ding-client-1", "appSecret": SECRET }),
        ))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(serde_json::json!({ "accessToken": "t", "expireIn": 7200 })),
        )
        .mount(&server.0)
        .await;
    verify(&ready).await.unwrap();

    for (code, copy) in [(400, "不认这组"), (503, "暂时没有响应")] {
        server.0.reset().await;
        server
            .reply("/v1.0/oauth2/accessToken", ResponseTemplate::new(code))
            .await;
        let err = verify(&ready).await.unwrap_err().to_string();
        assert!(err.contains(copy) && err.contains("还没有保存"), "{err}");
    }
    std::env::set_var(
        "HERMES_IM_ONBOARDING_DINGTALK_OPEN_URL",
        "http://127.0.0.1:9",
    );
    let err = verify(&ready).await.unwrap_err().to_string();
    assert!(err.contains(NETWORK_ERROR), "{err}");
}

#[test]
fn a_refusal_is_not_blamed_on_the_wrong_person() {
    for (reason, last_status, copy) in [
        ("已拒绝", "scanned", "被取消或拒绝"),
        ("用户取消", "approving", "被取消或拒绝"),
        ("管理员拒绝了申请", "scanned", "管理员没有通过"),
        ("审批未通过", "approving", "管理员没有通过"),
    ] {
        let (status, message) = fail_status(Some(reason), last_status);
        assert_eq!(status, "denied");
        assert!(
            message.contains(copy) && message.contains(reason),
            "{message}"
        );
    }
}

#[test]
fn open_to_all_follows_the_kernel_rules() {
    use serde_yaml::Value::Null;
    for (items, open) in [
        (vec![], false),
        // 内核不认 on。
        (vec![("DINGTALK_ALLOW_ALL_USERS", "on")], false),
        (vec![("GATEWAY_ALLOW_ALL_USERS", "on")], false),
        (vec![("DINGTALK_ALLOW_ALL_USERS", "true # 临时")], true),
        (vec![("DINGTALK_ALLOWED_USERS", r#"["001", "*"]"#)], true),
        (vec![("DINGTALK_ALLOWED_USERS", "001")], false),
        (vec![("DINGTALK_ALLOW_ALL_USERS", "\"True\"")], true),
        (vec![("DINGTALK_ALLOW_ALL_USERS", "false")], false),
        (vec![("DINGTALK_ALLOWED_USERS", "'001, *'")], true),
        (vec![("GATEWAY_ALLOWED_USERS", "*")], true),
        (vec![("GATEWAY_ALLOW_ALL_USERS", "true")], true),
        (
            vec![
                ("GATEWAY_ALLOW_ALL_USERS", "true"),
                ("DINGTALK_ALLOWED_USERS", "001"),
            ],
            false,
        ),
    ] {
        assert_eq!(
            open_to_all(&env(&items), Some(&Null)),
            Some(open),
            "{items:?}"
        );
    }
}

#[test]
fn open_to_all_reads_config_yaml_like_the_kernel() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_str().unwrap();
    let listed = vec![("DINGTALK_ALLOWED_USERS", "001")];
    for (items, yaml, open) in [
        (vec![], "dingtalk: {allowed_users: '*'}", Some(true)),
        (vec![], "dingtalk: {allowed_users: ['001', '*']}", Some(true)),
        (
            vec![],
            "gateway: {platforms: {dingtalk: {extra: {allowed_users: ['*']}}}}",
            Some(true),
        ),
        (
            vec![],
            "platforms: {dingtalk: {extra: {allowed_users: '001'}}}\nallow_all_users: true",
            Some(false),
        ),
        (vec![], "allow_all_users: true", Some(true)),
        (vec![], "gateway: {allow_all_users: 'yes'}", Some(true)),
        (vec![], "allow_all_users: 'on'", Some(false)),
        (vec![], "model: test", Some(false)),
        // `.env` 里填了的优先。
        (listed.clone(), "dingtalk: {allowed_users: '*'}", Some(false)),
        (
            vec![("GATEWAY_ALLOW_ALL_USERS", "false")],
            "allow_all_users: true",
            Some(false),
        ),
        (
            vec![("GATEWAY_ALLOWED_USERS", "001")],
            "dingtalk: {allowed_users: '*'}",
            Some(true),
        ),
        // 读不准：几处不一致、要展开变量、适配器自己的名单、格式坏了。
        (
            vec![],
            "dingtalk: {allowed_users: '*'}\nplatforms: {dingtalk: {extra: {allowed_users: '001'}}}",
            None,
        ),
        (vec![], "dingtalk: {allowed_users: '${WHO}'}", None),
        (vec![("DINGTALK_ALLOWED_USERS", "${WHO}")], "", None),
        (vec![], "dingtalk: {allow_from: '*'}", None),
        (vec![], "dingtalk: [", None),
        // 名单已经写在 `.env` 里，config.yaml 坏了也读得准。
        (listed, "dingtalk: [", Some(false)),
    ] {
        fs::write(dir.path().join("config.yaml"), yaml).unwrap();
        let config = read_config(home);
        assert_eq!(
            open_to_all(&env(&items), config.as_ref()),
            open,
            "{items:?} {yaml}"
        );
    }
    fs::remove_file(dir.path().join("config.yaml")).unwrap();
    assert_eq!(
        open_to_all(&env(&[]), read_config(home).as_ref()),
        Some(false)
    );
}

#[tokio::test]
#[serial]
async fn rescanning_the_same_bot_keeps_the_open_setting_and_says_so() {
    let server = DingtalkServer::start().await.with_qr().await;
    let flow_id = confirmed_flow(&server).await;
    let mut saved = env(&[
        ("DINGTALK_CLIENT_ID", "ding-client-1"),
        ("DINGTALK_ALLOW_ALL_USERS", "true"),
    ]);
    let next = apply_patch_from_input_with_existing(&input(Some(&flow_id), None), Some(&saved));
    let next = next.unwrap();
    assert!(!next.contains_key("DINGTALK_ALLOW_ALL_USERS"));
    saved.extend(next);
    assert_eq!(open_to_all(&saved, None), Some(true));
}
