//! User-facing update transaction. Legacy component APIs remain available.
use std::fs;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

use super::{app_update, runtime_manager};
use crate::connection::ConnectionMode;
use crate::process::{managed_env::LaunchEnv, runtime, ui_update};
use crate::state::AppState;
use crate::update_activity::Activity;
use crate::update_operation::UpdateOperation;

const EVENT: &str = "software-update-state";
static APP: OnceLock<AppHandle> = OnceLock::new();
static UI_ACK: LazyLock<tokio::sync::Notify> = LazyLock::new(tokio::sync::Notify::new);
static RECORD: LazyLock<Mutex<Option<UpdateRecord>>> = LazyLock::new(|| Mutex::new(None));

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTarget {
    pub kind: String,
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    pub published_at: Option<String>,
    pub size: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateIssue {
    pub code: String,
    pub message: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoftwareUpdateState {
    pub phase: String,
    pub current_version: String,
    #[serde(default = "default_ui_version")]
    pub ui_version: String,
    #[serde(default)]
    pub ui_hotfix_active: bool,
    #[serde(default)]
    pub ui_hotfix_installed_at: Option<String>,
    pub channel: String,
    pub custom_source: bool,
    pub development: bool,
    pub checked_at: Option<u64>,
    pub targets: Vec<UpdateTarget>,
    pub progress: Option<f64>,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub current_component: Option<String>,
    pub error: Option<UpdateIssue>,
    pub warnings: Vec<UpdateIssue>,
    pub activities: Vec<Activity>,
    pub activity_error: Option<String>,
    pub download_source: Option<String>,
    pub reload_required: bool,
    pub completed_at: Option<u64>,
}

fn default_ui_version() -> String {
    env!("CARGO_PKG_VERSION").into()
}

fn refresh_ui_layer_fields(state: &mut SoftwareUpdateState) {
    let layer = ui_update::active_ui_layer_status();
    state.ui_version = layer.ui_version;
    state.ui_hotfix_active = layer.ui_hotfix_active;
    state.ui_hotfix_installed_at = layer.ui_hotfix_installed_at;
}

impl Default for SoftwareUpdateState {
    fn default() -> Self {
        Self {
            phase: "idle".into(),
            current_version: env!("CARGO_PKG_VERSION").into(),
            ui_version: default_ui_version(),
            ui_hotfix_active: false,
            ui_hotfix_installed_at: None,
            channel: "stable".into(),
            custom_source: false,
            development: cfg!(debug_assertions),
            checked_at: None,
            targets: vec![],
            progress: None,
            downloaded_bytes: 0,
            total_bytes: None,
            current_component: None,
            error: None,
            warnings: vec![],
            activities: vec![],
            activity_error: None,
            download_source: None,
            reload_required: false,
            completed_at: None,
        }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRecord {
    state: SoftwareUpdateState,
    fingerprint: String,
    shell: Option<app_update::ShellCandidate>,
    #[serde(default)]
    runtime: Option<serde_json::Value>,
    ui: Option<ui_update::UiUpdateManifest>,
    prepared: Vec<String>,
    #[serde(default)]
    awaiting_ui: bool,
    previous_ui: Option<ui_update::UiInstallRecord>,
}

const STANDALONE_RUNTIME_CHECK_DISABLED_ERROR: &str =
    "内置内核随桌面应用安装包同步更新，不支持单独检查或升级内核";
const STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR: &str =
    "内置内核随桌面应用同步更新，不支持单独安装";

fn is_custom_source(config: &crate::update_config::UpdateConfig) -> bool {
    let default_cfg = crate::update_config::UpdateConfig::default();
    let shell = config.shell_updater_endpoint.trim();
    let release = config.release_manifest_url.trim();
    (!shell.is_empty() && shell != default_cfg.shell_updater_endpoint)
        || (!release.is_empty() && release != crate::update_config::DEFAULT_RELEASE_MANIFEST_URL)
}

fn reject_legacy_runtime_record(record: &UpdateRecord) -> Result<(), String> {
    if record.runtime.is_some()
        || record
            .state
            .targets
            .iter()
            .any(|target| target.kind == "runtime")
    {
        return Err(STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR.into());
    }
    Ok(())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn record_path() -> std::path::PathBuf {
    runtime::runtime_root().join("software-update.json")
}

fn load_record() -> UpdateRecord {
    let mut record: UpdateRecord = fs::read(record_path())
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    // Smoothly migrate legacy persisted standalone runtime update state.
    record.runtime = None;
    record.state.targets.retain(|t| t.kind != "runtime");
    record.prepared.retain(|k| k != "runtime");
    if record.state.current_component.as_deref() == Some("runtime") {
        record.state.current_component = None;
    }
    if record.state.targets.is_empty()
        && matches!(
            record.state.phase.as_str(),
            "available" | "ready" | "waiting"
        )
    {
        record.state.phase = "idle".into();
    }
    // Older releases persisted the updater's diagnostic IDs in this display field.
    if let Some(source) = record
        .state
        .download_source
        .as_deref()
        .map(str::trim)
        .filter(|source| !source.is_empty())
    {
        record.state.download_source = Some(
            app_update::download_source_label_for(source, record.state.custom_source).to_string(),
        );
    } else {
        record.state.download_source = None;
    }
    if matches!(record.state.phase.as_str(), "checking" | "downloading") {
        record.state.phase = if record.state.targets.is_empty() {
            "idle"
        } else {
            "available"
        }
        .into();
    }
    if record.state.phase == "applying"
        && record
            .shell
            .as_ref()
            .is_some_and(|s| s.version == env!("CARGO_PKG_VERSION"))
    {
        record.state.phase = "completed".into();
        record.state.completed_at = Some(now());
        // The full package may leave independently published components behind.
        record.state.checked_at = None;
    } else if record.state.phase == "applying" && !record.awaiting_ui {
        record.state.phase = "error".into();
        record.state.error = Some(issue("更新过程被中断，请重新检查后继续".into()));
    }
    record.state.current_version = env!("CARGO_PKG_VERSION").into();
    record.state.development = cfg!(debug_assertions);
    refresh_ui_layer_fields(&mut record.state);
    record
}

fn read_record() -> UpdateRecord {
    RECORD
        .lock()
        .unwrap()
        .get_or_insert_with(load_record)
        .clone()
}

fn change(persist: bool, update: impl FnOnce(&mut UpdateRecord)) -> SoftwareUpdateState {
    let mut store = RECORD.lock().unwrap();
    let record = store.get_or_insert_with(load_record);
    update(record);
    refresh_ui_layer_fields(&mut record.state);
    if persist {
        let write = || -> Result<(), String> {
            fs::create_dir_all(runtime::runtime_root()).map_err(|e| e.to_string())?;
            let mut file = tempfile::NamedTempFile::new_in(runtime::runtime_root())
                .map_err(|e| e.to_string())?;
            serde_json::to_writer(file.as_file_mut(), record).map_err(|e| e.to_string())?;
            file.persist(record_path()).map_err(|e| e.to_string())?;
            Ok(())
        };
        if let Err(error) = write() {
            record.state.phase = "error".into();
            record.state.error = Some(UpdateIssue {
                code: "storage_failed".into(),
                message: "无法保存更新状态，请检查磁盘空间后重试。".into(),
                detail: error,
            });
        }
    }
    let state = record.state.clone();
    drop(store);
    if let Some(app) = APP.get() {
        let _ = app.emit(EVENT, &state);
        let available_version = if matches!(
            state.phase.as_str(),
            "available" | "ready" | "downloading" | "waiting"
        ) {
            state.targets.first().map(|target| target.version.clone())
        } else {
            None
        };
        crate::gateway_telemetry::set_update_available_version(app, available_version);
    }
    state
}

/// Refresh the on-disk `HERMES_WEBAPP_DIST` (`webapp-dist/active/`) tree after
/// unified Track-B UI apply, restore, or rollback so browser Webapp clients see
/// the updated or rolled-back UI immediately without a Gateway restart (#20).
fn sync_webapp_dist_from_resources(resource_dir: Option<&std::path::Path>) {
    if let Err(err) = crate::process::webapp_dist::sync_webapp_dist(resource_dir) {
        log::warn!("Failed to refresh webapp-dist after unified UI update/rollback: {err}");
    }
}

fn sync_webapp_dist_after_ui_change(app: Option<&AppHandle>) {
    let resource_dir = app.and_then(|handle| handle.path().resource_dir().ok());
    sync_webapp_dist_from_resources(resource_dir.as_deref());
}

// Call before creating the WebView: an unacknowledged UI must never prevent
// the recovery screen from loading after a process interruption.
pub fn initialize(app: AppHandle) {
    let _ = APP.set(app);
    let record = read_record();
    if record.awaiting_ui {
        let result = ui_update::restore_ui_record(record.previous_ui.as_ref());
        if result.is_ok() {
            sync_webapp_dist_after_ui_change(APP.get());
        }
        change(true, |r| {
            r.awaiting_ui = false;
            r.state.reload_required = false;
        });
        fail(match result {
            Ok(()) => "界面更新确认被中断，已恢复原界面".into(),
            Err(error) => format!("界面更新中断，恢复失败：{error}"),
        });
    }
}

fn persisted(update: impl FnOnce(&mut UpdateRecord)) -> Result<SoftwareUpdateState, String> {
    let state = change(true, update);
    if let Some(error) = &state.error {
        if error.code == "storage_failed" {
            return Err(error.detail.clone());
        }
    }
    Ok(state)
}

fn issue(detail: String) -> UpdateIssue {
    let lower = detail.to_lowercase();
    let (code, message) = if lower.contains("signature")
        || lower.contains("签名")
        || lower.contains("sha-256")
        || lower.contains("sha256")
        || lower.contains("完整性校验")
    {
        (
            "verification_failed",
            "更新包验证未通过，请重新下载；当前版本仍可使用。",
        )
    } else if lower.contains("版本已发生变化") || lower.contains("撤回") {
        ("candidate_changed", "此更新已调整或暂时撤回，请重新检查。")
    } else if lower.contains("任务") {
        (
            "activity_unavailable",
            "暂时无法安全应用更新，请查看任务状态。",
        )
    } else if lower.contains("未配置") || lower.contains("not configured") {
        (
            "source_unconfigured",
            "当前环境尚未配置更新服务，可在高级更新选项中查看。",
        )
    } else if lower.contains("compatible")
        || lower.contains("compatibility")
        || lower.contains("不兼容")
    {
        ("incompatible", "此更新暂不适用于当前版本，请等待兼容更新。")
    } else {
        (
            "update_failed",
            "更新未完成，请稍后重试；详细原因可在高级选项中查看。",
        )
    };
    UpdateIssue {
        code: code.into(),
        message: message.into(),
        detail,
    }
}

fn fail(error: String) -> SoftwareUpdateState {
    change(true, |r| {
        r.state.phase = "error".into();
        r.state.error = Some(issue(error));
    })
}

fn source_fingerprint() -> String {
    let config = crate::update_config::load().config;
    format!(
        "{:x}",
        Sha256::digest(format!(
            "{}|{:?}",
            serde_json::to_string(&config).unwrap_or_default(),
            ui_update::ui_manifest_url()
        ))
    )
}

fn managed_running(state: &AppState) -> Result<bool, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|e| crate::error::AppError::from(e).to_string())?;
    Ok(inner.connection_mode == ConnectionMode::Managed
        && inner
            .dashboard_handle
            .as_ref()
            .is_some_and(|h| h.is_managed()))
}

pub fn download_progress(bytes: u64, total: Option<u64>) {
    change(false, |r| {
        if r.state.phase != "downloading" {
            return;
        }
        r.state.downloaded_bytes = bytes;
        r.state.total_bytes = total;
        r.state.progress = total
            .filter(|n| *n > 0)
            .map(|n| (bytes as f64 / n as f64 * 100.).min(100.));
    });
}

pub fn app_progress(_percent: u8, source: Option<&str>) {
    change(false, |r| {
        if r.state.phase == "downloading" {
            r.state.download_source = source.map(|id| {
                app_update::download_source_label_for(id, r.state.custom_source).to_string()
            });
        }
    });
}

#[tauri::command]
pub async fn software_update_snapshot(app: AppHandle) -> Result<SoftwareUpdateState, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _ = APP.set(app.clone());
        let activity = if managed_running(&app.state::<AppState>()).unwrap_or(false) {
            crate::update_activity::snapshot()
        } else {
            Ok(vec![])
        };
        let fingerprint = source_fingerprint();
        let config = crate::update_config::load().config;
        change(false, |r| {
            if !crate::update_operation::busy()
                && !r.fingerprint.is_empty()
                && r.fingerprint != fingerprint
            {
                *r = UpdateRecord::default();
            }
            r.state.channel = config.channel.clone();
            r.state.custom_source = is_custom_source(&config);
            refresh_ui_layer_fields(&mut r.state);
            match activity {
                Ok(activities) => {
                    r.state.activities = activities;
                    r.state.activity_error = None;
                }
                Err(error) => {
                    r.state.activities.clear();
                    r.state.activity_error = Some(error);
                }
            }
            if r.state.phase == "waiting"
                && r.state.activities.is_empty()
                && r.state.activity_error.is_none()
            {
                r.state.phase = "ready".into();
            } else if r.state.phase == "ready"
                && (!r.state.activities.is_empty() || r.state.activity_error.is_some())
            {
                r.state.phase = "waiting".into();
            }
        })
    })
    .await
    .map_err(|e| crate::error::logged_error("无法获取更新状态，请重试", e))
}

