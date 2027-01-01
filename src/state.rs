// Shared application state, passed to every Tauri command via tauri::State<AppState>.
//
// Replaces the module-level mutable globals in the Electron main process
// (hermes-cn-ui-v1/apps/desktop/src/main/main.ts lines 48-52).
//
// All mutable fields live behind a Mutex. Contention is low because IPC calls
// come from a single renderer and are mostly sequential.

use std::sync::Mutex;

/// Process-lifetime browser companion endpoint. The bearer token is distinct
/// from the dashboard credential and is accepted only by the loopback server.
#[derive(Clone)]
pub struct BrowserCompanionHandle {
    pub port: u16,
    pub token: String,
}

/// Desktop supervises only the persistent Gateway, never an attached backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BackendOwnership {
    ManagedDetached,
    ExternalAttached,
}

/// Connection and disposition of a backend.
pub struct DashboardHandle {
    /// Base URL of the dashboard API (e.g. "http://127.0.0.1:9120").
    pub api_base_url: String,
    /// Session token known by this desktop process for the dashboard.
    pub session_token: Option<String>,
    pub ownership: BackendOwnership,
    /// Managed gateway executable, when known.
    pub command_program: Option<String>,
    /// Arguments passed to `command_program`.
    pub command_args: Vec<String>,
    /// Runtime-scoped gateway directory passed to the gateway.
    pub gateway_runtime_dir: Option<String>,
    /// Runtime-scoped lock directory passed to the gateway.
    pub gateway_lock_dir: Option<String>,
    /// Path to the desktop ownership marker, for the managed gateway.
    pub ownership_marker_path: Option<String>,
    /// Diagnostic ownership state: managed-detached, managed-stale or managed-unknown.
    pub ownership_state: Option<String>,
    /// Diagnostic PID of the managed Gateway.
    pub attached_pid: Option<u32>,
    pub managed_gateway: Option<crate::process::managed_gateway::ManagedGatewayMeta>,
}

impl DashboardHandle {
    pub fn is_managed(&self) -> bool {
        self.ownership == BackendOwnership::ManagedDetached
    }

    /// Build a handle describing a remote Hermes Agent the desktop merely
    /// attaches to. External attachments are excluded from shutdown and restart paths
    /// that could terminate the remote agent.
    pub fn remote(api_base_url: String, session_token: String) -> Self {
        Self::attached(api_base_url, Some(session_token), "remote")
    }

    /// Build a handle for a gated remote Hermes Agent authenticated by an
    /// OAuth/cookie session (managed by `oauth_session`, not a token here).
    pub fn remote_oauth(api_base_url: String) -> Self {
        Self::attached(api_base_url, None, "remote-oauth")
    }

    /// Build a handle for a loopback Hermes Agent CLI dashboard that the
    /// desktop attaches to but does not own.
    pub fn local(api_base_url: String, session_token: Option<String>) -> Self {
        Self::attached(api_base_url, session_token, "local")
    }

    /// Build a strictly read-only external handle for a loopback canonical
    /// `hermes gateway` (never stopped or replaced by Desktop).
    pub fn local_gateway(api_base_url: String) -> Self {
        Self::attached(api_base_url, None, "local-gateway")
    }

    fn attached(
        api_base_url: String,
        session_token: Option<String>,
        ownership_state: &str,
    ) -> Self {
        Self {
            api_base_url,
            session_token,
            ownership: BackendOwnership::ExternalAttached,
            command_program: None,
            command_args: vec![],
            gateway_runtime_dir: None,
            gateway_lock_dir: None,
            ownership_marker_path: None,
            ownership_state: Some(ownership_state.to_string()),
            attached_pid: None,
            managed_gateway: None,
        }
    }
}

// Admission runs under the process-wide lifecycle lock before a DashboardHandle
// exists. Share only the exit code with the launcher, never the whole AppState.
pub(crate) static LAST_RUNTIME_EXIT_CODE: Mutex<Option<i32>> = Mutex::new(None);

pub(crate) fn set_runtime_exit_code(code: Option<i32>) {
    *LAST_RUNTIME_EXIT_CODE
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = code;
}

