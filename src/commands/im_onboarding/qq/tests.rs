use super::*;
use aes_gcm::aead::Aead;
use pretty_assertions::assert_eq;
use serial_test::serial;
use tempfile::TempDir;
use wiremock::matchers::{body_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const TASK_ID: &str = "qq-task-demo-2026";
const APP_ID: &str = "102000888";
const SECRET: &str = "qq-secret-private-9876";
const ACCESS_TOKEN: &str = "qq-access-token-private-5555";
const SCANNER_OPENID: &str = "OPENID_SCANNER_ABCDEF123456";

/// 把 QQ 扫码、认证和网关接口指到本机 wiremock，结束后自动清理环境变量。
struct QqMockServers {
    portal: MockServer,
    auth: MockServer,
    api: MockServer,
}

impl QqMockServers {
    async fn start() -> Self {
        let portal = MockServer::start().await;
        let auth = MockServer::start().await;
        let api = MockServer::start().await;
        std::env::set_var("HERMES_IM_ONBOARDING_QQ_PORTAL_URL", portal.uri());
        std::env::set_var(
            "HERMES_IM_ONBOARDING_QQ_AUTH_URL",
            format!("{}/app/getAppAccessToken", auth.uri()),
        );
        std::env::set_var("HERMES_IM_ONBOARDING_QQ_API_URL", api.uri());
        Self { portal, auth, api }
    }

    async fn mount_create_task(&self, response: ResponseTemplate) {
        Mock::given(method("POST"))
            .and(path("/lite/create_bind_task"))
            .and(header("accept", "application/json"))
            .and(header("user-agent", USER_AGENT))
            .respond_with(response)
            .mount(&self.portal)
            .await;
    }

    async fn mount_create_ok(&self) {
        self.mount_create_task(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "retcode": 0,
            "msg": "ok",
            "data": { "task_id": TASK_ID }
        })))
        .await;
    }

    async fn mount_poll(&self, response: ResponseTemplate) {
        self.portal.reset().await;
        Mock::given(method("POST"))
            .and(path("/lite/poll_bind_result"))
            .and(header("accept", "application/json"))
            .and(header("user-agent", USER_AGENT))
            .and(body_json(serde_json::json!({ "task_id": TASK_ID })))
            .respond_with(response)
            .mount(&self.portal)
            .await;
    }

    async fn mount_poll_json(&self, body: Value) {
        self.mount_poll(ResponseTemplate::new(200).set_body_json(body))
            .await;
    }

    async fn mount_verify_ok(&self, app_id: &str, client_secret: &str) {
        self.auth.reset().await;
        self.api.reset().await;
        Mock::given(method("POST"))
            .and(path("/app/getAppAccessToken"))
            .and(body_json(serde_json::json!({
                "appId": app_id,
                "clientSecret": client_secret,
            })))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "access_token": ACCESS_TOKEN,
                "expires_in": 7200,
            })))
            .mount(&self.auth)
            .await;

        Mock::given(method("GET"))
            .and(path("/gateway"))
            .and(header("authorization", format!("QQBot {ACCESS_TOKEN}")))
            .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
                "url": "wss://api.sgroup.qq.com/websocket",
            })))
            .mount(&self.api)
            .await;
    }
}

impl Drop for QqMockServers {
    fn drop(&mut self) {
        for key in [
            "HERMES_IM_ONBOARDING_QQ_PORTAL_URL",
            "HERMES_IM_ONBOARDING_QQ_AUTH_URL",
            "HERMES_IM_ONBOARDING_QQ_API_URL",
        ] {
            std::env::remove_var(key);
        }
    }
}

fn encrypt_for_test(plaintext: &str, key_base64: &str) -> String {
    let key_bytes = base64::engine::general_purpose::STANDARD
        .decode(key_base64)
        .unwrap();
    let key: [u8; 32] = key_bytes.try_into().unwrap();
    let cipher = Aes256Gcm::new((&key).into());
    let iv: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    let nonce = Nonce::from(iv);
    let mut combined = iv.to_vec();
    let ciphertext = cipher.encrypt(&nonce, plaintext.as_bytes()).unwrap();
    combined.extend_from_slice(&ciphertext);
    base64::engine::general_purpose::STANDARD.encode(combined)
}

