//! Only reveal() may serialize the key. Keep parser errors, debug output,
//! proxy settings, redirects and response bodies out of that data path.
mod env;

use super::{checks::ExternalCheckResult, AppError, AppResult};
use crate::store_atomic::{read_regular, write_atomic};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{Duration, Instant};

const HOST: &str = "127.0.0.1";
const DEFAULT_PORT: u16 = 8642;
const HEALTH_TIMEOUT: Duration = Duration::from_millis(400);
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveLocalApiInput {
    pub(super) profile: Option<String>,
    enabled: bool,
    port: u16,
    regenerate_key: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyRevealResult {
    has_key: bool,
    api_key: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicSettings {
    enabled: bool,
    host: &'static str,
    port: u16,
    base_url: String,
    has_key: bool,
    key_masked: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LocalApiStatus {
    #[serde(flatten)]
    settings: PublicSettings,
    reachable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalApiSaveResult {
    ok: bool,
    #[serde(flatten)]
    settings: PublicSettings,
    needs_gateway_restart: bool,
    error: Option<&'static str>,
}

struct Config {
    enabled: bool,
    port: u16,
    key: Option<String>,
}

impl Config {
    fn read(home: &Path) -> AppResult<Self> {
        let bytes = read_regular(&home.join(".env"))?.unwrap_or_default();
        env::parse(&bytes).map(|doc| doc.config)
    }

    fn public(&self) -> PublicSettings {
        let key_masked = self.key.as_deref().map(|key| {
            let n = key.chars().count();
            if n < 9 {
                return "••••".into();
            }
            let suffix: String = key.chars().skip(n - 4).collect();
            let prefix = if key.starts_with("hc_") { "hc_" } else { "" };
            format!("{prefix}••••{suffix}")
        });
        PublicSettings {
            enabled: self.enabled,
            host: HOST,
            port: self.port,
            base_url: format!("http://{HOST}:{}/v1", self.port),
            has_key: self.key.is_some(),
            key_masked,
        }
    }
}

pub(super) fn reveal(home: &Path) -> AppResult<ApiKeyRevealResult> {
    let key = Config::read(home)?.key;
    Ok(ApiKeyRevealResult {
        has_key: key.is_some(),
        api_key: key,
    })
}

fn new_key() -> AppResult<String> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| AppError::Internal("无法生成安全密钥。".into()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

pub(super) fn save(home: &Path, input: SaveLocalApiInput) -> AppResult<LocalApiSaveResult> {
    static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITER.lock()?;
    if input.port < 1024 {
        return Err(AppError::InvalidRequest(
            "端口必须在 1024 到 65535 之间。".into(),
        ));
    }
    let path = home.join(".env");
    let original = read_regular(&path)?.unwrap_or_default();
    let doc = env::parse(&original)?;
    let weak = doc
        .config
        .key
        .as_deref()
        .is_none_or(|key| key.trim().chars().count() < 32);
    let regenerate = input.regenerate_key.unwrap_or(false) || (input.enabled && weak);
    let key = regenerate.then(new_key).transpose()?;
    let output = doc.update(input.enabled, input.port, key.as_deref());
    let config = env::parse(output.as_bytes())?.config;
    if read_regular(&path)?.unwrap_or_default() != original {
        return Err(AppError::FileError("档案配置已变化，请重试。".into()));
    }
    write_atomic(&path, output.as_bytes())?;
    Ok(LocalApiSaveResult {
        ok: true,
        settings: config.public(),
        needs_gateway_restart: true,
        error: None,
    })
}

fn client(timeout: Duration) -> reqwest::Result<Client> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(timeout)
        .build()
}

async fn health(client: &Client, port: u16) -> reqwest::Result<StatusCode> {
    client
        .get(format!("http://{HOST}:{port}/health"))
        .send()
        .await
        .map(|r| r.status())
}

pub(super) async fn status(home: &Path) -> AppResult<LocalApiStatus> {
    let config = Config::read(home)?;
    let reachable = match client(HEALTH_TIMEOUT) {
        Ok(client) => health(&client, config.port)
            .await
            .is_ok_and(|s| s.is_success()),
        Err(_) => false,
    };
    Ok(LocalApiStatus {
        settings: config.public(),
        reachable,
    })
}

pub(super) async fn probe(home: &Path) -> AppResult<ExternalCheckResult> {
    let config = Config::read(home)?;
    let start = Instant::now();
    let mut code = None;
    let outcome = tokio::time::timeout(PROBE_TIMEOUT, async {
        let client = client(PROBE_TIMEOUT).map_err(|_| "无法创建本机连接。")?;
        let status = health(&client, config.port)
            .await
            .map_err(|_| "无法连接本地 API。")?;
        code = Some(status.as_u16());
        if !status.is_success() {
            return Err("本地 API 健康检查失败。");
        }
        if let Some(key) = config.key {
            code = None;
            let response = client
                .get(format!("http://{HOST}:{}/v1/models", config.port))
                .bearer_auth(key)
                .send()
                .await
                .map_err(|_| "无法访问模型列表。")?;
            code = Some(response.status().as_u16());
            if !response.status().is_success() {
                return Err("本地 API 鉴权或模型列表检查失败。");
            }
            Ok("本地 API 已连接，密钥验证通过。")
        } else {
            Ok("本地 API 健康检查通过。")
        }
    })
    .await
    .unwrap_or(Err("本地 API 检查超时。"));
    let mut result = ExternalCheckResult::finish(start, outcome);
    result.status_code = code;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use wiremock::matchers::{header, method, path};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn input(port: u16, enabled: bool, regenerate_key: bool) -> SaveLocalApiInput {
        SaveLocalApiInput {
            profile: None,
            enabled,
            port,
            regenerate_key: Some(regenerate_key),
        }
    }

    #[test]
    fn host_is_locked_port_is_validated_and_keys_are_private() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let file = home.join(".env");
        assert!(serde_json::from_value::<SaveLocalApiInput>(json!({
            "enabled":true,"port":8642,"host":"0.0.0.0"
        }))
        .is_err());
        for port in [0, 80, 1023] {
            assert!(save(home, input(port, true, false)).is_err());
        }
        assert!(!file.exists());
        let original = "# other settings\r\nOTHER='abc#123'\r\n";
        fs::write(
            &file,
            format!("{original}API_SERVER_HOST=0.0.0.0\r\nAPI_SERVER_KEY=old # keep\r\n"),
        )
        .unwrap();
        let prior = Config::read(home).unwrap();
        assert_eq!(prior.port, DEFAULT_PORT);
        assert_eq!(prior.public().key_masked.as_deref(), Some("••••"));
        let result = save(home, input(1024, true, false)).unwrap();
        let key = reveal(home).unwrap().api_key.unwrap();
        assert!(key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()));
        let public = serde_json::to_value(&result).unwrap();
        assert_eq!(public["host"], HOST);
        assert_eq!(public["baseUrl"], "http://127.0.0.1:1024/v1");
        assert_eq!(public["needsGatewayRestart"], true);
        assert_eq!(public["hasKey"], true);
        assert!(public["keyMasked"].as_str().unwrap().ends_with(&key[60..]));
        assert!(!public.to_string().contains(&key));
        let contents = fs::read_to_string(&file).unwrap();
        assert!(contents.starts_with(original));
        assert!(
            contents.contains("API_SERVER_HOST=127.0.0.1\r\n") && !contents.contains("0.0.0.0")
        );
        assert!(
            contents.contains(" # keep\r\n") && contents.contains("API_SERVER_ENABLED=true\r\n")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        save(home, input(u16::MAX, true, false)).unwrap();
        assert!(reveal(home).unwrap().api_key.as_ref() == Some(&key));
        save(home, input(u16::MAX, false, true)).unwrap();
        let after = Config::read(home).unwrap();
        assert!(!after.enabled && after.port == u16::MAX);
        assert!(after.key.is_some_and(|new| new != key));
    }

    #[test]
    fn no_secret_on_disabled_first_save_or_parse_failure() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let result = save(home, input(8642, false, false)).unwrap();
        assert!(!result.settings.has_key && !reveal(home).unwrap().has_key);
        let original = "API_SERVER_KEY='private-invalid";
        fs::write(home.join(".env"), original).unwrap();
        let err = save(home, input(8642, true, false)).err().unwrap();
        assert!(!err.to_string().contains("private-invalid"));
        assert_eq!(fs::read_to_string(home.join(".env")).unwrap(), original);
    }

    #[cfg(unix)]
    #[test]
    fn env_symlink_cannot_read_or_replace_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let other = dir.path().join("other");
        fs::write(&other, "API_SERVER_KEY=somewhere-else").unwrap();
        std::os::unix::fs::symlink(&other, dir.path().join(".env")).unwrap();
        assert!(reveal(dir.path()).is_err());
        assert!(save(dir.path(), input(8642, true, false)).is_err());
        assert_eq!(
            fs::read_to_string(other).unwrap(),
            "API_SERVER_KEY=somewhere-else"
        );
    }

    fn configure(home: &Path, server: &MockServer) {
        fs::write(
            home.join(".env"),
            format!(
                "API_SERVER_PORT={}\nAPI_SERVER_KEY=hc_private-error-a1b2\n",
                server.address().port()
            ),
        )
        .unwrap();
    }

    #[tokio::test]
    async fn status_masks_and_probe_authenticates_only_models() {
        let dir = tempfile::tempdir().unwrap();
        let server = MockServer::start().await;
        configure(dir.path(), &server);
        Mock::given(method("GET"))
            .and(path("/health"))
            .respond_with(ResponseTemplate::new(200))
            .expect(2)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/v1/models"))
            .and(header("authorization", "Bearer hc_private-error-a1b2"))
            .respond_with(ResponseTemplate::new(200))
            .expect(1)
            .mount(&server)
            .await;
        let public = serde_json::to_value(status(dir.path()).await.unwrap()).unwrap();
        assert_eq!(public["keyMasked"], "hc_••••a1b2");
        assert_eq!(public["reachable"], true);
        assert!(!public.to_string().contains("private-error"));
        let result = probe(dir.path()).await.unwrap();
        assert!(result.ok && result.status_code == Some(200));
        let requests = server.received_requests().await.unwrap();
        assert!(requests
            .iter()
            .filter(|req| req.url.path() == "/health")
            .all(|req| !req.headers.contains_key("authorization")));
    }

    #[tokio::test]
    async fn probe_reports_auth_failure_without_redirecting_or_echoing_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let server = MockServer::start().await;
        configure(dir.path(), &server);
        Mock::given(path("/health"))
            .respond_with(ResponseTemplate::new(200))
            .mount(&server)
            .await;
        Mock::given(path("/v1/models"))
            .respond_with(ResponseTemplate::new(401).set_body_string("private-error"))
            .mount(&server)
            .await;
        let result = probe(dir.path()).await.unwrap();
        assert!(!result.ok && result.status_code == Some(401));
        assert!(!serde_json::to_string(&result)
            .unwrap()
            .contains("private-error"));
        server.reset().await;
        Mock::given(path("/health"))
            .respond_with(ResponseTemplate::new(302).insert_header("Location", "/other"))
            .mount(&server)
            .await;
        let result = probe(dir.path()).await.unwrap();
        assert!(!result.ok && result.status_code == Some(302));
        assert_eq!(server.received_requests().await.unwrap().len(), 1);
    }
}