pub struct AppStateInner {
    pub api_base_url: String,
    pub gateway_url: String,
    pub hermes_home: String,
    /// The root hermes-home (before profile sub-directory resolution).
    pub hermes_home_base: String,
    pub session_token: Option<String>,
    pub current_profile: String,
    pub dashboard_handle: Option<DashboardHandle>,
    /// Backend/principal epoch. Replacing the main socket leaves it alone.
    pub backend_generation: u64,
    pub profile_generation: u64,
    pub gateway_links: crate::gateway_link::GatewayLinks,
    /// Lazily started when the user chooses “在浏览器中打开社区桌面版”.
    pub browser_companion: Option<BrowserCompanionHandle>,
    /// Process-lifetime loopback sandbox server for isolated Artifact previews.
    pub preview_sandbox: Option<crate::preview_sandbox::PreviewSandboxHandle>,
    /// Serializes profile changes and lifecycle operations.
    pub dashboard_restart_in_flight: bool,
    pub last_runtime_error: Option<String>,
    pub(crate) last_runtime_exit_code: &'static Mutex<Option<i32>>,
    /// Multiplexed gateways never enable process-wide YOLO.
    pub yolo_mode: bool,
    /// Whether the desktop is running its own managed runtime, attached to a
    /// loopback CLI dashboard, or attached to a remote Hermes Agent. Set
    /// during bootstrap and by `apply_connection_config`; commands consult it
    /// to decide ownership-only behavior (profile switch, YOLO, runtime
    /// updates) and token refresh strategy.
    pub connection_mode: crate::connection::ConnectionMode,
    /// Live OAuth/cookie session for a gated remote gateway, when
    /// `connection_mode == Remote` and the backend authenticates via OAuth.
    /// `None` for token/local/managed. REST and WS both consult this to pick
    /// the cookie-aware client and mint WS tickets.
    pub oauth_session: Option<std::sync::Arc<crate::oauth_session::OauthSession>>,
    /// Live native ticket minter for a managed or attached local gateway
    /// (`hermes-gateway-v1`).
    pub native_gateway:
        Option<std::sync::Arc<crate::process::gateway_control::NativeGatewayClient>>,
    /// Debounce marker for `connection-auth-expired` emits (a burst of 401s
    /// must not storm the UI with re-login banners).
    pub last_auth_expired_emit: Option<std::time::Instant>,
    /// Set while the unified app update (backend + frontend, one version) is
    /// in flight. Guards against two concurrent updates racing on the runtime
    /// tree and the dashboard restart.
    pub app_update_in_flight: bool,
    /// Set while a Track B UI hot update (install/rollback) is in flight.
    /// Guards against two threads extracting/activating UI packages at once.
    pub ui_update_in_flight: bool,
}

/// A snapshot of how the currently-connected dashboard authenticates, taken
/// once inside the state lock so each command can drop the guard before doing
/// async I/O. Token variant carries the shared session token (loopback/local/
/// remote-token); Oauth variant carries the shared cookie session; NativeGateway
/// mints per-request single-use control-socket tickets for canonical local gateways.
#[derive(Clone)]
pub enum DashboardAuth {
    Unavailable,
    Token(Option<String>),
    Oauth(std::sync::Arc<crate::oauth_session::OauthSession>),
    NativeGateway(std::sync::Arc<crate::process::gateway_control::NativeGatewayClient>),
}

