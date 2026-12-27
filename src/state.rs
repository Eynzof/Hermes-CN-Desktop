// Shared application state, passed to every Tauri command via tauri::State<AppState>.
//
// Replaces the module-level mutable globals in the Electron main process
// (hermes-cn-ui-v1/apps/desktop/src/main/main.ts lines 48-52).
//
// All mutable fields live behind a Mutex. Contention is low because IPC calls
// come from a single renderer and are mostly sequential.

use std::process::Child;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::sync::Mutex;
use tokio::sync::mpsc;
use tokio::sync::Notify;

use crate::process::port_lock::PortLock;

/// Handle to the live Rust→runtime `/api/ws` relay (see commands/ws_proxy.rs).
/// Holds only std/tokio types so this module stays decoupled from the WS crate.
pub struct GatewayWsHandle {
    /// Per-connection id; relay events are tagged with it so a stale relay from
    /// a prior connection can't deliver into a freshly-opened socket's shim.
    pub connection_id: String,
    /// Outbound text frames pushed by `gateway_ws_send` → the writer task.
    pub tx: mpsc::UnboundedSender<String>,
    /// Set to stop the reader/writer tasks (checked at each loop iteration).
    pub abort: Arc<AtomicBool>,
    /// Wakes the reader/writer tasks so they observe `abort` promptly.
    pub notify: Arc<Notify>,
}

/// Process-lifetime browser companion endpoint. The bearer token is distinct
/// from the dashboard credential and is accepted only by the loopback server.
#[derive(Clone)]
pub struct BrowserCompanionHandle {
    pub port: u16,
    pub token: String,
}

/// Windows Job Object handle used to bind the dashboard process tree to the
/// desktop lifecycle. On non-Windows this is a zero-sized placeholder so the
/// DashboardHandle shape stays uniform across platforms.
pub struct DashboardJobHandle {
    #[cfg(windows)]
    raw: windows_sys::Win32::Foundation::HANDLE,
}

impl DashboardJobHandle {
    /// Take ownership of a valid Windows Job Object handle.
    ///
    /// # Safety
    ///
    /// `raw` must be a live Job Object handle owned by the caller, and it must
    /// not be closed elsewhere after this wrapper is constructed.
    #[cfg(windows)]
    pub unsafe fn from_raw(raw: windows_sys::Win32::Foundation::HANDLE) -> Self {
        Self { raw }
    }
}

#[cfg(windows)]
unsafe impl Send for DashboardJobHandle {}

impl Drop for DashboardJobHandle {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            if !self.raw.is_null() {
                let _ = windows_sys::Win32::Foundation::CloseHandle(self.raw);
                self.raw = std::ptr::null_mut();
            }
        }
    }
}

/// Handle to a running hermes dashboard subprocess.
pub struct DashboardHandle {
    /// Base URL of the dashboard API (e.g. "http://127.0.0.1:9120").
    pub api_base_url: String,
    /// Session token known by this desktop process for the dashboard.
    pub session_token: Option<String>,
    /// Whether we spawned this process (true) or attached to an existing one (false).
    pub owns_process: bool,
    /// Program used to spawn the dashboard when `owns_process` is true.
    pub command_program: Option<String>,
    /// Arguments passed to `command_program`.
    pub command_args: Vec<String>,
    /// Runtime-scoped gateway directory injected into the dashboard environment.
    pub gateway_runtime_dir: Option<String>,
    /// Runtime-scoped lock directory injected into the dashboard environment.
    pub gateway_lock_dir: Option<String>,
    /// Path to the desktop ownership marker, when the dashboard is managed or attached.
    pub ownership_marker_path: Option<String>,
    /// Diagnostic ownership state: owned, attached, orphan-cleaned, etc.
    pub ownership_state: Option<String>,
    /// Windows Job Object keeping the owned runtime process tree tied to this handle.
    pub job_handle: Option<DashboardJobHandle>,
    /// PID for an already-running desktop-owned dashboard that this process
    /// adopted from a stale ownership marker. `child` is unavailable in that
    /// case, but the PID still lets normal desktop shutdown clean the orphan.
    pub attached_pid: Option<u32>,
    /// The child process, if we own it.
    pub child: Option<Child>,
    /// Port locks held by this desktop instance for the dashboard API port and
    /// its associated satellite ports. Released when the handle is dropped.
    pub port_locks: Option<Vec<PortLock>>,
    /// Present when this handle supervises a unified managed canonical Gateway
    /// child process (`--profile default gateway run`) instead of the legacy
    /// standalone `hermes dashboard`.
    pub managed_gateway: Option<crate::process::managed_gateway::ManagedGatewayMeta>,
    /// Set after a bounded Fast OS-shutdown attempt completes so dropping the
    /// handle never falls back into a 12s Normal shutdown (#15).
    pub drop_stop_suppressed: bool,
}

