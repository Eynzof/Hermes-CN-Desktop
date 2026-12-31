//! User-configurable update download source (`update-config.json`).
//!
//! One JSON file in the desktop data directory (`runtime_root()`, i.e. the
//! same anchor as the managed runtime tree) controls where the unified
//! self-update flow downloads from:
//!
//! ```json
//! {
//!   "schemaVersion": 2,
//!   "channel": "stable",
//!   "shellUpdaterEndpoint": "",
//!   "releaseManifestUrl": "https://desktop.hermesagent.org.cn/latest.json",
//!   "runtimeBaseUrl": "https://desktop.hermesagent.org.cn/runtime",
//!   "runtimeManifestUrl": "",
//!   "timeoutSeconds": 10,
//!   "mirrors": []
//! }
//! ```
//!
//! Download source cascade (highest → lowest):
//!   1. Runtime env `HERMES_UPDATE_*`
//!   2. `update-config.json` (file, optional; missing/corrupt → defaults +
//!      `configError` surfaced via `get_update_config`, never blocks startup)
//!   3. Build-time AppIdentity defaults

use crate::identity::APP_IDENTITY;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const UPDATE_CONFIG_SCHEMA_VERSION: u32 = 2;
pub const DEFAULT_RELEASE_MANIFEST_URL: &str = APP_IDENTITY.release_manifest_url;
pub const DEFAULT_RUNTIME_BASE_URL: &str = APP_IDENTITY.runtime_base_url;
pub const DEFAULT_SHELL_UPDATE_ENDPOINT: &str = APP_IDENTITY.shell_update_endpoint;
pub const DEFAULT_CHANNEL: &str = "stable";
pub const DEFAULT_TIMEOUT_SECONDS: u64 = 10;
const UPDATE_CONFIG_FILE: &str = "update-config.json";
const ALLOWED_CHANNELS: &[&str] = &["stable", "beta", "canary", "prototype"];
const MIN_TIMEOUT_SECONDS: u64 = 1;
const MAX_TIMEOUT_SECONDS: u64 = 300;

/// A mirror entry shown in the settings UI. Only the two URL fields are
/// functionally used today; mirrors exist so users can flip the whole source
/// with one click in a later iteration.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMirror {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub release_manifest_url: String,
    #[serde(default)]
    pub runtime_base_url: String,
}

/// The persisted, user-editable update source configuration.
/// Both IPC and disk use this type. Serde ignores legacy trust fields on
/// input, so older clients can submit a full snapshot without changing policy.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateConfig {
    pub schema_version: u32,
    pub channel: String,
    /// Opaque installation/device identifier. The bearer token is deliberately
    /// kept out of this file and stored in the operating-system credential store.
    pub device_id: String,
    /// Tauri dynamic updater endpoint. Release builds use the baked endpoint
    /// or the community default; development builds require explicit setup.
    pub shell_updater_endpoint: String,
    /// Legacy unified-manifest field retained for migration and diagnostics.
    pub release_manifest_url: String,
    pub runtime_base_url: String,
    pub runtime_manifest_url: String,
    pub timeout_seconds: u64,
    pub mirrors: Vec<UpdateMirror>,
}

impl Default for UpdateConfig {
    fn default() -> Self {
        let baked_channel = option_env!("HERMES_BAKED_UPDATE_CHANNEL")
            .filter(|channel| ALLOWED_CHANNELS.contains(channel))
            .unwrap_or(DEFAULT_CHANNEL);
        let baked_shell_endpoint = default_shell_update_endpoint(
            option_env!("HERMES_DESKTOP_SHELL_UPDATE_ENDPOINT")
                .filter(|endpoint| !endpoint.trim().is_empty())
                .or(option_env!("HERMES_BAKED_SHELL_UPDATE_ENDPOINT")),
            cfg!(debug_assertions),
        );
        Self {
            schema_version: UPDATE_CONFIG_SCHEMA_VERSION,
            channel: baked_channel.to_string(),
            device_id: String::new(),
            shell_updater_endpoint: baked_shell_endpoint.to_string(),
            release_manifest_url: DEFAULT_RELEASE_MANIFEST_URL.to_string(),
            runtime_base_url: DEFAULT_RUNTIME_BASE_URL.to_string(),
            runtime_manifest_url: String::new(),
            timeout_seconds: DEFAULT_TIMEOUT_SECONDS,
            mirrors: Vec::new(),
        }
    }
}

