//! Device-local proxy controls. Errors crossing IPC are fixed codes, never
//! serde diagnostics, proxy addresses, request bodies or gateway output.
use super::restart;
use crate::{
    connection::ConnectionMode,
    desktop_control::{self, ManagedRuntimeDesiredState},
    network_proxy::{self, gateway, probe, Config, NetworkProxyState, Snapshot, Summary, STORE},
    process::{
        lifecycle::LifecycleLock,
        managed_env::{self, LaunchEnv},
        managed_gateway,
    },
    state::AppState,
    update_operation::UpdateOperation,
};
use serde::Serialize;
use std::{path::Path, sync::Arc};
use tauri::{Emitter, State};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    config: Config,
    saved_version: u64,
    desktop_version: u64,
    system: Summary,
    conflicts: Vec<gateway::Conflict>,
    managed: bool,
    gateway_running: Option<bool>,
    gateway_version: Option<u64>,
    gateway_restart_required: bool,
    gateway_error: Option<&'static str>,
    // These transports retain their own policy. In particular Tauri updater
    // uses a separate reqwest 0.13 client outside the Desktop 0.12 pool.
    excluded_transports: [&'static str; 4],
}

fn managed(state: &AppState) -> Result<bool, &'static str> {
    Ok(state
        .inner
        .lock()
        .map_err(|_| "proxy_busy")?
        .connection_mode
        == ConnectionMode::Managed)
}

async fn status(
    state: &AppState,
    home: &Path,
    snapshot: &Snapshot,
) -> Result<ProxyStatus, &'static str> {
    let managed = managed(state)?;
    let observed = if managed {
        gateway::running(home).await
    } else {
        Ok(None)
    };
    let running = observed.as_ref().ok().map(Option::is_some);
    let version = observed.as_ref().ok().and_then(|v| v.as_ref()?.version);
    Ok(ProxyStatus {
        config: snapshot.config.clone(),
        saved_version: snapshot.version,
        desktop_version: snapshot.version,
        system: snapshot.summary(),
        conflicts: gateway::conflicts(home),
        managed,
        gateway_running: running,
        gateway_version: version,
        gateway_restart_required: gateway::restart_required(
            managed,
            running == Some(true),
            version,
            snapshot.version,
        ),
        gateway_error: observed.err(),
        excluded_transports: ["tauriUpdater", "webView", "remoteGateway", "webSocket"],
    })
}

fn managed_home() -> Result<std::path::PathBuf, &'static str> {
    let home = managed_env::fallback_home().map_err(|_| "proxy_scope_unavailable")?;
    managed_gateway::ensure_not_global_cli_home(&home).map_err(|_| "proxy_scope_unavailable")?;
    Ok(home)
}

#[tauri::command]
pub async fn proxy_get_status(state: State<'_, AppState>) -> Result<ProxyStatus, &'static str> {
    let home = managed_home()?;
    let snapshot = STORE.read(network_proxy::settings_path(&home))?;
    status(&state, &home, &snapshot).await
}

#[tauri::command]
pub async fn proxy_test_draft(
    config: serde_json::Value,
    target: String,
) -> Result<probe::Probe, &'static str> {
    probe::run(Config::parse(config)?, target).await
}

#[tauri::command]
pub(crate) async fn proxy_save_config(
    state: State<'_, AppState>,
    proxy: State<'_, NetworkProxyState>,
    config: serde_json::Value,
    restart_gateway: Option<bool>,
) -> Result<ProxyStatus, &'static str> {
    save(
        &state,
        &proxy,
        Some(Config::parse(config)?),
        restart_gateway.unwrap_or(false),
    )
    .await
}

#[tauri::command]
pub(crate) async fn proxy_reset_to_system(
    state: State<'_, AppState>,
    proxy: State<'_, NetworkProxyState>,
    restart_gateway: Option<bool>,
) -> Result<ProxyStatus, &'static str> {
    save(&state, &proxy, None, restart_gateway.unwrap_or(false)).await
}