impl DashboardHandle {
    /// Build a handle describing a remote Hermes Agent the desktop merely
    /// attaches to. `owns_process` is false, so app shutdown and restart paths
    /// never try to terminate or `/api/shutdown` the remote agent.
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
    /// `hermes gateway` (`owns_process = false`, never stopped or replaced by Desktop).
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
            owns_process: false,
            command_program: None,
            command_args: vec![],
            gateway_runtime_dir: None,
            gateway_lock_dir: None,
            ownership_marker_path: None,
            ownership_state: Some(ownership_state.to_string()),
            job_handle: None,
            attached_pid: None,
            child: None,
            port_locks: None,
            managed_gateway: None,
            drop_stop_suppressed: false,
        }
    }

    /// Stop the dashboard process tree if we own it.
    pub fn stop(&mut self) -> bool {
        self.stop_with_token(None)
    }

    /// Stop the dashboard process tree if we own it, first trying the
    /// dashboard's protected shutdown endpoint when a session token is known.
    pub fn stop_with_token(&mut self, session_token: Option<&str>) -> bool {
        self.stop_with_token_budget(
            session_token,
            crate::process::dashboard::ShutdownBudget::Normal,
        )
    }

    pub fn stop_with_token_budget(
        &mut self,
        session_token: Option<&str>,
        budget: crate::process::dashboard::ShutdownBudget,
    ) -> bool {
        self.stop_with_token_deadline(session_token, budget, None)
    }

    fn stop_with_token_deadline(
        &mut self,
        session_token: Option<&str>,
        budget: crate::process::dashboard::ShutdownBudget,
        overall_deadline: Option<std::time::Instant>,
    ) -> bool {
        if !self.owns_process {
            self.child = None;
            return true;
        }
        let fallback_pid = self
            .child
            .as_ref()
            .map(|child| child.id())
            .or(self.attached_pid);
        let stopped = if let Some(ref meta) = self.managed_gateway {
            match overall_deadline {
                Some(deadline) => {
                    crate::process::managed_gateway::stop_managed_gateway_process_until(
                        meta,
                        self.child.as_mut(),
                        fallback_pid,
                        budget,
                        deadline,
                    )
                }
                None => crate::process::managed_gateway::stop_managed_gateway_process(
                    meta,
                    self.child.as_mut(),
                    fallback_pid,
                    budget,
                ),
            }
        } else {
            crate::process::dashboard::terminate_owned_dashboard_tree_with_budget(
                &self.api_base_url,
                self.child.as_mut(),
                fallback_pid,
                session_token,
                budget,
            )
        };
        if !stopped {
            self.ownership_state = Some("stop-failed".to_string());
            return false;
        }
        self.child = None;
        self.job_handle = None;
        self.attached_pid = None;
        self.owns_process = false;
        self.managed_gateway = None;
        crate::process::dashboard::remove_ownership_marker_path(
            self.ownership_marker_path.as_deref(),
        );
        // Explicitly release port locks so another Hermes instance can claim
        // the ports immediately instead of waiting for the handle to drop.
        if let Some(locks) = self.port_locks.take() {
            for lock in locks {
                lock.release();
            }
        }
        self.ownership_state = Some("stopped".to_string());
        true
    }
}