async fn check_updates_with<F, Fut>(
    component: &str,
    check_shell: F,
) -> Result<SoftwareUpdateState, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<Option<app_update::ShellCandidate>, String>>,
{
    if component == "runtime" {
        return Err(STANDALONE_RUNTIME_CHECK_DISABLED_ERROR.into());
    }
    if !["all", "app", "ui"].contains(&component) {
        return Err("未知的更新组件".into());
    }
    change(false, |r| {
        r.state.phase = "checking".into();
        r.state.error = None;
    });
    let config = crate::update_config::load().config;
    let mut record = UpdateRecord {
        fingerprint: source_fingerprint(),
        ..Default::default()
    };
    record.state.channel = config.channel.clone();
    record.state.custom_source = is_custom_source(&config);
    if component == "all" || component == "app" {
        match check_shell().await {
            Ok(Some(candidate)) => {
                record.state.targets.push(UpdateTarget {
                    kind: "app".into(),
                    version: candidate.version.clone(),
                    current_version: env!("CARGO_PKG_VERSION").into(),
                    notes: candidate.notes.clone(),
                    published_at: candidate.published_at.clone(),
                    size: Some(candidate.metadata.size),
                });
                record.shell = Some(candidate);
            }
            Ok(None) => {}
            Err(error) => record.state.warnings.push(issue(error)),
        }
    }
    if record.shell.is_none() && (component == "all" || component == "ui") {
        let check = ui_update::check_ui_update().await;
        if check.ok && check.update_available {
            if let Some(candidate) = check.manifest {
                record.state.targets.push(UpdateTarget {
                    kind: "ui".into(),
                    version: candidate.ui_version.clone(),
                    current_version: check.current_ui_version.unwrap_or_default(),
                    notes: None,
                    published_at: None,
                    size: None,
                });
                record.ui = Some(candidate);
            }
        } else if !check.ok {
            record
                .state
                .warnings
                .push(issue(check.error.unwrap_or_default()));
        }
    }
    record.fingerprint = source_fingerprint();
    record.state.checked_at = Some(now());
    record.state.phase = if record.state.targets.is_empty() {
        if record.state.warnings.is_empty() {
            "idle"
        } else {
            "error"
        }
    } else {
        "available"
    }
    .into();
    if record.state.phase == "error" {
        record.state.error = record.state.warnings.first().cloned();
    }
    Ok(change(true, |r| *r = record))
}