fn env_map(items: &[(&str, &str)]) -> BTreeMap<String, String> {
    items
        .iter()
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect()
}

fn qq_input(
    flow_id: Option<&str>,
    manual: Option<(&str, &str)>,
    settings: &[(&str, &str)],
    expected_home: Option<&str>,
) -> ImOnboardingApplyInput {
    ImOnboardingApplyInput {
        platform: ImPlatform::Qqbot,
        flow_id: flow_id.map(ToString::to_string),
        manual_credentials: manual.map(|(app_id, app_secret)| ImManualCredentials {
            app_id: Some(app_id.to_string()),
            app_secret: Some(app_secret.to_string()),
            ..Default::default()
        }),
        settings: env_map(settings),
        restart_gateway: Some(false),
        expected_hermes_home: expected_home.map(ToString::to_string),
    }
}

#[tokio::test]
#[serial]
async fn aes_gcm_scan_poll_decrypt_and_apply_roundtrip() {
    let servers = QqMockServers::start().await;
    servers.mount_create_ok().await;

    let begun = begin().await.unwrap();
    assert_eq!(begun.platform, "qqbot");
    assert_eq!(begun.status, "pending");
    assert_eq!(begun.interval_seconds, 2);
    assert_eq!(
        begun.qr_scan_data.as_deref(),
        Some("https://q.qq.com/qqbot/openclaw/connect.html?task_id=qq-task-demo-2026&_wv=2&source=hermes")
    );
    assert_eq!(begun.qr_url, begun.qr_scan_data);

    // 读取 begin 请求中的随机 32 字节 base64 key，用真实 AES-256-GCM 加密回传 secret。
    let reqs = servers.portal.received_requests().await.unwrap();
    assert_eq!(reqs.len(), 1);
    let create_body: Value = serde_json::from_slice(&reqs[0].body).unwrap();
    let key_b64 = create_body["key"].as_str().unwrap().to_string();
    assert_eq!(
        base64::engine::general_purpose::STANDARD
            .decode(&key_b64)
            .unwrap()
            .len(),
        32
    );
    // AES key 绝不能出现在返回给前端的响应里。
    let begun_json = serde_json::to_string(&begun).unwrap();
    assert!(!begun_json.contains(&key_b64));

    // status 0 / 1 映射为 pending，status 3 映射为 expired。
    for (raw_status, expected_status) in [
        (BIND_STATUS_NONE, "pending"),
        (BIND_STATUS_PENDING, "pending"),
        (BIND_STATUS_EXPIRED, "expired"),
    ] {
        servers
            .mount_poll_json(serde_json::json!({
                "retcode": 0,
                "data": { "status": raw_status }
            }))
            .await;
        let polled = poll(&begun.flow_id).await.unwrap();
        assert_eq!(polled.status, expected_status);
        assert!(polled.credential_summary.is_none());
    }

    // status 2 成功：bot_appid 为数字也能兼容，Rust 内存解密后前端仅见脱敏摘要。
    let encrypted_secret = encrypt_for_test(SECRET, &key_b64);
    servers
        .mount_poll_json(serde_json::json!({
            "retcode": 0,
            "data": {
                "status": BIND_STATUS_COMPLETED,
                "bot_appid": 102000888,
                "bot_encrypt_secret": encrypted_secret,
                "user_openid": SCANNER_OPENID,
            }
        }))
        .await;
    let confirmed = poll(&begun.flow_id).await.unwrap();
    assert_eq!(confirmed.status, "confirmed");
    let confirmed_json = serde_json::to_string(&confirmed).unwrap();
    assert!(!confirmed_json.contains(SECRET), "明文 secret 不得返回前端");
    assert!(!confirmed_json.contains(&key_b64), "AES key 不得返回前端");
    assert!(!format!("{:?}", FLOWS.lock().unwrap().get(&begun.flow_id)).contains(SECRET));
    let summary = confirmed.credential_summary.expect("credential summary");
    assert_eq!(
        summary.app_secret.unwrap().redacted_value.as_deref(),
        Some("••••9876")
    );
    assert!(summary.open_id.unwrap().is_set);

    // 预检通过并落盘 .env，扫码人 OpenID 自动写入 QQ_ALLOWED_USERS。
    servers.mount_verify_ok(APP_ID, SECRET).await;
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let input = qq_input(Some(&begun.flow_id), None, &[], Some(&home));
    let (env_file, _, patch) =
        verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone()))
            .await
            .unwrap();

    assert_eq!(patch["QQ_APP_ID"], APP_ID);
    assert_eq!(patch["QQ_CLIENT_SECRET"], SECRET);
    assert_eq!(patch["QQ_DM_POLICY"], "pairing");
    assert_eq!(patch["QQ_GROUP_POLICY"], "pairing");
    assert_eq!(patch["QQ_ALLOWED_USERS"], SCANNER_OPENID);
    let content = fs::read_to_string(&env_file).unwrap();
    assert!(content.contains(&format!("QQ_APP_ID={APP_ID}")));
    assert!(content.contains(&format!("QQ_ALLOWED_USERS={SCANNER_OPENID}")));
    assert_eq!(servers.auth.received_requests().await.unwrap().len(), 1);
    assert_eq!(servers.api.received_requests().await.unwrap().len(), 1);
}

