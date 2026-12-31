//! Desktop-owned cua-driver. The WebView never supplies a path, download URL,
//! checksum or command line.
mod archive;
pub(crate) mod catalog;
mod download;
pub(crate) mod install;

use crate::{
    connection::ConnectionMode, identity::APP_IDENTITY, network_proxy, process::runtime,
    state::AppState,
};
use catalog::Package;
use install::DriverPaths;
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

const EVENT: &str = "computer-use:install-progress";

pub(crate) fn driver() -> Result<(DriverPaths, Package), String> {
    // Same app_data_dir as Tauri v2, also available before the AppHandle when
    // the managed gateway starts. Never use a profile or a shared CLI home.
    let root = dirs::data_dir()
        .filter(|p| p.is_absolute())
        .ok_or("无法确定桌面应用数据目录")?
        .join(APP_IDENTITY.app_identifier)
        .join("cua-driver");
    let pkg = catalog::package(
        runtime::current_platform(),
        runtime::current_arch(),
        !APP_IDENTITY.skills_registry_url.is_empty(),
        std::env::var("HERMES_CUA_DRIVER_MIRROR_URL")
            .ok()
            .as_deref(),
    )?;
    Ok((DriverPaths::new(root), pkg))
}

// None means that there is no active managed gateway to restart.
fn gateway_env(state: &AppState, binary: &Path) -> Option<bool> {
    let meta = {
        let inner = state.inner.lock().ok()?;
        if inner.connection_mode != ConnectionMode::Managed {
            return None;
        }
        inner.dashboard_handle.as_ref()?.managed_gateway.clone()?
    };
    (!meta.peer.exited()).then(|| meta.has_managed_driver(binary))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverInfo {
    #[serde(flatten)]
    package: Package,
    #[serde(flatten)]
    location: install::Location,
    active_gateway_has_managed_env: bool,
}

#[tauri::command]
pub async fn computer_use_driver_info(state: State<'_, AppState>) -> Result<DriverInfo, String> {
    let (paths, package) = driver()?;
    let location = paths.resolve(&package);
    Ok(DriverInfo {
        active_gateway_has_managed_env: gateway_env(&state, &location.managed_binary_path)
            .unwrap_or(false),
        location,
        package,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    #[serde(flatten)]
    installed: install::Installed,
    needs_gateway_restart: bool,
}

#[tauri::command]
pub async fn computer_use_install_driver(
    app: AppHandle,
    state: State<'_, AppState>,
    force: Option<bool>,
) -> Result<InstallResult, String> {
    let (paths, package) = driver()?;
    let emit = |event: &download::Progress| {
        let _ = app.emit(EVENT, event);
    };
    let proxy = network_proxy::current().map_err(|_| {
        let message = "无法读取桌面代理配置";
        download::Progress::new(&package).send(&emit, "error", message);
        message
    })?;
    let installed = install::install(
        &proxy.clients.external,
        &package,
        &paths,
        force.unwrap_or(false),
        emit,
    )
    .await?;
    Ok(InstallResult {
        needs_gateway_restart: gateway_env(&state, &installed.binary_path) == Some(false),
        installed,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallResult {
    ok: bool,
    removed: bool,
}

#[tauri::command]
pub async fn computer_use_uninstall_driver() -> Result<UninstallResult, String> {
    let (paths, _) = driver()?;
    let removed = tokio::task::spawn_blocking(move || install::uninstall(&paths))
        .await
        .map_err(|_| "驱动卸载任务中断")??;
    Ok(UninstallResult { ok: true, removed })
}

#[cfg(not(target_os = "macos"))]
const MACOS_ONLY: &str = "此操作仅适用于 macOS";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrepareMacosAppResult {
    ok: bool,
    app_bundle_path: PathBuf,
    binary_path: PathBuf,
    in_applications_dir: bool,
    needs_gateway_restart: bool,
    migrated_from_legacy: bool,
    stale_duplicates_cleaned: bool,
}

#[tauri::command]
pub async fn computer_use_prepare_macos_app(
    state: State<'_, AppState>,
) -> Result<PrepareMacosAppResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = state;
        Err(MACOS_ONLY.into())
    }
    #[cfg(target_os = "macos")]
    {
        let (paths, package) = driver()?;
        let app = paths.prepare(&package).await?;
        Ok(PrepareMacosAppResult {
            ok: true,
            needs_gateway_restart: gateway_env(&state, &app.binary_path) == Some(false),
            app_bundle_path: app.app_bundle_path,
            binary_path: app.binary_path,
            in_applications_dir: true,
            migrated_from_legacy: app.migrated_from_legacy,
            stale_duplicates_cleaned: app.stale_duplicates_cleaned,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPermissionSettingsResult {
    ok: bool,
    target: String,
}

#[cfg(any(target_os = "macos", test))]
fn permission_url(target: &str) -> Result<&'static str, String> {
    match target {
        "accessibility" => {
            Ok("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        }
        "screen_recording" => {
            Ok("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        }
        _ => Err("仅支持打开辅助功能或屏幕录制权限设置".into()),
    }
}

#[tauri::command]
pub async fn computer_use_open_permission_settings(
    target: String,
) -> Result<OpenPermissionSettingsResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err(MACOS_ONLY.into())
    }
    #[cfg(target_os = "macos")]
    {
        let url = permission_url(&target)?;
        open::that(url).map_err(|err| format!("无法打开系统权限设置：{err}"))?;
        Ok(OpenPermissionSettingsResult { ok: true, target })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevealDriverAppResult {
    ok: bool,
    app_bundle_path: PathBuf,
}

#[tauri::command]
pub async fn computer_use_reveal_driver_app() -> Result<RevealDriverAppResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        Err(MACOS_ONLY.into())
    }
    #[cfg(target_os = "macos")]
    {
        let (paths, package) = driver()?;
        let app_bundle_path = paths.reveal(&package).await?;
        Ok(RevealDriverAppResult {
            ok: true,
            app_bundle_path,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetMacosPermissionsResult {
    ok: bool,
    cleaned_duplicates: bool,
}

#[tauri::command]
pub async fn computer_use_reset_macos_permissions() -> Result<ResetMacosPermissionsResult, String> {
    #[cfg(not(target_os = "macos"))]
    {
        Err(MACOS_ONLY.into())
    }
    #[cfg(target_os = "macos")]
    {
        let (paths, package) = driver()?;
        let cleaned_duplicates = paths.reset_permissions(&package).await?;
        Ok(ResetMacosPermissionsResult {
            ok: true,
            cleaned_duplicates,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, to_value};

    #[test]
    fn camel_case_ipc_contract() {
        let pkg = catalog::package("win32", "x64", false, None).unwrap();
        let path = PathBuf::from("current").join(pkg.binary);
        let state = AppState::new();
        assert_eq!(gateway_env(&state, &path), None);
        let info = DriverInfo {
            package: pkg.clone(),
            location: DriverPaths::new(PathBuf::new()).resolve(&pkg),
            active_gateway_has_managed_env: false,
        };
        assert_eq!(
            to_value(info).unwrap(),
            json!({
                "platform":"win32","arch":"x64","version":"0.52.0",
                "assetName":"cua-driver-rs-0.52.0-windows-x86_64-binary.zip",
                "expectedSha256":"788178cbdcce4de0121f6d04ef6cb5e9d512503371e60a70563aa6f69cdd50af",
                "packageSizeBytes":32_339_205,"mirrorUrl":null,"upstreamUrl":pkg.upstream_url,
                "managedBinaryPath":path,"installedByDesktop":false,"activeGatewayHasManagedEnv":false,
                "appBundlePath":null,"inApplicationsDir":true,"needsApplicationsInstall":false
            })
        );
        let result = InstallResult {
            installed: install::Installed {
                ok: true,
                binary_path: path.clone(),
                version: pkg.version,
                source: "github",
                sha256_verified: true,
            },
            needs_gateway_restart: false,
        };
        assert_eq!(
            to_value(result).unwrap(),
            json!({"ok":true,"source":"github","binaryPath":path,
            "version":"0.52.0","sha256Verified":true,"needsGatewayRestart":false})
        );
        assert_eq!(
            to_value(download::Progress::new(&pkg)).unwrap(),
            json!({
                "stage":"downloading","source":"github","totalBytes":32_339_205,
                "downloadedBytes":0,"message":"正在下载电脑操控驱动"
            })
        );
        assert_eq!(
            to_value(UninstallResult {
                ok: true,
                removed: false
            })
            .unwrap(),
            json!({"ok":true,"removed":false})
        );
    }

    #[test]
    fn permission_settings_are_exact_allowlisted_targets() {
        for (target, pane) in [
            ("accessibility", "Accessibility"),
            ("screen_recording", "ScreenCapture"),
        ] {
            assert_eq!(
                permission_url(target).unwrap(),
                format!("x-apple.systempreferences:com.apple.preference.security?Privacy_{pane}")
            );
        }
        for bad in [
            "",
            "accessibility ",
            "Accessibility",
            "screen_recording&x",
            "file:///tmp",
            "https://example.com",
        ] {
            assert!(permission_url(bad).is_err());
        }
    }

    #[test]
    fn macos_ipc_results_are_camel_case() {
        let app = PathBuf::from("CuaDriver.app");
        let binary = app.join("Contents/MacOS/cua-driver");
        assert_eq!(
            to_value(PrepareMacosAppResult {
                ok: true,
                app_bundle_path: app.clone(),
                binary_path: binary.clone(),
                in_applications_dir: true,
                needs_gateway_restart: false,
                migrated_from_legacy: true,
                stale_duplicates_cleaned: false,
            })
            .unwrap(),
            json!({"ok":true,"appBundlePath":app,"binaryPath":binary,
            "inApplicationsDir":true,"needsGatewayRestart":false,
            "migratedFromLegacy":true,"staleDuplicatesCleaned":false})
        );
        assert_eq!(
            to_value(OpenPermissionSettingsResult {
                ok: true,
                target: "accessibility".into()
            })
            .unwrap(),
            json!({"ok":true,"target":"accessibility"})
        );
        assert_eq!(
            to_value(RevealDriverAppResult {
                ok: true,
                app_bundle_path: app.clone()
            })
            .unwrap(),
            json!({"ok":true,"appBundlePath":app})
        );
        assert_eq!(
            to_value(ResetMacosPermissionsResult {
                ok: true,
                cleaned_duplicates: false
            })
            .unwrap(),
            json!({"ok":true,"cleanedDuplicates":false})
        );
    }

    #[cfg(not(target_os = "macos"))]
    #[tokio::test]
    async fn macos_commands_are_unavailable_on_other_platforms() {
        assert_eq!(
            computer_use_open_permission_settings("accessibility".into())
                .await
                .err()
                .unwrap(),
            "此操作仅适用于 macOS"
        );
        assert_eq!(
            computer_use_reveal_driver_app().await.err().unwrap(),
            "此操作仅适用于 macOS"
        );
        assert_eq!(
            computer_use_reset_macos_permissions().await.err().unwrap(),
            "此操作仅适用于 macOS"
        );
    }
}
