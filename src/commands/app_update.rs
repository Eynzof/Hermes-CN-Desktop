//! Signed desktop-shell updates powered by the official Tauri updater.
//!
//! The Cloudflare control plane is the only discovery source. Once a device is
//! authorised it receives an immutable Cloudflare mirror URL plus the matching
//! GitHub Release URL. Download requests never inherit the control-plane bearer
//! token, and only transport/429/5xx failures are eligible for GitHub fallback.

#[cfg(target_os = "windows")]
use std::ffi::{OsStr, OsString};
use std::fs;
#[cfg(target_os = "windows")]
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sysinfo::{ProcessRefreshKind, RefreshKind, System, UpdateKind};
use tauri::{utils::config::BundleType, AppHandle, Emitter, State};
use tauri_plugin_updater::{Error as UpdaterError, Update, Updater, UpdaterExt};
use url::Url;

use crate::error::{logged_error, AppError};
use crate::identity::APP_IDENTITY;
use crate::state::AppState;
#[cfg(test)]
use crate::state::DashboardHandle;
use crate::update_config::UpdateConfig;
use crate::version_compatibility::CompatibilityMatrix;

pub const APP_UPDATE_PROGRESS_EVENT: &str = "app-update-progress";
const SHELL_UPDATE_TOKEN_ENV: &str = "HERMES_SHELL_UPDATE_TOKEN";
const MANIFEST_SOURCE: &str = "cloudflare-control";
const PRIMARY_DOWNLOAD_SOURCE: &str = "cloudflare-cache";
const FALLBACK_DOWNLOAD_SOURCE: &str = "github-release";

// The updater, event reporting and Windows smoke test use the stable source IDs.
pub(super) fn download_source_label(source: &str) -> &'static str {
    match source.trim() {
        PRIMARY_DOWNLOAD_SOURCE | "主下载站" => "主下载站",
        FALLBACK_DOWNLOAD_SOURCE | "备用下载站" => "备用下载站",
        _ => "自定义镜像",
    }
}

