// HTTP-boundary tests for runtime update manifest fetching.
//
// Check the HTTP, platform, compatibility and signature boundaries of update discovery.
//
// All tests are #[serial] because they mutate HERMES_RUNTIME_UPDATE_*
// process-global env vars.

use base64::Engine;
use ed25519_dalek::pkcs8::{spki::der::pem::LineEnding, EncodePublicKey};
use ed25519_dalek::{Signer, SigningKey};
use hermes_agent_cn::process::runtime::check_runtime_update;
use hermes_agent_cn::version_compatibility::CompatibilityMatrix;
use serial_test::serial;
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn host_platform() -> &'static str {
    if cfg!(target_os = "windows") {
        "win32"
    } else if cfg!(target_os = "macos") {
        "darwin"
    } else {
        "linux"
    }
}

fn host_arch() -> &'static str {
    if cfg!(target_arch = "x86_64") {
        "x64"
    } else if cfg!(target_arch = "aarch64") {
        "arm64"
    } else {
        std::env::consts::ARCH
    }
}

fn manifest_json(runtime_version: &str) -> serde_json::Value {
    serde_json::json!({
        "schemaVersion": 2,
        "channel": "stable",
        "runtimeVersion": runtime_version,
        "kernelVersion": runtime_version.split("-cn.").next().unwrap_or(runtime_version),
        "runtimeFlavor": "cn",
        "runtimeRevision": runtime_version.split_once("-cn.").and_then(|(_, v)| v.parse::<u32>().ok()).unwrap_or(1),
        "platform": host_platform(),
        "arch": host_arch(),
        "artifactUrl": "https://example.com/foo.zip",
        "sha256": "0".repeat(64),
        "signature": "stub-signature",
        "sourceRepo": "owner/repo",
        "sourceCommit": "abc123",
    })
}

fn clear_env() {
    for var in [
        "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
        "HERMES_RUNTIME_UPDATE_BASE_URL",
        "HERMES_RUNTIME_UPDATE_CHANNEL",
    ] {
        std::env::remove_var(var);
    }
}

#[tokio::test]
#[serial]
async fn manifest_request_identifies_desktop_for_compatible_distribution() {
    clear_env();
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/manifest.json"))
        .and(header("user-agent", "hermes-agent-cn-desktop-update-check"))
        .and(header(
            "x-hermes-desktop-version",
            env!("CARGO_PKG_VERSION"),
        ))
        .and(header("accept", "application/json"))
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&server)
        .await;
    std::env::set_var(
        "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
        format!("{}/manifest.json", server.uri()),
    );
    let result = check_runtime_update().await;
    clear_env();
    assert!(result.ok, "unexpected error: {:?}", result.error);
    assert!(!result.update_available);
    server.verify().await;
}

async fn check_version_fixture(
    version: &str,
) -> hermes_agent_cn::process::runtime::RuntimeUpdateCheckResult {
    clear_env();
    let key = SigningKey::from_bytes(&[42; 32]);
    let public_key = key
        .verifying_key()
        .to_public_key_pem(LineEnding::LF)
        .unwrap();
    let previous_key = std::env::var_os("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
    std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", public_key);
    let mut manifest = manifest_json(version);
    let fields = [
        "schemaVersion",
        "channel",
        "runtimeVersion",
        "kernelVersion",
        "runtimeFlavor",
        "runtimeRevision",
        "platform",
        "arch",
        "artifactUrl",
        "sha256",
        "sourceRepo",
        "sourceCommit",
    ];
    let payload = fields
        .map(|field| match &manifest[field] {
            serde_json::Value::String(value) => value.clone(),
            value => value.to_string(),
        })
        .join("\n");
    manifest["signature"] = base64::engine::general_purpose::STANDARD
        .encode(key.sign(payload.as_bytes()).to_bytes())
        .into();
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/manifest.json"))
        .respond_with(ResponseTemplate::new(200).set_body_json(manifest))
        .expect(1)
        .mount(&server)
        .await;
    std::env::set_var(
        "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
        format!("{}/manifest.json", server.uri()),
    );
    let result = check_runtime_update().await;
    clear_env();
    match previous_key {
        Some(value) => std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", value),
        None => std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM"),
    }
    result
}

#[tokio::test]
#[serial]
async fn returns_manifest_when_remote_responds_with_valid_json() {
    let matrix = CompatibilityMatrix::parse_embedded().unwrap();
    let rule = matrix.rule_for_desktop(env!("CARGO_PKG_VERSION")).unwrap();
    let version = format!("{}.3-cn.15", rule.core_series.first().unwrap());
    let result = check_version_fixture(&version).await;
    assert!(result.ok, "unexpected error: {:?}", result.error);
    let manifest = result.manifest.expect("manifest should be present");
    assert_eq!(manifest.runtime_version, version);
    assert_eq!(manifest.platform, host_platform());
}

#[tokio::test]
#[serial]
async fn rejects_signed_pre_floor_release_before_offering_an_update() {
    let result = check_version_fixture("1.0.3-cn.14").await;
    assert!(!result.ok && !result.update_available && result.manifest.is_none());
    assert!(result.error.unwrap().contains("runtime-v1.0.3-cn.15"));
}

#[tokio::test]
#[serial]
async fn rejects_manifest_for_incompatible_kernel_series() {
    let result = check_version_fixture("0.20.0-cn.1").await;
    assert!(!result.ok && !result.update_available);
    assert!(result.error.unwrap().contains("目标为 Core 0.20.x"));
}

#[tokio::test]
#[serial]
async fn returns_error_on_http_404() {
    clear_env();
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/manifest.json"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;
    std::env::set_var(
        "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
        format!("{}/manifest.json", server.uri()),
    );

    let result = check_runtime_update().await;

    assert!(!result.ok);
    let err = result.error.unwrap();
    assert!(err.contains("HTTP") && err.contains("404"), "got: {}", err);

    clear_env();
}

#[tokio::test]
#[serial]
async fn returns_error_on_malformed_json() {
    clear_env();
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/manifest.json"))
        .respond_with(ResponseTemplate::new(200).set_body_string("{ not valid json"))
        .mount(&server)
        .await;
    std::env::set_var(
        "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
        format!("{}/manifest.json", server.uri()),
    );

    let result = check_runtime_update().await;

    assert!(!result.ok);
    let err = result.error.unwrap();
    assert!(err.contains("Failed to parse"), "got: {}", err);

    clear_env();
}

#[tokio::test]
#[serial]
async fn returns_error_for_wrong_platform() {
    clear_env();
    let mut wrong = manifest_json("1.0.0-cn.1");
    wrong["platform"] = serde_json::json!("some-other-os");
    wrong["arch"] = serde_json::json!("some-other-arch");

    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/manifest.json"))
        .respond_with(ResponseTemplate::new(200).set_body_json(wrong))
        .mount(&server)
        .await;
    std::env::set_var(
        "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
        format!("{}/manifest.json", server.uri()),
    );

    let result = check_runtime_update().await;

    assert!(!result.ok);
    let err = result.error.unwrap();
    assert!(err.contains("Manifest is for"), "got: {}", err);

    clear_env();
}