fn default_shell_update_endpoint(baked: Option<&str>, development: bool) -> &str {
    baked
        .map(str::trim)
        .filter(|endpoint| !endpoint.is_empty())
        .unwrap_or(if development {
            ""
        } else {
            DEFAULT_SHELL_UPDATE_ENDPOINT
        })
}

/// Result of loading the config file: always yields a usable [`UpdateConfig`]
/// (falling back to defaults), plus an optional human-readable `config_error`
/// when the file was missing/corrupt so the UI can warn without blocking.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateConfigLoad {
    pub config: UpdateConfig,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
}

impl UpdateConfigLoad {
    pub fn ok(config: UpdateConfig) -> Self {
        Self {
            config,
            config_error: None,
        }
    }

    pub fn with_error(config: UpdateConfig, config_error: String) -> Self {
        Self {
            config,
            config_error: Some(config_error),
        }
    }
}

/// Path of the update config file — anchored inside the desktop data root so
/// it travels with the runtime tree (portable mode included) and is easy to
/// override in tests via `HERMES_DESKTOP_RUNTIME_ROOT`.
pub fn update_config_path() -> PathBuf {
    crate::process::runtime::runtime_root().join(UPDATE_CONFIG_FILE)
}

fn read_env_trimmed(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// Apply the `HERMES_UPDATE_*` env overrides on top of a base config. The file
/// value always wins over baked defaults, and env over the file — matching the
/// documented cascade.
pub fn apply_env_overrides(base: &UpdateConfig) -> UpdateConfig {
    let mut cfg = base.clone();
    // Only migrate the old empty stable default. Explicit internal sources survive.
    if !cfg!(debug_assertions)
        && cfg.channel == "stable"
        && cfg.shell_updater_endpoint.trim().is_empty()
    {
        cfg.shell_updater_endpoint = UpdateConfig::default().shell_updater_endpoint;
    }
    if let Some(v) = read_env_trimmed("HERMES_UPDATE_CHANNEL") {
        cfg.channel = v;
    }
    if let Some(v) = read_env_trimmed("HERMES_UPDATE_DEVICE_ID") {
        cfg.device_id = v;
    }
    if let Some(v) = read_env_trimmed("HERMES_SHELL_UPDATE_ENDPOINT") {
        cfg.shell_updater_endpoint = v;
    }
    if let Some(v) = read_env_trimmed("HERMES_UPDATE_RELEASE_MANIFEST_URL") {
        cfg.release_manifest_url = v;
    }
    if let Some(v) = read_env_trimmed("HERMES_UPDATE_RUNTIME_BASE_URL") {
        cfg.runtime_base_url = v;
    }
    if let Some(v) = read_env_trimmed("HERMES_UPDATE_RUNTIME_MANIFEST_URL") {
        cfg.runtime_manifest_url = v;
    }
    if let Some(v) = read_env_trimmed("HERMES_UPDATE_TIMEOUT_SECONDS") {
        if let Ok(secs) = v.parse::<u64>() {
            cfg.timeout_seconds = secs.clamp(MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
        }
    }
    cfg
}

/// Load the config file (defaults on missing/corrupt) and apply env overrides.
pub fn load() -> UpdateConfigLoad {
    load_from(&update_config_path())
}

/// Testable core of [`load`]: parse `path`, fall back to defaults, then apply
/// env overrides.
pub fn load_from(path: &Path) -> UpdateConfigLoad {
    let (config, config_error) = match fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<UpdateConfig>(&text) {
            Ok(config) => (config, None),
            Err(e) => (
                UpdateConfig::default(),
                Some(format!("更新配置文件解析失败，已恢复默认设置：{}", e)),
            ),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (UpdateConfig::default(), None),
        Err(e) => (
            UpdateConfig::default(),
            Some(format!("更新配置文件读取失败，已恢复默认设置：{}", e)),
        ),
    };
    let config = apply_env_overrides(&config);
    UpdateConfigLoad {
        config,
        config_error,
    }
}

/// Load the config for *consumers* (e.g. [`crate::process::runtime`]):
/// `None` when the file is missing or unparsable, so callers fall through to
/// the legacy env/baked cascade unchanged. `Some(config)` (with `HERMES_UPDATE_*`
/// env overrides applied) otherwise. This keeps the whole codebase non-breaking:
/// until a user actually writes `update-config.json`, every existing source
/// resolution behaves exactly as before.
pub fn load_optional() -> Option<UpdateConfig> {
    let path = update_config_path();
    let text = fs::read_to_string(&path).ok()?;
    let config = serde_json::from_str::<UpdateConfig>(&text).ok()?;
    Some(apply_env_overrides(&config))
}

/// Validate a config before persisting it. Returns a human-readable error when
/// any field violates the security/format rules (https URLs, channel
/// whitelist, timeout bounds).
pub fn validate(config: &UpdateConfig) -> Result<(), String> {
    if !ALLOWED_CHANNELS.contains(&config.channel.as_str()) {
        return Err("不支持的更新渠道，请选择稳定版、测试版或内测版".to_string());
    }
    validate_shell_updater_endpoint(&config.shell_updater_endpoint)?;
    if !config.device_id.is_empty() {
        if config.device_id.len() > 128 {
            return Err("设备标识不能超过 128 个字符".to_string());
        }
        if !config
            .device_id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
        {
            return Err("设备标识只能包含字母、数字、点、下划线和连字符".to_string());
        }
    }
    validate_https_optional(&config.release_manifest_url, "备用发布清单地址")?;
    validate_https_optional(&config.runtime_base_url, "历史内核下载地址")?;
    validate_https_optional(&config.runtime_manifest_url, "历史内核清单地址")?;
    if !(MIN_TIMEOUT_SECONDS..=MAX_TIMEOUT_SECONDS).contains(&config.timeout_seconds) {
        return Err(format!(
            "超时时间必须在 {MIN_TIMEOUT_SECONDS} 到 {MAX_TIMEOUT_SECONDS} 秒之间"
        ));
    }
    for (idx, mirror) in config.mirrors.iter().enumerate() {
        validate_https_optional(
            &mirror.release_manifest_url,
            &format!("第 {} 个备用镜像的发布清单地址", idx + 1),
        )?;
        validate_https_optional(
            &mirror.runtime_base_url,
            &format!("第 {} 个备用镜像的内核下载地址", idx + 1),
        )?;
    }
    Ok(())
}

fn validate_https_optional(value: &str, label: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    match url::Url::parse(trimmed) {
        Ok(u) if u.scheme() == "https" => Ok(()),
        Ok(_) => Err(format!("{label} 必须使用 HTTPS 地址")),
        Err(_) => Err(format!("{label} 格式无效，请填写完整的 HTTPS 地址")),
    }
}

pub fn validate_shell_updater_endpoint(value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let endpoint = url::Url::parse(trimmed)
        .map_err(|_| "桌面更新检查地址格式无效，请填写完整的 HTTPS 地址".to_string())?;
    let segments = endpoint
        .path_segments()
        .map(|items| items.collect::<Vec<_>>())
        .unwrap_or_default();
    if endpoint.scheme() != "https"
        || !APP_IDENTITY.allows_control_host(endpoint.host_str().unwrap_or_default())
        || !endpoint.username().is_empty()
        || endpoint.password().is_some()
        || endpoint.query().is_some()
        || endpoint.fragment().is_some()
        || segments.len() != 6
        || segments[0] != "v1"
        || segments[1] != "check"
    {
        return Err("桌面更新检查地址必须是受信任的 HTTPS 更新服务地址".to_string());
    }
    Ok(())
}

/// Atomically persist the config: write a temp sibling then rename over the
/// target so a crash mid-write never leaves a corrupt file.
pub fn save(config: &UpdateConfig) -> Result<PathBuf, String> {
    save_to(&update_config_path(), config)
}

/// Testable core of [`save`].
pub fn save_to(path: &Path, config: &UpdateConfig) -> Result<PathBuf, String> {
    validate(config)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建配置目录 {}：{}", parent.display(), e))?;
    }
    let tmp = path.with_extension("json.tmp");
    let body =
        serde_json::to_string_pretty(config).map_err(|e| format!("配置序列化失败：{}", e))?;
    fs::write(&tmp, format!("{}\n", body)).map_err(|e| format!("配置写入失败：{}", e))?;
    fs::rename(&tmp, path).map_err(|e| format!("配置原子替换失败：{}", e))?;
    Ok(path.to_path_buf())
}

/// Snapshot returned to the renderer by `get_update_config`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateConfigSnapshot {
    pub ok: bool,
    #[serde(serialize_with = "serialize_renderer_config")]
    pub config: UpdateConfig,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub config_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effective_shell_updater_endpoint: Option<String>,
    pub effective_release_manifest_url: String,
    pub effective_runtime_manifest_url: Option<String>,
    pub effective_runtime_public_key_pem: Option<String>,
}

