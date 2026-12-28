// Shared bootstrap pipeline: bring up the backend the desktop talks to.
//
// Extracted from main.rs so the runtime connection-switch command
// (commands/connection.rs `apply_connection_config`) can reuse the exact same
// local-acquire path (env check → bundled/managed runtime install → resource
// sync → dashboard spawn) when flipping remote → local, including the
// "no managed runtime on disk yet" first-install case.
//
// Three backend shapes come out of here:
//   - managed: a desktop-owned `hermes dashboard` subprocess (acquire_managed_dashboard)
//   - local: an attach-only handle to a loopback Hermes Agent CLI dashboard
//   - remote: an attach-only handle to a remote Hermes Agent

use std::path::{Path, PathBuf};

use tauri::Emitter;

use crate::connection::{ConnectionMode, LocalBackend, RemoteBackend};
use crate::environment;
use crate::error::AppError;
use crate::process::{dashboard, runtime};
use crate::state::{AppState, DashboardHandle};

/// Emit a "runtime-status" event for the frontend overlay to consume.
/// Phases (in order along the happy path):
///   "installing" — managed runtime is being downloaded
///   "starting-dashboard" — runtime ready, spawning dashboard (or, in remote
///                          mode, attaching to the remote agent)
///   "ready" — full bootstrap complete, frontend can mount the app
///   "error" — fatal; frontend should display message and offer retry
pub fn emit_runtime_status(app: &tauri::AppHandle, phase: &str, message: &str) {
    let _ = app.emit(
        "runtime-status",
        serde_json::json!({ "phase": phase, "message": message }),
    );
}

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
    emit_runtime_status(app, "error", &message);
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
    emit_runtime_status(app, "ready-offline", "内核未启动，已进入桌面引导");
    log::info!("Hermes Agent 中文社区桌面版 ready (managed runtime offline)");
}

async fn install_bundled_runtime_for_bootstrap(
    app: &tauri::AppHandle,
    resource_dir: Option<&Path>,
) -> Result<(), String> {
    // Allow skipping bundled runtime install via env var (e.g. when the user
    // only uses local/remote connection mode and never needs a local runtime).
    if std::env::var("HERMES_DESKTOP_SKIP_BUNDLED_RUNTIME")
        .map(|v| v == "1")
        .unwrap_or(false)
    {
        log::info!("HERMES_DESKTOP_SKIP_BUNDLED_RUNTIME=1; skipping bundled runtime install");
        return Ok(());
    }

    if !runtime::bundled_runtime_available(resource_dir) {
        return Ok(());
    }

    emit_runtime_status(app, "installing", "正在安装内置 hermes-agent-cn runtime...");
    log::info!("Bootstrap: install bundled runtime");
    let install = runtime::install_bundled_runtime_if_needed(resource_dir).await;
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
    Ok(())
}

/// Install the managed runtime if needed, sync bundled resources, and bring up
/// the managed backend (unified Managed Gateway by default, falling back to
/// legacy `hermes dashboard` when `HERMES_DESKTOP_LEGACY_DASHBOARD=1` or on
/// older Core builds).
pub async fn acquire_managed_backend(
    app: &tauri::AppHandle,
    options: dashboard::EnsureDashboardOptions,
    resource_dir: Option<PathBuf>,
    install_bundled: bool,
) -> Result<crate::process::managed_gateway::ManagedBackend, String> {
    emit_runtime_status(app, "checking-env", "正在检查本机环境...");
    // Resolve the user's real PATH (login shell / registry) before anything
    // spawns, so the backend and its MCP descendants inherit it.
    log::info!("Bootstrap: resolve PATH");
    let resolved = tauri::async_runtime::spawn_blocking(|| {
        crate::path_resolver::refresh_blocking(crate::path_resolver::SHELL_PROBE_TIMEOUT, true)
    })
    .await;
    match resolved {
        Ok(path) => log::info!("Bootstrap: PATH resolved ({:?})", path.probe),
        Err(err) => log::warn!("Bootstrap: PATH resolution task failed: {}", err),
    }
    if let Err(err) = environment::check_bootstrap_environment(&options.hermes_home) {
        return Err(record_bootstrap_error(app, err));
    }
    log::info!("Bootstrap: runtime directories are writable");

    acquire_or_attach(
        options,
        resource_dir.as_deref(),
        install_bundled,
        || async {
            if install_bundled {
                install_bundled_runtime_for_bootstrap(app, resource_dir.as_deref()).await?;
            }

            let info = runtime::get_runtime_info(None);
            if info.current.is_none() && info.updates_configured {
                emit_runtime_status(app, "installing", "正在下载 hermes-agent-cn runtime...");
                log::info!("Bootstrap: install_runtime_update");
                let install = runtime::install_runtime_update(None).await;
                if !install.ok {
                    let msg = install.error.unwrap_or_else(|| "未知安装错误".into());
                    return Err(format!("内置内核安装失败：{msg}"));
                }
                if let Some(installed) = &install.installed {
                    log::info!("Installed managed runtime v{}", installed.runtime_version);
                }
            } else if info.current.is_none() {
                log::warn!(
                    "No managed runtime installed and update channel is not configured. \
             PATH `hermes` fallback is disabled; backend startup will fail \
             until a managed runtime is installed."
                );
            }

            if let Err(err) = runtime::sync_runtime_resources_if_available(resource_dir.as_deref())
            {
                log::warn!("Failed to sync bundled runtime resources: {}", err);
            }
            if let Err(err) = crate::process::webapp_dist::sync_webapp_dist(resource_dir.as_deref())
            {
                log::warn!("Failed to sync CN Webapp dist: {}", err);
            }

            emit_runtime_status(app, "starting-dashboard", "正在启动内核服务...");
            Ok(())
        },
    )
    .await
    .map_err(|err| record_bootstrap_error(app, err))
}