impl DashboardHandle {
    /// App exit (and 停止内核, `runtime_manager::stop_managed_backend`, and an
    /// in-app update, `app_update::stop_owned_runtime`): the gateways this app
    /// started (v1.0 kernels run them detached from our
    /// process tree, so the dashboard stop misses them), then the dashboard.
    ///
    /// The dashboard goes last because it is what can hand the running kanban
    /// tasks back to the queue (`kanban_exit`): once before the gateways stop,
    /// and once more after they have ended, for a task a dispatcher started in
    /// between. A task whose worker is just stopped counts as crashed instead.
    pub fn stop_for_app_exit(&mut self, session_token: Option<&str>, hermes_home: &str) -> bool {
        self.stop_for_app_exit_with_budget(
            session_token,
            hermes_home,
            crate::process::dashboard::ShutdownBudget::Normal,
        )
    }

    pub fn stop_for_app_exit_with_budget(
        &mut self,
        session_token: Option<&str>,
        hermes_home: &str,
        budget: crate::process::dashboard::ShutdownBudget,
    ) -> bool {
        self.stop_for_exit_impl(session_token, hermes_home, budget, false)
    }

    /// Irreversible process-exit teardown called by `main.rs::shutdown_owned_runtime`.
    ///
    /// Always suppresses `Drop::drop` so a failed/aborted exit never falls
    /// through into unguarded `self.stop()`, and on Normal Quit performs a
    /// bounded drain retry + best-effort Kanban task reclaim before stopping
    /// the managed Gateway so running tasks are not abandoned as crashed.
    pub fn stop_for_process_exit(
        &mut self,
        session_token: Option<&str>,
        hermes_home: &str,
        budget: crate::process::dashboard::ShutdownBudget,
    ) -> bool {
        self.stop_for_exit_impl(session_token, hermes_home, budget, true)
    }