pub(super) fn download_source_label_for(source: &str, custom_source: bool) -> &'static str {
    match source.trim() {
        FALLBACK_DOWNLOAD_SOURCE | "备用下载站" => "备用下载站",
        PRIMARY_DOWNLOAD_SOURCE | "主下载站" if !custom_source => "主下载站",
        _ => "自定义镜像",
    }
}
const UPDATER_CACHE_DIR: &str = "desktop-updater-cache";
const PENDING_RECORD_FILE: &str = "pending.json";
#[cfg(target_os = "windows")]
const PENDING_PACKAGE_FILE: &str = "pending-update.exe";
#[cfg(not(target_os = "windows"))]
const PENDING_PACKAGE_FILE: &str = "pending-update.bin";
#[cfg(target_os = "windows")]
const WINDOWS_NSIS_INSTALL_ARGS: [&str; 2] = ["/P", "/UPDATE"];
#[cfg(target_os = "windows")]
const WINDOWS_UPDATER_HELPER_FLAG: &str = "--hermes-windows-updater-helper";
#[cfg(target_os = "windows")]
const WINDOWS_UPDATER_HELPER_LOG: &str = "updater-helper.log";
const MAX_UPDATER_BYTES: u64 = 480 * 1024 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellUpdateMetadata {
    pub schema_version: u32,
    #[serde(default)]
    pub release_id: String,
    #[serde(default)]
    pub channel: String,
    #[serde(default)]
    pub github_release_tag: String,
    #[serde(default)]
    pub github_fallback_url: String,
    #[serde(default)]
    pub sha256: String,
    pub size: u64,
    #[serde(default)]
    pub bundled_core_version: String,
    #[serde(default)]
    pub bundled_runtime_version: String,
    pub runtime_revision: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellCandidate {
    pub version: String,
    pub metadata: ShellUpdateMetadata,
    pub notes: Option<String>,
    pub published_at: Option<String>,
}

pub(crate) async fn selected_candidate(app: &AppHandle) -> Result<Option<ShellCandidate>, String> {
    let (updater, config) = build_updater(app)?;
    let update = updater
        .check()
        .await
        .map_err(|e| logged_error("检查桌面端更新失败，请检查网络后重试", e))?;
    update
        .map(|update| {
            let metadata =
                validate_update_target(&update.version, &update.raw_json, &config.channel)?;
            Ok(ShellCandidate {
                version: update.version,
                metadata,
                notes: update.body,
                // The updater already validates this RFC 3339 value. Preserve
                // it: OffsetDateTime's Display output is not a WebView date.
                published_at: update
                    .raw_json
                    .get("pub_date")
                    .and_then(|date| date.as_str())
                    .map(str::to_owned),
            })
        })
        .transpose()
}

fn require_selected(
    expected: Option<&ShellCandidate>,
    version: &str,
    metadata: &ShellUpdateMetadata,
) -> Result<(), String> {
    if expected
        .is_some_and(|candidate| candidate.version != version || candidate.metadata != *metadata)
    {
        return Err("更新版本已发生变化，请重新检查更新".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateCheckResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub compatible: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_core_series: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_core_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_runtime_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channel: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadResult {
    pub ok: bool,
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_source: Option<String>,
    pub fallback_used: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdatePendingResult {
    pub ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub release_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_source: Option<String>,
    pub fallback_used: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInstallResult {
    pub ok: bool,
    pub install_started: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_source: Option<String>,
    pub fallback_used: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateProgressPayload {
    pub phase: String,
    pub percent: u8,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub download_source: Option<String>,
    pub fallback_used: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PendingUpdateRecord {
    schema_version: u32,
    version: String,
    release_id: String,
    sha256: String,
    size: u64,
    download_source: String,
    fallback_used: bool,
    downloaded_at: u64,
}

struct DownloadOutcome {
    bytes: Vec<u8>,
    source: &'static str,
    fallback_used: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClientUpdateEvent<'a> {
    channel: &'a str,
    event: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    release_id: Option<&'a str>,
    app_version: &'a str,
    manifest_source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_source: Option<&'a str>,
    fallback_used: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<&'a str>,
}

fn emit_progress(
    app: &AppHandle,
    phase: &str,
    percent: u8,
    message: impl Into<String>,
    download_source: Option<&str>,
    fallback_used: bool,
) {
    crate::commands::software_update::app_progress(percent, download_source);
    let _ = app.emit(
        APP_UPDATE_PROGRESS_EVENT,
        AppUpdateProgressPayload {
            phase: phase.to_string(),
            percent,
            message: message.into(),
            manifest_source: Some(MANIFEST_SOURCE.to_string()),
            download_source: download_source.map(str::to_string),
            fallback_used,
        },
    );
}

fn read_trimmed_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn resolved_device_token(device_id: &str) -> Result<String, String> {
    match crate::update_config::read_device_token(device_id) {
        Ok(Some(token)) => Ok(token),
        Ok(None) => read_trimmed_env(SHELL_UPDATE_TOKEN_ENV)
            .ok_or_else(|| "内测设备令牌未配置，请重新导入邀请配置".to_string()),
        Err(credential_error) => read_trimmed_env(SHELL_UPDATE_TOKEN_ENV)
            .ok_or_else(|| logged_error("无法读取内测邀请，请重新导入邀请配置", credential_error)),
    }
}

fn updater_target(os: &str, bundle: Option<BundleType>) -> Result<&'static str, String> {
    match (os, bundle) {
        ("windows", _) => Ok("windows"),
        ("macos", _) => Ok("darwin"),
        ("linux", Some(BundleType::Deb)) => Ok("linux-deb"),
        ("linux", _) => Ok("linux"),
        (other, _) => Err(format!("当前系统不支持自动更新：{other}")),
    }
}

fn expected_release_id_for_platform(
    version: &str,
    os: &str,
    arch: &str,
    bundle: Option<BundleType>,
) -> Result<String, String> {
    let target = updater_target(os, bundle)?;
    let arch = match arch {
        "x86" => "i686",
        "x86_64" => "x86_64",
        "arm" => "armv7",
        "aarch64" => "aarch64",
        other => return Err(format!("此处理器架构不支持自动更新：{other}")),
    };
    Ok(format!("desktop-{version}-{target}-{arch}"))
}

fn expected_release_id(version: &str) -> Result<String, String> {
    expected_release_id_for_platform(
        version,
        std::env::consts::OS,
        std::env::consts::ARCH,
        tauri::utils::platform::bundle_type(),
    )
}

fn random_installation_id() -> Result<String, String> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| logged_error("无法生成安装标识", error))?;
    Ok(format!(
        "installation-{}",
        bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    ))
}

fn resolved_config() -> Result<UpdateConfig, String> {
    let mut config = crate::update_config::load().config;
    if config.channel == "stable" && config.device_id.trim().len() < 16 {
        config.device_id = random_installation_id()?;
        crate::update_config::save(&config).map_err(|e| logged_error("无法保存更新设置", e))?;
    }
    Ok(config)
}

fn updater_endpoint(config: &UpdateConfig) -> Result<(Url, Duration), String> {
    let endpoint = config
        .shell_updater_endpoint
        .trim()
        .replace("{{channel}}", &config.channel);
    if endpoint.is_empty() {
        return Err("未配置桌面端更新服务，请检查更新设置或重新导入邀请配置".to_string());
    }
    crate::update_config::validate_shell_updater_endpoint(&endpoint)
        .map_err(|e| logged_error("桌面端更新地址无效，请检查更新设置", e))?;
    let endpoint =
        Url::parse(&endpoint).map_err(|error| logged_error("桌面端更新地址无效", error))?;
    if endpoint.scheme() != "https" {
        return Err("桌面端更新地址必须使用 HTTPS".to_string());
    }
    Ok((endpoint, Duration::from_secs(config.timeout_seconds)))
}

fn events_endpoint(config: &UpdateConfig) -> Result<Url, String> {
    crate::update_config::validate_shell_updater_endpoint(&config.shell_updater_endpoint)?;
    let raw = config
        .shell_updater_endpoint
        .trim()
        .replace("{{channel}}", &config.channel);
    let mut endpoint = Url::parse(&raw).map_err(|error| logged_error("事件端点无效", error))?;
    if !endpoint.path().contains("/v1/check/") {
        return Err("无法从更新检查地址推导 /v1/events".to_string());
    }
    endpoint.set_path("/v1/events");
    endpoint.set_query(None);
    endpoint.set_fragment(None);
    Ok(endpoint)
}

async fn send_event(
    config: &UpdateConfig,
    event: &str,
    release_id: Option<&str>,
    download_source: Option<&str>,
    fallback_used: bool,
    error_code: Option<&str>,
) -> Result<(), String> {
    let endpoint = events_endpoint(config)?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(config.timeout_seconds.min(5)))
        .build()
        .map_err(|error| logged_error("更新事件客户端初始化失败", error))?;
    let mut request = client.post(endpoint).json(&ClientUpdateEvent {
        channel: &config.channel,
        event,
        release_id,
        app_version: env!("CARGO_PKG_VERSION"),
        manifest_source: MANIFEST_SOURCE,
        download_source,
        fallback_used,
        error_code,
    });
    if config.channel == "stable" {
        request = request.header("X-Installation-Id", &config.device_id);
    } else {
        let token = resolved_device_token(&config.device_id)?;
        request = request
            .bearer_auth(token)
            .header("X-Device-Id", &config.device_id);
    }
    let response = request
        .send()
        .await
        .map_err(|error| logged_error("更新事件发送失败", error))?;
    if response.status().as_u16() != 204 {
        return Err(format!("更新事件接口返回 HTTP {}", response.status()));
    }
    Ok(())
}

fn report_event(
    config: UpdateConfig,
    event: &'static str,
    release_id: Option<String>,
    download_source: Option<String>,
    fallback_used: bool,
) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = send_event(
            &config,
            event,
            release_id.as_deref(),
            download_source.as_deref(),
            fallback_used,
            None,
        )
        .await
        {
            log::debug!("best-effort update event failed: {error}");
        }
    });
}

fn build_updater(app: &AppHandle) -> Result<(Updater, UpdateConfig), String> {
    let config = resolved_config()?;
    let (endpoint, timeout) = updater_endpoint(&config)?;
    if APP_IDENTITY.updater_pubkey.is_empty() {
        return Err("未配置桌面端更新签名公钥".into());
    }
    let mut builder = app
        .updater_builder()
        .pubkey(APP_IDENTITY.updater_pubkey)
        .target(updater_target(
            std::env::consts::OS,
            tauri::utils::platform::bundle_type(),
        )?)
        .endpoints(vec![endpoint])
        .map_err(|error| logged_error("无法设置更新地址", error))?
        .timeout(timeout);

    if config.channel == "stable" {
        builder = builder
            .header("X-Installation-Id", config.device_id.clone())
            .map_err(|error| logged_error("无法设置安装标识", error))?;
    } else {
        if config.device_id.trim().is_empty() {
            return Err("内测邀请缺少设备标识，请重新导入邀请配置".to_string());
        }
        let token = resolved_device_token(&config.device_id)?;
        builder = builder
            .header("Authorization", format!("Bearer {token}"))
            .and_then(|builder| builder.header("X-Device-Id", config.device_id.clone()))
            .map_err(|error| logged_error("无法设置更新凭据", error))?;
    }

    let updater = builder
        .build()
        .map_err(|error| logged_error("无法启动更新服务", error))?;
    Ok((updater, config))
}

fn parse_update_metadata(raw_json: &serde_json::Value) -> Result<ShellUpdateMetadata, String> {
    let value = raw_json
        .get("metadata")
        .ok_or_else(|| "缺少更新信息，请稍后重新检查".to_string())?
        .clone();
    let metadata: ShellUpdateMetadata =
        serde_json::from_value(value).map_err(|error| logged_error("更新信息格式无效", error))?;
    if metadata.schema_version != 2 {
        return Err(logged_error(
            "更新信息格式与当前桌面端不兼容",
            metadata.schema_version,
        ));
    }
    if metadata.release_id.trim().is_empty() {
        return Err("更新信息缺少发布标识".to_string());
    }
    if metadata.channel.trim().is_empty() {
        return Err("更新信息缺少发布通道".to_string());
    }
    if metadata.github_release_tag.trim().is_empty() {
        return Err("更新信息缺少版本标签".to_string());
    }
    if metadata.sha256.len() != 64 || !metadata.sha256.chars().all(|ch| ch.is_ascii_hexdigit()) {
        return Err("更新包完整性校验信息无效".to_string());
    }
    if metadata.size == 0 || metadata.size > MAX_UPDATER_BYTES {
        return Err(format!(
            "更新包大小必须在 1 到 {MAX_UPDATER_BYTES} 字节之间"
        ));
    }
    if metadata.bundled_core_version.trim().is_empty() {
        return Err("更新信息缺少内核版本".to_string());
    }
    if metadata.bundled_runtime_version.trim().is_empty() {
        return Err("更新信息缺少内置内核版本".to_string());
    }
    validate_github_fallback_url(&metadata)?;
    Ok(metadata)
}

fn validate_github_fallback_url(metadata: &ShellUpdateMetadata) -> Result<Url, String> {
    let url = Url::parse(&metadata.github_fallback_url)
        .map_err(|error| logged_error("备用下载地址无效", error))?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("备用下载地址不符合要求，请重新检查更新".to_string());
    }
    let segments = url
        .path_segments()
        .map(|items| items.collect::<Vec<_>>())
        .unwrap_or_default();
    let valid = segments.len() == 6
        && APP_IDENTITY.matches_repository(segments[0], segments[1])
        && segments[2] == "releases"
        && segments[3] == "download"
        && segments[4] == metadata.github_release_tag
        && !segments[5].is_empty()
        && !segments[5].contains('%');
    if !valid {
        if APP_IDENTITY.update_repository.is_empty() {
            return Err("未配置备用下载地址".to_string());
        }
        return Err("备用下载地址与目标版本不一致，请重新检查更新".into());
    }
    Ok(url)
}

fn validate_primary_download_url(
    primary: &Url,
    metadata: &ShellUpdateMetadata,
) -> Result<(), String> {
    let fallback = validate_github_fallback_url(metadata)?;
    let primary_segments = primary
        .path_segments()
        .map(|items| items.collect::<Vec<_>>())
        .unwrap_or_default();
    let fallback_segments = fallback
        .path_segments()
        .map(|items| items.collect::<Vec<_>>())
        .unwrap_or_default();
    let valid = primary.scheme() == "https"
        && APP_IDENTITY.allows_download_host(primary.host_str().unwrap_or_default())
        && primary.username().is_empty()
        && primary.password().is_none()
        && primary.query().is_none()
        && primary.fragment().is_none()
        && primary_segments.len() == 2
        && fallback_segments.len() == 6
        && primary_segments[0] == metadata.github_release_tag
        && primary_segments[1] == fallback_segments[5]
        && !primary_segments[1].contains('%');
    if !valid {
        return Err("下载地址与更新包不匹配，请重新检查更新".to_string());
    }
    Ok(())
}

