//! Boot and connection switches use the same lifecycle lock and attach-first path.
//! External Local and Remote backends are read-only attachments.

use std::path::{Path, PathBuf};

use crate::connection::{ConnectionMode, LocalBackend, RemoteBackend};
use crate::environment;
use crate::error::AppError;
use crate::process::{
    dashboard, lifecycle, managed_env::LaunchEnv, managed_gateway::ManagedBackend, runtime,
};
use crate::state::{AppState, DashboardHandle};

pub(crate) mod progress;
use progress::{emit_runtime_status, Phase};

/// Record a fatal bootstrap error: log it, stash it in AppState for the UI to
/// read, and emit a "runtime-status" error event. Returns the message so
/// callers can write `return Err(record_bootstrap_error(...))`.
pub fn record_bootstrap_error(app: &tauri::AppHandle, message: String) -> String {
    use tauri::Manager;
    log::error!("{}", message);
    let state = app.state::<AppState>();
    if let Ok(mut inner) = state.inner.lock() {
        inner.last_runtime_error = Some(message.clone());
    }
    emit_runtime_status(app, Phase::Error, &message);
    message
}

/// Finish an offline bootstrap when the managed runtime is intentionally
/// stopped or uninstalled. The renderer still needs the profile/home metadata
/// and a ready event so it can mount recovery surfaces, but no backend URL is
/// invented and no runtime payload is installed.
pub fn finalize_offline_bootstrap(app: &tauri::AppHandle) {
    use tauri::Manager;

    let state = app.state::<AppState>();
    if let Ok(mut inner) = state.inner.lock() {
        inner.invalidate_backend();
        inner.connection_mode = ConnectionMode::Managed;
        inner.api_base_url.clear();
        inner.gateway_url.clear();
        inner.session_token = None;
        inner.oauth_session = None;
        inner.native_gateway = None;
        inner.dashboard_handle = None;
        inner.last_runtime_error = None;
    }
    emit_runtime_status(app, Phase::ReadyOffline, "内核未启动，已进入桌面引导");
    log::info!(
        "{} ready (managed runtime offline)",
        crate::identity::APP_IDENTITY.window_title
    );
}

/// True only when the install path already synchronized this runtime
/// under the current lifecycle lock. Preserve fallback sync on every skip.
async fn install_bundled_runtime_for_bootstrap(
    app: &tauri::AppHandle,
    resource_dir: Option<&Path>,
) -> Result<bool, String> {
    // Allow skipping bundled runtime install via env var (e.g. when the user
    // only uses local/remote connection mode and never needs a local runtime).
    if std::env::var("HERMES_DESKTOP_SKIP_BUNDLED_RUNTIME")
        .map(|v| v == "1")
        .unwrap_or(false)
    {
        log::info!("HERMES_DESKTOP_SKIP_BUNDLED_RUNTIME=1; skipping bundled runtime install");
        return Ok(false);
    }

    if !runtime::bundled_runtime_available(resource_dir) {
        return Ok(false);
    }

    let mut synced = false;
    let install = runtime::install_bundled_runtime_with_progress(resource_dir, |step| match step {
        runtime::BundledInstallStep::Installing => {
            emit_runtime_status(app, Phase::Installing, "校验并安装随附的内核文件")
        }
        runtime::BundledInstallStep::ResourcesSynced => synced = true,
    })
    .await;
    if !install.ok {
        let msg = install
            .error
            .clone()
            .unwrap_or_else(|| "未知的内置内核安装错误".into());
        return Err(format!("内置内核安装失败：{}", msg));
    }

    if let Some(installed) = &install.installed {
        log::info!(
            "Installed bundled managed runtime v{}",
            installed.runtime_version
        );
    }
    Ok(synced)
}

#[derive(Clone, Copy)]
enum LaunchGate {
    AutomaticBoot,
    ExplicitSwitch,
}

impl LaunchGate {
    fn check(self) -> Result<(), AppError> {
        match self {
            Self::AutomaticBoot => require_boot_intent(),
            Self::ExplicitSwitch => crate::desktop_control::require_explicit_switch_allowed(),
        }
    }
}