#[tauri::command]
pub async fn software_update_check(
    app: AppHandle,
    _state: State<'_, AppState>,
    component: Option<String>,
) -> Result<SoftwareUpdateState, String> {
    let _operation = UpdateOperation::begin()?;
    let _ = APP.set(app.clone());
    let component = component.as_deref().unwrap_or("all");
    check_updates_with(component, || app_update::selected_candidate(&app)).await
}

async fn revalidate(app: &AppHandle, record: &UpdateRecord) -> Result<(), String> {
    reject_legacy_runtime_record(record)?;
    if record.fingerprint != source_fingerprint() {
        return Err("更新来源或版本已发生变化，请重新检查".into());
    }
    if let Some(expected) = &record.shell {
        let candidate = app_update::selected_candidate(app).await?;
        if !candidate
            .is_some_and(|c| c.version == expected.version && c.metadata == expected.metadata)
        {
            return Err("更新版本已发生变化或已撤回".into());
        }
    }
    if let Some(expected) = &record.ui {
        let check = ui_update::check_ui_update().await;
        if !check.ok {
            return Err(check.error.unwrap_or_default());
        }
        if !check.manifest.is_some_and(|c| c == *expected) {
            return Err("界面更新版本已发生变化或已撤回".into());
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn software_update_download(app: AppHandle) -> Result<SoftwareUpdateState, String> {
    let _operation = UpdateOperation::begin()?;
    let _sleep_guard = crate::prevent_sleep::Guard::new("下载软件更新");
    let record = read_record();
    reject_legacy_runtime_record(&record)?;
    if record.state.targets.is_empty() {
        return Err("请先检查更新".into());
    }
    persisted(|r| {
        r.state.phase = "downloading".into();
        r.state.error = None;
        r.state.progress = None;
    })?;
    let work = async {
        revalidate(&app, &record).await?;
        if let Some(candidate) = &record.shell {
            change(false, |r| r.state.current_component = Some("app".into()));
            let result = app_update::run_download(&app, Some(candidate)).await;
            if !result.ok {
                return Err(result.error.unwrap_or_default());
            }
            persisted(|r| {
                r.prepared = vec!["app".into()];
                r.state.download_source = result.download_source.as_deref().map(|id| {
                    app_update::download_source_label_for(id, r.state.custom_source).to_string()
                });
            })?;
        }
        if let Some(candidate) = &record.ui {
            change(false, |r| {
                r.state.current_component = Some("ui".into());
                r.state.progress = None;
            });
            ui_update::prepare_ui_update(candidate).await?;
            persisted(|r| {
                if !r.prepared.iter().any(|k| k == "ui") {
                    r.prepared.push("ui".into());
                }
            })?;
        }
        Ok::<(), String>(())
    };
    tokio::select! {
        result = work => Ok(match result {
            Ok(()) => change(true, |r| { r.state.phase = "ready".into(); r.state.progress = Some(100.); }),
            Err(error) => fail(error),
        }),
        _ = crate::update_operation::cancelled() => Ok(change(true, |r| { r.state.phase = "available".into(); r.state.progress = None; r.state.error = None; })),
    }
}

#[tauri::command]
pub fn software_update_cancel() -> SoftwareUpdateState {
    if read_record().state.phase == "downloading" {
        crate::update_operation::cancel();
    }
    let mut state = read_record().state;
    refresh_ui_layer_fields(&mut state);
    state
}

#[cfg(all(test, unix))]
async fn apply_runtime<R: tauri::Runtime>(
    app: &AppHandle<R>,
    state: &State<'_, AppState>,
    candidate: runtime::RuntimeUpdateManifest,
) -> Result<(), String> {
    let expected_kernel = candidate.kernel_version.clone();
    let _guard = super::restart::RestartGuard::try_begin(state)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "内核正在切换".to_owned())?;
    let lock = crate::process::lifecycle::LifecycleLock::acquire()
        .await
        .map_err(|e| e.to_string())?;
    let running = managed_running(state)?;
    let preflight = LaunchEnv::acquire().map_err(|e| e.to_string())?;
    let staged = preflight
        .stage(runtime::stage_update(Some(candidate), false))
        .await?;
    staged.stage_resources(app.path().resource_dir().ok().as_deref())?;
    let result = runtime_manager::replace_runtime_with(
        state,
        &lock,
        runtime_manager::Replacement::Install(staged),
        running,
        &preflight,
    )
    .await
    .map_err(|e| e.to_string())?;
    if result.installed.is_none() {
        return Err(result.error.unwrap_or_default());
    }
    let verified = if let Some(error) = result.error {
        Err(error)
    } else if running {
        verify_running_kernel(state, &expected_kernel).await
    } else {
        Ok(())
    };
    if let Err(error) = verified {
        // Verification and automatic rollback belong to the same update.
        rollback_with(state, &lock, running, &preflight, false)
            .await
            .map_err(|e| format!("更新失败：{error}；原内核恢复失败：{e}"))?;
        return Err(format!("更新失败，已恢复原内核：{error}"));
    }
    Ok(())
}

async fn rollback_locked(
    state: &AppState,
    lock: &crate::process::lifecycle::LifecycleLock,
    running: bool,
) -> Result<(), String> {
    let preflight = LaunchEnv::acquire().map_err(|e| e.to_string())?;
    let result = rollback_with(state, lock, running, &preflight, !running).await?;
    if let (Some(previous), Some(installed)) = (&result.previous, &result.installed) {
        if previous.source != "local-source"
            && previous.runtime_version != installed.runtime_version
        {
            if let Err(err) =
                runtime::quarantine_runtime_version(&previous.runtime_version, "manual-rollback")
            {
                log::warn!(
                    "Failed to persist quarantined runtime version {} after manual rollback: {err}",
                    previous.runtime_version
                );
            }
        }
    }
    Ok(())
}

async fn rollback_with(
    state: &AppState,
    lock: &crate::process::lifecycle::LifecycleLock,
    running: bool,
    preflight: &Arc<LaunchEnv>,
    offline_manual: bool,
) -> Result<runtime::RuntimeInstallUpdateResult, String> {
    preflight.validate().map_err(|e| e.to_string())?;
    let target = preflight
        .stage(runtime::stage_manual_rollback(offline_manual))
        .await?;
    let result = runtime_manager::replace_runtime_with(
        state,
        lock,
        runtime_manager::Replacement::Rollback(target),
        running,
        preflight,
    )
    .await
    .map_err(|e| e.to_string())?;
    if !result.ok {
        return Err(result.error.unwrap_or_default());
    }
    Ok(result)
}

#[cfg(all(test, unix))]
async fn verify_running_kernel(state: &State<'_, AppState>, expected: &str) -> Result<(), String> {
    let base_url = state
        .inner
        .lock()
        .map_err(|e| crate::error::AppError::from(e).to_string())?
        .api_base_url
        .clone();
    verify_kernel_at(&base_url, expected).await
}

#[cfg(test)]
pub(super) async fn verify_kernel_at(base_url: &str, expected: &str) -> Result<(), String> {
    // This post-install check only addresses our own managed kernel.
    let version: serde_json::Value = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法初始化内核版本检查，请重试")?
        .get(format!("{base_url}/api/version"))
        .timeout(std::time::Duration::from_secs(15))
        .send()
        .await
        .map_err(|e| crate::error::AppError::from(e).to_string())?
        .error_for_status()
        .map_err(|e| crate::error::AppError::from(e).to_string())?
        .json()
        .await
        .map_err(|e| crate::error::AppError::from(e).to_string())?;
    if version.get("version").and_then(|v| v.as_str()) != Some(expected) {
        return Err(format!("启动的内核版本与更新目标 {expected} 不一致"));
    }
    Ok(())
}

#[tauri::command]
pub async fn software_update_apply(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<SoftwareUpdateState, String> {
    let _operation = UpdateOperation::begin()?;
    let record = read_record();
    reject_legacy_runtime_record(&record)?;
    if record.state.targets.is_empty()
        || record
            .state
            .targets
            .iter()
            .any(|t| !record.prepared.contains(&t.kind))
    {
        return Err("请先完成更新下载".into());
    }
    if cfg!(debug_assertions) && (record.shell.is_some() || record.ui.is_some()) {
        return Ok(fail(
            "开发运行版使用本地界面，请使用安装包验收应用及界面更新".into(),
        ));
    }
    if let Err(error) = revalidate(&app, &record).await {
        return Ok(fail(error));
    }
    persisted(|r| {
        r.state.phase = "applying".into();
        r.state.error = None;
        r.state.reload_required = false;
    })?;
    if let Some(candidate) = &record.shell {
        let result = app_update::run_install(&app, &state, Some(candidate)).await;
        return Ok(if result.ok {
            read_record().state
        } else {
            fail(result.error.unwrap_or_default())
        });
    }
    if let Some(candidate) = record.ui {
        let previous = ui_update::ui_current_record();
        persisted(|r| {
            r.previous_ui = previous.clone();
            r.awaiting_ui = true;
        })?;
        let result = ui_update::apply_prepared_ui(candidate);
        if !result.ok {
            change(true, |r| r.awaiting_ui = false);
            return Ok(fail(result.error.unwrap_or_default()));
        }
        sync_webapp_dist_after_ui_change(Some(&app));
        let snapshot = change(true, |r| r.state.reload_required = true);
        tokio::spawn(async move {
            // Keep the shared operation lock until the rendered build has
            // acknowledged, so advanced actions cannot replace this rollback.
            let _operation = _operation;
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(45)) => {},
                _ = UI_ACK.notified() => {},
            }
            let record = read_record();
            if record.awaiting_ui {
                let restored = ui_update::restore_ui_record(record.previous_ui.as_ref());
                if restored.is_ok() {
                    sync_webapp_dist_after_ui_change(Some(&app));
                }
                change(true, |r| {
                    r.awaiting_ui = false;
                    r.state.reload_required = false;
                });
                fail(match restored {
                    Ok(()) => "新版界面未能正常启动，已恢复原界面".into(),
                    Err(error) => format!("界面启动和恢复失败：{error}"),
                });
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.location.reload()");
                }
            }
        });
        return Ok(snapshot);
    }
    Ok(change(true, |r| {
        r.state.phase = "completed".into();
        r.state.completed_at = Some(now());
    }))
}