    fn stop_for_exit_impl(
        &mut self,
        session_token: Option<&str>,
        hermes_home: &str,
        budget: crate::process::dashboard::ShutdownBudget,
        process_exiting: bool,
    ) -> bool {
        use crate::process::dashboard::ShutdownBudget;
        if process_exiting || matches!(budget, ShutdownBudget::Fast) {
            self.drop_stop_suppressed = true;
        }
        if self.owns_process {
            if let Some(meta) = self.managed_gateway.clone() {
                // Propagate ONE shared absolute deadline across freeze/reclaim,
                // graceful stop, worker sweep, and abort-unfreeze so Fast
                // shutdown stays well within the Windows 5s WM_ENDSESSION cap (#15).
                let now = std::time::Instant::now();
                let (overall_deadline, kanban_cap) = match budget {
                    ShutdownBudget::Normal => (
                        now + std::time::Duration::from_secs(12),
                        crate::kanban_exit::FIRST_PASS_BUDGET,
                    ),
                    ShutdownBudget::Fast => (
                        now + std::time::Duration::from_millis(3200),
                        std::time::Duration::from_millis(800),
                    ),
                };
                let api_base = self.api_base_url.clone();
                let gateway_already_exited = self
                    .child
                    .as_mut()
                    .and_then(|c| c.try_wait().ok().flatten())
                    .is_some()
                    || self
                        .attached_pid
                        .is_some_and(crate::process::dashboard::pid_has_exited);
                // 1. Freeze Kanban dispatch & reclaim running cards while the
                //    Gateway is STILL serving (originless X-Hermes-Gateway-Ticket).
                if !gateway_already_exited {
                    let freeze = crate::process::managed_gateway::freeze_and_reclaim_kanban_before_stop_until(
                        &api_base,
                        &meta,
                        overall_deadline.min(now + kanban_cap),
                    );
                    if matches!(budget, ShutdownBudget::Normal)
                        && freeze.freeze_supported
                        && !freeze.freeze_confirmed_drained
                    {
                        let exited_mid_freeze = self
                            .child
                            .as_mut()
                            .and_then(|c| c.try_wait().ok().flatten())
                            .is_some()
                            || self
                                .attached_pid
                                .is_some_and(crate::process::dashboard::pid_has_exited);
                        if !exited_mid_freeze {
                            if !process_exiting {
                                log::warn!(
                                    "Managed gateway normal stop aborted: Kanban freeze did not confirm drain (in_flight={:?})",
                                    freeze.in_flight
                                );
                                let unfreeze_deadline =
                                    std::time::Instant::now() + std::time::Duration::from_secs(3);
                                crate::process::managed_gateway::unfreeze_kanban_after_aborted_stop_until(
                                    &api_base,
                                    &meta,
                                    unfreeze_deadline,
                                );
                                return false;
                            }
                            log::warn!(
                                "Managed gateway process exit: Kanban freeze did not confirm drain on first pass (in_flight={:?}); retrying bounded drain + best-effort reclaim before stopping",
                                freeze.in_flight
                            );
                            let retry_deadline = overall_deadline
                                .min(std::time::Instant::now() + std::time::Duration::from_secs(3));
                            let retry = crate::process::managed_gateway::freeze_and_reclaim_kanban_before_stop_until(
                                &api_base,
                                &meta,
                                retry_deadline,
                            );
                            if !retry.freeze_confirmed_drained {
                                let reclaim_deadline = overall_deadline.min(
                                    std::time::Instant::now() + std::time::Duration::from_secs(2),
                                );
                                let _ = crate::process::managed_gateway::reclaim_kanban_best_effort_until(
                                    &api_base,
                                    &meta,
                                    reclaim_deadline,
                                );
                            }
                        }
                    }
                }
                // 2. Write `.gateway-planned-stop.json` + SIGTERM + bounded wait.
                let stopped = self.stop_with_token_deadline(None, budget, Some(overall_deadline));
                if stopped {
                    // 3. Safety sweep for any leftover kanban worker processes under
                    //    our isolated managed gateway home ONLY once the gateway has
                    //    actually stopped, bounded by overall_deadline (#10, #15).
                    crate::gateway_watchdog::stop_kanban_workers_until(
                        &meta.gateway_home.to_string_lossy(),
                        overall_deadline,
                    );
                } else {
                    // Stop failed while the Gateway is still alive: unfreeze Kanban
                    // dispatch within remaining budget so we do not leave the
                    // surviving Gateway wedged, and do NOT kill active Kanban workers.
                    let unfreeze_deadline = match budget {
                        ShutdownBudget::Normal => {
                            std::time::Instant::now() + std::time::Duration::from_secs(3)
                        }
                        ShutdownBudget::Fast => overall_deadline,
                    };
                    crate::process::managed_gateway::unfreeze_kanban_after_aborted_stop_until(
                        &api_base,
                        &meta,
                        unfreeze_deadline,
                    );
                }
                return stopped;
            }
            let api_base = self.api_base_url.clone();
            match budget {
                ShutdownBudget::Normal => {
                    let reached = crate::kanban_exit::requeue_running_tasks(
                        &api_base,
                        session_token,
                        crate::kanban_exit::FIRST_PASS_BUDGET,
                    )
                    .is_some();
                    // A dashboard on a named profile has the gateway run from the
                    // runtime's root (v1 kernels: one gateway serves every profile);
                    // this cleans up there too.
                    crate::gateway_watchdog::stop_app_gateways_for_exit_with(hermes_home, &|| {
                        if reached {
                            crate::kanban_exit::requeue_running_tasks(
                                &api_base,
                                session_token,
                                crate::kanban_exit::SECOND_PASS_BUDGET,
                            );
                        }
                    });
                }
                ShutdownBudget::Fast => {
                    // OS shutdown / WM_ENDSESSION (Windows 5s hard cap): run tight
                    // single-pass kanban reclaim (<= 800ms) and gateway stop (<= 1.4s)
                    // concurrently while the dashboard is still answering HTTP, then
                    // stop the dashboard with the fast budget (<= 1.6s). Total <= 3.5s.
                    std::thread::scope(|scope| {
                        scope.spawn(|| {
                            let _ = crate::kanban_exit::requeue_running_tasks(
                                &api_base,
                                session_token,
                                std::time::Duration::from_millis(800),
                            );
                        });
                        scope.spawn(|| {
                            crate::gateway_watchdog::stop_app_gateways_for_fast_exit(hermes_home);
                        });
                    });
                }
            }
        }
        let stopped = self.stop_with_token_budget(session_token, budget);
        if !stopped {
            // The app goes on with this dashboard, without the gateway.
            crate::gateway_watchdog::note_gateway_stopped_by_app();
        }
        stopped
    }
}