async fn save(
    state: &AppState,
    proxy: &NetworkProxyState,
    config: Option<Config>,
    restart_gateway: bool,
) -> Result<ProxyStatus, &'static str> {
    let _change = proxy.changes.try_lock().map_err(|_| "proxy_busy")?;
    let home = managed_home()?;
    let path = network_proxy::settings_path(&home);
    let before = match STORE.read(path.clone()) {
        Ok(snapshot) => Some(snapshot),
        // A user-initiated reset is also the repair path for a malformed file.
        Err(
            "proxy_invalid_config"
            | "proxy_invalid_host"
            | "proxy_auth_unsupported"
            | "proxy_invalid_port"
            | "proxy_invalid_bypass",
        ) if config.is_none() => None,
        Err(code) => return Err(code),
    };
    let config = config.unwrap_or_default();
    let next = match &before {
        Some(old) if old.config == config => old.clone(),
        _ => STORE.publish(path, config, before.as_ref().map_or(2, |s| s.version + 1))?,
    };
    let mut report = status(state, &home, &next).await?;
    if restart_gateway && report.gateway_restart_required {
        let outcome = restart_managed(state, &home, before.as_deref(), &next).await;
        if let Some(app) = state.desktop.get() {
            let _ = app.emit("managed-runtime-changed", ());
            crate::tray::sync_menu_from_runtime(app);
        }
        let applied = STORE.read(network_proxy::settings_path(&home))?;
        report = status(state, &home, &applied).await?;
        if let Err(code) = outcome {
            report.gateway_error = Some(code);
        }
    }
    Ok(report)
}

// Keep the existing runtime manager's restart order and protection. Unlike a
// manual Start command, changing a preference cannot change the desired state.
async fn restart_managed(
    state: &AppState,
    home: &Path,
    previous: Option<&Snapshot>,
    next: &Snapshot,
) -> Result<(), &'static str> {
    let _operation = UpdateOperation::begin().map_err(|_| "proxy_gateway_busy")?;
    let _guard = restart::RestartGuard::try_begin(state)
        .map_err(|_| "proxy_gateway_busy")?
        .ok_or("proxy_gateway_busy")?;
    let lock = LifecycleLock::acquire()
        .await
        .map_err(|_| "proxy_gateway_busy")?;
    let selected = {
        let inner = state.inner.lock().map_err(|_| "proxy_busy")?;
        if inner.connection_mode != ConnectionMode::Managed || inner.app_update_in_flight {
            return Err("proxy_gateway_busy");
        }
        inner.hermes_home.clone()
    };
    let env = LaunchEnv::acquire().map_err(|_| "proxy_scope_unavailable")?;
    if env.policy.gateway_home() != home
        || desktop_control::control_for_start()
            .map_err(|_| "proxy_gateway_busy")?
            .managed_runtime_desired_state
            != ManagedRuntimeDesiredState::Running
    {
        return Err("proxy_gateway_unverified");
    }
    let Some(old) = gateway::running(home).await? else {
        return Ok(());
    };
    if old.version == Some(next.version) {
        return Ok(());
    }
    managed_gateway::validate_current_with(&env)
        .await
        .map_err(|_| "proxy_gateway_preflight_failed")?;
    let owner = restart::owner_for_drain(state, &lock)
        .await
        .map_err(|_| "proxy_gateway_unverified")?
        .ok_or("proxy_gateway_unverified")?;
    if owner.instance_id != old.id || owner.gateway_home != home || owner.peer.exited() {
        return Err("proxy_gateway_unverified");
    }
    restart::stop_current_dashboard(state, &lock)
        .await
        .map_err(|_| "proxy_gateway_drain_failed")?;
    if start_verified(state, &lock, &selected, &env, &old.id, next.version)
        .await
        .is_ok()
    {
        return Ok(());
    }

    // Restore the prior preference and attempt at most one recovery. Do not
    // drain an unknown/competing owner after a failed admission or handover.
    let restored = restore_preference(&STORE, home, &old, previous, next.version)?;
    let mut prior = old.id;
    if let Some(failed) = gateway::running(home).await? {
        if failed.version != Some(next.version)
            || failed.id == prior
            || !attached_to(state, &failed.id)?
        {
            return Err("proxy_gateway_unverified");
        }
        restart::stop_current_dashboard(state, &lock)
            .await
            .map_err(|_| "proxy_gateway_recovery_failed")?;
        prior = failed.id;
    }
    start_verified(state, &lock, &selected, &env, &prior, restored.version)
        .await
        .map_err(|_| "proxy_gateway_recovery_failed")?;
    Err("proxy_gateway_rolled_back")
}