fn validate_update_target(
    target_desktop_version: &str,
    raw_json: &serde_json::Value,
    expected_channel: &str,
) -> Result<ShellUpdateMetadata, String> {
    validate_update_target_for_shell(
        env!("CARGO_PKG_VERSION"),
        target_desktop_version,
        raw_json,
        expected_channel,
    )
}

fn validate_update_target_for_shell(
    shell_version: &str,
    target_desktop_version: &str,
    raw_json: &serde_json::Value,
    expected_channel: &str,
) -> Result<ShellUpdateMetadata, String> {
    let metadata = parse_update_metadata(raw_json)?;
    if metadata.channel != expected_channel {
        return Err(logged_error(
            "更新通道不匹配，请重新检查更新",
            format_args!("{expected_channel} / {}", metadata.channel),
        ));
    }
    if metadata.github_release_tag != format!("v{target_desktop_version}") {
        return Err("更新包与目标桌面端版本不一致".to_string());
    }
    let expected_release_id = expected_release_id(target_desktop_version)?;
    if metadata.release_id != expected_release_id {
        return Err(logged_error(
            "更新包与目标平台不一致，请重新检查更新",
            format_args!("{expected_release_id} / {}", metadata.release_id),
        ));
    }
    // A full installer replaces the shell AND its bundled Core. The running
    // shell's matrix only governs runtime-only updates; applying it here makes
    // every new Core series unreachable even with a valid signed installer.
    let core = semver::Version::parse(&metadata.bundled_core_version)
        .map_err(|error| logged_error("内核版本格式无效", error))?;
    let runtime = semver::Version::parse(&metadata.bundled_runtime_version)
        .map_err(|error| logged_error("内置内核版本格式无效", error))?;
    if (core.major, core.minor, core.patch) != (runtime.major, runtime.minor, runtime.patch) {
        return Err("安装包中的内核版本信息不一致".to_string());
    }
    let matrix = CompatibilityMatrix::parse_embedded()?;
    let bundled_series = matrix
        .rule_for_desktop(shell_version)
        .and_then(|rule| rule.core_series.first())
        .ok_or("缺少当前桌面端与内核的兼容信息")?;
    let floor = semver::Version::parse(&format!("{bundled_series}.0"))
        .map_err(|error| logged_error("当前内核的最低版本要求无效", error))?;
    if (core.major, core.minor) < (floor.major, floor.minor) {
        return Err(format!(
            "安装包中的内核版本不能低于当前 {bundled_series}.x 系列"
        ));
    }
    Ok(metadata)
}

fn no_update_result(channel: &str) -> AppUpdateCheckResult {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let expected_core_series = CompatibilityMatrix::parse_embedded()
        .ok()
        .and_then(|matrix| matrix.expected_core_series(&current_version));
    AppUpdateCheckResult {
        ok: true,
        current_version: Some(current_version.clone()),
        latest_version: Some(current_version),
        update_available: false,
        compatible: true,
        expected_core_series,
        channel: Some(channel.to_string()),
        manifest_source: Some(MANIFEST_SOURCE.to_string()),
        ..Default::default()
    }
}

fn check_failure(error: impl Into<String>) -> AppUpdateCheckResult {
    AppUpdateCheckResult {
        ok: false,
        current_version: Some(env!("CARGO_PKG_VERSION").to_string()),
        manifest_source: Some(MANIFEST_SOURCE.to_string()),
        error: Some(error.into()),
        ..Default::default()
    }
}

fn checked_update_result(update: &Update, channel: &str) -> AppUpdateCheckResult {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let matrix = match CompatibilityMatrix::parse_embedded() {
        Ok(matrix) => matrix,
        Err(error) => return check_failure(error),
    };
    let expected_core_series = matrix.expected_core_series(&update.version);
    match validate_update_target(&update.version, &update.raw_json, channel) {
        Ok(metadata) => AppUpdateCheckResult {
            ok: true,
            current_version: Some(current_version),
            latest_version: Some(update.version.clone()),
            update_available: true,
            compatible: true,
            expected_core_series: crate::version_compatibility::version_series(
                &metadata.bundled_core_version,
            )
            .map(|series| format!("{series}.x")),
            target_core_version: Some(metadata.bundled_core_version),
            target_runtime_version: Some(metadata.bundled_runtime_version),
            release_id: Some(metadata.release_id),
            channel: Some(metadata.channel),
            manifest_source: Some(MANIFEST_SOURCE.to_string()),
            notes: update.body.clone(),
            error: None,
        },
        Err(error) => AppUpdateCheckResult {
            ok: true,
            current_version: Some(current_version),
            latest_version: Some(update.version.clone()),
            update_available: false,
            compatible: false,
            expected_core_series,
            manifest_source: Some(MANIFEST_SOURCE.to_string()),
            notes: update.body.clone(),
            error: Some(error),
            ..Default::default()
        },
    }
}

fn fallback_allowed(error: &UpdaterError) -> bool {
    match error {
        UpdaterError::Reqwest(_) => true,
        UpdaterError::Network(message) => {
            let status = message
                .rsplit_once("status:")
                .and_then(|(_, value)| value.split_whitespace().next())
                .and_then(|value| value.parse::<u16>().ok());
            match status {
                Some(429) => true,
                Some(code) => (500..=599).contains(&code),
                None => true,
            }
        }
        _ => false,
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn validate_downloaded_bytes(bytes: &[u8], metadata: &ShellUpdateMetadata) -> Result<(), String> {
    if bytes.len() as u64 != metadata.size {
        return Err(logged_error(
            "更新包大小不符，请重新下载",
            format_args!("expected {}, got {}", metadata.size, bytes.len()),
        ));
    }
    let actual = sha256_hex(bytes);
    if !actual.eq_ignore_ascii_case(&metadata.sha256) {
        return Err(logged_error(
            "更新包完整性校验未通过，请重新下载",
            format_args!("expected {}, got {actual}", metadata.sha256),
        ));
    }
    Ok(())
}

async fn download_from(
    app: &AppHandle,
    update: &Update,
    source: &'static str,
    fallback_used: bool,
) -> Result<Vec<u8>, UpdaterError> {
    let progress_app = app.clone();
    let finish_app = app.clone();
    let mut downloaded = 0_u64;
    let mut last_reported = 8_u8;
    let mut reported = std::time::Instant::now();
    update
        .download(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                if reported.elapsed() >= Duration::from_millis(150)
                    || content_length == Some(downloaded)
                {
                    super::software_update::download_progress(downloaded, content_length);
                    reported = std::time::Instant::now();
                }
                let percent = content_length
                    .filter(|total| *total > 0)
                    .map(|total| {
                        let ratio = downloaded.saturating_mul(82) / total;
                        8_u8.saturating_add(ratio.min(82) as u8)
                    })
                    .unwrap_or(last_reported);
                if percent >= last_reported.saturating_add(2) || percent >= 90 {
                    last_reported = percent;
                    emit_progress(
                        &progress_app,
                        "download",
                        percent,
                        format!("已下载 {} MB", downloaded / 1_048_576),
                        Some(source),
                        fallback_used,
                    );
                }
            },
            move || {
                emit_progress(
                    &finish_app,
                    "verify-signature",
                    92,
                    "下载完成，正在验证更新包签名…",
                    Some(source),
                    fallback_used,
                );
            },
        )
        .await
}

async fn download_with_fallback(
    app: &AppHandle,
    update: &Update,
    metadata: &ShellUpdateMetadata,
) -> Result<DownloadOutcome, String> {
    validate_primary_download_url(&update.download_url, metadata)?;
    let mut primary = update.clone();
    primary.headers.clear();
    emit_progress(
        app,
        "download",
        8,
        format!("正在下载桌面端 {}…", update.version),
        Some(PRIMARY_DOWNLOAD_SOURCE),
        false,
    );
    match download_from(app, &primary, PRIMARY_DOWNLOAD_SOURCE, false).await {
        Ok(bytes) => {
            validate_downloaded_bytes(&bytes, metadata)?;
            return Ok(DownloadOutcome {
                bytes,
                source: PRIMARY_DOWNLOAD_SOURCE,
                fallback_used: false,
            });
        }
        Err(error) if fallback_allowed(&error) => {
            emit_progress(
                app,
                "fallback",
                8,
                logged_error("下载失败，正在尝试备用下载站…", error),
                Some(FALLBACK_DOWNLOAD_SOURCE),
                true,
            );
        }
        Err(error) => {
            return Err(logged_error(
                "更新包下载或签名验证失败，请重新检查更新",
                error,
            ));
        }
    }

    let mut fallback = update.clone();
    fallback.headers.clear();
    fallback.download_url = validate_github_fallback_url(metadata)?;
    let bytes = download_from(app, &fallback, FALLBACK_DOWNLOAD_SOURCE, true)
        .await
        .map_err(|error| logged_error("备用下载站下载失败，请稍后重试", error))?;
    validate_downloaded_bytes(&bytes, metadata)?;
    Ok(DownloadOutcome {
        bytes,
        source: FALLBACK_DOWNLOAD_SOURCE,
        fallback_used: true,
    })
}

fn updater_cache_dir() -> PathBuf {
    crate::process::runtime::runtime_root().join(UPDATER_CACHE_DIR)
}

fn pending_record_path() -> PathBuf {
    updater_cache_dir().join(PENDING_RECORD_FILE)
}

fn pending_package_path() -> PathBuf {
    updater_cache_dir().join(PENDING_PACKAGE_FILE)
}

fn validate_cache_dir(path: &Path) -> Result<(), String> {
    let runtime_root = crate::process::runtime::runtime_root();
    if path.file_name().and_then(|name| name.to_str()) != Some(UPDATER_CACHE_DIR)
        || path.parent() != Some(runtime_root.as_path())
    {
        return Err("更新缓存目录不属于当前应用，已停止操作".to_string());
    }
    Ok(())
}

fn clear_pending_cache() -> Result<(), String> {
    let dir = updater_cache_dir();
    validate_cache_dir(&dir)?;
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|error| logged_error("无法清理更新缓存", error))?;
    }
    Ok(())
}