/// Attach first, otherwise install and start a compatible managed Gateway.
/// A newly launched child remains owned by the returned handle until
/// `finalize_bootstrap_with_native_gateway` publishes the connection.
pub async fn acquire_managed_backend(
    app: &tauri::AppHandle,
    hermes_home: &str,
    resource_dir: Option<PathBuf>,
    install_bundled: bool,
) -> Result<crate::process::managed_gateway::ManagedBackend, String> {
    acquire_backend(
        LaunchGate::AutomaticBoot,
        app,
        hermes_home,
        resource_dir,
        install_bundled,
    )
    .await
}

pub(crate) async fn acquire_managed_backend_for_switch(
    app: &tauri::AppHandle,
    hermes_home: &str,
    resource_dir: Option<PathBuf>,
    install_bundled: bool,
) -> Result<ManagedBackend, String> {
    acquire_backend(
        LaunchGate::ExplicitSwitch,
        app,
        hermes_home,
        resource_dir,
        install_bundled,
    )
    .await
}

async fn acquire_backend(
    gate: LaunchGate,
    app: &tauri::AppHandle,
    hermes_home: &str,
    resource_dir: Option<PathBuf>,
    install_bundled: bool,
) -> Result<ManagedBackend, String> {
    crate::state::set_runtime_exit_code(None);
    emit_runtime_status(app, Phase::CheckingEnv, "检查数据目录和本机环境");
    // Resolve the user's real PATH (login shell / registry) before anything
    // spawns, so the backend and its MCP descendants inherit it.
    log::info!("Bootstrap: resolve PATH");
    let path_task = tauri::async_runtime::spawn_blocking(|| {
        crate::path_resolver::refresh_blocking(crate::path_resolver::SHELL_PROBE_TIMEOUT, true)
    });
    // Directory preflight does not spawn anything or consume PATH. Join
    // before discovery, which can run the managed capabilities command.
    let scope = crate::process::managed_env::PolicySnapshot::capture()
        .map_err(|e| record_bootstrap_error(app, e.to_string()))?;
    let hermes_home = scope
        .isolated()
        .and_then(|home| home.resolved.to_str())
        .unwrap_or(hermes_home);
    let preflight = environment::check_bootstrap_environment(hermes_home);
    match path_task.await {
        Ok(path) => log::info!("Bootstrap: PATH resolved ({:?})", path.probe),
        Err(err) => log::warn!("Bootstrap: PATH resolution task failed: {}", err),
    }
    if let Err(err) = preflight {
        return Err(record_bootstrap_error(app, err));
    }
    log::info!("Bootstrap: runtime directories are writable");

    emit_runtime_status(app, Phase::CheckingEnv, "查找正在运行的本地服务");
    let on_spawn = || {
        emit_runtime_status(
            app,
            Phase::WaitingGateway,
            "内核进程已启动，正在等待网关响应",
        )
    };
    acquire_or_attach_with_gate(
        gate,
        resource_dir.as_deref(),
        install_bundled,
        on_spawn,
        || async {
            emit_runtime_status(app, Phase::PreparingRuntime, "核对内核版本，同步技能和插件");
            let synced = install_bundled
                && install_bundled_runtime_for_bootstrap(app, resource_dir.as_deref()).await?;
            let installed = runtime::read_current_record().is_some();
            if !installed && runtime::updates_configured() {
                emit_runtime_status(app, Phase::Installing, "正在下载内置内核…");
                log::info!("Bootstrap: install_runtime_update");
                let install = runtime::install_runtime_update(None).await;
                if !install.ok {
                    let msg = install.error.unwrap_or_else(|| "未知安装错误".into());
                    return Err(format!("内置内核安装失败：{msg}"));
                }
                if let Some(installed) = &install.installed {
                    log::info!("Installed managed runtime v{}", installed.runtime_version);
                }
            } else if !installed {
                log::warn!(
                    "No managed runtime installed and update channel is not configured. \
             PATH `hermes` fallback is disabled; backend startup will fail \
             until a managed runtime is installed."
                );
            }

            if !synced || !installed {
                if let Err(err) =
                    runtime::sync_runtime_resources_if_available(resource_dir.as_deref())
                {
                    log::warn!("Failed to sync bundled runtime resources: {}", err);
                }
            }
            log::info!("Bootstrap: runtime resources synchronized");
            if let Err(err) = crate::process::webapp_dist::sync_webapp_dist(resource_dir.as_deref())
            {
                log::warn!("Failed to sync CN Webapp dist: {}", err);
            }

            emit_runtime_status(app, Phase::StartingDashboard, "检查内核能力并启动本地服务");
            Ok(())
        },
    )
    .await
    .map_err(|err| {
        if crate::desktop_control::should_start_managed_runtime(&crate::desktop_control::read()) {
            record_bootstrap_error(app, err)
        } else {
            emit_runtime_status(app, Phase::ReadyOffline, "内核已停止");
            err
        }
    })
}

