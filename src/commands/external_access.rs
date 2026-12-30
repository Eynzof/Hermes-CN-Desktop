//! Native entry points for tools using the managed desktop runtime.
mod checks;
mod local_api;
mod shim;
mod zed;

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::process::{managed_env, runtime};
use crate::profile_name::{
    is_valid_profile_name, profile_has_core_identity, profile_is_tombstoned,
};
use serde::Serialize;

use checks::ExternalCheckResult;
use local_api::{ApiKeyRevealResult, LocalApiSaveResult, SaveLocalApiInput};
use shim::{ShimActionResult, ShimLocation};
use zed::ZedWriteResult;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalAccessStatus {
    platform: &'static str,
    profile: String,
    available_profiles: Vec<String>,
    hermes_home: PathBuf,
    runtime_ready: bool,
    runtime_version: Option<String>,
    runtime_bin_path: Option<PathBuf>,
    shim: shim::ShimStatus,
    mcp: McpStatus,
    acp: zed::AcpStatus,
    local_api: local_api::LocalApiStatus,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct McpStatus {
    command_path: PathBuf,
    using_fallback_binary: bool,
    default_read_only: bool,
}

fn absolute(path: PathBuf) -> AppResult<PathBuf> {
    if !path.is_absolute() || path.to_str().is_none_or(|s| s.contains(['\r', '\n'])) {
        return Err(AppError::InvalidRequest("需要有效的绝对路径".into()));
    }
    Ok(path)
}

#[cfg(unix)]
fn user_home() -> AppResult<PathBuf> {
    absolute(dirs::home_dir().ok_or(AppError::NotReady)?)
}

// A directory junction on Windows can redirect a profile just like a symlink.
fn real_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return false;
            }
        }
        meta.is_dir()
    })
}

struct Profile {
    name: String,
    home: PathBuf,
    shared: bool,
    available: Vec<String>,
}

impl Profile {
    fn resolve(request: Option<String>) -> AppResult<Self> {
        let isolated = managed_env::isolated_home()?;
        let shared = isolated.is_none();
        Self::at(
            isolated.unwrap_or_else(runtime::hermes_home_dir),
            shared,
            request.as_deref(),
        )
    }

    fn at(base: PathBuf, shared: bool, request: Option<&str>) -> AppResult<Self> {
        let base = absolute(base)?;
        let name = request.unwrap_or("default").trim().to_ascii_lowercase();
        if !is_valid_profile_name(&name) {
            return Err(AppError::ProfileInvalidName(name));
        }
        if base.try_exists()? && !real_directory(&base) {
            return Err(AppError::ProfileDirMissing(name));
        }
        let profiles = base.join("profiles");
        let mut available = vec!["default".into()];
        if shared && real_directory(&profiles) {
            for entry in fs::read_dir(&profiles)? {
                let entry = entry?;
                let Ok(id) = entry.file_name().into_string() else {
                    continue;
                };
                if id != "default"
                    && is_valid_profile_name(&id)
                    && !id.bytes().any(|b| b.is_ascii_uppercase())
                    && real_directory(&entry.path())
                    && !profile_is_tombstoned(&entry.path())
                    && profile_has_core_identity(&entry.path())
                {
                    available.push(id);
                }
            }
            available[1..].sort_unstable();
        }
        if !available.contains(&name) {
            return Err(AppError::ProfileDirMissing(name));
        }
        let home = super::profiles::profile_hermes_home(&base.to_string_lossy(), &name);
        Ok(Self {
            name,
            home,
            shared,
            available,
        })
    }
}

fn active_binary() -> Option<PathBuf> {
    absolute(runtime::read_current_record()?.executable_path.into()).ok()
}

#[tauri::command]
pub async fn external_access_status(profile: Option<String>) -> AppResult<ExternalAccessStatus> {
    let profile = Profile::resolve(profile)?;
    let record = runtime::read_current_record();
    let binary = record
        .as_ref()
        .map(|r| absolute(r.executable_path.clone().into()))
        .transpose()?;
    let shim = ShimLocation::system()?.status(binary.is_some());
    let installed = shim.installed_path();
    // Before first install, never suggest a third-party hermes in the
    // user's bin directory. Display the managed path gated by runtimeReady.
    let command = match installed.or(binary.as_deref()) {
        Some(path) => path.to_owned(),
        None => absolute(runtime::desktop_cli_dir())?.join(if cfg!(windows) {
            "hermes.cmd"
        } else {
            "hermes"
        }),
    };
    let mcp = McpStatus {
        command_path: command.clone(),
        using_fallback_binary: installed.is_none(),
        default_read_only: true,
    };
    let acp = zed::status(zed::config_path()?, command, &profile.home);
    let local_api = local_api::status(&profile.home).await?;
    Ok(ExternalAccessStatus {
        platform: std::env::consts::OS,
        profile: profile.name,
        available_profiles: profile.available,
        hermes_home: profile.home,
        runtime_ready: binary.is_some(),
        runtime_version: record.map(|r| r.runtime_version),
        runtime_bin_path: binary,
        shim,
        mcp,
        acp,
        local_api,
    })
}