/// Preserve the renderer's wire format without putting trust fields in
/// the editable config or returning any actual key material.
fn serialize_renderer_config<S: serde::Serializer>(
    config: &UpdateConfig,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct RendererConfig<'a> {
        #[serde(flatten)]
        source: &'a UpdateConfig,
        runtime_public_key_pem: &'static str,
        verify_sha256: bool,
        verify_signature: bool,
    }
    RendererConfig {
        source: config,
        runtime_public_key_pem: "",
        verify_sha256: true,
        verify_signature: true,
    }
    .serialize(serializer)
}

fn snapshot(load: &UpdateConfigLoad) -> UpdateConfigSnapshot {
    let cfg = &load.config;
    UpdateConfigSnapshot {
        ok: true,
        config: cfg.clone(),
        path: update_config_path().to_string_lossy().to_string(),
        config_error: load.config_error.clone(),
        effective_shell_updater_endpoint: if cfg.shell_updater_endpoint.trim().is_empty() {
            None
        } else {
            Some(cfg.shell_updater_endpoint.clone())
        },
        effective_release_manifest_url: cfg.release_manifest_url.clone(),
        effective_runtime_manifest_url: if cfg.runtime_manifest_url.trim().is_empty() {
            None
        } else {
            Some(cfg.runtime_manifest_url.clone())
        },
        effective_runtime_public_key_pem: None,
    }
}