#[cfg(test)]
pub(crate) async fn acquire_or_attach<Fut>(
    resources: Option<&Path>,
    install: bool,
    prepare: impl FnOnce() -> Fut,
) -> Result<ManagedBackend, String>
where
    Fut: std::future::Future<Output = Result<(), String>>,
{
    acquire_or_attach_with_gate(
        LaunchGate::AutomaticBoot,
        resources,
        install,
        || {},
        prepare,
    )
    .await
}

#[cfg(test)]
pub(crate) async fn acquire_or_attach_for_switch<Fut>(
    resources: Option<&Path>,
    install: bool,
    prepare: impl FnOnce() -> Fut,
) -> Result<ManagedBackend, String>
where
    Fut: std::future::Future<Output = Result<(), String>>,
{
    acquire_or_attach_with_gate(
        LaunchGate::ExplicitSwitch,
        resources,
        install,
        || {},
        prepare,
    )
    .await
}

/// Keep the entire cold-boot preparation (including bundled install) behind
/// the probe. A relaunch attaching to Core must never enter the mutation path.
async fn acquire_or_attach_with_gate<F, Fut>(
    gate: LaunchGate,
    resources: Option<&Path>,
    install: bool,
    on_spawn: impl FnOnce(),
    prepare: F,
) -> Result<crate::process::managed_gateway::ManagedBackend, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    crate::state::set_runtime_exit_code(None);
    let lock = crate::process::lifecycle::LifecycleLock::acquire()
        .await
        .map_err(|e| e.to_string())?;
    gate.check().map_err(|e| e.to_string())?;
    let _ = tauri::async_runtime::spawn_blocking(runtime::cleanup_staging_dirs).await;
    // The same reservation covers attach, candidate checks and installation.
    let preparing = LaunchEnv::acquire().map_err(|e| e.to_string())?;
    if let Some(live) =
        crate::process::managed_gateway::attach_for_boot_with(&lock, resources, install, &preparing)
            .await
            .map_err(|e| e.to_string())?
    {
        gate.check().map_err(|e| e.to_string())?;
        return Ok(live);
    }
    preparing.validate().map_err(|e| e.to_string())?;
    gate.check().map_err(|e| e.to_string())?;
    preparing.stage(prepare()).await?;
    gate.check().map_err(|e| e.to_string())?;
    let env = preparing.after_install().map_err(|e| e.to_string())?;
    let backend = crate::process::managed_gateway::acquire_pending(&lock, &env, on_spawn)
        .await
        .map_err(|e| e.to_string())?;
    gate.check().map_err(|e| e.to_string())?;
    Ok(backend)
}

fn require_boot_intent() -> Result<(), AppError> {
    let control = crate::desktop_control::control_for_start()?;
    if !crate::desktop_control::should_start_managed_runtime(&control) {
        return Err(AppError::RuntimeUnavailable("内核已停止".into()));
    }
    Ok(())
}

pub(crate) async fn publish_managed_boot(
    state: &AppState,
    backend: ManagedBackend,
) -> Result<(), AppError> {
    publish_managed(state, backend, LaunchGate::AutomaticBoot)
        .await
        .map(|_| ())
}

pub(crate) async fn publish_managed_switch(
    state: &AppState,
    backend: ManagedBackend,
) -> Result<(String, String), AppError> {
    publish_managed(state, backend, LaunchGate::ExplicitSwitch).await
}