#[tokio::test]
#[serial]
async fn poll_handles_corrupted_ciphertext_and_business_errors_gracefully() {
    let servers = QqMockServers::start().await;
    servers.mount_create_ok().await;
    let begun = begin().await.unwrap();

    // 密文被篡改或密钥不匹配时返回 failed 并引导手填，不 panic。
    let wrong_key = base64::engine::general_purpose::STANDARD.encode([9u8; 32]);
    servers
        .mount_poll_json(serde_json::json!({
            "retcode": 0,
            "data": {
                "status": BIND_STATUS_COMPLETED,
                "bot_appid": APP_ID,
                "bot_encrypt_secret": encrypt_for_test(SECRET, &wrong_key),
                "user_openid": SCANNER_OPENID,
            }
        }))
        .await;
    let bad = poll(&begun.flow_id).await.unwrap();
    assert_eq!(bad.status, "failed");
    assert!(bad.message.unwrap().contains("手动填写"));

    // 密文过短（小于 IV+tag 28 字节）。
    servers
        .mount_poll_json(serde_json::json!({
            "retcode": 0,
            "data": {
                "status": BIND_STATUS_COMPLETED,
                "bot_appid": APP_ID,
                "bot_encrypt_secret": base64::engine::general_purpose::STANDARD.encode(b"short"),
            }
        }))
        .await;
    assert_eq!(poll(&begun.flow_id).await.unwrap().status, "failed");

    // 业务非零 retcode。
    servers
        .mount_poll_json(serde_json::json!({ "retcode": 10001, "msg": "invalid task" }))
        .await;
    let err_poll = poll(&begun.flow_id).await.unwrap();
    assert_eq!(err_poll.status, "failed");
    assert!(err_poll.message.unwrap().contains("10001"));
}