fn persist_pending(
    version: &str,
    metadata: &ShellUpdateMetadata,
    outcome: &DownloadOutcome,
) -> Result<(), String> {
    let dir = updater_cache_dir();
    validate_cache_dir(&dir)?;
    fs::create_dir_all(&dir).map_err(|error| logged_error("无法创建更新缓存", error))?;
    let package_tmp = dir.join("pending-update.bin.tmp");
    fs::write(&package_tmp, &outcome.bytes)
        .map_err(|error| logged_error("写入更新缓存失败", error))?;
    fs::rename(&package_tmp, pending_package_path())
        .map_err(|error| logged_error("替换更新包失败", error))?;

    let record = PendingUpdateRecord {
        schema_version: 1,
        version: version.to_string(),
        release_id: metadata.release_id.clone(),
        sha256: metadata.sha256.to_ascii_lowercase(),
        size: metadata.size,
        download_source: outcome.source.to_string(),
        fallback_used: outcome.fallback_used,
        downloaded_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    };
    let record_tmp = dir.join("pending.json.tmp");
    let body = serde_json::to_vec_pretty(&record)
        .map_err(|error| logged_error("无法生成更新缓存记录", error))?;
    fs::write(&record_tmp, body).map_err(|error| logged_error("写入更新缓存记录失败", error))?;
    fs::rename(&record_tmp, pending_record_path())
        .map_err(|error| logged_error("替换更新缓存记录失败", error))?;
    Ok(())
}

fn read_pending_record() -> Result<Option<PendingUpdateRecord>, String> {
    let record_path = pending_record_path();
    let package_path = pending_package_path();
    if !record_path.is_file() || !package_path.is_file() {
        return Ok(None);
    }
    let record: PendingUpdateRecord = serde_json::from_slice(
        &fs::read(&record_path).map_err(|error| logged_error("读取更新缓存记录失败", error))?,
    )
    .map_err(|error| logged_error("更新缓存记录无效", error))?;
    if record.schema_version != 1 {
        return Err("更新缓存记录的格式不兼容".to_string());
    }
    if record.version == env!("CARGO_PKG_VERSION") {
        clear_pending_cache()?;
        return Ok(None);
    }
    let size = fs::metadata(&package_path)
        .map_err(|error| logged_error("读取更新缓存文件信息失败", error))?
        .len();
    if size != record.size || size == 0 || size > MAX_UPDATER_BYTES {
        return Err("已下载的更新包大小与记录不一致，请重新下载".to_string());
    }
    Ok(Some(record))
}

#[tauri::command]
pub fn app_update_pending() -> AppUpdatePendingResult {
    match read_pending_record() {
        Ok(Some(record)) => AppUpdatePendingResult {
            ready: true,
            version: Some(record.version),
            release_id: Some(record.release_id),
            download_source: Some(record.download_source),
            fallback_used: record.fallback_used,
            error: None,
        },
        Ok(None) => AppUpdatePendingResult::default(),
        Err(error) => AppUpdatePendingResult {
            error: Some(error),
            ..Default::default()
        },
    }
}

#[tauri::command]
pub async fn app_update_check(app: AppHandle) -> AppUpdateCheckResult {
    emit_progress(&app, "check", 1, "正在检查桌面端更新…", None, false);
    let (updater, config) = match build_updater(&app) {
        Ok(value) => value,
        Err(error) => return check_failure(error),
    };
    let result = match updater.check().await {
        Ok(Some(update)) => checked_update_result(&update, &config.channel),
        Ok(None) => no_update_result(&config.channel),
        Err(error) => check_failure(logged_error("检查更新失败，请检查网络后重试", error)),
    };
    report_event(config, "check", result.release_id.clone(), None, false);
    result
}

fn set_in_flight(state: &State<'_, AppState>) -> Result<(), String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|error| logged_error("无法读取更新状态，请重启应用", error))?;
    if inner.app_update_in_flight {
        return Err("已有桌面端更新正在进行，请稍候".to_string());
    }
    inner.app_update_in_flight = true;
    Ok(())
}

fn clear_in_flight(state: &State<'_, AppState>) {
    if let Ok(mut inner) = state.inner.lock() {
        inner.app_update_in_flight = false;
    }
}

#[tauri::command]
pub async fn app_update_download(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppUpdateDownloadResult, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    if let Err(error) = set_in_flight(&state) {
        return Ok(download_failure(error));
    }
    let result = run_download(&app, None).await;
    clear_in_flight(&state);
    Ok(result)
}

pub(crate) async fn run_download(
    app: &AppHandle,
    expected: Option<&ShellCandidate>,
) -> AppUpdateDownloadResult {
    emit_progress(app, "check", 2, "正在检查版本兼容性…", None, false);
    let (updater, config) = match build_updater(app) {
        Ok(value) => value,
        Err(error) => return download_failure(error),
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => return download_failure("当前没有可下载的更新"),
        Err(error) => {
            return download_failure(logged_error("检查更新失败，请检查网络后重试", error))
        }
    };
    let metadata = match validate_update_target(&update.version, &update.raw_json, &config.channel)
    {
        Ok(metadata) => metadata,
        Err(error) => return download_failure(error),
    };
    if let Err(error) = require_selected(expected, &update.version, &metadata) {
        return download_failure(error);
    }
    let outcome = match download_with_fallback(app, &update, &metadata).await {
        Ok(outcome) => outcome,
        Err(error) => return download_failure(error),
    };
    if let Err(error) = persist_pending(&update.version, &metadata, &outcome) {
        return download_failure(error);
    }
    if outcome.fallback_used {
        report_event(
            config.clone(),
            "fallback",
            Some(metadata.release_id.clone()),
            Some(outcome.source.to_string()),
            true,
        );
    }
    report_event(
        config,
        "download-success",
        Some(metadata.release_id.clone()),
        Some(outcome.source.to_string()),
        outcome.fallback_used,
    );
    emit_progress(
        app,
        "ready",
        96,
        "更新包已验证并缓存，可立即重启安装或稍后处理",
        Some(outcome.source),
        outcome.fallback_used,
    );
    AppUpdateDownloadResult {
        ok: true,
        ready: true,
        version: Some(update.version),
        release_id: Some(metadata.release_id),
        manifest_source: Some(MANIFEST_SOURCE.to_string()),
        download_source: Some(outcome.source.to_string()),
        fallback_used: outcome.fallback_used,
        error: None,
    }
}