#[tauri::command]
pub fn software_update_acknowledge(source_commit: String) -> SoftwareUpdateState {
    change(true, |r| {
        if r.awaiting_ui
            && r.ui.as_ref().is_some_and(|u| {
                u.ui_version == ui_update::effective_ui_version()
                    && source_commit.len() >= 7
                    && u.source_commit.starts_with(&source_commit)
            })
        {
            r.awaiting_ui = false;
            r.state.reload_required = false;
            UI_ACK.notify_one();
            r.state.phase = "completed".into();
            r.state.completed_at = Some(now());
        }
    })
}

fn reset_record_after_rollback(reload_required: bool) -> SoftwareUpdateState {
    let config = crate::update_config::load().config;
    let custom_source = is_custom_source(&config);
    change(true, |r| {
        *r = UpdateRecord::default();
        r.state.channel = config.channel;
        r.state.custom_source = custom_source;
        r.state.phase = "completed".into();
        r.state.completed_at = Some(now());
        r.state.reload_required = reload_required;
    })
}

fn rollback_ui_with_resources(resource_dir: Option<&std::path::Path>) -> SoftwareUpdateState {
    let result = ui_update::restore_bundled_ui();
    if !result.ok {
        return fail(result.error.unwrap_or_default());
    }
    sync_webapp_dist_from_resources(resource_dir);
    reset_record_after_rollback(true)
}

