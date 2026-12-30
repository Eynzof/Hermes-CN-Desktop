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
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

const EVENT: &str = "computer-use:install-progress";

pub(crate) fn driver() -> Result<(PathBuf, Package), String> {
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
    Ok((root, pkg))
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
    managed_binary_path: PathBuf,
    installed_by_desktop: bool,
    active_gateway_has_managed_env: bool,
}

#[tauri::command]
pub async fn computer_use_driver_info(state: State<'_, AppState>) -> Result<DriverInfo, String> {
    let (root, package) = driver()?;
    let managed_binary_path = root.join("current").join(package.binary);
    Ok(DriverInfo {
        installed_by_desktop: install::installed(&root, &package),
        active_gateway_has_managed_env: gateway_env(&state, &managed_binary_path).unwrap_or(false),
        managed_binary_path,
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
    let (root, package) = driver()?;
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
        &root,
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
    let (root, _) = driver()?;
    let removed = tokio::task::spawn_blocking(move || install::uninstall(&root))
        .await
        .map_err(|_| "驱动卸载任务中断")??;
    Ok(UninstallResult { ok: true, removed })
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
            managed_binary_path: path.clone(),
            installed_by_desktop: false,
            active_gateway_has_managed_env: false,
        };
        assert_eq!(
            to_value(info).unwrap(),
            json!({
                "platform":"win32","arch":"x64","version":"0.52.0",
                "assetName":"cua-driver-rs-0.52.0-windows-x86_64-binary.zip",
                "expectedSha256":"788178cbdcce4de0121f6d04ef6cb5e9d512503371e60a70563aa6f69cdd50af",
                "packageSizeBytes":32_339_205,"mirrorUrl":null,"upstreamUrl":pkg.upstream_url,
                "managedBinaryPath":path,"installedByDesktop":false,"activeGatewayHasManagedEnv":false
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
}