impl Drop for DashboardHandle {
    fn drop(&mut self) {
        if self.drop_stop_suppressed {
            return;
        }
        let _ = self.stop();
    }
}

/// Interior mutable state shared across all Tauri commands.
pub struct AppStateInner {
    pub api_base_url: String,
    pub gateway_url: String,
    pub hermes_home: String,
    /// The root hermes-home (before profile sub-directory resolution).
    pub hermes_home_base: String,
    pub session_token: Option<String>,
    pub current_profile: String,
    pub dashboard_handle: Option<DashboardHandle>,
    /// The live Rust→runtime `/api/ws` relay connection, when the webview is
    /// on the relay socket path. `None` on webview-direct WS or before the
    /// first relay connect.
    pub gateway_ws: Option<GatewayWsHandle>,
    /// Lazily started when the user chooses “在浏览器中打开社区桌面版”.
    pub browser_companion: Option<BrowserCompanionHandle>,
    /// Process-lifetime loopback sandbox server for isolated Artifact previews.
    pub preview_sandbox: Option<crate::preview_sandbox::PreviewSandboxHandle>,
    /// Set while a managed-dashboard restart is in progress (profile switch or
    /// YOLO toggle). Guards against two restarts racing on `dashboard_handle`.
    pub dashboard_restart_in_flight: bool,
    pub last_runtime_error: Option<String>,
    /// Whether the *currently running* managed dashboard was launched with
    /// YOLO mode (`HERMES_YOLO_MODE=1`). This is the effective runtime state,
    /// which can briefly differ from the persisted preference between a toggle
    /// and the runtime restart that applies it.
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
    /// Live native ticket minter for an attached canonical local Gateway
    /// (`hermes-gateway-v1`, read-only external handle).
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
    Token(Option<String>),
    Oauth(std::sync::Arc<crate::oauth_session::OauthSession>),
    NativeGateway(std::sync::Arc<crate::process::gateway_control::NativeGatewayClient>),
}

impl AppStateInner {
    /// Snapshot the current auth strategy for use outside the lock.
    pub fn dashboard_auth(&self) -> DashboardAuth {
        if let Some(native) = &self.native_gateway {
            return DashboardAuth::NativeGateway(native.clone());
        }
        match &self.oauth_session {
            Some(session) => DashboardAuth::Oauth(session.clone()),
            None => DashboardAuth::Token(self.session_token.clone()),
        }
    }
}