#[tauri::command]
pub async fn app_update_install(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AppUpdateInstallResult, AppError> {
    let _operation =
        crate::update_operation::UpdateOperation::begin().map_err(AppError::RuntimeUnavailable)?;
    Ok(run_install(&app, &state, None).await)
}

pub(crate) async fn run_install(
    app: &AppHandle,
    state: &State<'_, AppState>,
    expected: Option<&ShellCandidate>,
) -> AppUpdateInstallResult {
    if let Err(error) = set_in_flight(state) {
        return install_failure(error);
    }
    // Hold the shared restart guard across stop -> install -> failure recovery
    // so `supervisor.rs` cannot concurrently respawn a managed Gateway while
    // the updater is stopping or replacing it (#9).
    let restart_guard = match super::restart::RestartGuard::try_begin(state) {
        Ok(Some(guard)) => guard,
        Ok(None) => {
            clear_in_flight(state);
            return install_failure("内核正在重启或切换中，请稍后再试".to_string());
        }
        Err(error) => {
            clear_in_flight(state);
            return install_failure(logged_error("无法准备内核更新", error));
        }
    };
    let lock = match crate::process::lifecycle::LifecycleLock::acquire().await {
        Ok(lock) => lock,
        Err(e) => {
            clear_in_flight(state);
            return install_failure(e.to_string());
        }
    };
    let was_running = state
        .inner
        .lock()
        .map(|s| s.dashboard_handle.as_ref().is_some_and(|h| h.is_managed()))
        .unwrap_or(false);
    let mut drained_managed = false;
    let mut result = perform_install(app, state, expected, &lock, &mut drained_managed).await;
    if !result.ok {
        if let Some(recovery) =
            recover_after_failure(state, &lock, was_running, drained_managed).await
        {
            let detail = result.error.take().unwrap_or_default();
            result.error = Some(match recovery {
                Ok(()) => format!("{detail}；原内核已重新启动"),
                Err(error) => format!("{detail}；原内核恢复失败：{error}"),
            });
        }
    }
    drop(restart_guard);
    clear_in_flight(state);
    result
}

/// Restore only what this installation stopped. A local/remote UI can
/// coexist with a detached managed gateway and must keep its own connection.
pub(crate) async fn recover_after_failure(
    state: &AppState,
    lock: &crate::process::lifecycle::LifecycleLock,
    was_running: bool,
    drained_managed: bool,
) -> Option<Result<(), AppError>> {
    if was_running {
        if state.inner.lock().ok()?.dashboard_handle.is_some() {
            return None;
        }
        return Some(super::runtime_manager::resume_current(state, lock).await);
    }
    if !drained_managed {
        return None;
    }
    Some(
        crate::process::managed_gateway::ensure_locked(lock)
            .await
            .map(|_| ()),
    )
}

async fn perform_install(
    app: &AppHandle,
    state: &State<'_, AppState>,
    expected: Option<&ShellCandidate>,
    lock: &crate::process::lifecycle::LifecycleLock,
    drained_managed: &mut bool,
) -> AppUpdateInstallResult {
    emit_progress(app, "check", 2, "正在确认此版本仍可安装…", None, false);
    let (updater, config) = match build_updater(app) {
        Ok(value) => value,
        Err(error) => return install_failure(error),
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => return install_failure("当前没有可安装的更新"),
        Err(error) => {
            return install_failure(logged_error("检查更新失败，请检查网络后重试", error))
        }
    };
    let metadata = match validate_update_target(&update.version, &update.raw_json, &config.channel)
    {
        Ok(metadata) => metadata,
        Err(error) => return install_failure(error),
    };

    if let Err(error) = require_selected(expected, &update.version, &metadata) {
        return install_failure(error);
    }
    let (bytes, source, fallback_used) = match read_pending_record() {
        Ok(Some(record))
            if record.version == update.version
                && record.release_id == metadata.release_id
                && record.sha256.eq_ignore_ascii_case(&metadata.sha256) =>
        {
            let bytes = match fs::read(pending_package_path()) {
                Ok(bytes) => bytes,
                Err(error) => return install_failure(logged_error("读取已缓存更新包失败", error)),
            };
            if let Err(error) = validate_downloaded_bytes(&bytes, &metadata) {
                return install_failure(error);
            }
            (bytes, record.download_source, record.fallback_used)
        }
        Ok(_) => {
            if expected.is_some() {
                return install_failure("已下载的更新包不可用，请重新下载");
            }
            let outcome = match download_with_fallback(app, &update, &metadata).await {
                Ok(outcome) => outcome,
                Err(error) => return install_failure(error),
            };
            if let Err(error) = persist_pending(&update.version, &metadata, &outcome) {
                return install_failure(error);
            }
            (
                outcome.bytes,
                outcome.source.to_string(),
                outcome.fallback_used,
            )
        }
        Err(error) => return install_failure(error),
    };

    emit_progress(
        app,
        "stop-runtime",
        97,
        "正在停止内置内核…",
        Some(&source),
        fallback_used,
    );
    // The verified package is already staged. Keep the filesystem lock
    // through installer handoff, including when the UI is in remote mode.
    *drained_managed = match super::restart::drain_detached(state, lock).await {
        Ok(drained) => drained,
        Err(error) => return install_failure(error.to_string()),
    };
    if let Err(error) = detach_after_drain(state) {
        return install_failure(error);
    }
    if let Err(error) = stop_sibling_desktop_instances() {
        return install_failure(error);
    }
    if let Err(error) = send_event(
        &config,
        "install-start",
        Some(&metadata.release_id),
        Some(&source),
        fallback_used,
        None,
    )
    .await
    {
        log::debug!("best-effort install-start event failed: {error}");
    }
    emit_progress(
        app,
        "install",
        99,
        "正在启动系统安装器，应用即将退出…",
        Some(&source),
        fallback_used,
    );
    match launch_verified_update(&update, bytes) {
        Ok(()) => {
            restart_after_install(std::env::consts::OS, || {
                // 新进程继承它：从登录项启动的应用，更新后也要显示窗口。
                std::env::set_var(crate::autostart::RELAUNCH_ENV, "1");
                app.restart()
            });
            AppUpdateInstallResult {
                ok: true,
                install_started: true,
                manifest_source: Some(MANIFEST_SOURCE.to_string()),
                download_source: Some(source),
                fallback_used,
                error: None,
            }
        }
        Err(error) => install_failure(error),
    }
}

fn restart_after_install(os: &str, restart: impl FnOnce()) {
    // The synchronous macOS/Linux installers replace files but do not relaunch
    // the app. Windows uses the detached updater helper below.
    if matches!(os, "macos" | "linux") {
        restart();
    }
}

#[cfg(target_os = "windows")]
fn launch_verified_update(_update: &Update, bytes: Vec<u8>) -> Result<(), String> {
    let installer = pending_package_path();
    let cached_size = fs::metadata(&installer)
        .map_err(|error| logged_error("读取 Windows 更新程序缓存失败", error))?
        .len();
    if cached_size != bytes.len() as u64 {
        return Err(format!(
            "Windows 更新程序缓存大小不匹配：期望 {}，实际 {cached_size}",
            bytes.len()
        ));
    }

    // `tauri-plugin-updater` 2.10.1 ignores ShellExecuteW's return value and
    // exits the running app even when Windows did not start the installer.
    // The package has already passed the plugin's detached-signature check and
    // our size/SHA checks. Launch the owned persistent cache file directly so
    // CreateProcess errors are observable before the current app exits. A copy
    // of the current executable acts as a tiny detached helper: it waits for
    // this process, runs NSIS, checks its exit status, and relaunches the newly
    // installed executable. Running the helper from the cache keeps the old
    // mapped EXE from blocking NSIS replacement and avoids relying on NSIS
    // RunAsUser, which is unavailable in disconnected/session-0 test contexts.
    drop(bytes);
    let current_exe =
        std::env::current_exe().map_err(|error| logged_error("读取当前桌面端路径失败", error))?;
    let helper = updater_cache_dir().join(format!("updater-helper-{}.exe", std::process::id()));
    fs::copy(&current_exe, &helper)
        .map_err(|error| logged_error("准备 Windows 更新辅助程序失败", error))?;
    let restart_args: Vec<OsString> = std::env::args_os().skip(1).collect();
    let _child = std::process::Command::new(&helper)
        .arg(WINDOWS_UPDATER_HELPER_FLAG)
        .arg(std::process::id().to_string())
        .arg(&installer)
        .arg(&current_exe)
        .args(restart_args)
        .env(crate::autostart::RELAUNCH_ENV, "1")
        .spawn()
        .map_err(|error| logged_error("启动 Windows 更新辅助程序失败", error))?;
    std::process::exit(0);
}

#[cfg(not(target_os = "windows"))]
fn launch_verified_update(update: &Update, bytes: Vec<u8>) -> Result<(), String> {
    update
        .install(bytes)
        .map_err(|error| logged_error("启动安装器失败", error))
}

#[cfg(target_os = "windows")]
fn append_windows_updater_helper_log(path: &Path, message: &str) {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{timestamp} {message}");
    }
}