#[tokio::test]
#[serial]
async fn verify_step1_token_failure_rolls_back_without_writing_env_or_leaking_secret() {
    let servers = QqMockServers::start().await;
    Mock::given(method("POST"))
        .and(path("/app/getAppAccessToken"))
        .respond_with(ResponseTemplate::new(401).set_body_json(serde_json::json!({
            "code": 11244,
            "message": format!("invalid appSecret {SECRET}")
        })))
        .mount(&servers.auth)
        .await;

    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let env_file = dir.path().join(".env");
    let original = "QQ_APP_ID=old-app\nQQ_CLIENT_SECRET=old-secret\n";
    fs::write(&env_file, original).unwrap();

    let input = qq_input(None, Some((APP_ID, SECRET)), &[], Some(&home));
    let mut restart_called = false;
    let res = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone())).await;
    if res.is_ok() {
        restart_called = true;
    }

    let err = res.unwrap_err().to_string();
    assert!(err.contains("还没有保存") && err.contains("AppID"), "{err}");
    assert!(!err.contains(SECRET), "错误信息不得包含明文 secret: {err}");
    assert!(!restart_called, "预检失败不得重启网关");
    assert_eq!(
        fs::read_to_string(&env_file).unwrap(),
        original,
        "预检失败不得改写 .env"
    );
    assert!(
        !dir.path().join(".env.backups").exists(),
        "预检失败不得生成备份"
    );
    // Step 1 失败后不应再打 Step 2 /gateway。
    assert_eq!(servers.api.received_requests().await.unwrap().len(), 0);
}

#[tokio::test]
#[serial]
async fn verify_step2_gateway_ip_whitelist_and_banned_failures_roll_back_cleanly() {
    let servers = QqMockServers::start().await;
    Mock::given(method("POST"))
        .and(path("/app/getAppAccessToken"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "access_token": ACCESS_TOKEN,
            "expires_in": 7200,
        })))
        .mount(&servers.auth)
        .await;

    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let env_file = dir.path().join(".env");
    let original = "QQ_APP_ID=old-app\nQQ_CLIENT_SECRET=old-secret\n";
    fs::write(&env_file, original).unwrap();

    // Case 1: /gateway 返回 403 IP 白名单拒绝。
    Mock::given(method("GET"))
        .and(path("/gateway"))
        .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({
            "code": 11298,
            "message": format!("ip not in whitelist for token {ACCESS_TOKEN}")
        })))
        .mount(&servers.api)
        .await;

    let input = qq_input(None, Some((APP_ID, SECRET)), &[], Some(&home));
    let ip_err = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone()))
        .await
        .unwrap_err()
        .to_string();
    assert!(
        ip_err.contains("还没有保存") && ip_err.contains("IP 白名单"),
        "{ip_err}"
    );
    assert!(!ip_err.contains(SECRET) && !ip_err.contains(ACCESS_TOKEN));
    assert_eq!(fs::read_to_string(&env_file).unwrap(), original);
    assert!(!dir.path().join(".env.backups").exists());

    // Case 2: /gateway 返回 4915 机器人被封禁。
    servers.api.reset().await;
    Mock::given(method("GET"))
        .and(path("/gateway"))
        .respond_with(ResponseTemplate::new(403).set_body_json(serde_json::json!({
            "code": 4915,
            "message": "bot is banned"
        })))
        .mount(&servers.api)
        .await;
    let ban_err = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone()))
        .await
        .unwrap_err()
        .to_string();
    assert!(
        ban_err.contains("还没有保存") && ban_err.contains("封禁"),
        "{ban_err}"
    );
    assert_eq!(fs::read_to_string(&env_file).unwrap(), original);
    assert!(!dir.path().join(".env.backups").exists());

    // Case 3: /gateway 返回 200 但缺 url 字段。
    servers.api.reset().await;
    Mock::given(method("GET"))
        .and(path("/gateway"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({})))
        .mount(&servers.api)
        .await;
    let bad_url_err = verify_and_apply_env_patch(&input, &home, "", None, || Ok(home.clone()))
        .await
        .unwrap_err()
        .to_string();
    assert!(bad_url_err.contains("还没有保存"), "{bad_url_err}");
    assert_eq!(fs::read_to_string(&env_file).unwrap(), original);
}