// A freshly opened Desktop may only know the newest (untried) preference.
// Prefer the authenticated owner's launch record. For a legacy owner, the
// immediately preceding preference is available only during the first save.
pub(crate) fn restore_preference(
    store: &network_proxy::Store,
    home: &Path,
    old: &gateway::Running,
    previous: Option<&Snapshot>,
    failed_version: u64,
) -> Result<Arc<Snapshot>, &'static str> {
    let config = old
        .config
        .as_ref()
        .or_else(|| {
            previous
                .filter(|s| s.version != failed_version)
                .map(|s| &s.config)
        })
        .ok_or("proxy_gateway_restart_failed")?;
    store.publish(
        network_proxy::settings_path(home),
        config.clone(),
        failed_version + 1,
    )
}

fn attached_to(state: &AppState, id: &str) -> Result<bool, &'static str> {
    let inner = state.inner.lock().map_err(|_| "proxy_busy")?;
    Ok(inner.connection_mode == ConnectionMode::Managed
        && inner
            .dashboard_handle
            .as_ref()
            .and_then(|h| h.managed_gateway.as_ref())
            .is_some_and(|m| m.instance_id == id))
}

async fn start_verified(
    state: &AppState,
    lock: &LifecycleLock,
    selected: &str,
    env: &Arc<LaunchEnv>,
    old: &str,
    version: u64,
) -> Result<(), &'static str> {
    restart::spawn_and_adopt_with(state, lock, selected, env)
        .await
        .map_err(|_| "proxy_gateway_restart_failed")?;
    let running = gateway::running(&env.policy.gateway_home())
        .await?
        .ok_or("proxy_gateway_unverified")?;
    if running.id == old || running.version != Some(version) || !attached_to(state, &running.id)? {
        return Err("proxy_gateway_unverified");
    }
    let native = state
        .inner
        .lock()
        .map_err(|_| "proxy_busy")?
        .native_gateway
        .clone()
        .ok_or("proxy_gateway_unverified")?;
    let check = tokio::time::timeout(
        std::time::Duration::from_secs(20),
        super::connection::test_native_local_gateway_connection(&native),
    )
    .await
    .map_err(|_| "proxy_gateway_unverified")?
    .map_err(|_| "proxy_gateway_unverified")?;
    if !check.http_ok || !check.ws_ok {
        return Err("proxy_gateway_unverified");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{connection, software_update};
    use crate::process::runtime;
    use crate::win_console::HideConsoleWindow;
    use serde_json::json;
    use wiremock::{
        matchers::{header, path},
        Mock, MockServer, ResponseTemplate,
    };

    #[tokio::test]
    #[serial_test::serial]
    async fn network_proxy_ticket_version_and_oauth_keep_local_secrets_direct() {
        let marker = "HERMES_TEST_PROXY_CHILD";
        if std::env::var_os(marker).is_none() {
            let proxy = MockServer::start().await;
            let root = tempfile::tempdir().unwrap();
            let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
            cmd.hide_console_window();
            cmd.args(["--exact","commands::proxy::tests::network_proxy_ticket_version_and_oauth_keep_local_secrets_direct","--nocapture"])
                .env(marker,"1").env(runtime::RUNTIME_ROOT_ENV,root.path())
                .env_remove("NO_PROXY").env_remove("no_proxy").env_remove("REQUEST_METHOD");
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
                cmd.env(key, proxy.uri());
            }
            assert!(cmd.status().await.unwrap().success());
            let requests = proxy.received_requests().await.unwrap();
            assert_eq!(
                requests.len(),
                1,
                "only the non-loopback OAuth control can reach the proxy"
            );
            assert_eq!(requests[0].url.path(), "/remote-control");
            for name in [
                "authorization",
                "cookie",
                "x-hermes-gateway-ticket",
                "x-hermes-session-token",
            ] {
                assert!(!requests[0].headers.contains_key(name));
            }
            return;
        }
        let mut servers = vec![MockServer::start().await];
        let v6 = std::net::TcpListener::bind("[::1]:0").unwrap();
        servers.push(MockServer::builder().listener(v6).start().await);
        for server in servers {
            Mock::given(path("/api/status"))
                .and(header("X-Hermes-Gateway-Ticket", "local-ticket"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({"version":"mock"})))
                .expect(1)
                .mount(&server)
                .await;
            Mock::given(path("/api/status"))
                .and(header("X-Hermes-Session-Token", "local-token"))
                .respond_with(ResponseTemplate::new(200))
                .expect(1)
                .mount(&server)
                .await;
            Mock::given(path("/api/version"))
                .respond_with(ResponseTemplate::new(200).set_body_json(json!({"version":"mock"})))
                .expect(1)
                .mount(&server)
                .await;
            Mock::given(path("/oauth"))
                .respond_with(ResponseTemplate::new(204))
                .expect(1)
                .mount(&server)
                .await;
            let base = format!("http://{}", server.address());
            assert_eq!(
                connection::fetch_ticket_status(&base, "local-ticket")
                    .await
                    .unwrap()
                    .0,
                200
            );
            software_update::verify_kernel_at(&base, "mock")
                .await
                .unwrap();
            assert!(matches!(
                crate::environment::check_dashboard_status(&base, Some("local-token"))
                    .await
                    .status,
                crate::environment::EnvironmentCheckStatus::Ok
            ));
            let session = crate::oauth_session::OauthSession::new(&base).unwrap();
            assert_eq!(
                session
                    .client()
                    .get(format!("{base}/oauth"))
                    .send()
                    .await
                    .unwrap()
                    .status(),
                204
            );
        }
        let remote = crate::oauth_session::OauthSession::new("http://remote.invalid").unwrap();
        assert_eq!(
            remote
                .client()
                .get("http://remote.invalid/remote-control")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn network_proxy_external_and_stopped_owners_never_restart() {
        let marker = "HERMES_TEST_PROXY_STATUS_CHILD";
        if std::env::var_os(marker).is_none() {
            let root = tempfile::tempdir().unwrap();
            let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
            cmd.hide_console_window();
            cmd.args([
                "--exact",
                "commands::proxy::tests::network_proxy_external_and_stopped_owners_never_restart",
                "--nocapture",
            ])
            .env(marker, "1")
            .env(runtime::RUNTIME_ROOT_ENV, root.path())
            .env("DDGS_PROXY", "http://secret-user:secret-pass@secret-host")
            .env("no_proxy", "*");
            assert!(cmd.status().await.unwrap().success());
            return;
        }
        let state = AppState::new();
        let proxy = NetworkProxyState::default();
        let home = runtime::hermes_home_dir();
        std::fs::create_dir_all(&home).unwrap();
        let dotenv = "PRIMP_PROXY=http://secret-user:secret-pass@secret-host\nNO_PROXY=*\n";
        std::fs::write(home.join(".env"), dotenv).unwrap();
        for mode in [
            ConnectionMode::Remote,
            ConnectionMode::Local,
            ConnectionMode::Managed,
        ] {
            state.inner.lock().unwrap().connection_mode = mode;
            let mut cfg = Config::default();
            cfg.mode = network_proxy::Mode::Direct;
            let report = save(&state, &proxy, Some(cfg), true).await.unwrap();
            assert_eq!(report.managed, mode == ConnectionMode::Managed);
            assert_eq!(report.gateway_running, Some(false));
            assert!(!report.gateway_restart_required && report.gateway_error.is_none());
            assert_eq!(report.desktop_version, report.saved_version);
            let out = serde_json::to_string(&report).unwrap();
            assert!(
                out.contains("PRIMP_PROXY")
                    && out.contains("DDGS_PROXY")
                    && out.contains("NO_PROXY")
            );
            assert!(!out.contains("secret-"));
            assert_eq!(std::fs::read_to_string(home.join(".env")).unwrap(), dotenv);
            assert!(!runtime::managed_host_state_dir().exists());
            let reset = save(&state, &proxy, None, false).await.unwrap();
            assert_eq!(reset.config.mode.as_str(), "system");
            assert_eq!(reset.saved_version, report.saved_version + 1);
        }
    }
}