/// A new child retains its original OS lock and read reservation. For an
/// existing peer, reacquire the lock but never assume cleanup ownership.
async fn publish_managed(
    state: &AppState,
    mut backend: ManagedBackend,
    gate: LaunchGate,
) -> Result<(String, String), AppError> {
    use crate::commands::{profiles, restart};
    let pending = backend.take_pending();
    let lock = match &pending {
        Some(child) => child.lock.clone(),
        None => lifecycle::LifecycleLock::acquire().await?,
    };
    gate.check()?;
    let env = LaunchEnv::acquire()?;
    let meta = backend
        .handle
        .managed_gateway
        .as_ref()
        .ok_or(AppError::ProfileNotOwner)?;
    let root = env.policy.gateway_home();
    if meta.gateway_home != root
        || meta.host_state_dir != lock.host
        || !std::sync::Arc::ptr_eq(&meta.native_client, &backend.native_gateway)
        || meta.policy != env.policy
        || !matches!(lifecycle::probe(&root).await?, lifecycle::Probe::Ready(owner)
            if owner.peer == meta.peer && owner.endpoint.instance_id == meta.instance_id)
    {
        return Err(AppError::ProfileNotOwner);
    }
    meta.check_publication(&lock, &env)?;
    let base = root.to_string_lossy();
    let switching = matches!(gate, LaunchGate::ExplicitSwitch);
    let mut inner = state.inner.lock()?;
    if !switching
        && (inner.connection_mode != ConnectionMode::Managed || inner.dashboard_restart_in_flight)
    {
        return Err(AppError::ProfileSwitchInFlight);
    }
    let profile = env.policy.selected_profile(&base);
    if !crate::profile_name::is_valid_profile_name(&profile) {
        return Err(AppError::ProfileInvalidName(profile));
    }
    let home = profiles::profile_hermes_home(&base, &profile);
    if profile != "default" && !home.is_dir() {
        return Err(AppError::ProfileDirMissing(home.display().to_string()));
    }
    let home = home.to_string_lossy();
    let offline = crate::ui_store::artifact_sandbox_offline(&home);
    let generation = inner
        .profile_generation
        .checked_add(u64::from(
            inner.current_profile != profile
                || (!inner.hermes_home_base.is_empty() && inner.hermes_home_base != base),
        ))
        .ok_or(AppError::NotReady)?;
    inner
        .backend_generation
        .checked_add(if switching { 2 } else { 1 })
        .ok_or(AppError::NotReady)?;
    gate.check()?;
    meta.policy.check()?;
    // Everything fallible, including intent persistence, precedes retiring
    // the current connection. No await separates the disk and memory commits.
    let previous = if switching {
        crate::desktop_control::commit_explicit_switch()?;
        let previous = inner.hermes_home.clone();
        inner.detach();
        inner.connection_mode = ConnectionMode::Managed;
        Some(previous)
    } else {
        None
    };
    inner.profile_generation = generation;
    inner.hermes_home_base = base.into_owned();
    inner.current_profile = profile;
    let urls = restart::adopt_backend(&mut inner, backend, &home, offline);
    if let Some(child) = pending {
        child.detach();
    }
    drop(inner);
    if let Some(previous) = previous {
        crate::commands::kanban_events::shutdown();
        crate::commands::voice_live::shutdown();
        crate::state::checkpoint_ui_wal(&previous);
    }
    Ok(urls)
}

/// Attach to a remote Hermes Agent: no runtime install, no spawn, no ownership
/// marker — just a reachability probe and an attach-only handle.
///
/// An unreachable remote is deliberately NOT a bootstrap error (unlike the
/// official Electron desktop, which hard-fails): an "error" runtime-status
/// would stop the React app from ever mounting, locking the user out of the
/// Settings page where a bad saved URL gets fixed. The gateway client's
/// reconnect UI surfaces unreachability once the app is up.
pub async fn connect_remote_backend(
    app: &tauri::AppHandle,
    remote: &RemoteBackend,
) -> DashboardHandle {
    emit_runtime_status(app, Phase::StartingDashboard, "正在连接远程内核…");
    log::info!(
        "Remote mode ({}): attaching to {}",
        remote.source.as_str(),
        remote.base_url
    );
    if !dashboard::probe_dashboard(&remote.base_url).await {
        log::warn!(
            "Remote Hermes Agent not reachable at {} during bootstrap; continuing — \
             the gateway client retries and Settings → 连接 can fix the URL",
            remote.base_url
        );
    }
    match &remote.auth {
        // OAuth: seed the session registry from persisted cookies so REST/WS
        // work immediately, then verify liveness in the background — a dead
        // session only pops the re-login banner, never blocks boot.
        crate::connection::RemoteAuth::Oauth(cookies) => {
            if let Ok(session) = crate::oauth_session::session_for(&remote.base_url) {
                session.import_cookies(cookies);
                let app_bg = app.clone();
                let base = remote.base_url.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(s) = crate::oauth_session::session_for(&base) {
                        if let Err(AppError::AuthSessionExpired(_)) = s.mint_ws_ticket().await {
                            emit_auth_expired(&app_bg, &base);
                        }
                    }
                });
            }
            DashboardHandle::remote_oauth(remote.base_url.clone())
        }
        crate::connection::RemoteAuth::Token(token) => {
            DashboardHandle::remote(remote.base_url.clone(), token.clone())
        }
    }
}