/// Keep the entire cold-boot preparation (including bundled install) behind
/// the probe. A relaunch attaching to Core must never enter the mutation path.
pub(crate) async fn acquire_or_attach<F, Fut>(
    options: dashboard::EnsureDashboardOptions,
    resources: Option<&Path>,
    install: bool,
    prepare: F,
) -> Result<crate::process::managed_gateway::ManagedBackend, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<(), String>>,
{
    let lock = crate::process::lifecycle::LifecycleLock::acquire()
        .await
        .map_err(|e| e.to_string())?;
    if let Some(live) = crate::process::managed_gateway::attach_for_boot(&lock, resources, install)
        .await
        .map_err(|e| e.to_string())?
    {
        return Ok(live);
    }
    prepare().await?;
    crate::process::managed_gateway::ensure_locked(&lock, options)
        .await
        .map_err(|e| e.to_string())
}

/// Legacy wrapper kept for callers that only need a [`DashboardHandle`].
pub async fn acquire_managed_dashboard(
    app: &tauri::AppHandle,
    options: dashboard::EnsureDashboardOptions,
    resource_dir: Option<PathBuf>,
    install_bundled: bool,
) -> Result<DashboardHandle, String> {
    acquire_managed_backend(app, options, resource_dir, install_bundled)
        .await
        .map(|backend| backend.handle)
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
    emit_runtime_status(app, "starting-dashboard", "正在连接远程 Hermes Agent...");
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
    emit_runtime_status(
        app,
        "starting-dashboard",
        "正在连接本地 Hermes Agent CLI...",
    );
    log::info!("Local connection mode: attaching to {}", local.base_url);

    let legacy_reachable = dashboard::probe_attached_dashboard(&local.base_url).await;
    if let Some(native) = crate::process::gateway_control::discover_external_local_gateway(
        Some(&local.base_url),
        std::time::Duration::from_secs(5),
    )
    .await
    {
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

    let session_token = if oauth_session.is_some() || native_gateway.is_some() {
        None
    } else {
        match handle.session_token.clone() {
            Some(token) => Some(token),
            // Remote token handles carry their token, so this dashboard scrape
            // fallback is only for managed or loopback-local dashboards.
            None => match std::env::var("HERMES_DESKTOP_SESSION_TOKEN")
                .ok()
                .or_else(|| std::env::var("HERMES_DASHBOARD_SESSION_TOKEN").ok())
            {
                Some(token) => Some(token),
                None => dashboard::fetch_session_token(&handle.api_base_url).await,
            },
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
        inner.yolo_mode = match mode {
            // Unified multiplexed managed Gateway strips HERMES_YOLO_MODE (Core P-192);
            // per-session YOLO lives on canonical `config.set(key="yolo")`.
            ConnectionMode::Managed if native_gateway.is_none() => {
                dashboard::yolo_mode_effective(&inner.hermes_home)
            }
            ConnectionMode::Managed | ConnectionMode::Local | ConnectionMode::Remote => false,
        };
        inner.invalidate_backend();
        inner.connection_mode = mode;
        inner.oauth_session = oauth_session;
        inner.native_gateway = native_gateway;
        inner.dashboard_handle = Some(handle);
        if let Some(ref sandbox) = inner.preview_sandbox {
            sandbox.set_pure_offline(sandbox_offline);
        }
    }

    emit_runtime_status(app, "ready", "");
    log::info!("Hermes Agent 中文社区桌面版 ready");
}