#[tauri::command]
pub async fn software_update_rollback(
    app: AppHandle,
    state: State<'_, AppState>,
    component: String,
) -> Result<SoftwareUpdateState, String> {
    let _operation = UpdateOperation::begin()?;
    if !["runtime", "ui"].contains(&component.as_str()) {
        return Err("此组件不支持本地回退".into());
    }
    persisted(|r| {
        r.state.phase = "applying".into();
        r.state.error = None;
    })?;
    if component == "runtime" {
        if state
            .inner
            .lock()
            .map_err(|e| crate::error::AppError::from(e).to_string())?
            .connection_mode
            != ConnectionMode::Managed
        {
            return Ok(fail("外部内核由目标设备管理".into()));
        }
        let _guard = super::restart::RestartGuard::try_begin(&state)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "内核正在切换".to_owned())?;
        let lock = crate::process::lifecycle::LifecycleLock::acquire()
            .await
            .map_err(|e| e.to_string())?;
        if let Err(error) = rollback_locked(&state, &lock, managed_running(&state)?).await {
            return Ok(fail(error));
        }
        let _ = APP.set(app);
        return Ok(reset_record_after_rollback(false));
    }
    let resource_dir = app.path().resource_dir().ok();
    let _ = APP.set(app);
    Ok(rollback_ui_with_resources(resource_dir.as_deref()))
}