/// Emit the re-login banner event from bootstrap's background verify.
fn emit_auth_expired(app: &tauri::AppHandle, base_url: &str) {
    use tauri::Emitter;
    let _ = app.emit(
        "connection-auth-expired",
        serde_json::json!({ "baseUrl": base_url, "reason": "session_expired", "loginUrl": null }),
    );
}

/// Attach to a local Hermes Agent CLI backend (strictly read-only):
/// 1. Discover an already-running canonical `hermes gateway` via
///    `hermes gateway attach --json` (never `--start` or `--recover`). Adopt it
///    when its `api_origin` matches `local.base_url`, OR when `local.base_url`
///    is the default legacy port (`9119`) and no legacy dashboard is answering.
/// 2. Otherwise fall back to the existing legacy `hermes dashboard` attach.
pub async fn connect_local_backend(
    app: &tauri::AppHandle,
    local: &LocalBackend,
) -> (
    DashboardHandle,
    Option<std::sync::Arc<crate::process::gateway_control::NativeGatewayClient>>,
) {
    emit_runtime_status(app, Phase::StartingDashboard, "正在连接本地服务…");
    log::info!("Local connection mode: attaching to {}", local.base_url);

    // Both are read-only. Preserve the same origin/legacy precedence.
    let (legacy_reachable, native) = tokio::join!(
        dashboard::probe_attached_dashboard(&local.base_url),
        crate::process::gateway_control::discover_external_local_gateway(
            Some(&local.base_url),
            std::time::Duration::from_secs(5),
        ),
    );
    if let Some(native) = native {
        let origin = native.endpoint().api_origin.clone();
        let exact_match = origin.trim_end_matches('/') == local.base_url.trim_end_matches('/');
        if exact_match
            || (local.base_url == crate::connection::DEFAULT_LOCAL_DASHBOARD_URL
                && !legacy_reachable)
        {
            log::info!(
                "Local connection mode: attached read-only to canonical local Gateway at {}",
                origin
            );
            return (
                DashboardHandle::local_gateway(origin),
                Some(std::sync::Arc::new(native)),
            );
        }
    }

    if !legacy_reachable {
        log::warn!(
            "Local Hermes Agent CLI dashboard not reachable at {} during bootstrap; continuing — \
             Settings → 连接 can fix the URL or switch back to managed runtime",
            local.base_url
        );
    }
    let token = dashboard::fetch_session_token(&local.base_url).await;
    if token.is_none() {
        log::warn!(
            "Local Hermes Agent CLI dashboard at {} did not expose a session token",
            local.base_url
        );
    }
    (DashboardHandle::local(local.base_url.clone(), token), None)
}

/// Finish bootstrap once a dashboard handle is available: fetch the session
/// token, build the gateway URL, populate AppState, and emit the "ready"
/// event the frontend waits on.
pub async fn finalize_bootstrap(
    app: &tauri::AppHandle,
    handle: DashboardHandle,
    hermes_home: String,
    hermes_home_base: String,
    profile: String,
    mode: ConnectionMode,
) {
    finalize_bootstrap_with_native_gateway(
        app,
        handle,
        None,
        hermes_home,
        hermes_home_base,
        profile,
        mode,
    )
    .await;
}