impl AppStateInner {
    pub(crate) fn runtime_exit_code(&self) -> Option<i32> {
        if self.connection_mode != crate::connection::ConnectionMode::Managed {
            return None;
        }
        *self
            .last_runtime_exit_code
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// Invalidate outstanding work even when a switch returns to the same URL.
    pub fn invalidate_backend(&mut self) {
        self.backend_generation = self
            .backend_generation
            .checked_add(1)
            .expect("exhausted backend generations");
        // A code belongs to the outgoing owner. Covers detach, offline
        // bootstrap, admission and every managed/local/remote transition.
        set_runtime_exit_code(None);
        self.gateway_links.invalidate();
        self.last_auth_expired_emit = None;
        if let Ok(mut watch) = crate::turn_notify::watch().lock() {
            watch.clear_notification_history();
        }
    }

    pub(crate) fn detach(&mut self) {
        self.invalidate_backend();
        self.dashboard_handle = None;
        self.native_gateway = None;
        self.session_token = None;
        self.oauth_session = None;
        self.api_base_url.clear();
        self.gateway_url.clear();
        crate::gateway_telemetry::clear();
    }

    /// Snapshot the current auth strategy for use outside the lock.
    pub fn dashboard_auth(&self) -> DashboardAuth {
        if let Some(native) = &self.native_gateway {
            return DashboardAuth::NativeGateway(native.clone());
        }
        use crate::connection::ConnectionMode;
        match (self.connection_mode, &self.oauth_session) {
            (ConnectionMode::Managed, _) => DashboardAuth::Unavailable,
            (ConnectionMode::Remote, Some(session)) => DashboardAuth::Oauth(session.clone()),
            _ => DashboardAuth::Token(self.session_token.clone()),
        }
    }
}

/// Thread-safe wrapper. Tauri manages this via `app.manage(AppState::new())`.
pub struct AppState {
    pub desktop: std::sync::OnceLock<tauri::AppHandle>,
    pub inner: Mutex<AppStateInner>,
    pub(crate) startup: Mutex<crate::bootstrap::progress::Startup>,
    pub(crate) full_quit: tokio::sync::OnceCell<()>,
}

pub(crate) fn checkpoint_ui_wal(home: &str) {
    let home = home.to_owned();
    let (done, wait) = std::sync::mpsc::channel();
    if std::thread::Builder::new()
        .name("desktop-wal".into())
        .spawn(move || {
            crate::ui_store::checkpoint_wal(&home);
            let _ = done.send(());
        })
        .is_ok()
    {
        let _ = wait.recv_timeout(std::time::Duration::from_millis(140));
    }
}

impl AppState {
    /// Detach the UI even if a command panicked while holding the state lock.
    pub fn detach_for_exit(&self) {
        let home = {
            let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
            inner.detach();
            inner.hermes_home.clone()
        };
        crate::commands::kanban_events::shutdown();
        crate::commands::voice_live::shutdown();
        crate::commands::terminal::shutdown();
        crate::prevent_sleep::release_all();
        checkpoint_ui_wal(&home);
    }

    pub fn new() -> Self {
        Self {
            desktop: Default::default(),
            full_quit: Default::default(),
            startup: Default::default(),
            inner: Mutex::new(AppStateInner {
                api_base_url: String::new(),
                gateway_url: String::new(),
                hermes_home: String::new(),
                hermes_home_base: String::new(),
                session_token: None,
                current_profile: "default".to_string(),
                dashboard_handle: None,
                backend_generation: 0,
                profile_generation: 0,
                gateway_links: Default::default(),
                browser_companion: None,
                preview_sandbox: None,
                dashboard_restart_in_flight: false,
                last_runtime_error: None,
                last_runtime_exit_code: &crate::state::LAST_RUNTIME_EXIT_CODE,
                yolo_mode: false,
                connection_mode: crate::connection::ConnectionMode::Managed,
                oauth_session: None,
                native_gateway: None,
                last_auth_expired_emit: None,
                app_update_in_flight: false,
                ui_update_in_flight: false,
            }),
        }
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
pub(crate) fn test_native_client(
    origin: &str,
) -> std::sync::Arc<crate::process::gateway_control::NativeGatewayClient> {
    use crate::process::gateway_control::{GatewayEndpoint, NativeGatewayClient};
    let endpoint: GatewayEndpoint = serde_json::from_value(serde_json::json!({
        "profile_id": "default", "instance_id": "test", "runtime_protocol": 1,
        "api_origin": origin, "capabilities": ["session-authority-v1"]
    }))
    .unwrap();
    std::sync::Arc::new(NativeGatewayClient::new(endpoint, None, vec![], vec![]))
}