#[tokio::test]
#[serial]
async fn switching_bot_clears_old_allowlist_and_writes_new_scanner_openid() {
    let servers = QqMockServers::start().await;
    servers.mount_create_ok().await;
    let begun = begin().await.unwrap();
    let reqs = servers.portal.received_requests().await.unwrap();
    let key_b64 = serde_json::from_slice::<Value>(&reqs[0].body).unwrap()["key"]
        .as_str()
        .unwrap()
        .to_string();

    servers
        .mount_poll_json(serde_json::json!({
            "retcode": 0,
            "data": {
                "status": BIND_STATUS_COMPLETED,
                "bot_appid": APP_ID,
                "bot_encrypt_secret": encrypt_for_test(SECRET, &key_b64),
                "user_openid": SCANNER_OPENID,
            }
        }))
        .await;
    assert_eq!(poll(&begun.flow_id).await.unwrap().status, "confirmed");

    let old = env_map(&[
        ("QQ_APP_ID", "old-qq-app-id"),
        ("QQ_CLIENT_SECRET", "old-qq-secret"),
        ("QQ_ALLOWED_USERS", "OLD_USER_1,OLD_USER_2"),
        ("QQ_ALLOW_ALL_USERS", "true"),
        ("QQ_HOME_CHANNEL", "OLD_HOME_CHANNEL"),
        ("QQBOT_HOME_CHANNEL", "OLD_QQBOT_HOME"),
        ("QQ_GROUP_POLICY", "open"),
    ]);

    // 扫码切换到新机器人：清空旧白名单、允许所有人与旧默认通知对象，写入新扫码人 OpenID。
    let switched = apply_patch_from_input_with_existing(
        &qq_input(Some(&begun.flow_id), None, &[], None),
        Some(&old),
    )
    .unwrap();
    assert_eq!(switched["QQ_APP_ID"], APP_ID);
    assert_eq!(switched["QQ_CLIENT_SECRET"], SECRET);
    assert_eq!(switched["QQ_DM_POLICY"], "pairing");
    assert_eq!(switched["QQ_GROUP_POLICY"], "pairing");
    assert_eq!(switched["QQ_ALLOWED_USERS"], SCANNER_OPENID);
    assert_eq!(switched["QQ_ALLOW_ALL_USERS"], "");
    assert_eq!(switched["QQ_HOME_CHANNEL"], "");
    assert_eq!(switched["QQBOT_HOME_CHANNEL"], "");

    // 手填切换到新机器人但缺 secret 时拒绝，绝不沿用旧 secret。
    let missing_secret = apply_patch_from_input_with_existing(
        &qq_input(None, Some(("another-app-id", "")), &[], None),
        Some(&old),
    )
    .unwrap_err();
    assert!(missing_secret.to_string().contains("QQ_CLIENT_SECRET"));

    // 同一机器人重新扫码：合并新扫码人 OpenID 到现有白名单，且严禁覆盖已有非空 QQ_HOME_CHANNEL。
    let same_bot_env = env_map(&[
        ("QQ_APP_ID", APP_ID),
        ("QQ_CLIENT_SECRET", SECRET),
        ("QQ_ALLOWED_USERS", "EXISTING_USER_1"),
        ("QQ_HOME_CHANNEL", "KEEP_THIS_HOME_CHANNEL"),
        ("QQ_GROUP_POLICY", "open"),
    ]);
    let rescanned = apply_patch_from_input_with_existing(
        &qq_input(Some(&begun.flow_id), None, &[], None),
        Some(&same_bot_env),
    )
    .unwrap();
    assert_eq!(
        rescanned["QQ_ALLOWED_USERS"],
        format!("EXISTING_USER_1,{SCANNER_OPENID}")
    );
    assert_eq!(rescanned["QQ_GROUP_POLICY"], "open");
    assert!(
        !rescanned.contains_key("QQ_HOME_CHANNEL"),
        "同机器人扫码不得覆盖已有非空 QQ_HOME_CHANNEL"
    );
}