// Serialize install/verify with uninstall so another IPC cannot remove the
// file just before its --version check. Never hold a thread lock over await.
static SHIM_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub async fn external_access_install_shim(
    command_name: Option<String>,
    add_to_path: Option<bool>,
) -> AppResult<ShimActionResult> {
    let name = shim::validate_name(command_name.as_deref())?;
    let _guard = SHIM_LOCK.lock().await;
    let location = ShimLocation::system()?;
    let home = Profile::resolve(None)?.home;
    let binary = runtime::current_runtime_with_cli()
        .map(|(record, _)| absolute(record.executable_path.into()))
        .transpose()?;
    location
        .install(
            name,
            add_to_path.unwrap_or(false),
            &absolute(runtime::runtime_root())?,
            &home,
            binary.as_deref(),
        )
        .await
}

#[tauri::command]
pub async fn external_access_uninstall_shim(
    command_name: Option<String>,
) -> AppResult<ShimActionResult> {
    let name = shim::validate_name(command_name.as_deref())?;
    let _guard = SHIM_LOCK.lock().await;
    ShimLocation::system()?.uninstall(name)
}

#[tauri::command]
pub async fn external_access_test_mcp(
    profile: Option<String>,
    allow_ask: bool,
) -> AppResult<ExternalCheckResult> {
    Ok(checks::test(active_binary(), Profile::resolve(profile)?, Some(allow_ask)).await)
}

#[tauri::command]
pub async fn external_access_test_acp(profile: Option<String>) -> AppResult<ExternalCheckResult> {
    Ok(checks::test(active_binary(), Profile::resolve(profile)?, None).await)
}

#[tauri::command]
pub async fn external_access_write_zed_config(
    profile: Option<String>,
) -> AppResult<ZedWriteResult> {
    let profile = Profile::resolve(profile)?;
    let binary = active_binary();
    let shim = ShimLocation::system()?.status(binary.is_some());
    let command = shim.installed_path().or(binary.as_deref());
    zed::write(zed::config_path()?, command, &profile.home)
}

#[tauri::command]
pub async fn external_access_get_api_key(profile: Option<String>) -> AppResult<ApiKeyRevealResult> {
    local_api::reveal(&Profile::resolve(profile)?.home)
}

#[tauri::command]
pub async fn external_access_save_local_api(
    input: SaveLocalApiInput,
) -> AppResult<LocalApiSaveResult> {
    local_api::save(&Profile::resolve(input.profile.clone())?.home, input)
}