pub async fn finalize_bootstrap_with_native_gateway(
    app: &tauri::AppHandle,
    handle: DashboardHandle,
    native_gateway: Option<std::sync::Arc<crate::process::gateway_control::NativeGatewayClient>>,
    hermes_home: String,
    hermes_home_base: String,
    profile: String,
    mode: ConnectionMode,
) {
    use tauri::Manager;

    if mode == ConnectionMode::Managed {
        let Some(native_gateway) = native_gateway else {
            record_bootstrap_error(app, "无法连接到本地服务，请更新内置内核后重试。".into());
            return;
        };
        let state = app.state::<AppState>();
        match publish_managed_boot(
            &state,
            ManagedBackend {
                handle,
                native_gateway,
            },
        )
        .await
        {
            Ok(()) => emit_runtime_status(app, Phase::Ready, ""),
            Err(_)
                if !crate::desktop_control::should_start_managed_runtime(
                    &crate::desktop_control::read(),
                ) =>
            {
                emit_runtime_status(app, Phase::ReadyOffline, "内核已停止");
            }
            Err(err) => {
                if state
                    .inner
                    .lock()
                    .is_ok_and(|inner| inner.dashboard_handle.is_some())
                {
                    emit_runtime_status(app, Phase::Ready, "");
                } else {
                    record_bootstrap_error(app, err.to_string());
                }
            }
        }
        return;
    }

    // An OAuth remote authenticates via the cookie session, not a token — the
    // registry already holds it (seeded in connect_remote_backend).
    let oauth_session = if mode == ConnectionMode::Remote {
        matches!(
            crate::connection::read_config().remote_auth_mode,
            crate::connection::RemoteAuthMode::Oauth
        )
        .then(|| crate::oauth_session::session_for(&handle.api_base_url).ok())
        .flatten()
    } else {
        None
    };

    let session_token = match mode {
        ConnectionMode::Managed => unreachable!("managed bootstrap finalized above"),
        ConnectionMode::Remote => handle.session_token.clone(),
        ConnectionMode::Local if native_gateway.is_some() => None,
        ConnectionMode::Local => {
            match handle.session_token.clone().or_else(|| {
                std::env::var("HERMES_DESKTOP_SESSION_TOKEN")
                    .ok()
                    .or_else(|| std::env::var("HERMES_DASHBOARD_SESSION_TOKEN").ok())
            }) {
                Some(token) => Some(token),
                None => dashboard::fetch_session_token(&handle.api_base_url).await,
            }
        }
    };
    // OAuth and canonical local Gateway URLs carry no token; the relay mints
    // a single-use ticket per connect.
    let gateway_url = if let Some(ref native) = native_gateway {
        crate::process::gateway_control::build_native_gateway_ws_url(
            &native.endpoint().api_origin,
            "/api/ws",
            &[],
        )
        .unwrap_or_else(|_| dashboard::build_gateway_url(&handle.api_base_url, None))
    } else {
        dashboard::build_gateway_url(&handle.api_base_url, session_token.as_deref())
    };
    // Only override active profile/home with the external Gateway's root in
    // Local attach mode; in Managed mode preserve the user's sticky profile so
    // non-default managed profiles survive restart.
    let (effective_home, effective_home_base, effective_profile) = if mode == ConnectionMode::Local
    {
        if let Some(ref native) = native_gateway {
            let home = native.endpoint().profile_id.clone();
            (home.clone(), home, "default".to_string())
        } else {
            match dashboard::fetch_attached_dashboard_hermes_home(&handle.api_base_url)
                .await
                .filter(|h| !h.trim().is_empty())
            {
                Some(home) => (home.clone(), home, "default".to_string()),
                None => {
                    log::warn!(
                        "Local dashboard at {} did not return hermes_home; keeping bootstrap home until Settings reconnect succeeds",
                        handle.api_base_url
                    );
                    (hermes_home, hermes_home_base, "default".to_string())
                }
            }
        }
    } else {
        (hermes_home, hermes_home_base, profile)
    };

    let sandbox_offline = crate::ui_store::artifact_sandbox_offline(&effective_home);

    {
        let state = app.state::<AppState>();
        let mut inner = state.inner.lock().unwrap();
        inner.api_base_url = handle.api_base_url.clone();
        inner.gateway_url = gateway_url;
        inner.hermes_home = effective_home;
        inner.hermes_home_base = effective_home_base;
        inner.session_token = session_token;
        inner.current_profile = effective_profile;
        inner.yolo_mode = false;
        inner.invalidate_backend();
        inner.connection_mode = mode;
        inner.oauth_session = oauth_session;
        inner.native_gateway = native_gateway;
        inner.dashboard_handle = Some(handle);
        if let Some(ref sandbox) = inner.preview_sandbox {
            sandbox.set_pure_offline(sandbox_offline);
        }
    }

    emit_runtime_status(app, Phase::Ready, "");
    log::info!("{} ready", crate::identity::APP_IDENTITY.window_title);
}