#[tokio::test]
#[serial]
async fn toggling_only_group_policy_skips_network_verify_and_preserves_credentials_and_allowlist() {
    let servers = QqMockServers::start().await;
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    let env_file = dir.path().join(".env");
    fs::write(
        &env_file,
        format!(
            "QQ_APP_ID={APP_ID}\nQQ_CLIENT_SECRET={SECRET}\nQQ_ALLOWED_USERS={SCANNER_OPENID}\nQQ_HOME_CHANNEL=HOME_KEEP\nQQ_GROUP_POLICY=pairing\n"
        ),
    )
    .unwrap();

    // 仅切换群聊开关：不传新凭据，绝不触发任何外网预检请求，并保留原有凭据、白名单和 Home Channel。
    let toggle_input = qq_input(None, None, &[("QQ_GROUP_POLICY", "open")], Some(&home));
    let (_, backup, patch) =
        verify_and_apply_env_patch(&toggle_input, &home, "", None, || Ok(home.clone()))
            .await
            .unwrap();
    assert!(backup.unwrap().exists());
    assert_eq!(patch["QQ_APP_ID"], APP_ID);
    assert_eq!(patch["QQ_CLIENT_SECRET"], SECRET);
    assert_eq!(patch["QQ_GROUP_POLICY"], "open");
    assert_eq!(patch["QQ_DM_POLICY"], "pairing");
    assert!(!patch.contains_key("QQ_ALLOW_ALL_USERS"));
    assert!(!patch.contains_key("QQ_ALLOWED_USERS"));
    assert!(!patch.contains_key("QQ_HOME_CHANNEL"));
    assert_eq!(
        servers.auth.received_requests().await.unwrap().len(),
        0,
        "仅切换 QQ_GROUP_POLICY 时不得请求 getAppAccessToken"
    );
    assert_eq!(
        servers.api.received_requests().await.unwrap().len(),
        0,
        "仅切换 QQ_GROUP_POLICY 时不得请求 /gateway"
    );

    let saved_text = fs::read_to_string(&env_file).unwrap();
    assert!(saved_text.contains(&format!("QQ_ALLOWED_USERS={SCANNER_OPENID}")));
    assert!(saved_text.contains("QQ_HOME_CHANNEL=HOME_KEEP"));
    assert!(saved_text.contains("QQ_GROUP_POLICY=open"));
}

#[test]
fn qq_state_snapshot_and_shared_open_to_all_hide_secret() {
    let dir = TempDir::new().unwrap();
    let home = dir.path().to_string_lossy().to_string();
    fs::write(
        dir.path().join(".env"),
        format!(
            "QQ_APP_ID={APP_ID}\nQQ_CLIENT_SECRET={SECRET}\nQQ_GROUP_POLICY=open\nQQ_ALLOW_ALL_USERS=true\n"
        ),
    )
    .unwrap();

    let state = state_snapshot(ImPlatform::Qqbot, &home, "default").unwrap();
    assert_eq!(state.platform, "qqbot");
    assert_eq!(state.open_to_all, Some(true));
    assert_eq!(state.dingtalk_open_to_all, None);
    assert_eq!(state.wecom_group_policy, None);
    assert_eq!(state.qq_group_policy.as_deref(), Some("open"));
    assert_eq!(
        state.configured["QQ_GROUP_POLICY"].value.as_deref(),
        Some("open")
    );
    assert_eq!(state.configured["QQ_CLIENT_SECRET"].value, None);
    assert!(!serde_json::to_string(&state).unwrap().contains(SECRET));

    // config.yaml 规则同样兼容 qqbot。
    fs::write(
        dir.path().join("config.yaml"),
        "platforms:\n  qqbot:\n    extra:\n      allowed_users: ['*']\n",
    )
    .unwrap();
    let config = read_config(&home);
    assert_eq!(
        platform_open_to_all("qqbot", "QQ", &env_map(&[]), config.as_ref()),
        Some(true)
    );
    assert_eq!(
        platform_open_to_all(
            "qqbot",
            "QQ",
            &env_map(&[("QQ_ALLOWED_USERS", SCANNER_OPENID)]),
            config.as_ref(),
        ),
        Some(false)
    );
}