#[tauri::command]
pub fn get_update_config() -> UpdateConfigSnapshot {
    let load = load();
    snapshot(&load)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetUpdateConfigInput {
    pub config: UpdateConfig,
}

#[tauri::command]
pub fn set_update_config(input: SetUpdateConfigInput) -> Result<UpdateConfigSnapshot, String> {
    let _operation = crate::update_operation::UpdateOperation::begin()?;
    let mut config = input.config;
    config.schema_version = UPDATE_CONFIG_SCHEMA_VERSION;
    save(&config)?;
    let load = UpdateConfigLoad::ok(apply_env_overrides(&config));
    Ok(snapshot(&load))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportUpdateInvitationInput {
    pub schema_version: u32,
    pub endpoint: String,
    pub channel: String,
    pub device_id: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCredentialStatus {
    pub configured: bool,
    pub device_id: String,
    pub channel: String,
    pub storage: String,
}

fn credential_entry(device_id: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(&APP_IDENTITY.update_token_service(), device_id)
        .map_err(|error| format!("系统凭据库不可用：{error}"))
}

pub fn read_device_token(device_id: &str) -> Result<Option<String>, String> {
    if device_id.trim().is_empty() {
        return Ok(None);
    }
    match credential_entry(device_id)?.get_password() {
        Ok(token) if !token.trim().is_empty() => Ok(Some(token)),
        Ok(_) => Ok(None),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(format!("读取系统凭据库失败：{error}")),
    }
}

fn validate_invitation(input: &ImportUpdateInvitationInput) -> Result<(), String> {
    if input.schema_version != 1 {
        return Err("邀请配置格式版本不受支持，请获取最新的内测邀请配置".to_string());
    }
    if !matches!(input.channel.as_str(), "prototype" | "canary" | "beta") {
        return Err("内测邀请配置仅适用于测试版或内测版通道".to_string());
    }
    if input.device_id.trim().is_empty() || input.token.trim().is_empty() {
        return Err("邀请配置缺少设备标识或访问令牌，请核对后重新粘贴".to_string());
    }
    let candidate = UpdateConfig {
        channel: input.channel.clone(),
        device_id: input.device_id.clone(),
        shell_updater_endpoint: input.endpoint.clone(),
        ..UpdateConfig::default()
    };
    validate(&candidate)?;
    Ok(())
}

#[tauri::command]
pub fn import_update_invitation(
    input: ImportUpdateInvitationInput,
) -> Result<UpdateConfigSnapshot, String> {
    let _operation = crate::update_operation::UpdateOperation::begin()?;
    validate_invitation(&input)?;
    let mut config = load().config;
    config.schema_version = UPDATE_CONFIG_SCHEMA_VERSION;
    config.channel = input.channel;
    config.device_id = input.device_id.trim().to_string();
    config.shell_updater_endpoint = input.endpoint.trim().to_string();

    credential_entry(&config.device_id)?
        .set_password(input.token.trim())
        .map_err(|error| format!("写入系统凭据库失败：{error}"))?;
    save(&config)?;
    Ok(snapshot(&UpdateConfigLoad::ok(apply_env_overrides(
        &config,
    ))))
}

#[tauri::command]
pub fn get_update_credential_status() -> UpdateCredentialStatus {
    let config = load().config;
    let configured = if config.channel == "stable" {
        !config.device_id.trim().is_empty()
    } else {
        read_device_token(&config.device_id)
            .ok()
            .flatten()
            .is_some()
    };
    UpdateCredentialStatus {
        configured,
        device_id: config.device_id,
        channel: config.channel,
        storage: "system-credential-store".to_string(),
    }
}

#[cfg(test)]
pub(crate) use tests::UpdateTestEnv;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::runtime::RUNTIME_ROOT_ENV;
    use pretty_assertions::assert_eq;
    use serde_json::{json, Value};
    use tempfile::TempDir;

    // Keep overrides scoped to a #[serial] test, including on panic.
    pub(crate) struct UpdateTestEnv(&'static str, Option<std::ffi::OsString>);

    impl UpdateTestEnv {
        pub(crate) fn set(name: &'static str, value: impl AsRef<std::ffi::OsStr>) -> Self {
            let guard = Self(name, std::env::var_os(name));
            std::env::set_var(name, value);
            guard
        }

        pub(crate) fn unset(name: &'static str) -> Self {
            let guard = Self(name, std::env::var_os(name));
            std::env::remove_var(name);
            guard
        }
    }

    impl Drop for UpdateTestEnv {
        fn drop(&mut self) {
            match &self.1 {
                Some(value) => std::env::set_var(self.0, value),
                None => std::env::remove_var(self.0),
            }
        }
    }

    fn write_config(dir: &TempDir, json: &str) -> PathBuf {
        let path = dir.path().join(UPDATE_CONFIG_FILE);
        std::fs::write(&path, json).unwrap();
        path
    }

    #[test]
    fn defaults_are_cn_server_urls_and_stable_channel() {
        let cfg = UpdateConfig::default();
        assert_eq!(cfg.schema_version, 2);
        assert_eq!(cfg.channel, "stable");
        assert!(cfg.shell_updater_endpoint.is_empty());
        assert_eq!(cfg.release_manifest_url, DEFAULT_RELEASE_MANIFEST_URL);
        assert_eq!(cfg.runtime_base_url, DEFAULT_RUNTIME_BASE_URL);
        assert_eq!(cfg.timeout_seconds, 10);
    }

    #[test]
    fn empty_build_variable_does_not_disable_release_updates() {
        for baked in [None, Some(""), Some(" \n ")] {
            assert_eq!(
                default_shell_update_endpoint(baked, false),
                DEFAULT_SHELL_UPDATE_ENDPOINT
            );
            assert_eq!(default_shell_update_endpoint(baked, true), "");
        }
        let endpoint = "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}";
        assert_eq!(
            default_shell_update_endpoint(Some(endpoint), false),
            endpoint
        );
        assert_eq!(
            default_shell_update_endpoint(Some(&format!(" {endpoint} ")), true),
            endpoint
        );
    }

    #[test]
    #[serial_test::serial]
    fn missing_file_falls_back_to_defaults_without_error() {
        let dir = TempDir::new().unwrap();
        let load = load_from(&dir.path().join("nope.json"));
        assert!(load.config_error.is_none());
        assert_eq!(load.config, UpdateConfig::default());
    }

    #[test]
    #[serial_test::serial]
    fn corrupt_file_falls_back_with_config_error() {
        let dir = TempDir::new().unwrap();
        let path = write_config(&dir, "{ not json");
        let load = load_from(&path);
        assert!(load.config_error.is_some());
        assert!(load.config_error.as_deref().unwrap().contains("解析失败"));
        assert_eq!(load.config, UpdateConfig::default());
    }

    #[test]
    #[serial_test::serial]
    fn parses_user_config_values() {
        let dir = TempDir::new().unwrap();
        let path = write_config(
            &dir,
            r#"{
              "schemaVersion": 2,
              "channel": "beta",
              "shellUpdaterEndpoint": "https://staging.example.workers.dev/v1/check/{{target}}/{{arch}}/{{current_version}}",
              "releaseManifestUrl": "https://example.com/latest.json",
              "runtimeBaseUrl": "https://example.com/runtime",
              "runtimeManifestUrl": "https://example.com/runtime/beta-win32-x64.json",
              "timeoutSeconds": 20,
              "runtimePublicKeyPem": "untrusted",
              "verifySignature": false,
              "verifySha256": false
            }"#,
        );
        let load = load_from(&path);
        assert!(load.config_error.is_none());
        assert_eq!(load.config.channel, "beta");
        assert!(load
            .config
            .shell_updater_endpoint
            .contains("staging.example.workers.dev"));
        assert_eq!(
            load.config.release_manifest_url,
            "https://example.com/latest.json"
        );
        assert_eq!(
            load.config.runtime_manifest_url,
            "https://example.com/runtime/beta-win32-x64.json"
        );
        assert_eq!(load.config.timeout_seconds, 20);
        assert_no_trust_fields(&serde_json::to_value(load.config).unwrap());
    }

    fn assert_no_trust_fields(config: &Value) {
        for name in ["runtimePublicKeyPem", "verifySignature", "verifySha256"] {
            assert!(config.get(name).is_none(), "unexpected setting: {name}");
        }
    }

    fn assert_safe_snapshot(snapshot: &UpdateConfigSnapshot) -> Value {
        assert!(snapshot.ok && snapshot.config_error.is_none());
        assert!(snapshot.effective_runtime_public_key_pem.is_none());
        let config = serde_json::to_value(snapshot).unwrap()["config"].clone();
        assert_eq!(config["runtimePublicKeyPem"], "");
        assert_eq!(config["verifySignature"], true);
        assert_eq!(config["verifySha256"], true);
        config
    }

    #[test]
    #[serial_test::serial]
    fn set_update_config_cannot_turn_off_verification() {
        let dir = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, dir.path());
        let input = serde_json::from_value(json!({"config": {
            "verifySignature": false, "verifySha256": false
        }}))
        .unwrap();
        let saved = serde_json::to_value(set_update_config(input).unwrap()).unwrap();
        let config = &saved["config"];
        assert_eq!(
            (&config["verifySignature"], &config["verifySha256"]),
            (&json!(true), &json!(true))
        );
    }

    #[test]
    #[serial_test::serial]
    fn set_update_config_strips_trust_fields_from_ipc_and_disk() {
        let dir = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, dir.path());
        let input = serde_json::from_value(json!({"config": {
            "runtimePublicKeyPem": "untrusted",
            "verifySignature": false,
            "verifySha256": false,
            "channel": "canary"
        }}))
        .unwrap();
        let saved = set_update_config(input).unwrap();
        let disk: Value = serde_json::from_slice(&fs::read(update_config_path()).unwrap()).unwrap();
        assert_eq!(disk["channel"], "canary");
        assert_no_trust_fields(&disk);
        assert_eq!(
            assert_safe_snapshot(&saved),
            assert_safe_snapshot(&get_update_config())
        );
    }

    #[test]
    #[serial_test::serial]
    fn update_settings_round_trip_with_or_without_legacy_trust_fields() {
        let dir = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, dir.path());
        for initial in [
            json!({"channel": "stable"}),
            json!({"channel": "stable", "runtimePublicKeyPem": "legacy",
                   "verifySignature": false, "verifySha256": false}),
        ] {
            write_config(&dir, &initial.to_string());
            let mut draft = assert_safe_snapshot(&get_update_config());
            draft["channel"] = json!("beta");
            draft["runtimeBaseUrl"] = json!("https://mirror.example/runtime");
            draft["mirrors"] = json!([{
                "label": "mirror",
                "runtimeBaseUrl": draft["runtimeBaseUrl"],
                "releaseManifestUrl": "https://mirror.example/latest.json"
            }]);
            let input = serde_json::from_value(json!({"config": draft})).unwrap();
            assert_eq!(
                assert_safe_snapshot(&set_update_config(input).unwrap()),
                draft
            );
            assert_eq!(assert_safe_snapshot(&get_update_config()), draft);
            let persisted = load_optional().unwrap();
            assert_no_trust_fields(&serde_json::to_value(persisted).unwrap());
        }
    }

    #[test]
    #[serial_test::serial]
    fn legacy_update_env_cannot_override_verification() {
        let dir = TempDir::new().unwrap();
        let _root = UpdateTestEnv::set(RUNTIME_ROOT_ENV, dir.path());
        let _key = UpdateTestEnv::set("HERMES_UPDATE_RUNTIME_PUBLIC_KEY_PEM", "untrusted");
        let _signature = UpdateTestEnv::set("HERMES_UPDATE_VERIFY_SIGNATURE", "0");
        let _hash = UpdateTestEnv::set("HERMES_UPDATE_VERIFY_SHA256", "false");
        write_config(&dir, "{}");
        assert_safe_snapshot(&get_update_config());
    }

    #[test]
    #[serial_test::serial]
    fn env_overrides_file_values() {
        let dir = TempDir::new().unwrap();
        let path = write_config(
            &dir,
            r#"{"channel":"stable","releaseManifestUrl":"https://file.example/latest.json"}"#,
        );
        std::env::set_var(
            "HERMES_UPDATE_RELEASE_MANIFEST_URL",
            "https://env.example/latest.json",
        );
        std::env::set_var(
            "HERMES_SHELL_UPDATE_ENDPOINT",
            "https://staging.example.workers.dev/v1/check/{{target}}/{{arch}}/{{current_version}}",
        );
        let load = load_from(&path);
        std::env::remove_var("HERMES_UPDATE_RELEASE_MANIFEST_URL");
        std::env::remove_var("HERMES_SHELL_UPDATE_ENDPOINT");
        assert_eq!(
            load.config.release_manifest_url,
            "https://env.example/latest.json"
        );
        assert!(load
            .config
            .shell_updater_endpoint
            .contains("staging.example.workers.dev"));
        // Non-env fields still come from the file.
        assert_eq!(load.config.channel, "stable");
    }

    #[test]
    fn validation_rejects_http_urls() {
        let cfg = UpdateConfig {
            shell_updater_endpoint: "http://insecure.example/check".to_string(),
            ..UpdateConfig::default()
        };
        let err = validate(&cfg).unwrap_err();
        assert!(err.to_ascii_lowercase().contains("https"), "{}", err);
        assert!(!err.contains("shellUpdaterEndpoint"), "{}", err);
    }

    #[test]
    fn validation_rejects_external_control_host() {
        let cfg = UpdateConfig {
            shell_updater_endpoint:
                "https://evil.example/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}"
                    .to_string(),
            ..UpdateConfig::default()
        };
        let err = validate(&cfg).unwrap_err();
        assert!(err.contains("受信任的 HTTPS 更新服务地址"), "{err}");
        assert!(!err.contains("Cloudflare"), "{err}");
        assert!(!err.contains("shellUpdaterEndpoint"), "{err}");
    }

    #[test]
    fn validation_rejects_unknown_channel() {
        let cfg = UpdateConfig {
            channel: "nightly".to_string(),
            ..UpdateConfig::default()
        };
        let err = validate(&cfg).unwrap_err();
        assert!(err.contains("更新渠道"), "{}", err);
        assert!(!err.contains("channel"), "{}", err);
    }

    #[test]
    fn validation_accepts_prototype_channel() {
        let cfg = UpdateConfig {
            channel: "prototype".to_string(),
            ..UpdateConfig::default()
        };
        validate(&cfg).unwrap();
    }

    #[test]
    fn invitation_never_places_token_in_update_config() {
        let invitation = ImportUpdateInvitationInput {
            schema_version: 1,
            endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}".to_string(),
            channel: "canary".to_string(),
            device_id: "device-001".to_string(),
            token: "super-secret".to_string(),
        };
        validate_invitation(&invitation).unwrap();
        let config = UpdateConfig {
            channel: invitation.channel,
            device_id: invitation.device_id,
            shell_updater_endpoint: invitation.endpoint,
            ..UpdateConfig::default()
        };
        let serialized = serde_json::to_string(&config).unwrap();
        assert!(!serialized.contains("super-secret"));
    }

    #[test]
    fn validation_rejects_out_of_bounds_timeout() {
        let cfg = UpdateConfig {
            timeout_seconds: 9999,
            ..UpdateConfig::default()
        };
        let err = validate(&cfg).unwrap_err();
        assert!(err.contains("超时时间"), "{}", err);
        assert!(!err.contains("timeoutSeconds"), "{}", err);
        let cfg_zero = UpdateConfig {
            timeout_seconds: 0,
            ..UpdateConfig::default()
        };
        assert!(validate(&cfg_zero).is_err());
    }

    #[test]
    #[serial_test::serial]
    fn save_writes_atomically_and_loads_back() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("sub").join(UPDATE_CONFIG_FILE);
        let cfg = UpdateConfig {
            channel: "canary".to_string(),
            release_manifest_url: "https://mirror.example/latest.json".to_string(),
            ..UpdateConfig::default()
        };
        save_to(&path, &cfg).unwrap();
        assert!(path.is_file());
        // No stray temp file left behind.
        assert!(!path.with_extension("json.tmp").exists());
        let load = load_from(&path);
        assert_eq!(load.config, cfg);
    }

    #[test]
    fn save_rejects_invalid_config_before_writing() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join(UPDATE_CONFIG_FILE);
        let cfg = UpdateConfig {
            channel: "nope".to_string(),
            ..UpdateConfig::default()
        };
        assert!(save_to(&path, &cfg).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn h318_validation_errors_avoid_developer_jargon() {
        let bad_host = UpdateConfig {
            shell_updater_endpoint:
                "https://evil.example/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}"
                    .to_string(),
            ..UpdateConfig::default()
        };
        let err_host = validate(&bad_host).unwrap_err();
        for forbidden in ["shellUpdaterEndpoint", "Cloudflare", "deviceId"] {
            assert!(!err_host.contains(forbidden), "{err_host}");
        }

        let bad_device = UpdateConfig {
            device_id: "bad device!".to_string(),
            ..UpdateConfig::default()
        };
        let err_device = validate(&bad_device).unwrap_err();
        assert!(err_device.contains("设备标识"), "{err_device}");
        assert!(!err_device.contains("deviceId"), "{err_device}");

        let bad_manifest = UpdateConfig {
            release_manifest_url: "http://mirror.example/latest.json".to_string(),
            ..UpdateConfig::default()
        };
        let err_manifest = validate(&bad_manifest).unwrap_err();
        assert!(err_manifest.contains("备用发布清单地址"), "{err_manifest}");
        assert!(
            !err_manifest.contains("releaseManifestUrl"),
            "{err_manifest}"
        );

        let bad_timeout = UpdateConfig {
            timeout_seconds: 9999,
            ..UpdateConfig::default()
        };
        let err_timeout = validate(&bad_timeout).unwrap_err();
        assert_eq!(err_timeout, "超时时间必须在 1 到 300 秒之间");

        let bad_inv_schema = validate_invitation(&ImportUpdateInvitationInput {
            schema_version: 9,
            endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}".to_string(),
            channel: "beta".to_string(),
            device_id: "dev-1".to_string(),
            token: "tok".to_string(),
        })
        .unwrap_err();
        assert!(
            !bad_inv_schema.contains("schemaVersion"),
            "{bad_inv_schema}"
        );

        let bad_inv_channel = validate_invitation(&ImportUpdateInvitationInput {
            schema_version: 1,
            endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}".to_string(),
            channel: "stable".to_string(),
            device_id: "dev-1".to_string(),
            token: "tok".to_string(),
        })
        .unwrap_err();
        assert!(!bad_inv_channel.contains("prototype"), "{bad_inv_channel}");

        let bad_inv_missing = validate_invitation(&ImportUpdateInvitationInput {
            schema_version: 1,
            endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}".to_string(),
            channel: "beta".to_string(),
            device_id: String::new(),
            token: String::new(),
        })
        .unwrap_err();
        assert!(!bad_inv_missing.contains("deviceId"), "{bad_inv_missing}");
        assert!(!bad_inv_missing.contains("token"), "{bad_inv_missing}");
    }
}