#[tauri::command]
pub async fn external_access_probe_local_api(
    profile: Option<String>,
) -> AppResult<ExternalCheckResult> {
    local_api::probe(&Profile::resolve(profile)?.home).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn commands_share_the_selected_home_in_a_private_process() {
        use serde_json::{json, to_value};
        use std::os::unix::fs::PermissionsExt;
        use wiremock::{matchers::method, Mock, MockServer, ResponseTemplate};

        // Changing HOME in the test harness would redirect unrelated tests.
        const CHILD: &str = "HERMES_EXTERNAL_ACCESS_TEST_ROOT";
        let Some(root) = std::env::var_os(CHILD) else {
            let tmp = tempfile::tempdir().unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "commands::external_access::tests::commands_share_the_selected_home_in_a_private_process"])
                .env(CHILD, tmp.path())
                .env("HOME", tmp.path())
                .env("SHELL", "/bin/bash")
                .env(runtime::RUNTIME_ROOT_ENV, tmp.path().join("runtime"))
                .status().unwrap();
            assert!(status.success());
            assert!(tmp.path().join(".config/zed/settings.json").is_file());
            return;
        };
        let root = PathBuf::from(root);
        assert_eq!(user_home().unwrap(), root);
        assert_eq!(runtime::runtime_root(), root.join("runtime"));
        let home = runtime::hermes_home_dir().join("profiles/work");
        fs::create_dir_all(&home).unwrap();
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(200))
            .mount(&server)
            .await;
        fs::write(
            home.join(".env"),
            format!("API_SERVER_PORT={}\n", server.address().port()),
        )
        .unwrap();
        let profile = || Some("Work".to_string());
        let before = to_value(external_access_status(profile()).await.unwrap()).unwrap();
        assert_eq!(before["runtimeReady"], false);
        assert_eq!(before["availableProfiles"], json!(["default", "work"]));
        assert_eq!(before["hermesHome"], json!(home));
        assert_eq!(before["shim"]["state"], "not_installed");
        let binary = root.join("runtime/hermes");
        fs::write(
            &binary,
            "#!/bin/sh\ncase \"$1\" in --version) echo 1.0.3;; acp) exit 0;; *) exit 2;; esac\n",
        )
        .unwrap();
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
        runtime::write_test_current_record(&binary);
        let fallback = to_value(external_access_status(profile()).await.unwrap()).unwrap();
        assert_eq!(fallback["runtimeBinPath"], json!(binary));
        assert_eq!(fallback["mcp"]["commandPath"], json!(binary));
        assert_eq!(fallback["mcp"]["usingFallbackBinary"], true);
        let installed = to_value(
            external_access_install_shim(None, Some(true))
                .await
                .unwrap(),
        )
        .unwrap();
        assert_eq!(installed["verifyOutput"], "1.0.3");
        assert_eq!(installed["shellProfilePath"], json!(root.join(".bashrc")));
        let zed = to_value(external_access_write_zed_config(profile()).await.unwrap()).unwrap();
        assert_eq!(zed["ok"], true);
        let input = serde_json::from_value(json!({"profile":"work","enabled":true,"port":server.address().port(),"regenerateKey":true})).unwrap();
        let saved = to_value(external_access_save_local_api(input).await.unwrap()).unwrap();
        assert_eq!(saved["hasKey"], true);
        assert!(saved.get("apiKey").is_none());
        let reveal = to_value(external_access_get_api_key(profile()).await.unwrap()).unwrap();
        let status = to_value(external_access_status(profile()).await.unwrap()).unwrap();
        assert!(!status
            .to_string()
            .contains(reveal["apiKey"].as_str().unwrap()));
        assert_eq!(status["profile"], "work");
        assert_eq!(
            status["mcp"]["commandPath"],
            json!(root.join(".local/bin/hermes"))
        );
        assert_eq!(status["mcp"]["usingFallbackBinary"], false);
        assert_eq!(status["acp"]["zedConfigured"], true);
        assert_eq!(status["localApi"]["reachable"], true);
        assert!(external_access_probe_local_api(profile()).await.unwrap().ok);
        assert!(external_access_test_acp(profile()).await.unwrap().ok);
        assert!(!external_access_test_mcp(profile(), false).await.unwrap().ok);
        assert!(!runtime::hermes_home_dir().join(".env").exists());
        let removed = to_value(external_access_uninstall_shim(None).await.unwrap()).unwrap();
        assert_eq!(removed["ok"], true);
        assert!(!root.join(".local/bin/hermes").exists());
    }

    #[test]
    fn profiles_are_live_normalized_and_confined() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        for id in ["work", "deleted", "Upper", "ghost", ".deleted"] {
            let dir = base.join("profiles").join(id);
            fs::create_dir_all(&dir).unwrap();
            if id != "ghost" {
                fs::write(dir.join("config.yaml"), "").unwrap();
            }
        }
        fs::write(base.join("profiles/.deleted/deleted"), "").unwrap();
        let resolve = |name| Profile::at(base.to_owned(), true, name);
        assert_eq!(resolve(None).unwrap().home, base);
        let work = resolve(Some(" Work ")).unwrap();
        assert_eq!(work.home, base.join("profiles/work"));
        assert_eq!(work.available, ["default", "work"]);
        for name in [
            "", "../work", "/work", "..", r"a\b", "a/b", "c:work", "ghost", "deleted", "missing",
        ] {
            assert!(resolve(Some(name)).is_err());
        }
        assert!(Profile::at(base.into(), false, Some("work")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&work.home, base.join("profiles/link")).unwrap();
            assert!(resolve(Some("link")).is_err());
        }
    }
}