#[cfg(target_os = "windows")]
fn wait_for_windows_updater_parent(parent_pid: u32) -> Result<(), String> {
    let pid = sysinfo::Pid::from_u32(parent_pid);
    let deadline = Instant::now() + Duration::from_secs(30);
    while process_snapshot().process(pid).is_some() {
        if Instant::now() >= deadline {
            return Err(format!("等待旧桌面端进程 {parent_pid} 退出超时"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
fn has_windows_exe_extension(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("exe"))
}

#[cfg(target_os = "windows")]
fn run_windows_updater_helper(args: &[OsString], log_path: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;

    if args.len() < 3 {
        return Err("Windows 更新辅助程序参数不足".to_string());
    }
    let parent_pid = args[0]
        .to_string_lossy()
        .parse::<u32>()
        .map_err(|_| "Windows 更新程序无法识别原进程".to_string())?;
    let installer = PathBuf::from(&args[1]);
    let app_exe = PathBuf::from(&args[2]);
    if !has_windows_exe_extension(&installer) || !installer.is_file() {
        return Err(format!("Windows 安装程序无效：{}", installer.display()));
    }
    if !has_windows_exe_extension(&app_exe) || !app_exe.is_file() {
        return Err(format!("Windows桌面端路径无效：{}", app_exe.display()));
    }

    wait_for_windows_updater_parent(parent_pid)?;
    append_windows_updater_helper_log(log_path, "parent-exited");
    let install_dir = app_exe
        .parent()
        .ok_or_else(|| "无法确认当前桌面端安装目录".to_string())?;
    let status = std::process::Command::new(&installer)
        .args(WINDOWS_NSIS_INSTALL_ARGS)
        // NSIS requires /D to be the final, unquoted argument, including when
        // the directory contains spaces. Update the executable we will restart
        // instead of a different installation remembered in the registry.
        .raw_arg(format!("/D={}", install_dir.display()))
        .status()
        .map_err(|error| logged_error("运行 Windows 更新程序失败", error));
    if let Ok(status) = &status {
        append_windows_updater_helper_log(log_path, &format!("installer-exit={status}"));
    }

    let restart = std::process::Command::new(&app_exe)
        .args(&args[3..])
        .spawn()
        .map_err(|error| logged_error("重新启动桌面端失败", error));
    let install_error = match status {
        Ok(status) if status.success() => None,
        Ok(status) => Some(logged_error("Windows 安装程序未能完成更新", status)),
        Err(error) => Some(error),
    };
    if let Some(error) = install_error {
        let restart_note = restart
            .as_ref()
            .map(|child| format!("；已尝试恢复桌面端pid={}", child.id()))
            .unwrap_or_else(|error| logged_error("；恢复桌面端也失败", error));
        return Err(format!("{error}{restart_note}"));
    }
    let child = restart?;
    append_windows_updater_helper_log(log_path, &format!("desktop-restarted={}", child.id()));
    Ok(())
}

/// Handle the detached Windows 更新程序-helper invocation before Tauri,
/// WebView2, runtime-root locking, or the single-instance guard starts.
#[cfg(target_os = "windows")]
pub fn run_windows_updater_helper_if_requested() -> bool {
    let mut process_args = std::env::args_os();
    let _current_exe = process_args.next();
    if process_args.next().as_deref() != Some(OsStr::new(WINDOWS_UPDATER_HELPER_FLAG)) {
        return false;
    }

    let args: Vec<OsString> = process_args.collect();
    let log_path = args
        .get(1)
        .map(PathBuf::from)
        .and_then(|path| {
            path.parent()
                .map(|parent| parent.join(WINDOWS_UPDATER_HELPER_LOG))
        })
        .unwrap_or_else(|| std::env::temp_dir().join(WINDOWS_UPDATER_HELPER_LOG));
    append_windows_updater_helper_log(&log_path, "helper-started");
    match run_windows_updater_helper(&args, &log_path) {
        Ok(()) => append_windows_updater_helper_log(&log_path, "helper-complete"),
        Err(error) => {
            append_windows_updater_helper_log(&log_path, &format!("helper-error={error}"))
        }
    }
    true
}

/// Called only after a confirmed drain. Leave any external UI attachment intact.
fn detach_after_drain(state: &AppState) -> Result<(), String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|e| AppError::from(e).to_string())?;
    if inner
        .dashboard_handle
        .as_ref()
        .is_some_and(|h| h.is_managed())
    {
        inner.detach();
        drop(inner);
        crate::commands::kanban_events::shutdown();
    }
    Ok(())
}

fn executable_key(path: &Path) -> String {
    let path = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let value = path.to_string_lossy().to_string();
    if cfg!(target_os = "windows") {
        value.to_ascii_lowercase()
    } else {
        value
    }
}

fn process_snapshot() -> System {
    System::new_with_specifics(
        RefreshKind::nothing()
            .with_processes(ProcessRefreshKind::nothing().with_exe(UpdateKind::Always)),
    )
}

fn sibling_desktop_pids(executable: &Path) -> Vec<sysinfo::Pid> {
    let current_pid = sysinfo::get_current_pid().ok();
    let expected = executable_key(executable);
    process_snapshot()
        .processes()
        .iter()
        .filter_map(|(pid, process)| {
            if Some(*pid) == current_pid {
                return None;
            }
            process
                .exe()
                .filter(|path| executable_key(path) == expected)
                .map(|_| *pid)
        })
        .collect()
}

fn stop_sibling_desktop_instances() -> Result<(), String> {
    let executable = std::env::current_exe()
        .map_err(|error| logged_error("无法确认当前桌面端可执行文件", error))?;
    let system = process_snapshot();
    let siblings = sibling_desktop_pids(&executable);
    for pid in &siblings {
        let process = system
            .process(*pid)
            .ok_or_else(|| format!("桌面端实例 {pid} 在停止前已不可见"))?;
        if !process.kill() {
            return Err(format!(
                "无法停止同一可执行文件的桌面端实例 {pid}，已取消安装"
            ));
        }
    }
    if siblings.is_empty() {
        return Ok(());
    }

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if sibling_desktop_pids(&executable).is_empty() {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("等待其他桌面端实例退出超时，已取消安装".to_string());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn download_failure(error: impl Into<String>) -> AppUpdateDownloadResult {
    AppUpdateDownloadResult {
        manifest_source: Some(MANIFEST_SOURCE.to_string()),
        error: Some(error.into()),
        ..Default::default()
    }
}

fn install_failure(error: impl Into<String>) -> AppUpdateInstallResult {
    AppUpdateInstallResult {
        manifest_source: Some(MANIFEST_SOURCE.to_string()),
        error: Some(error.into()),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The last 0.9 shell, for the rule a 0.9.x Desktop still ships with.
    const SHELL_09: &str = "0.9.7";
    use pretty_assertions::assert_eq;

    fn state_with(handle: DashboardHandle, hermes_home: &Path) -> AppState {
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.dashboard_handle = Some(handle);
            inner.hermes_home = hermes_home.to_string_lossy().into_owned();
            inner.session_token = Some("tok".to_string());
        }
        state
    }

    #[tokio::test]
    async fn stopping_for_an_install_leaves_a_runtime_we_do_not_own_alone() {
        let dir = tempfile::tempdir().unwrap();
        let handle = DashboardHandle::remote("http://127.0.0.1:1".into(), "tok".into());
        let state = state_with(handle, dir.path());

        let result = detach_after_drain(&state);
        assert!(state.inner.lock().unwrap().dashboard_handle.is_some());
        assert_eq!(result, Ok(()));
    }

    #[tokio::test]
    async fn stopping_for_an_install_preserves_external_native_gateway() {
        let dir = tempfile::tempdir().unwrap();
        let endpoint = crate::process::gateway_control::GatewayEndpoint {
            profile_id: dir.path().to_string_lossy().to_string(),
            instance_id: "inst-test-1".to_string(),
            authority_epoch: 1,
            runtime_protocol: 1,
            api_origin: "http://127.0.0.1:49152".to_string(),
            capabilities: vec!["session-authority-v1".to_string()],
            supervisor: "desktop".to_string(),
            control_home: None,
            code_sha: None,
            transport: None,
        };
        let native =
            std::sync::Arc::new(crate::process::gateway_control::NativeGatewayClient::new(
                endpoint,
                None,
                vec![],
                vec![],
            ));

        // 1. Unowned external local gateway: `native_gateway` must NOT be taken (#9).
        let unowned = DashboardHandle::local_gateway("http://127.0.0.1:49152".into());
        let state_unowned = state_with(unowned, dir.path());
        state_unowned.inner.lock().unwrap().native_gateway = Some(native.clone());
        let res = detach_after_drain(&state_unowned);
        assert_eq!(res, Ok(()));
        assert!(
            state_unowned.inner.lock().unwrap().native_gateway.is_some(),
            "unowned external native_gateway must stay attached"
        );
    }

    #[test]
    fn restart_guard_blocks_concurrent_restart_and_releases_on_drop() {
        let state = AppState::new();
        {
            let guard = crate::commands::restart::RestartGuard::try_begin(&state)
                .unwrap()
                .expect("first guard acquires lock");
            assert!(state.inner.lock().unwrap().dashboard_restart_in_flight);
            assert!(
                crate::commands::restart::RestartGuard::try_begin(&state)
                    .unwrap()
                    .is_none(),
                "second guard must fail while first is held"
            );
            drop(guard);
        }
        assert!(
            !state.inner.lock().unwrap().dashboard_restart_in_flight,
            "RestartGuard drop must always release dashboard_restart_in_flight flag"
        );
    }

    #[test]
    fn windows_helper_accepts_only_exe_paths_regardless_of_case() {
        for file in ["Desktop.exe", "Desktop.EXE", "Desktop.Exe"] {
            assert!(has_windows_exe_extension(Path::new(file)), "{file}");
        }
        for file in ["Desktop", "Desktop.exe.bak", "Desktop.cmd", "Desktop."] {
            assert!(!has_windows_exe_extension(Path::new(file)), "{file}");
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_helper_restarts_desktop_when_installer_is_locked() {
        use base64::Engine as _;
        use std::os::windows::fs::OpenOptionsExt;

        let temp = tempfile::tempdir().unwrap();
        let system32 = PathBuf::from(std::env::var_os("WINDIR").unwrap()).join("System32");
        let cmd = system32.join("cmd.exe");
        let powershell = system32.join("WindowsPowerShell/v1.0/powershell.exe");
        let installer = temp.path().join("locked-installer.exe");
        let restored = temp.path().join("restored.txt");
        let script = format!(
            "[IO.File]::WriteAllText('{}','recovered')",
            restored.display().to_string().replace('\'', "''")
        );
        let encoded = base64::engine::general_purpose::STANDARD.encode(
            script
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        fs::copy(&cmd, &installer).unwrap();
        let _lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .share_mode(0)
            .open(&installer)
            .unwrap();
        let args = vec![
            OsString::from(u32::MAX.to_string()),
            installer.into_os_string(),
            powershell.into_os_string(),
            OsString::from("-NoProfile"),
            OsString::from("-NonInteractive"),
            OsString::from("-EncodedCommand"),
            OsString::from(encoded),
        ];

        let error = run_windows_updater_helper(&args, &temp.path().join("helper.log"))
            .expect_err("locked installer must still report failure");
        assert!(error.contains("运行 Windows 更新程序失败"), "{error}");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !restored.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(fs::read_to_string(restored).unwrap().trim(), "recovered");
    }

    fn raw_update(core: &str, runtime: &str) -> serde_json::Value {
        let bytes = b"signed updater bytes";
        let release_id = expected_release_id("0.8.1-hotupdate.1").unwrap();
        serde_json::json!({
            "version": "0.8.1-hotupdate.1",
            "url": "https://dl-desktop.hermesagent.org.cn/v0.8.1-hotupdate.1/update.exe",
            "signature": "signed",
            "metadata": {
                "schemaVersion": 2,
                "releaseId": release_id,
                "channel": "prototype",
                "githubReleaseTag": "v0.8.1-hotupdate.1",
                "githubFallbackUrl": "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v0.8.1-hotupdate.1/update.exe",
                "sha256": sha256_hex(bytes),
                "size": bytes.len(),
                "bundledCoreVersion": core,
                "bundledRuntimeVersion": runtime,
                "runtimeRevision": 9
            }
        })
    }

    #[test]
    fn parses_required_tauri_metadata() {
        let metadata = parse_update_metadata(&raw_update("0.20.0", "0.20.0-cn.9")).unwrap();
        assert_eq!(
            metadata.release_id,
            expected_release_id("0.8.1-hotupdate.1").unwrap()
        );
        assert_eq!(metadata.channel, "prototype");
        assert_eq!(metadata.bundled_core_version, "0.20.0");
        assert_eq!(metadata.runtime_revision, 9);
    }

    #[test]
    fn accepts_full_installer_with_matching_supported_core() {
        let metadata = validate_update_target_for_shell(
            SHELL_09,
            "0.8.1-hotupdate.1",
            &raw_update("0.23.0", "0.23.0-cn.20"),
            "prototype",
        )
        .unwrap();
        assert_eq!(metadata.bundled_runtime_version, "0.23.0-cn.20");
    }

    #[test]
    fn full_installer_can_replace_the_shell_and_core_together() {
        let metadata = validate_update_target_for_shell(
            SHELL_09,
            "0.8.1-hotupdate.1",
            &raw_update("0.23.0", "0.23.0-cn.19"),
            "prototype",
        )
        .unwrap();
        assert_eq!(metadata.bundled_core_version, "0.23.0");
        // Runtime-only updates still use the installed shell's matrix.
        assert!(CompatibilityMatrix::parse_embedded()
            .unwrap()
            .check("0.8.1-hotupdate.1", "0.23.0")
            .is_err());
    }

    #[test]
    fn bridge_accepts_desktop_10_with_core_023_but_rejects_runtime_only_upgrade() {
        let mut raw = raw_update("0.23.0", "0.23.0-cn.20");
        let target = "1.0.0";
        raw["version"] = serde_json::json!(target);
        raw["metadata"]["releaseId"] = serde_json::json!(expected_release_id(target).unwrap());
        raw["metadata"]["githubReleaseTag"] = serde_json::json!("v1.0.0");
        raw["url"] = serde_json::json!("https://dl-desktop.hermesagent.org.cn/v1.0.0/update.exe");
        raw["metadata"]["githubFallbackUrl"] = serde_json::json!(
            "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v1.0.0/update.exe"
        );
        raw["metadata"]["channel"] = serde_json::json!("stable");
        raw["metadata"]["runtimeRevision"] = serde_json::json!(20);

        let metadata = validate_update_target_for_shell(SHELL_09, target, &raw, "stable").unwrap();
        assert_eq!(metadata.bundled_runtime_version, "0.23.0-cn.20");
        raw["metadata"]["bundledCoreVersion"] = serde_json::json!("0.19.9");
        raw["metadata"]["bundledRuntimeVersion"] = serde_json::json!("0.19.9-cn.7");
        raw["metadata"]["runtimeRevision"] = serde_json::json!(7);
        assert!(
            validate_update_target_for_shell(SHELL_09, target, &raw, "stable")
                .unwrap_err()
                .contains("不能低于")
        );

        // 0.9 壳接受 0.23；更早的壳内嵌的是自己那份矩阵，仍然拒绝只换内核的升级
        // （0.8 壳见上一个用例）。
        assert!(CompatibilityMatrix::parse_embedded()
            .unwrap()
            .check(SHELL_09, "0.23.0-cn.20")
            .is_ok());
    }

    /// Desktop 1.0 ships Core 1.0: a full installer may carry 1.0.x, never an
    /// older series, and the 1.0 shell takes no runtime-only 0.2x upgrade.
    #[test]
    fn desktop_10_full_installer_floor_is_core_10() {
        let target = "1.0.1";
        let mut raw = raw_update("1.0.4", "1.0.4-cn.3");
        raw["version"] = serde_json::json!(target);
        raw["metadata"]["releaseId"] = serde_json::json!(expected_release_id(target).unwrap());
        raw["metadata"]["githubReleaseTag"] = serde_json::json!("v1.0.1");
        raw["url"] = serde_json::json!("https://dl-desktop.hermesagent.org.cn/v1.0.1/update.exe");
        raw["metadata"]["githubFallbackUrl"] = serde_json::json!(
            "https://github.com/Eynzof/Hermes-CN-Desktop/releases/download/v1.0.1/update.exe"
        );
        raw["metadata"]["channel"] = serde_json::json!("stable");
        raw["metadata"]["runtimeRevision"] = serde_json::json!(3);
        let metadata = validate_update_target_for_shell("1.0.0", target, &raw, "stable").unwrap();
        assert_eq!(metadata.bundled_core_version, "1.0.4");

        raw["metadata"]["bundledCoreVersion"] = serde_json::json!("0.23.6");
        raw["metadata"]["bundledRuntimeVersion"] = serde_json::json!("0.23.6-cn.3");
        assert!(
            validate_update_target_for_shell("1.0.0", target, &raw, "stable")
                .unwrap_err()
                .contains("不能低于当前 1.0.x")
        );
        assert!(CompatibilityMatrix::parse_embedded()
            .unwrap()
            .check("1.0.0", "0.23.6-cn.3")
            .is_err());
    }

    #[test]
    fn rejects_full_installer_with_inconsistent_or_invalid_core_versions() {
        for (core, runtime) in [
            ("0.23.0", "0.21.0-cn.19"),
            ("0.23.1", "0.23.0-cn.19"),
            ("not-a-version", "0.23.0-cn.19"),
            ("0.23.0", "not-a-version"),
        ] {
            assert!(validate_update_target(
                "0.8.1-hotupdate.1",
                &raw_update(core, runtime),
                "prototype",
            )
            .is_err());
        }
    }

    #[test]
    fn rejects_channel_mismatch() {
        let error = validate_update_target(
            "0.8.1-hotupdate.1",
            &raw_update("0.20.0", "0.20.0-cn.9"),
            "canary",
        )
        .unwrap_err();
        assert!(error.contains("更新通道不匹配"));
    }

    #[test]
    fn rejects_release_id_for_another_target() {
        let mut raw = raw_update("0.20.0", "0.20.0-cn.9");
        raw["metadata"]["releaseId"] = serde_json::json!("desktop-0.8.1-hotupdate.1-other-x86_64");
        let error = validate_update_target("0.8.1-hotupdate.1", &raw, "prototype").unwrap_err();
        assert!(error.contains("更新包与目标平台不一致"));
    }

    #[test]
    fn linux_bundle_type_selects_matching_target_and_release_id() {
        for (bundle, target) in [
            (Some(BundleType::Deb), "linux-deb"),
            (Some(BundleType::AppImage), "linux"),
            (None, "linux"),
        ] {
            assert_eq!(updater_target("linux", bundle.clone()).unwrap(), target);
            assert_eq!(
                expected_release_id_for_platform("0.9.0", "linux", "x86_64", bundle).unwrap(),
                format!("desktop-0.9.0-{target}-x86_64")
            );
        }
        assert_eq!(
            updater_target("macos", Some(BundleType::App)).unwrap(),
            "darwin"
        );
        assert_eq!(
            updater_target("windows", Some(BundleType::Nsis)).unwrap(),
            "windows"
        );
    }

    #[test]
    fn successful_synchronous_install_restarts_macos_and_linux() {
        for (os, expected) in [("macos", true), ("linux", true), ("windows", false)] {
            let mut restarted = false;
            restart_after_install(os, || restarted = true);
            assert_eq!(restarted, expected, "restart after install on {os}");
        }
    }

    #[test]
    fn fallback_url_is_closed_to_the_fixed_repository() {
        let mut metadata = parse_update_metadata(&raw_update("0.20.0", "0.20.0-cn.9")).unwrap();
        metadata.github_fallback_url =
            "https://example.com/Eynzof/Hermes-CN-Desktop/releases/download/v0.8.1-hotupdate.1/update.exe"
                .to_string();
        assert!(validate_github_fallback_url(&metadata).is_err());
    }

    #[test]
    fn primary_url_is_closed_to_the_matching_cloudflare_asset() {
        let metadata = parse_update_metadata(&raw_update("0.20.0", "0.20.0-cn.9")).unwrap();
        for host in [
            "hot-update-download.hermesagent.org.cn",
            "hot-update-download-staging.hermesagent.org.cn",
            "dl-desktop.hermesagent.org.cn",
        ] {
            let valid =
                Url::parse(&format!("https://{host}/v0.8.1-hotupdate.1/update.exe")).unwrap();
            validate_primary_download_url(&valid, &metadata).unwrap();
        }
        let external = Url::parse("https://example.com/v0.8.1-hotupdate.1/update.exe").unwrap();
        assert!(validate_primary_download_url(&external, &metadata).is_err());
        let other_asset = Url::parse(
            "https://hot-update-download.hermesagent.org.cn/v0.8.1-hotupdate.1/other.exe",
        )
        .unwrap();
        assert!(validate_primary_download_url(&other_asset, &metadata).is_err());
        let other_tag =
            Url::parse("https://hot-update-download.hermesagent.org.cn/v0.9.0/update.exe").unwrap();
        assert!(validate_primary_download_url(&other_tag, &metadata).is_err());
    }

    #[test]
    fn fallback_only_accepts_429_and_5xx_http_statuses() {
        assert!(fallback_allowed(&UpdaterError::Network(
            "Download request failed with status: 429 Too Many Requests".to_string()
        )));
        assert!(fallback_allowed(&UpdaterError::Network(
            "Download request failed with status: 503 Service Unavailable".to_string()
        )));
        assert!(!fallback_allowed(&UpdaterError::Network(
            "Download request failed with status: 401 Unauthorized".to_string()
        )));
        assert!(!fallback_allowed(&UpdaterError::Network(
            "Download request failed with status: 403 Forbidden".to_string()
        )));
        assert!(!fallback_allowed(&UpdaterError::Network(
            "Download request failed with status: 404 Not Found".to_string()
        )));
    }

    #[test]
    fn update_sources_display_labels_without_changing_the_wire_ids() {
        for (code, name) in [
            ("cloudflare-cache", "主下载站"),
            ("github-release", "备用下载站"),
        ] {
            assert_eq!(download_source_label(code), name);
            assert_eq!(download_source_label(name), name);
        }
    }

    #[test]
    fn h318_download_source_label_maps_custom_sources_to_chinese_channel_name() {
        assert_eq!(download_source_label("custom-mirror"), "自定义镜像");
        assert_eq!(download_source_label("自定义镜像"), "自定义镜像");
        assert_eq!(
            download_source_label("https://mirror.example.com/desktop"),
            "自定义镜像"
        );
        assert_eq!(
            download_source_label_for("cloudflare-cache", false),
            "主下载站"
        );
        assert_eq!(
            download_source_label_for("cloudflare-cache", true),
            "自定义镜像"
        );
        assert_eq!(
            download_source_label_for("github-release", true),
            "备用下载站"
        );
        assert_eq!(
            download_source_label_for("custom-mirror", false),
            "自定义镜像"
        );
    }

    #[test]
    fn validates_metadata_sha_and_size_after_signature() {
        let bytes = b"signed updater bytes";
        let metadata = parse_update_metadata(&raw_update("0.20.0", "0.20.0-cn.9")).unwrap();
        validate_downloaded_bytes(bytes, &metadata).unwrap();
        assert!(validate_downloaded_bytes(b"tampered", &metadata).is_err());
        let mut changed = bytes.to_vec();
        changed[0] ^= 1;
        let error = validate_downloaded_bytes(&changed, &metadata).unwrap_err();
        assert_eq!(error, "更新包完整性校验未通过，请重新下载");
    }

    #[test]
    fn rejects_missing_metadata() {
        let error = parse_update_metadata(&serde_json::json!({"version": "0.8.1"})).unwrap_err();
        assert_eq!(error, "缺少更新信息，请稍后重新检查");
    }
}