#[cfg(all(test, unix))]
pub(crate) async fn test_runtime_change(
    app: &AppHandle<tauri::test::MockRuntime>,
    state: &State<'_, AppState>,
    update: Option<runtime::RuntimeUpdateManifest>,
) -> Result<(), String> {
    let _operation = UpdateOperation::begin()?;
    if let Some(candidate) = update {
        return apply_runtime(app, state, candidate).await;
    }
    let _guard = super::restart::RestartGuard::try_begin(state)
        .unwrap()
        .unwrap();
    let lock = crate::process::lifecycle::LifecycleLock::acquire()
        .await
        .unwrap();
    rollback_locked(state, &lock, managed_running(state)?).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verification_failures_have_user_message_and_keep_diagnostic() {
        let issue = issue("SHA-256 mismatch: expected a, got b".into());
        assert_eq!(issue.code, "verification_failed");
        assert!(!issue.message.contains("SHA"));
        assert!(issue.detail.contains("expected a"));
        assert_eq!(
            super::issue("更新包完整性校验未通过，请重新下载".into()).code,
            "verification_failed"
        );
    }

    #[test]
    #[serial_test::serial]
    fn sync_webapp_dist_after_ui_change_materializes_active_ui_bundle() {
        let tmp = tempfile::TempDir::new().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, tmp.path());
        std::env::remove_var("HERMES_DESKTOP_WEBAPP_DIST_DIR");

        let version_dir = tmp.path().join("ui").join("versions").join("9.9.9-ui.1");
        std::fs::create_dir_all(version_dir.join("assets")).unwrap();
        std::fs::write(
            version_dir.join("index.html"),
            "<html data-ui='9.9.9'></html>",
        )
        .unwrap();
        std::fs::write(version_dir.join("assets/main-999.js"), "console.log(999);").unwrap();

        let rec = ui_update::UiInstallRecord {
            schema_version: 1,
            ui_version: "9.9.9-ui.1".to_string(),
            app_version_floor: env!("CARGO_PKG_VERSION").to_string(),
            channel: "stable".to_string(),
            path: version_dir.to_string_lossy().to_string(),
            sha256: "0".repeat(64),
            source: "update-channel".to_string(),
            installed_at: "2026-12-27T00:00:00Z".to_string(),
            previous_ui_version: None,
        };
        std::fs::create_dir_all(tmp.path().join("ui")).unwrap();
        std::fs::write(
            tmp.path().join("ui").join("current.json"),
            serde_json::to_string(&rec).unwrap(),
        )
        .unwrap();

        sync_webapp_dist_after_ui_change(None);

        let active = crate::process::webapp_dist::active_webapp_dist_dir();
        assert_eq!(
            std::fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-ui='9.9.9'></html>"
        );
        assert!(active.join("assets/main-999.js").is_file());

        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
    }

    #[test]
    #[serial_test::serial]
    fn h318_load_record_strips_legacy_runtime_targets_and_resets_phase_to_idle() {
        let tmp = tempfile::TempDir::new().unwrap();
        let _root = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, tmp.path());
        for phase in ["available", "ready", "waiting"] {
            let legacy = serde_json::json!({
                "state": {
                    "phase": phase,
                    "currentVersion": env!("CARGO_PKG_VERSION"),
                    "channel": "stable",
                    "customSource": false,
                    "development": true,
                    "checkedAt": 123456,
                    "targets": [{
                        "kind": "runtime",
                        "version": "1.0.3-cn.18",
                        "currentVersion": "1.0.3-cn.15",
                        "notes": null,
                        "publishedAt": null,
                        "size": null
                    }],
                    "progress": null,
                    "downloadedBytes": 0,
                    "totalBytes": null,
                    "currentComponent": "runtime",
                    "error": null,
                    "warnings": [],
                    "activities": [],
                    "activityError": null,
                    "downloadSource": "cloudflare-cache",
                    "reloadRequired": false,
                    "completedAt": null
                },
                "fingerprint": "legacy-fp",
                "shell": null,
                "runtime": {
                    "schemaVersion": 1,
                    "channel": "stable",
                    "runtimeVersion": "1.0.3-cn.18",
                    "kernelVersion": "1.0.3",
                    "runtimeFlavor": "cn",
                    "runtimeRevision": 18,
                    "platform": runtime::current_platform(),
                    "arch": runtime::current_arch(),
                    "artifactUrl": "https://example.invalid/runtime.zip",
                    "sha256": "0000000000000000000000000000000000000000000000000000000000000000",
                    "signature": "sig",
                    "sourceRepo": "Eynzof/Hermes-CN-Core",
                    "sourceCommit": "deadbeef"
                },
                "ui": null,
                "prepared": ["runtime"],
                "awaitingUi": false,
                "previousUi": null
            });
            fs::write(record_path(), serde_json::to_vec(&legacy).unwrap()).unwrap();
            let loaded = load_record();
            assert!(
                loaded.runtime.is_none(),
                "legacy runtime candidate must be cleared for phase={phase}"
            );
            assert!(
                loaded.state.targets.is_empty(),
                "legacy runtime target must be stripped for phase={phase}"
            );
            assert!(
                loaded.prepared.is_empty(),
                "legacy runtime prepared key must be stripped for phase={phase}"
            );
            assert_eq!(
                loaded.state.phase, "idle",
                "empty targets must reset phase={phase} to idle"
            );
            assert_eq!(loaded.state.download_source.as_deref(), Some("主下载站"));
            assert_eq!(loaded.state.ui_version, env!("CARGO_PKG_VERSION"));
            assert!(!loaded.state.ui_hotfix_active);
            assert_eq!(loaded.state.ui_hotfix_installed_at, None);
        }

        // Mixed legacy runtime + ui targets keep the ui target and active phase.
        let mixed = serde_json::json!({
            "state": {
                "phase": "available",
                "currentVersion": env!("CARGO_PKG_VERSION"),
                "channel": "stable",
                "customSource": false,
                "development": true,
                "checkedAt": 123456,
                "targets": [
                    {
                        "kind": "runtime",
                        "version": "1.0.3-cn.18",
                        "currentVersion": "1.0.3-cn.15",
                        "notes": null,
                        "publishedAt": null,
                        "size": null
                    },
                    {
                        "kind": "ui",
                        "version": "9.0.1",
                        "currentVersion": env!("CARGO_PKG_VERSION"),
                        "notes": null,
                        "publishedAt": null,
                        "size": null
                    }
                ],
                "progress": null,
                "downloadedBytes": 0,
                "totalBytes": null,
                "currentComponent": null,
                "error": null,
                "warnings": [],
                "activities": [],
                "activityError": null,
                "downloadSource": null,
                "reloadRequired": false,
                "completedAt": null
            },
            "fingerprint": "mixed-fp",
            "shell": null,
            "runtime": { "runtimeVersion": "1.0.3-cn.18" },
            "ui": null,
            "prepared": ["runtime", "ui"],
            "awaitingUi": false,
            "previousUi": null
        });
        fs::write(record_path(), serde_json::to_vec(&mixed).unwrap()).unwrap();
        let loaded = load_record();
        assert!(loaded.runtime.is_none());
        assert_eq!(loaded.state.targets.len(), 1);
        assert_eq!(loaded.state.targets[0].kind, "ui");
        assert_eq!(loaded.prepared, vec!["ui".to_string()]);
        assert_eq!(loaded.state.phase, "available");
    }

    struct ResetRecordGuard;
    impl ResetRecordGuard {
        fn new() -> Self {
            *RECORD.lock().unwrap() = None;
            Self
        }
    }
    impl Drop for ResetRecordGuard {
        fn drop(&mut self) {
            *RECORD.lock().unwrap() = None;
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn h318_check_rejects_runtime_and_all_never_requests_runtime_manifest() {
        use wiremock::matchers::{method, path};
        use wiremock::{Mock, MockServer, ResponseTemplate};

        let tmp = tempfile::TempDir::new().unwrap();
        let _root = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, tmp.path());
        let _guard = ResetRecordGuard::new();

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/runtime/manifest.json"))
            .respond_with(ResponseTemplate::new(500))
            .expect(0)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/ui/manifest.json"))
            .respond_with(ResponseTemplate::new(204))
            .expect(2)
            .mount(&server)
            .await;

        let _rt_url = crate::update_config::UpdateTestEnv::set(
            "HERMES_RUNTIME_UPDATE_MANIFEST_URL",
            format!("{}/runtime/manifest.json", server.uri()),
        );
        let _ui_url = crate::update_config::UpdateTestEnv::set(
            "HERMES_UI_UPDATE_MANIFEST_URL",
            format!("{}/ui/manifest.json", server.uri()),
        );

        let err = check_updates_with("runtime", || async {
            panic!("runtime check must fail closed before checking shell");
        })
        .await
        .unwrap_err();
        assert_eq!(err, STANDALONE_RUNTIME_CHECK_DISABLED_ERROR);

        let state_all = check_updates_with("all", || async { Ok(None) })
            .await
            .unwrap();
        assert_eq!(state_all.phase, "idle");
        assert!(state_all.targets.is_empty());
        assert_eq!(state_all.ui_version, env!("CARGO_PKG_VERSION"));
        assert!(!state_all.ui_hotfix_active);
        assert_eq!(state_all.ui_hotfix_installed_at, None);

        let state_ui = check_updates_with("ui", || async {
            panic!("ui-only check must not query shell updater");
        })
        .await
        .unwrap();
        assert_eq!(state_ui.phase, "idle");
        assert!(state_ui.targets.is_empty());
    }

    #[test]
    fn h318_reject_legacy_runtime_record_and_custom_source_and_camel_case_fields() {
        let record = UpdateRecord {
            runtime: Some(serde_json::json!({ "runtimeVersion": "1.0.3-cn.18" })),
            ..Default::default()
        };
        assert_eq!(
            reject_legacy_runtime_record(&record).unwrap_err(),
            STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR
        );

        let mut target_only = UpdateRecord::default();
        target_only.state.targets.push(UpdateTarget {
            kind: "runtime".into(),
            version: "1.0.3-cn.18".into(),
            current_version: "1.0.3-cn.15".into(),
            notes: None,
            published_at: None,
            size: None,
        });
        assert_eq!(
            reject_legacy_runtime_record(&target_only).unwrap_err(),
            STANDALONE_RUNTIME_INSTALL_DISABLED_ERROR
        );

        let mut cfg = crate::update_config::UpdateConfig::default();
        assert!(!is_custom_source(&cfg));
        cfg.runtime_base_url = "https://legacy-runtime.example/runtime".into();
        cfg.runtime_manifest_url = "https://legacy-runtime.example/stable.json".into();
        assert!(
            !is_custom_source(&cfg),
            "legacy runtime URLs must no longer mark custom_source=true"
        );
        cfg.release_manifest_url = "https://mirror.example/latest.json".into();
        assert!(is_custom_source(&cfg));

        let serialized = serde_json::to_value(SoftwareUpdateState {
            ui_version: "9.2.0".into(),
            ui_hotfix_active: true,
            ui_hotfix_installed_at: Some("2026-12-31T08:30:00Z".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!(serialized["uiVersion"], "9.2.0");
        assert_eq!(serialized["uiHotfixActive"], true);
        assert_eq!(serialized["uiHotfixInstalledAt"], "2026-12-31T08:30:00Z");
    }

    #[test]
    #[serial_test::serial]
    fn h318_rollback_ui_restores_bundled_ui_and_refreshes_state_and_webapp_dist() {
        let tmp = tempfile::TempDir::new().unwrap();
        let _root = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, tmp.path());
        let _override =
            crate::update_config::UpdateTestEnv::unset("HERMES_DESKTOP_WEBAPP_DIST_DIR");
        let _guard = ResetRecordGuard::new();

        // Seed bundled webapp-dist resource + two installed UI hotfixes (9.0.1 -> 9.0.2).
        let resources = tmp.path().join("resources");
        let bundled_dist = resources.join("webapp-dist");
        fs::create_dir_all(bundled_dist.join("assets")).unwrap();
        fs::write(bundled_dist.join("index.html"), "<html data-ui='bundled'>").unwrap();
        fs::write(bundled_dist.join("assets/bundled.js"), "console.log('b')").unwrap();

        let v1 = tmp.path().join("ui/versions/9.0.1");
        let v2 = tmp.path().join("ui/versions/9.0.2");
        fs::create_dir_all(v1.join("assets")).unwrap();
        fs::create_dir_all(v2.join("assets")).unwrap();
        fs::write(v1.join("index.html"), "<html data-ui='9.0.1'>").unwrap();
        fs::write(v2.join("index.html"), "<html data-ui='9.0.2'>").unwrap();
        fs::write(v2.join("assets/hotfix.js"), "console.log('h2')").unwrap();

        let installed_at = "2026-12-31T08:20:00Z".to_string();
        let rec = ui_update::UiInstallRecord {
            schema_version: 1,
            ui_version: "9.0.2".to_string(),
            app_version_floor: "0.1.0".to_string(),
            channel: "stable".to_string(),
            path: v2.to_string_lossy().to_string(),
            sha256: "0".repeat(64),
            source: "update".to_string(),
            installed_at: installed_at.clone(),
            previous_ui_version: Some("9.0.1".to_string()),
        };
        fs::create_dir_all(tmp.path().join("ui")).unwrap();
        fs::write(
            tmp.path().join("ui/current.json"),
            serde_json::to_string(&rec).unwrap(),
        )
        .unwrap();

        let before = change(false, |_| {});
        assert_eq!(before.ui_version, "9.0.2");
        assert!(before.ui_hotfix_active);
        assert_eq!(
            before.ui_hotfix_installed_at.as_deref(),
            Some(installed_at.as_str())
        );

        let after = rollback_ui_with_resources(Some(&resources));
        assert_eq!(after.phase, "completed");
        assert!(after.reload_required);
        assert_eq!(after.ui_version, env!("CARGO_PKG_VERSION"));
        assert!(!after.ui_hotfix_active);
        assert_eq!(after.ui_hotfix_installed_at, None);
        assert!(!tmp.path().join("ui/current.json").exists());

        let active = crate::process::webapp_dist::active_webapp_dist_dir();
        assert_eq!(
            fs::read_to_string(active.join("index.html")).unwrap(),
            "<html data-ui='bundled'>"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn h318_manual_runtime_rollback_quarantines_rolled_back_bundled_version() {
        use crate::process::gateway_control::{
            REQUIRED_MANAGED_CAPABILITIES, REQUIRED_TICKET_PURPOSES,
        };
        use std::os::unix::fs::PermissionsExt;
        use tauri::test::{mock_builder, mock_context, noop_assets};

        let root = tempfile::TempDir::new().unwrap();
        let _env = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, root.path());
        let probe = serde_json::json!({
            "protocol": 1,
            "purposes": REQUIRED_TICKET_PURPOSES,
            "managed_lifecycle_revision": 1,
            "managed_capabilities": REQUIRED_MANAGED_CAPABILITIES,
        });
        for version in ["1.0.3-cn.16", "1.0.3-cn.17"] {
            let dir = root.path().join("versions").join(version);
            fs::create_dir_all(&dir).unwrap();
            let exe = dir.join(format!(
                "hermes-agent-cn-runtime-{}-{}",
                runtime::current_platform(),
                runtime::current_arch()
            ));
            fs::write(&exe, format!("#!/bin/sh\necho '{probe}'\n")).unwrap();
            fs::set_permissions(&exe, fs::Permissions::from_mode(0o700)).unwrap();
            let rec = runtime::RuntimeInstallRecord {
                schema_version: runtime::MANIFEST_SCHEMA_VERSION,
                runtime_version: version.to_string(),
                kernel_version: "1.0.3".to_string(),
                runtime_flavor: "cn".to_string(),
                runtime_revision: if version.ends_with("17") { 17 } else { 16 },
                platform: runtime::current_platform().to_string(),
                arch: runtime::current_arch().to_string(),
                path: dir.to_string_lossy().to_string(),
                executable_path: exe.to_string_lossy().to_string(),
                source: "bundled".to_string(),
                installed_at: "2026-12-31T08:00:00Z".to_string(),
                source_repo: None,
                source_commit: None,
                local_dirty_hash: None,
                artifact_sha256: Some("a".repeat(64)),
                previous_runtime_version: if version.ends_with("17") {
                    Some("1.0.3-cn.16".to_string())
                } else {
                    None
                },
            };
            fs::write(
                root.path().join("current.json"),
                serde_json::to_string_pretty(&rec).unwrap(),
            )
            .unwrap();
            if version == "1.0.3-cn.16" {
                runtime::promote_current_runtime_to_lkg().unwrap().unwrap();
            }
        }

        let app = mock_builder()
            .manage(AppState::new())
            .build(mock_context(noop_assets()))
            .unwrap();
        test_runtime_change(app.handle(), &app.state(), None)
            .await
            .unwrap();

        assert_eq!(
            runtime::read_current_record().unwrap().runtime_version,
            "1.0.3-cn.16"
        );
        assert!(
            runtime::is_version_quarantined("1.0.3-cn.17"),
            "manual runtime rollback must quarantine the rolled-back bundled version"
        );

        // Next restart must NOT overwrite the rolled-back 1.0.3-cn.16 with quarantined bundled 1.0.3-cn.17.
        let resources = tempfile::TempDir::new().unwrap();
        let bundled_dir = resources.path().join("bundled-runtime");
        fs::create_dir_all(&bundled_dir).unwrap();
        fs::write(
            bundled_dir.join(format!(
                "hermes-agent-cn-runtime-{}-{}.zip",
                runtime::current_platform(),
                runtime::current_arch()
            )),
            b"bundled-17",
        )
        .unwrap();
        let bundled_manifest = runtime::RuntimeUpdateManifest {
            schema_version: runtime::MANIFEST_SCHEMA_VERSION,
            channel: "stable".to_string(),
            runtime_version: "1.0.3-cn.17".to_string(),
            kernel_version: "1.0.3".to_string(),
            runtime_flavor: "cn".to_string(),
            runtime_revision: 17,
            platform: runtime::current_platform().to_string(),
            arch: runtime::current_arch().to_string(),
            artifact_url: "https://example.invalid/runtime.zip".to_string(),
            sha256: "a".repeat(64),
            signature: "sig".to_string(),
            source_repo: "Eynzof/Hermes-CN-Core".to_string(),
            source_commit: "deadbeef".to_string(),
            min_app_version: None,
            created_at: None,
        };
        fs::write(
            bundled_dir.join(format!(
                "stable-{}-{}.json",
                runtime::current_platform(),
                runtime::current_arch()
            )),
            serde_json::to_string_pretty(&bundled_manifest).unwrap(),
        )
        .unwrap();
        assert!(
            !runtime::bundled_replacement_needed(Some(resources.path())),
            "quarantined bundled 1.0.3-cn.17 must not immediately overwrite rolled-back 1.0.3-cn.16"
        );
        // Clearing quarantine re-enables bundled convergence (proves manifest was genuinely read).
        runtime::clear_quarantined_version("1.0.3-cn.17").unwrap();
        assert!(runtime::bundled_replacement_needed(Some(resources.path())));
    }

    #[test]
    #[serial_test::serial]
    fn h318_p2_load_record_uses_custom_source_for_download_source_and_drops_blank() {
        let tmp = tempfile::TempDir::new().unwrap();
        let _root = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, tmp.path());

        let custom_legacy = serde_json::json!({
            "state": {
                "phase": "ready",
                "currentVersion": env!("CARGO_PKG_VERSION"),
                "channel": "beta",
                "customSource": true,
                "development": true,
                "checkedAt": 123456,
                "targets": [{
                    "kind": "app",
                    "version": "9.9.9",
                    "currentVersion": env!("CARGO_PKG_VERSION"),
                    "notes": null,
                    "publishedAt": null,
                    "size": 1024
                }],
                "progress": 100.0,
                "downloadedBytes": 1024,
                "totalBytes": 1024,
                "currentComponent": "app",
                "error": null,
                "warnings": [],
                "activities": [],
                "activityError": null,
                "downloadSource": "cloudflare-cache",
                "reloadRequired": false,
                "completedAt": null
            },
            "fingerprint": "fp",
            "shell": null,
            "runtime": null,
            "ui": null,
            "prepared": ["app"],
            "awaitingUi": false,
            "previousUi": null
        });
        fs::write(record_path(), serde_json::to_vec(&custom_legacy).unwrap()).unwrap();
        let loaded = load_record();
        assert_eq!(loaded.state.download_source.as_deref(), Some("自定义镜像"));

        let mut blank_source = custom_legacy;
        blank_source["state"]["downloadSource"] = serde_json::json!("   ");
        fs::write(record_path(), serde_json::to_vec(&blank_source).unwrap()).unwrap();
        let loaded_blank = load_record();
        assert_eq!(loaded_blank.state.download_source, None);
    }

    #[test]
    #[serial_test::serial]
    fn h318_p2_rollback_preserves_configured_channel_and_custom_source() {
        let tmp = tempfile::TempDir::new().unwrap();
        let _root = crate::update_config::UpdateTestEnv::set(runtime::RUNTIME_ROOT_ENV, tmp.path());
        let _override =
            crate::update_config::UpdateTestEnv::unset("HERMES_DESKTOP_WEBAPP_DIST_DIR");
        let _guard = ResetRecordGuard::new();

        let cfg = crate::update_config::UpdateConfig {
            channel: "beta".into(),
            release_manifest_url: "https://mirror.example/latest.json".into(),
            ..Default::default()
        };
        crate::update_config::save(&cfg).unwrap();

        let after_ui = rollback_ui_with_resources(None);
        assert_eq!(after_ui.phase, "completed");
        assert!(after_ui.reload_required);
        assert_eq!(after_ui.channel, "beta");
        assert!(after_ui.custom_source);

        let after_runtime = reset_record_after_rollback(false);
        assert_eq!(after_runtime.phase, "completed");
        assert!(!after_runtime.reload_required);
        assert_eq!(after_runtime.channel, "beta");
        assert!(after_runtime.custom_source);
    }
}