/// Thread-safe wrapper. Tauri manages this via `app.manage(AppState::new())`.
pub struct AppState {
    pub inner: Mutex<AppStateInner>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(AppStateInner {
                api_base_url: String::new(),
                gateway_url: String::new(),
                hermes_home: String::new(),
                hermes_home_base: String::new(),
                session_token: None,
                current_profile: "default".to_string(),
                dashboard_handle: None,
                gateway_ws: None,
                browser_companion: None,
                preview_sandbox: None,
                dashboard_restart_in_flight: false,
                last_runtime_error: None,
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
mod tests {
    #[cfg(unix)]
    use super::*;
    #[cfg(unix)]
    use serial_test::serial;
    #[cfg(unix)]
    use std::os::unix::process::CommandExt;

    #[cfg(unix)]
    fn owned_handle_without_process() -> DashboardHandle {
        DashboardHandle {
            api_base_url: "http://127.0.0.1:1".to_string(),
            session_token: None,
            owns_process: true,
            command_program: None,
            command_args: vec![],
            gateway_runtime_dir: None,
            gateway_lock_dir: None,
            ownership_marker_path: None,
            ownership_state: Some("owned".to_string()),
            job_handle: None,
            attached_pid: None,
            child: None,
            port_locks: None,
            managed_gateway: None,
            drop_stop_suppressed: false,
        }
    }

    /// Regression: the exit path checked `owns_process` after the dashboard
    /// stop had already cleared it, so a sessions-only gateway outlived the
    /// app on v1.0 kernels.
    #[cfg(unix)]
    #[test]
    #[serial]
    fn app_exit_stops_a_sessions_only_gateway_after_the_dashboard() {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().join("hermes-home");
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());

        let mut gateway = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 30; true", "--sessions-only"])
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = gateway.id();
        std::thread::sleep(std::time::Duration::from_millis(200));
        std::fs::write(
            home.join("gateway.pid"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": ["hermes", "gateway", "run", "--sessions-only"]})
            .to_string(),
        )
        .unwrap();

        let mut handle = owned_handle_without_process();
        handle.stop_for_app_exit(None, home.to_str().unwrap());

        let mut exited = false;
        for _ in 0..50 {
            if gateway.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
        let _ = gateway.wait();
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        assert!(
            exited,
            "the sessions-only gateway should be stopped on app exit"
        );
        assert!(!handle.owns_process);
    }

    /// Regression (1.0.4-qa.1): app exit stops the kernel's kanban workers
    /// too; one left running started a new gateway after the app was gone.
    #[cfg(unix)]
    #[test]
    #[serial]
    fn app_exit_stops_the_kernels_kanban_workers() {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().join("hermes-home");
        let profile = home.join("profiles").join("kw");
        std::fs::create_dir_all(&profile).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());

        let mut worker = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "sleep 30; true",
                "-P",
                "-m",
                "hermes_cli.kanban_worker_client",
            ])
            .env("HERMES_DESKTOP_MANAGED", "1")
            .env("HERMES_HOME", &profile)
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = worker.id();
        std::thread::sleep(std::time::Duration::from_millis(200));

        let mut handle = owned_handle_without_process();
        handle.stop_for_app_exit(None, home.to_str().unwrap());

        let mut exited = false;
        for _ in 0..30 {
            if worker.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
        let _ = worker.wait();
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        assert!(exited, "the kanban worker should be stopped on app exit");
    }

    /// Review of #804 (M1): a gateway's dispatcher tick that was running when
    /// the signal came runs to its end and may start a worker after the signal.
    /// App exit waits for the gateway to end before its last sweep.
    #[cfg(unix)]
    #[test]
    #[serial]
    fn app_exit_stops_a_worker_the_gateway_started_after_its_signal() {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().join("hermes-home");
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());
        let worker_pid_file = dir.path().join("worker.pid");

        // On SIGTERM: start a worker, then take a while to end.
        let script = format!(
            "trap 'HERMES_DESKTOP_MANAGED=1 /bin/sh -c \"sleep 30; true\" -P -m hermes_cli.kanban_worker_client & echo $! > {}; sleep 0.6; exit 0' TERM; while :; do sleep 0.05; done",
            worker_pid_file.display()
        );
        let mut gateway = std::process::Command::new("/bin/sh")
            .args(["-c", &script, "gateway", "run", "--quiet", "--idle-exit"])
            .env("HERMES_HOME", &home)
            .env("HERMES_DESKTOP_MANAGED", "1")
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = gateway.id();
        std::thread::sleep(std::time::Duration::from_millis(200));
        std::fs::write(
            home.join("gateway.pid"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": ["hermes", "gateway", "run", "--quiet", "--idle-exit"]})
            .to_string(),
        )
        .unwrap();

        let mut handle = owned_handle_without_process();
        handle.stop_for_app_exit(None, home.to_str().unwrap());

        let worker = std::fs::read_to_string(&worker_pid_file)
            .ok()
            .and_then(|text| text.trim().parse::<i32>().ok());
        let mut worker_gone = false;
        if let Some(worker) = worker {
            for _ in 0..30 {
                if unsafe { libc::kill(worker, 0) } != 0 {
                    worker_gone = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            unsafe { libc::kill(worker, libc::SIGKILL) };
        }
        unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
        let _ = gateway.wait();
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        assert!(
            worker.is_some(),
            "the stand-in gateway should have started a worker"
        );
        assert!(
            worker_gone,
            "a worker the gateway started after its signal should be stopped on app exit"
        );
    }

    /// Spawn a stand-in `gateway run --idle-exit` (what the kernel starts when
    /// a scheduled task fires with no gateway), record it in `gateway.pid`,
    /// exit the app, and report whether it was stopped.
    #[cfg(unix)]
    /// `dashboard_profile`: the app runs a named profile, so the dashboard's
    /// home is `profiles/<name>` while the gateway runs from the root.
    fn app_exit_stops_on_demand_gateway(
        env: &[(&str, &str)],
        home_override: Option<&str>,
        dashboard_profile: Option<&str>,
    ) -> bool {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().join("hermes-home");
        std::fs::create_dir_all(&home).unwrap();
        std::env::set_var("HERMES_DESKTOP_RUNTIME_ROOT", dir.path());

        let mut command = std::process::Command::new("/bin/sh");
        command
            .args([
                "-c",
                "sleep 30; true",
                "gateway",
                "run",
                "--quiet",
                "--idle-exit",
            ])
            .env(
                "HERMES_HOME",
                home_override
                    .map(std::path::PathBuf::from)
                    .unwrap_or(home.clone()),
            )
            .env_remove("HERMES_DESKTOP_MANAGED")
            .process_group(0);
        for (key, value) in env {
            command.env(key, value);
        }
        let mut gateway = command.spawn().unwrap();
        let pid = gateway.id();
        std::thread::sleep(std::time::Duration::from_millis(200));
        std::fs::write(
            home.join("gateway.pid"),
            serde_json::json!({"pid": pid, "kind": "hermes-gateway",
                "argv": ["hermes", "gateway", "run", "--quiet", "--idle-exit"]})
            .to_string(),
        )
        .unwrap();

        let dashboard_home = match dashboard_profile {
            Some(name) => home.join("profiles").join(name),
            None => home.clone(),
        };
        std::fs::create_dir_all(&dashboard_home).unwrap();
        let mut handle = owned_handle_without_process();
        handle.stop_for_app_exit(None, dashboard_home.to_str().unwrap());

        let mut exited = false;
        for _ in 0..30 {
            if gateway.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        unsafe { libc::killpg(pid as i32, libc::SIGKILL) };
        let _ = gateway.wait();
        std::env::remove_var("HERMES_DESKTOP_RUNTIME_ROOT");
        exited
    }

    /// Regression (1.0): a gateway a scheduled task started outlived the app
    /// on macOS and kept running scheduled tasks.
    #[cfg(unix)]
    #[test]
    #[serial]
    fn app_exit_stops_a_gateway_a_scheduled_task_started() {
        assert!(app_exit_stops_on_demand_gateway(
            &[("HERMES_DESKTOP_MANAGED", "1")],
            None,
            None
        ));
    }

    /// The app runs a named profile: the gateway runs from the root (v1
    /// kernels refuse one of a named profile's own) and is stopped on exit too.
    #[cfg(unix)]
    #[test]
    #[serial]
    fn app_exit_stops_the_root_gateway_of_a_named_profile_app() {
        assert!(app_exit_stops_on_demand_gateway(
            &[("HERMES_DESKTOP_MANAGED", "1")],
            None,
            Some("alice")
        ));
    }

    /// A gateway the user runs outside the app is left alone, even when
    /// `gateway.pid` names it.
    #[cfg(unix)]
    #[test]
    #[serial]
    fn app_exit_leaves_a_gateway_it_did_not_start() {
        assert!(!app_exit_stops_on_demand_gateway(&[], None, None));
        assert!(!app_exit_stops_on_demand_gateway(
            &[("HERMES_DESKTOP_MANAGED", "1")],
            Some("/somewhere/else/hermes-home"),
            None,
        ));
        assert!(!app_exit_stops_on_demand_gateway(
            &[("HERMES_DESKTOP_MANAGED", "1")],
            Some("/somewhere/else/hermes-home"),
            Some("alice"),
        ));
    }
}
