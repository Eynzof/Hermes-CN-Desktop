// Hermes Agent 中文社区桌面版 — Tauri v2 entry point.
//
// Equivalent of hermes-cn-ui-v1/apps/desktop/src/main/bootstrap.ts + main.ts.
// Resolves HERMES_HOME, reads sticky profile, ensures dashboard subprocess,
// fetches session token, registers all IPC commands, opens the main window.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::Manager;

use hermes_agent_cn::background::{self, CloseWindowBehavior};
use hermes_agent_cn::bootstrap::{
    acquire_managed_backend, connect_local_backend, connect_remote_backend, finalize_bootstrap,
    finalize_bootstrap_with_native_gateway, finalize_offline_bootstrap,
    install_bundled_runtime_for_bootstrap, record_bootstrap_error,
};
use hermes_agent_cn::commands;
use hermes_agent_cn::commands::profiles::read_active_profile_sticky;
use hermes_agent_cn::connection::{self, ConnectionBackend, ConnectionMode};
use hermes_agent_cn::desktop_control;
use hermes_agent_cn::process::{dashboard, instance, runtime, ui_update};
use hermes_agent_cn::state::{AppState, DashboardHandle};
use hermes_agent_cn::system_resume;
use hermes_agent_cn::tray;

/// Build a `DashboardHandle` describing an externally-managed dev dashboard we
/// merely attach to (and never spawn or own).
fn external_dev_handle(api_base_url: String) -> DashboardHandle {
    DashboardHandle {
        api_base_url,
        session_token: None,
        owns_process: false,
        command_program: None,
        command_args: vec![],
        gateway_runtime_dir: None,
        gateway_lock_dir: None,
        ownership_marker_path: None,
        ownership_state: Some("external-dev".to_string()),
        job_handle: None,
        attached_pid: None,
        child: None,
        port_locks: None,
        managed_gateway: None,
        drop_stop_suppressed: false,
    }
}

static RUNTIME_SHUTDOWN_STARTED: AtomicBool = AtomicBool::new(false);

fn shutdown_owned_runtime(app: &tauri::AppHandle, reason: &str, budget: dashboard::ShutdownBudget) {
    use tauri::Manager;

    if RUNTIME_SHUTDOWN_STARTED.swap(true, Ordering::SeqCst) {
        log::debug!("Skipping duplicate runtime shutdown ({reason})");
        return;
    }

    hermes_agent_cn::gateway_watchdog::mark_shutting_down();
    // From here on startup and restarts start no dashboard; one spawned before
    // this has its ownership marker written, found below (LIFE-06).
    hermes_agent_cn::process::dashboard::mark_app_exiting();

    let state = app.state::<AppState>();
    let (mut dashboard_handle, session_token, hermes_home) = match state.inner.lock() {
        Ok(mut inner) => {
            inner.gateway_links.invalidate();
            (
                inner.dashboard_handle.take(),
                inner.session_token.clone(),
                inner.hermes_home.clone(),
            )
        }
        Err(err) => {
            log::warn!(
                "Failed to lock app state during {} shutdown: {}",
                reason,
                err
            );
            hermes_agent_cn::prevent_sleep::release_all();
            background::release_gateway_jobs();
            return;
        }
    };

    commands::kanban_events::shutdown();

    // Found before the handle stops: that stop removes the shared marker.
    let registered_pid = dashboard_handle.as_ref().and_then(|handle| {
        handle
            .child
            .as_ref()
            .map(|child| child.id())
            .or(handle.attached_pid)
    });
    let unregistered =
        hermes_agent_cn::process::dashboard::own_unregistered_dashboards(registered_pid);

    if let Some(ref mut handle) = dashboard_handle {
        log::info!(
            "Stopping desktop-owned dashboard during {} (budget={:?}, api={}, owns_process={}, marker={:?})",
            reason,
            budget,
            handle.api_base_url,
            handle.owns_process,
            handle.ownership_marker_path
        );
        if !handle.stop_for_process_exit(session_token.as_deref(), &hermes_home, budget) {
            log::warn!(
                "Managed backend did not confirm stop during {} (budget={:?})",
                reason,
                budget
            );
        }
    }

    // Quit while startup (or a restart) was still waiting for the dashboard it
    // spawned: no handle holds it yet (F-09).
    for found in &unregistered {
        log::info!(
            "Stopping the dashboard this app started but had not registered yet during {} (api={}, pid={})",
            reason,
            found.api_base_url,
            found.pid
        );
        if !hermes_agent_cn::process::dashboard::stop_unregistered_dashboard_with_budget(
            found, budget,
        ) {
            log::warn!("Dashboard pid {} did not stop during {}", found.pid, reason);
        }
    }
    if !unregistered.is_empty() {
        // Also the root's gateway when the app runs on a named profile, as
        // `DashboardHandle::stop_for_app_exit` does.
        match budget {
            dashboard::ShutdownBudget::Normal => {
                hermes_agent_cn::gateway_watchdog::stop_app_gateways_for_exit(&hermes_home);
            }
            dashboard::ShutdownBudget::Fast => {
                hermes_agent_cn::gateway_watchdog::stop_app_gateways_for_fast_exit(&hermes_home);
            }
        }
    }

    // Drop any Windows gateway Job Objects only AFTER graceful gateway stop so
    // clean exits never race JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE.
    background::release_gateway_jobs();
    hermes_agent_cn::prevent_sleep::release_all();
    hermes_agent_cn::ui_store::checkpoint_wal(&hermes_home);
}

#[cfg(target_os = "macos")]
const MACOS_MENU_CMD_Q: &str = "hermes-app-cmd-q";
#[cfg(target_os = "macos")]
const MACOS_MENU_FORCE_QUIT: &str = "hermes-app-force-quit";
#[cfg(target_os = "macos")]
const MACOS_MENU_BACKGROUND: &str = "hermes-app-background";
#[cfg(target_os = "macos")]
const MACOS_MENU_PREFERENCES: &str = "hermes-app-preferences";

/// Configure macOS unified-compact toolbar chrome on the main window so the
/// native traffic-light controls keep their standard circular Liquid Glass form
/// and sit vertically centered inside the 44px left top strip.
#[cfg(target_os = "macos")]
fn configure_macos_titlebar(window: &tauri::WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSTitlebarSeparatorStyle, NSToolbar, NSWindow, NSWindowToolbarStyle};
    use objc2_foundation::ns_string;

    let Some(mtm) = MainThreadMarker::new() else {
        log::warn!("Skipping macOS titlebar configuration off main thread");
        return;
    };
    let ns_window_ptr = match window.ns_window() {
        Ok(ptr) if !ptr.is_null() => ptr,
        Ok(_) => {
            log::warn!("Main window returned null NSWindow pointer");
            return;
        }
        Err(err) => {
            log::warn!("Failed to access NSWindow for titlebar styling: {err}");
            return;
        }
    };

    // SAFETY: `ns_window_ptr` is a valid `NSWindow` pointer owned by the live
    // Tauri window and we verified we are executing on the AppKit main thread.
    unsafe {
        let ns_window = &*(ns_window_ptr as *const NSWindow);
        let toolbar = NSToolbar::initWithIdentifier(
            mtm.alloc(),
            ns_string!("cn.org.hermesagent.desktop.titlebar"),
        );
        ns_window.setToolbar(Some(&toolbar));
        ns_window.setToolbarStyle(NSWindowToolbarStyle::UnifiedCompact);
        ns_window.setTitlebarSeparatorStyle(NSTitlebarSeparatorStyle::None);
    }
}

#[cfg(target_os = "macos")]
const WK_PREFER_NEAR_60FPS_FEATURE_KEY: &str = "PreferPageRenderingUpdatesNear60FPSEnabled";

#[cfg(target_os = "macos")]
unsafe fn disable_wk_feature_in_array(
    preferences: &objc2::runtime::AnyObject,
    features: *const objc2_foundation::NSArray<objc2::runtime::AnyObject>,
    target_key: &str,
    use_experimental_setter: bool,
) -> bool {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel};
    use objc2_foundation::NSString;

    if features.is_null() {
        return false;
    }
    let array = &*features;
    let count = array.count();
    for idx in 0..count {
        let feature: *const AnyObject = msg_send![array, objectAtIndex: idx];
        if feature.is_null() {
            continue;
        }
        let has_key: Bool = msg_send![feature, respondsToSelector: sel!(key)];
        if !has_key.as_bool() {
            continue;
        }
        let key_ptr: *const NSString = msg_send![feature, key];
        if key_ptr.is_null() {
            continue;
        }
        if (&*key_ptr).to_string() == target_key {
            if use_experimental_setter {
                let _: () =
                    msg_send![preferences, _setEnabled: Bool::NO, forExperimentalFeature: feature];
            } else {
                let _: () = msg_send![preferences, _setEnabled: Bool::NO, forFeature: feature];
            }
            return true;
        }
    }
    false
}

#[cfg(target_os = "macos")]
unsafe fn disable_prefer_60fps_on_wk_preferences(
    preferences: *const objc2::runtime::AnyObject,
) -> bool {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel};
    use objc2_foundation::NSArray;

    if preferences.is_null() {
        return false;
    }
    let prefs = &*preferences;
    let prefs_cls = prefs.class();

    let has_features: Bool = msg_send![prefs_cls, respondsToSelector: sel!(_features)];
    let has_set_feature: Bool = msg_send![prefs, respondsToSelector: sel!(_setEnabled:forFeature:)];
    if has_features.as_bool() && has_set_feature.as_bool() {
        let features: *const NSArray<AnyObject> = msg_send![prefs_cls, _features];
        if disable_wk_feature_in_array(prefs, features, WK_PREFER_NEAR_60FPS_FEATURE_KEY, false) {
            return true;
        }
    }

    let has_exp: Bool = msg_send![prefs_cls, respondsToSelector: sel!(_experimentalFeatures)];
    let has_set_exp: Bool =
        msg_send![prefs, respondsToSelector: sel!(_setEnabled:forExperimentalFeature:)];
    if has_exp.as_bool() && has_set_exp.as_bool() {
        let features: *const NSArray<AnyObject> = msg_send![prefs_cls, _experimentalFeatures];
        if disable_wk_feature_in_array(prefs, features, WK_PREFER_NEAR_60FPS_FEATURE_KEY, true) {
            return true;
        }
    }

    false
}

/// Unlock 120Hz ProMotion rendering in macOS 13–15 `WKWebView` by disabling
/// WebKit's private `PreferPageRenderingUpdatesNear60FPSEnabled` flag.
/// On macOS 26+ (or whenever the flag is absent), skips safely without panic.
#[cfg(target_os = "macos")]
fn configure_macos_high_refresh_rate(window: &tauri::WebviewWindow) {
    use objc2::rc::autoreleasepool;
    use objc2::runtime::AnyObject;
    use objc2::{msg_send, MainThreadMarker};

    if MainThreadMarker::new().is_none() {
        log::warn!("Skipping macOS 120Hz unlock off main thread");
        return;
    }

    if let Err(err) = window.with_webview(|webview| {
        autoreleasepool(|_| {
            let wk_webview = webview.inner().cast::<AnyObject>();
            if wk_webview.is_null() {
                log::debug!("Skipping macOS 120Hz unlock: null WKWebView pointer");
                return;
            }
            // SAFETY: `wk_webview` is a live `WKWebView` owned by Tauri on the
            // AppKit main thread inside `with_webview`, and every private
            // selector is checked via `respondsToSelector:` before invocation.
            unsafe {
                let config: *const AnyObject = msg_send![wk_webview, configuration];
                if config.is_null() {
                    return;
                }
                let preferences: *const AnyObject = msg_send![config, preferences];
                if disable_prefer_60fps_on_wk_preferences(preferences) {
                    log::debug!(
                        "Disabled WKWebView {WK_PREFER_NEAR_60FPS_FEATURE_KEY} for 120Hz ProMotion"
                    );
                } else {
                    log::debug!(
                        "WKWebView {WK_PREFER_NEAR_60FPS_FEATURE_KEY} not present; keeping default refresh rate"
                    );
                }
            }
        });
    }) {
        log::warn!("Failed to access WKWebView for macOS high-refresh-rate unlock: {err}");
    }
}

/// Install a custom macOS application menu that preserves standard Edit/Window
/// shortcuts while routing `⌘Q` through Hermes's always-on background policy.
#[cfg(target_os = "macos")]
fn install_macos_app_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};

    let open_background = MenuItem::with_id(
        app,
        MACOS_MENU_BACKGROUND,
        "后台服务与任务…",
        true,
        Some("Cmd+Shift+B"),
    )?;
    let open_preferences = MenuItem::with_id(
        app,
        MACOS_MENU_PREFERENCES,
        "偏好设置…",
        true,
        Some("Cmd+,"),
    )?;
    let cmd_q_item = MenuItem::with_id(
        app,
        MACOS_MENU_CMD_Q,
        "退出主界面（保持后台运行）",
        true,
        Some("Cmd+Q"),
    )?;
    let force_quit_item = MenuItem::with_id(
        app,
        MACOS_MENU_FORCE_QUIT,
        "停止后台服务并完全退出",
        true,
        Some("Cmd+Alt+Q"),
    )?;

    let app_submenu = SubmenuBuilder::new(app, "Hermes Agent CN Desktop")
        .item(&PredefinedMenuItem::about(
            app,
            Some("关于 Hermes Agent CN Desktop"),
            None,
        )?)
        .separator()
        .item(&open_background)
        .item(&open_preferences)
        .separator()
        .item(&PredefinedMenuItem::services(app, Some("服务"))?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some("隐藏 Hermes"))?)
        .item(&PredefinedMenuItem::hide_others(app, Some("隐藏其他"))?)
        .item(&PredefinedMenuItem::show_all(app, Some("全部显示"))?)
        .separator()
        .item(&cmd_q_item)
        .item(&force_quit_item)
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, "编辑")
        .item(&PredefinedMenuItem::undo(app, Some("撤销"))?)
        .item(&PredefinedMenuItem::redo(app, Some("重做"))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some("剪切"))?)
        .item(&PredefinedMenuItem::copy(app, Some("拷贝"))?)
        .item(&PredefinedMenuItem::paste(app, Some("粘贴"))?)
        .item(&PredefinedMenuItem::select_all(app, Some("全选"))?)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, "窗口")
        .item(&PredefinedMenuItem::minimize(app, Some("最小化"))?)
        .item(&PredefinedMenuItem::maximize(app, Some("缩放"))?)
        .item(&PredefinedMenuItem::close_window(app, Some("关闭窗口"))?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some("切换全屏"))?)
        .build()?;

    let menu = MenuBuilder::new(app)
        .item(&app_submenu)
        .item(&edit_submenu)
        .item(&window_submenu)
        .build()?;

    app.set_menu(menu)?;
    app.on_menu_event(|app_handle, event| {
        use tauri::Manager;
        match event.id().as_ref() {
            MACOS_MENU_CMD_Q => {
                let hermes_home = app_handle
                    .state::<AppState>()
                    .inner
                    .lock()
                    .map(|inner| inner.hermes_home.clone())
                    .unwrap_or_default();
                let settings = background::read_settings(&hermes_home);
                if settings.close_behavior == CloseWindowBehavior::KeepBackground
                    && tray::is_installed()
                {
                    if let Some(window) = app_handle.get_webview_window(tray::MAIN_WINDOW_LABEL) {
                        tray::hide_webview_window_to_tray(&window);
                    }
                    if background::claim_one_shot_hint(&hermes_home, background::KV_CMD_Q_HINT_SHOWN)
                    {
                        commands::notify::notify_background_system(
                            app_handle,
                            "Hermes 已转入菜单栏后台",
                            "Hermes 已转入菜单栏后台继续守护定时任务与消息网关，如需彻底退出请点击状态栏图标 → 停止后台并完全退出。",
                            false,
                        );
                    }
                } else {
                    background::request_explicit_quit(app_handle);
                }
            }
            MACOS_MENU_FORCE_QUIT => {
                background::request_explicit_quit(app_handle);
            }
            MACOS_MENU_BACKGROUND => {
                tray::navigate_from_tray(app_handle, "/background");
            }
            MACOS_MENU_PREFERENCES => {
                tray::navigate_from_tray(app_handle, "/common");
            }
            _ => {}
        }
    });
    Ok(())
}

/// Windows OS shutdown / logoff handler: intercept `WM_QUERYENDSESSION` and
/// `WM_ENDSESSION` on the main window so Hermes completes a fast (<= 3.5s)
/// graceful shutdown inside Windows's 5-second grace window instead of being
/// killed by CSRSS mid-write.
///
/// Uses `user32.dll`'s `SetWindowLongPtrW(GWLP_WNDPROC)` + `CallWindowProcW`
/// instead of `comctl32.dll`'s `SetWindowSubclass` because `SetWindowSubclass`
/// requires a ComCtl32 v6 side-by-side manifest that `cargo test` binaries do
/// not embed (failing at loader time with `STATUS_ENTRYPOINT_NOT_FOUND`).
#[cfg(target_os = "windows")]
mod win_end_session {
    use std::sync::atomic::{AtomicIsize, Ordering};
    use std::sync::OnceLock;
    use tauri::Manager;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, DefWindowProcW, SetWindowLongPtrW, GWLP_WNDPROC, WM_ENDSESSION,
        WM_NCDESTROY, WM_QUERYENDSESSION, WNDPROC,
    };

    static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();
    static PREV_WNDPROC: AtomicIsize = AtomicIsize::new(0);

    unsafe fn call_prev(
        prev: isize,
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        if prev != 0 {
            // SAFETY: `prev` was returned by `SetWindowLongPtrW(hwnd, GWLP_WNDPROC, ...)`
            // as the window's original `WNDPROC` function pointer.
            let prev_fn: WNDPROC =
                unsafe { std::mem::transmute::<*const (), WNDPROC>(prev as *const ()) };
            unsafe { CallWindowProcW(prev_fn, hwnd, msg, wparam, lparam) }
        } else {
            unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
        }
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_QUERYENDSESSION => 1,
            WM_ENDSESSION => {
                if wparam != 0 {
                    if let Some(app) = APP_HANDLE.get() {
                        crate::background::mark_explicit_quit_requested();
                        crate::shutdown_owned_runtime(
                            app,
                            "WM_ENDSESSION",
                            crate::dashboard::ShutdownBudget::Fast,
                        );
                    }
                    0
                } else {
                    let prev = PREV_WNDPROC.load(Ordering::Acquire);
                    unsafe { call_prev(prev, hwnd, msg, wparam, lparam) }
                }
            }
            WM_NCDESTROY => {
                let prev = PREV_WNDPROC.swap(0, Ordering::AcqRel);
                if prev != 0 {
                    // SAFETY: restoring the original window procedure before teardown.
                    unsafe {
                        SetWindowLongPtrW(hwnd, GWLP_WNDPROC, prev);
                    }
                }
                unsafe { call_prev(prev, hwnd, msg, wparam, lparam) }
            }
            _ => {
                let prev = PREV_WNDPROC.load(Ordering::Acquire);
                unsafe { call_prev(prev, hwnd, msg, wparam, lparam) }
            }
        }
    }

    pub fn install(app: &tauri::App) {
        let Some(window) = app.get_webview_window(crate::tray::MAIN_WINDOW_LABEL) else {
            return;
        };
        let Ok(hwnd) = window.hwnd() else {
            log::warn!("Failed to read main window HWND for WM_ENDSESSION hook");
            return;
        };
        let _ = APP_HANDLE.set(app.handle().clone());
        let new_proc = wnd_proc as *const () as isize;
        // SAFETY: `hwnd.0` is a live top-level Win32 HWND created on the main
        // thread in Tauri `setup`, and `wnd_proc` restores `PREV_WNDPROC` on `WM_NCDESTROY`.
        let prev = unsafe { SetWindowLongPtrW(hwnd.0 as HWND, GWLP_WNDPROC, new_proc) };
        if prev == 0 {
            log::warn!("SetWindowLongPtrW(GWLP_WNDPROC) failed for WM_ENDSESSION handler");
            return;
        }
        PREV_WNDPROC.store(prev, Ordering::Release);
    }
}

fn close_to_tray_hint_body() -> &'static str {
    if cfg!(target_os = "windows") {
        "Hermes 已转入后台继续守护定时任务与消息网关，可在右下角系统托盘或 ^ 折叠图标中找回；如需彻底停止请右键托盘选择「停止后台服务并完全退出」。"
    } else if cfg!(target_os = "macos") {
        "Hermes 已转入顶部菜单栏继续守护定时任务与消息网关，点击状态栏图标可随时找回；如需彻底停止请点击「停止后台服务并完全退出」。"
    } else {
        "Hermes 已转入系统托盘继续守护定时任务与消息网关，如需彻底停止请在托盘菜单选择「停止后台服务并完全退出」。"
    }
}

fn create_and_return(path: PathBuf) -> PathBuf {
    let _ = fs::create_dir_all(&path);
    path
}

fn resolve_hermes_home() -> PathBuf {
    if std::env::var_os("HERMES_DESKTOP_HERMES_HOME").is_some()
        || std::env::var_os("HERMES_HOME").is_some()
    {
        log::warn!(
            "Ignoring external HERMES_HOME overrides; desktop uses isolated managed runtime home"
        );
    }

    create_and_return(runtime::hermes_home_dir())
}

fn profile_hermes_home(base: &Path, profile: &str) -> PathBuf {
    if profile == "default" {
        base.to_path_buf()
    } else {
        base.join("profiles").join(profile)
    }
}

/// Resolve the Vite dev-server URL when the desktop runs against it: the
/// explicit `HERMES_DESKTOP_DEV_URL` override wins, otherwise any debug build
/// (tauri dev / cargo run) assumes the standard 9545 dev server. `None` in
/// release builds — the window then loads the `hermesui:` scheme.
fn resolve_dev_url() -> Option<String> {
    if let Ok(url) = std::env::var("HERMES_DESKTOP_DEV_URL") {
        let trimmed = url.trim().to_string();
        if !trimmed.is_empty() {
            return Some(trimmed);
        }
    }
    if cfg!(debug_assertions) {
        return Some("http://localhost:9545".to_string());
    }
    None
}

/// MIME type for a served `hermesui:` asset, keyed by extension. Vite emits a
/// known set (html/js/css + hashed images/fonts); anything unknown falls back
/// to octet-stream.
fn hermesui_content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|ext| ext.to_str()).unwrap_or("") {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript",
        "css" => "text/css",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "txt" => "text/plain",
        _ => "application/octet-stream",
    }
}

fn empty_hermesui_response(status: u16) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .body(Vec::new())
        .unwrap()
}

/// Build the response for a `hermesui:` request.
///
/// 1. DEV bypass: while the Vite dev server owns the window the handler is
///    dormant (HMR untouched) — nothing is served from the hot-update tree.
/// 2. When `ui/current.json` exists, `index.html` is on disk and the signed
///    `appVersionFloor` gate passes, serve from `ui/versions/<v>/` with
///    `index.html` `no-cache` and hashed assets immutable.
/// 3. Otherwise fall back to the embedded `frontendDist` — the window can
///    never brick, even after a bad package installs.
fn build_hermesui_response(
    app: &tauri::AppHandle,
    request_path: &str,
) -> tauri::http::Response<Vec<u8>> {
    if resolve_dev_url().is_some() {
        return empty_hermesui_response(404);
    }

    if let Some(version_dir) = ui_update::ui_serving_version_dir() {
        if let Some(asset_path) = ui_update::resolve_ui_asset(&version_dir, request_path) {
            match std::fs::read(&asset_path) {
                Ok(bytes) => {
                    let is_index = asset_path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| name.eq_ignore_ascii_case("index.html"));
                    let cache = if is_index {
                        "no-cache"
                    } else {
                        "public, max-age=31536000, immutable"
                    };
                    return tauri::http::Response::builder()
                        .status(200)
                        .header("Content-Type", hermesui_content_type(&asset_path))
                        .header("Cache-Control", cache)
                        .body(bytes)
                        .unwrap_or_else(|_| empty_hermesui_response(500));
                }
                Err(_) => return empty_hermesui_response(404),
            }
        }
    }

    // Embedded frontendDist fallback (tauri:// scheme assets), so a clean
    // install / first launch / bad package still renders the app.
    let relative = request_path.trim_start_matches('/');
    let asset_key = if relative.is_empty() {
        "index.html".to_string()
    } else {
        relative.to_string()
    };
    let is_index = asset_key.eq_ignore_ascii_case("index.html");
    if let Some(asset) = app.asset_resolver().get(asset_key) {
        let cache = if is_index {
            "no-cache"
        } else {
            "public, max-age=31536000, immutable"
        };
        let mut builder = tauri::http::Response::builder().status(200);
        builder = builder
            .header("Content-Type", asset.mime_type())
            .header("Cache-Control", cache);
        if let Some(csp) = asset.csp_header() {
            builder = builder.header("Content-Security-Policy", csp);
        }
        return builder
            .body(asset.bytes)
            .unwrap_or_else(|_| empty_hermesui_response(500));
    }
    empty_hermesui_response(404)
}

/// Record Rust panics before the default hook runs (#196, Core #136). A panic
/// that crosses the WebView/FFI boundary aborts the process with 0xC0000409 and
/// no dialog; without this file users and maintainers have nothing to go on.
/// The path is resolved once here so the hook itself cannot panic again.
fn install_panic_log() {
    let path = runtime::runtime_root()
        .join("logs")
        .join("desktop-panic.log");
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = write_panic_record(&path, info);
        default_hook(info);
    }));
}

fn write_panic_record(
    path: &std::path::Path,
    info: &std::panic::PanicHookInfo<'_>,
) -> std::io::Result<()> {
    use std::io::Write as _;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if fs::metadata(path)
        .map(|m| m.len() > 1_048_576)
        .unwrap_or(false)
    {
        let _ = fs::remove_file(path);
    }
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let thread = std::thread::current();
    writeln!(
        file,
        "[{secs}] desktop {} thread '{}' panicked: {info}",
        env!("CARGO_PKG_VERSION"),
        thread.name().unwrap_or("<unnamed>"),
    )?;
    writeln!(file, "{}", std::backtrace::Backtrace::force_capture())?;
    Ok(())
}

fn main() {
    if let Some(code) = runtime::verify_runtime_zip_cli_if_requested() {
        std::process::exit(code);
    }

    #[cfg(windows)]
    if commands::app_update::run_windows_updater_helper_if_requested() {
        return;
    }

    env_logger::init();
    install_panic_log();

    // Windows: keep the WebView2 user-data folder (network cache, IndexedDB,
    // service workers, GPU cache — all of which grow over time) under the same
    // converged runtime root as everything else, instead of letting it default
    // to %LOCALAPPDATA%\cn.org.hermesagent.desktop\EBWebView on C:. WebView2
    // honors WEBVIEW2_USER_DATA_FOLDER; it must be set before the webview
    // environment is created, so do it first thing in main().
    #[cfg(windows)]
    {
        let webview_dir = runtime::runtime_root().join("webview2");
        let _ = fs::create_dir_all(&webview_dir);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
    }

    // Single-instance guard per runtime root (issue #366): a second launch
    // against the SAME data root focuses the incumbent window and exits;
    // distinct roots (portable copies side by side) keep coexisting. The
    // Release it in RunEvent::Exit, before Tauri spawns a replacement process.
    // Holding it until process exit makes a restart look like a second launch.
    let launched_at_login = hermes_agent_cn::autostart::launched_at_login();
    // 只对这次启动有效，不传给内核等子进程。
    std::env::remove_var(hermes_agent_cn::autostart::RELAUNCH_ENV);
    let mut instance_guard = match instance::try_acquire() {
        instance::SingleInstance::Acquired(guard) => Some(guard),
        instance::SingleInstance::AlreadyRunning => {
            log::info!(
                "another desktop instance owns {}; requesting focus and exiting",
                runtime::runtime_root().display()
            );
            // 登录项启动时应用已经开着（系统恢复了上次的窗口），不用抢到前台。
            if !launched_at_login {
                instance::notify_running_instance();
            }
            return;
        }
        instance::SingleInstance::Unavailable(reason) => {
            // Fail open: the guard must never lock users out of their app.
            log::warn!("single-instance lock unavailable ({reason}); continuing");
            None
        }
    };

    let app_state = AppState::new();
    let quit_requested = Arc::new(AtomicBool::new(false));
    let close_quit_requested = Arc::clone(&quit_requested);
    let tray_available = Arc::new(AtomicBool::new(false));
    let setup_tray_available = Arc::clone(&tray_available);
    let close_tray_available = Arc::clone(&tray_available);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_state);
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        if webview.label() == tray::MAIN_WINDOW_LABEL {
            log::warn!("Main WebView WebContent process terminated; arming reload self-heal");
            if tray::main_window_hidden_to_tray() {
                tray::mark_web_content_terminated();
            } else if let Err(err) = webview.reload() {
                log::warn!("Immediate reload after WebContent termination failed: {err}");
                tray::mark_web_content_terminated();
            }
        }
    });
    let app = builder
        // Track B UI hot update: serve the webview from the writable
        // `ui/versions/<v>/` tree (signed `appVersionFloor` gate + path-traversal
        // guard, embedded frontendDist fallback, dev bypass) so the React UI can
        // update without touching the kernel or the shell binary.
        .register_asynchronous_uri_scheme_protocol("hermesui", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn(async move {
                let response = build_hermesui_response(&app, &path);
                responder.respond(response);
            });
        })
        .setup(move |app| {
            use tauri::Manager;
            let state = app.state::<AppState>();
            commands::software_update::initialize(app.handle().clone());

            // Create the main window: production loads the hot-updatable UI
            // through the `hermesui:` custom scheme; dev builds keep the Vite
            // dev server (http://localhost:9545) so HMR is unaffected.
            let window_url = match resolve_dev_url() {
                Some(dev_url) => tauri::WebviewUrl::External(
                    dev_url.parse().expect("valid dev URL"),
                ),
                None => tauri::WebviewUrl::CustomProtocol(
                    "hermesui://localhost/index.html"
                        .parse()
                        .expect("valid hermesui URL"),
                ),
            };
            let window_builder = tauri::WebviewWindowBuilder::new(app, tray::MAIN_WINDOW_LABEL, window_url)
                .title("Hermes Agent 中文社区桌面版")
                .inner_size(1240.0, 820.0)
                .min_inner_size(960.0, 680.0)
                // 收到托盘后页面还要发通知、刷新状态；系统默认几分钟后会把隐藏的页面整个暂停。
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle);
            #[cfg(target_os = "macos")]
            let window_builder = window_builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(14.0, 28.0));
            // 开机自启时不弹主窗口，从托盘或 Dock 打开。Linux 的托盘不一定可见，照常显示。
            let start_hidden = launched_at_login && !cfg!(target_os = "linux");
            let main_window = window_builder.visible(!start_hidden).build()?;
            #[cfg(target_os = "macos")]
            {
                configure_macos_titlebar(&main_window);
                configure_macos_high_refresh_rate(&main_window);
                hermes_agent_cn::macos_wheel::install(&main_window);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = &main_window;
            if start_hidden {
                tray::mark_hidden_to_tray();
            }
            let bundled_resource_dir = app.path().resource_dir().ok();

            #[cfg(target_os = "macos")]
            if let Err(err) = install_macos_app_menu(app) {
                log::warn!("Failed to install custom macOS application menu: {err}");
            }

            #[cfg(target_os = "windows")]
            win_end_session::install(app);

            // Focus & quit channels for the single-instance guard & NSIS installer:
            // consume any stale requests from a previous run, then watch for new ones.
            instance::clear_stale_focus_request();
            instance::clear_stale_quit_request();
            instance::spawn_focus_watcher(app.handle().clone());
            system_resume::spawn(app.handle().clone());

            match tray::install(app) {
                Ok(()) => {
                    setup_tray_available.store(true, Ordering::Relaxed);
                }
                Err(err) => {
                    log::warn!("Failed to install system tray: {}", err);
                    if start_hidden {
                        tray::show_main_window(app.handle());
                    }
                }
            }

            hermes_agent_cn::autostart::refresh_moved_entry();

            // Data-root diagnostics: one line so support logs show where the
            // tree is anchored and whether the portable marker was honored.
            log::info!(
                "runtime root: {} (portable: {})",
                runtime::runtime_root().display(),
                runtime::portable_mode_active()
            );

            // macOS Gatekeeper App Translocation runs a quarantined app from a
            // randomized read-only path, which hides the portable marker next
            // to the real .app — a portable unzip would silently fall back to
            // ~/Library. One non-blocking heads-up tells the user how to fix
            // it (harmless generic advice for DMG installs too).
            #[cfg(target_os = "macos")]
            if std::env::current_exe()
                .map(|p| p.components().any(|c| c.as_os_str() == "AppTranslocation"))
                .unwrap_or(false)
            {
                use tauri_plugin_dialog::DialogExt;
                log::warn!(
                    "running from an App Translocation path; a portable marker (if any) is invisible"
                );
                app.dialog()
                    .message(
                        "应用正被 macOS 隔离机制（App Translocation）从临时路径运行。\n\n\
                         如果你使用的是免安装版（portable）：数据将无法保存到解压目录。\n\
                         请把解压出来的整个文件夹移动到其他位置后重新启动，\n\
                         或在终端执行：xattr -dr com.apple.quarantine <解压目录>\n\n\
                         普通安装版用户请将应用拖入「应用程序」文件夹后重新打开。",
                    )
                    .title("检测到 macOS 应用隔离")
                    .show(|_| {});
            }

            // 1. Resolve HERMES_HOME
            let hermes_home_base = resolve_hermes_home();
            let base_str = hermes_home_base.to_string_lossy().to_string();

            // 2. Read sticky active profile
            let mut current_profile = read_active_profile_sticky(&base_str);
            let mut boot_home = profile_hermes_home(&hermes_home_base, &current_profile);

            if current_profile != "default" && !boot_home.exists() {
                log::warn!(
                    "active_profile points to missing {}; falling back to default",
                    current_profile
                );
                current_profile = "default".to_string();
                boot_home = hermes_home_base.clone();
                let _ = fs::remove_file(hermes_home_base.join("active_profile"));
            }

            let boot_home_str = boot_home.to_string_lossy().to_string();

            // 3. Resolve host/port
            let host = std::env::var("HERMES_DESKTOP_API_HOST")
                .unwrap_or_else(|_| "127.0.0.1".to_string());
            let port: u16 = std::env::var("HERMES_DESKTOP_API_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(dashboard::DEFAULT_DESKTOP_DASHBOARD_PORT);

            // 4. Bootstrap mode flags. The window appears immediately; the
            // dashboard is brought up off the critical path unless the
            // emergency HERMES_DESKTOP_SYNC_BOOTSTRAP fallback is set.
            let is_dev = std::env::var("HERMES_DESKTOP_DEV_URL").is_ok() || cfg!(debug_assertions);
            let async_bootstrap = std::env::var("HERMES_DESKTOP_SYNC_BOOTSTRAP").is_err();
            let external_dev_dashboard = is_dev && dashboard::dev_external_dashboard_enabled();
            let allow_external_agent = dashboard::external_agent_allowed();
            let allow_port_fallback = !is_dev;

            // Seed AppState with the static fields the UI needs while it waits
            // (HERMES_HOME, profile name). finalize_bootstrap fills in the rest
            // — apiBaseUrl/gatewayUrl/token — once the dashboard is up. The
            // bridge waits on the `runtime-status` "ready" event before mounting
            // the React app. See web/src/lib/tauri-bridge.ts.
            {
                let mut inner = state.inner.lock().unwrap();
                inner.hermes_home = boot_home_str.clone();
                inner.hermes_home_base = base_str.clone();
                inner.current_profile = current_profile.clone();
            }

            // Activate macOS App Nap guard (default ON) and persisted power policy
            // immediately at startup so background timers are never throttled.
            let initial_bg_settings = background::read_settings(&boot_home_str);
            hermes_agent_cn::prevent_sleep::apply_policy(initial_bg_settings.sleep_policy());

            // Start the loopback-only Artifact preview sandbox immediately with
            // the persisted `artifact_sandbox_offline` preference (default false).
            let initial_sandbox_offline =
                hermes_agent_cn::ui_store::artifact_sandbox_offline(&boot_home_str);
            match hermes_agent_cn::preview_sandbox::start_for_app(
                app.handle().clone(),
                initial_sandbox_offline,
            ) {
                Ok(sandbox) => {
                    if let Ok(mut inner) = state.inner.lock() {
                        inner.preview_sandbox = Some(sandbox);
                    }
                }
                Err(err) => {
                    log::warn!("Failed to start artifact preview sandbox at startup: {}", err);
                }
            }

            // Persist the first-install/migration decision before resolving or
            // installing any backend. Clean installs open the 3-step /guide
            // while prewarming the managed runtime in the background; existing
            // installs keep guide_state=completed without interruption.
            let control = match desktop_control::initialize() {
                Ok(control) => control,
                Err(error) => {
                    record_bootstrap_error(
                        app.handle(),
                        format!("无法初始化桌面控制状态: {}", error),
                    );
                    return Ok(());
                }
            };

            let options = dashboard::EnsureDashboardOptions {
                host: host.clone(),
                port,
                hermes_home: boot_home_str.clone(),
                allow_external_agent,
                allow_port_fallback,
                connection_mode: ConnectionMode::Managed,
                remote_base_url: None,
            };

            // Resolve the backend for this boot: env override → connection.json
            // local/remote attachment → managed runtime. An env URL without a token
            // is the one fatal misconfiguration (matching the official desktop).
            let backend = match connection::resolve_connection_backend() {
                Ok(backend) => backend,
                Err(msg) => {
                    record_bootstrap_error(app.handle(), msg);
                    return Ok(());
                }
            };

            if matches!(backend, ConnectionBackend::Managed)
                && !desktop_control::should_start_managed_runtime(
                    &control,
                    external_dev_dashboard,
                )
            {
                finalize_offline_bootstrap(app.handle());
                return Ok(());
            }

            // --- Default path: bring the dashboard up in the background. ---
            if async_bootstrap {
                let app_handle = app.handle().clone();
                let resource_dir = bundled_resource_dir.clone();
                let host_for_task = host.clone();
                let boot_home_for_task = boot_home_str.clone();
                let base_for_task = base_str.clone();
                let profile_for_task = current_profile.clone();

                tauri::async_runtime::spawn(async move {
                    let (handle, native_gateway, mode) = match backend {
                        ConnectionBackend::Remote(remote) => (
                            connect_remote_backend(&app_handle, &remote).await,
                            None,
                            ConnectionMode::Remote,
                        ),
                        ConnectionBackend::Local(local) => {
                            let (handle, native) = connect_local_backend(&app_handle, &local).await;
                            (handle, native, ConnectionMode::Local)
                        }
                        ConnectionBackend::Managed if external_dev_dashboard => {
                            let api_base_url = dashboard::dashboard_base_url(&host_for_task, port);
                            if !dashboard::probe_dashboard(&api_base_url).await {
                                log::warn!(
                                    "External dev dashboard mode: dashboard not reachable at {}",
                                    api_base_url
                                );
                            }
                            (
                                external_dev_handle(api_base_url),
                                None,
                                ConnectionMode::Managed,
                            )
                        }
                        ConnectionBackend::Managed => {
                            match acquire_managed_backend(
                                &app_handle,
                                options,
                                resource_dir,
                                true,
                            )
                            .await
                            {
                                Ok(b) => (b.handle, b.native_gateway, ConnectionMode::Managed),
                                // Error already surfaced to the UI via runtime-status.
                                Err(_) => return,
                            }
                        }
                    };

                    hermes_agent_cn::bootstrap::finalize_bootstrap_with_native_gateway(
                        &app_handle,
                        handle,
                        native_gateway,
                        boot_home_for_task,
                        base_for_task,
                        profile_for_task,
                        mode,
                    )
                    .await;
                    tray::sync_menu_from_runtime(&app_handle);
                    if mode == ConnectionMode::Managed {
                        hermes_agent_cn::supervisor::ensure_managed_background_tasks_started(
                            &app_handle,
                        );
                    }
                });

                log::info!("Hermes Agent 中文社区桌面版 bootstrapping in background");
                return Ok(());
            }

            // --- Synchronous fallback (HERMES_DESKTOP_SYNC_BOOTSTRAP). ---
            match backend {
                ConnectionBackend::Remote(remote) => {
                    let handle = tauri::async_runtime::block_on(connect_remote_backend(
                        app.handle(),
                        &remote,
                    ));
                    tauri::async_runtime::block_on(finalize_bootstrap(
                        app.handle(),
                        handle,
                        boot_home_str,
                        base_str,
                        current_profile,
                        ConnectionMode::Remote,
                    ));
                    return Ok(());
                }
                ConnectionBackend::Local(local) => {
                    let (handle, native_gateway) = tauri::async_runtime::block_on(
                        connect_local_backend(app.handle(), &local),
                    );
                    tauri::async_runtime::block_on(
                        hermes_agent_cn::bootstrap::finalize_bootstrap_with_native_gateway(
                            app.handle(),
                            handle,
                            native_gateway,
                            boot_home_str,
                            base_str,
                            current_profile,
                            ConnectionMode::Local,
                        ),
                    );
                    return Ok(());
                }
                ConnectionBackend::Managed => {}
            }

            if external_dev_dashboard {
                let api_base_url = dashboard::dashboard_base_url(&host, port);
                if !tauri::async_runtime::block_on(dashboard::probe_dashboard(&api_base_url)) {
                    log::warn!(
                        "External dev dashboard mode: dashboard not reachable at {}",
                        api_base_url
                    );
                }
                tauri::async_runtime::block_on(finalize_bootstrap(
                    app.handle(),
                    external_dev_handle(api_base_url),
                    boot_home_str,
                    base_str,
                    current_profile,
                    ConnectionMode::Managed,
                ));
                return Ok(());
            }

            // In sync mode the bundled-runtime install runs up front (blocking)
            // so acquire_managed_dashboard below is told not to repeat it.
            if !tauri::async_runtime::block_on(install_bundled_runtime_for_bootstrap(
                app.handle(),
                bundled_resource_dir.as_deref(),
            )) {
                return Ok(());
            }

            let info = runtime::get_runtime_info(None);
            if info.current.is_none() && info.updates_configured {
                // First run with the update channel configured but no managed
                // runtime on disk yet. Open the window now and finish boot in
                // the background rather than freezing for 10-30s.
                let app_handle = app.handle().clone();
                let resource_dir = bundled_resource_dir.clone();
                let boot_home_for_task = boot_home_str.clone();
                let base_for_task = base_str.clone();
                let profile_for_task = current_profile.clone();

                tauri::async_runtime::spawn(async move {
                    let backend =
                        match acquire_managed_backend(&app_handle, options, resource_dir, false)
                            .await
                        {
                            Ok(b) => b,
                            Err(_) => return,
                        };
                    finalize_bootstrap_with_native_gateway(
                        &app_handle,
                        backend.handle,
                        backend.native_gateway,
                        boot_home_for_task,
                        base_for_task,
                        profile_for_task,
                        ConnectionMode::Managed,
                    )
                    .await;
                    tray::sync_menu_from_runtime(&app_handle);
                    hermes_agent_cn::supervisor::ensure_managed_background_tasks_started(
                        &app_handle,
                    );
                });

                log::info!("Hermes Agent 中文社区桌面版 bootstrapping in background");
                return Ok(());
            }

            // Managed runtime already present (or update channel not configured):
            // block on the happy path — fast on a normal launch.
            let backend = match tauri::async_runtime::block_on(acquire_managed_backend(
                app.handle(),
                options,
                bundled_resource_dir.clone(),
                false,
            )) {
                Ok(b) => b,
                Err(e) => {
                    return Err(Box::new(std::io::Error::other(e)) as Box<dyn std::error::Error>)
                }
            };

            tauri::async_runtime::block_on(finalize_bootstrap_with_native_gateway(
                app.handle(),
                backend.handle,
                backend.native_gateway,
                boot_home_str,
                base_str,
                current_profile,
                ConnectionMode::Managed,
            ));

            // Keep the managed dashboard/gateway alive: auto-restart it if the
            // owned process dies unexpectedly, and start/revive the messaging
            // gateway. Idempotent so switching into Managed mode later also
            // shares this single spawn gate.
            hermes_agent_cn::supervisor::ensure_managed_background_tasks_started(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::gateway::get_runtime_config,
            commands::gateway::managed_gateway_status,
            commands::gateway::start_managed_gateway,
            commands::gateway::refresh_gateway_url,
            commands::fatal_error::fatal_error_and_exit,
            #[cfg(windows)]
            commands::microphone::windows_microphone_permission,
            commands::connection::get_connection_config,
            commands::connection::save_connection_config,
            commands::connection::probe_connection_config,
            commands::connection::test_connection_config,
            commands::connection::apply_connection_config,
            commands::connection_auth::connection_oauth_login,
            commands::connection_auth::connection_password_login,
            commands::connection_auth::connection_auth_me,
            commands::connection_auth::connection_oauth_logout,
            commands::backup::backup_export_profile,
            commands::backup::backup_import_profile,
            commands::browser_companion::open_browser_companion,
            commands::config_migration::config_migration_scan,
            commands::config_migration::config_migration_import,
            commands::im_onboarding::im_onboarding_state,
            commands::im_onboarding::im_onboarding_begin,
            commands::im_onboarding::im_onboarding_poll,
            commands::im_onboarding::im_onboarding_apply,
            commands::file_dialogs::pick_files,
            commands::file_dialogs::pick_directory,
            commands::file_dialogs::create_workspace_project,
            commands::file_dialogs::open_workspace_path,
            commands::file_dialogs::open_external_url,
            commands::artifacts::artifact_sandbox_info,
            commands::artifacts::set_artifact_sandbox_offline,
            commands::artifacts::reveal_in_file_manager,
            commands::artifacts::open_artifact_in_browser,
            commands::artifacts::save_artifact_export,
            commands::log_export::export_log_snapshot,
            commands::file_save::save_download_file,
            commands::session_export::export_session_json,
            commands::debug_bundle::export_debug_bundle,
            commands::desktop_update::desktop_check_update,
            commands::software_update::software_update_snapshot,
            commands::software_update::software_update_check,
            commands::software_update::software_update_download,
            commands::software_update::software_update_cancel,
            commands::software_update::software_update_apply,
            commands::software_update::software_update_acknowledge,
            commands::software_update::software_update_rollback,
            commands::app_update::app_update_check,
            commands::app_update::app_update_pending,
            commands::app_update::app_update_download,
            commands::app_update::app_update_install,
            hermes_agent_cn::update_config::get_update_config,
            hermes_agent_cn::update_config::set_update_config,
            hermes_agent_cn::update_config::import_update_invitation,
            hermes_agent_cn::update_config::get_update_credential_status,
            commands::devtools::toggle_devtools,
            commands::environment::environment_check,
            commands::coding_agents::coding_agents_check,
            commands::local_gateways::local_gateways_discover,
            commands::local_gateways::import_allowlisted_env_key,
            commands::local_subscriptions::local_subscriptions_discover,
            commands::api_proxy::api_request,
            commands::api_proxy::external_request,
            commands::api_proxy::upload_file,
            commands::api_proxy::download_external_image,
            hermes_agent_cn::clipboard_media::read_clipboard_media,
            commands::runtime_manager::runtime_info,
            commands::runtime_manager::runtime_check_update,
            commands::runtime_manager::runtime_install_update,
            commands::runtime_manager::runtime_rollback,
            commands::runtime_manager::get_desktop_control_state,
            commands::runtime_manager::set_guide_state,
            commands::runtime_manager::managed_runtime_install,
            commands::runtime_manager::managed_runtime_start,
            commands::runtime_manager::managed_runtime_stop,
            commands::runtime_manager::managed_runtime_restart,
            commands::runtime_manager::managed_runtime_uninstall,
            commands::runtime_manager::managed_runtime_reinstall,
            commands::profiles::switch_profile,
            commands::autostart::autostart_status,
            commands::autostart::set_autostart,
            commands::background::background_status,
            commands::background::get_background_settings,
            commands::background::save_background_settings,
            commands::background::background_wake_reconnect,
            commands::background::background_notify_network_online,
            commands::background::background_request_quit,
            commands::background::background_confirm_quit,
            commands::background::background_cancel_quit,
            commands::background::take_pending_tray_route,
            commands::yolo::get_yolo_mode,
            commands::yolo::set_yolo_mode,
            commands::memory::read_memory,
            commands::memory::add_memory_entry,
            commands::memory::update_memory_entry,
            commands::memory::remove_memory_entry,
            commands::memory::write_user_profile,
            commands::notify::desktop_notify,
            hermes_agent_cn::gateway_link::gateway_link_open,
            hermes_agent_cn::gateway_link::gateway_link_send,
            hermes_agent_cn::gateway_link::gateway_link_poll,
            hermes_agent_cn::gateway_link::gateway_link_status,
            hermes_agent_cn::gateway_link::gateway_link_close,
            commands::kanban_events::kanban_events_open,
            commands::kanban_events::kanban_events_close,
            commands::kanban_attachments::kanban_reveal_attachment,
            commands::soul_store::soul_store_read,
            commands::soul_store::soul_store_write,
            commands::soul_store::soul_store_remove,
            commands::ui_store::ui_store_snapshot,
            commands::ui_store::ui_store_set_kv,
            commands::ui_store::ui_store_remove_kv,
            commands::ui_store::ui_store_record_turn_stats,
            commands::ui_store::ui_store_get_turn_stats,
            commands::ui_store::ui_store_get_turn_stats_window,
            commands::ui_store::ui_store_record_event,
            commands::terminal::terminal_start,
            commands::terminal::terminal_open_external,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_close,
            commands::preview::read_file_data_url,
            commands::preview::read_workspace_file,
            commands::preview::write_workspace_file,
            commands::preview::watch_preview_file,
            commands::preview::stop_preview_file_watch,
            commands::git::git_review_list,
            commands::git::git_review_diff,
            commands::git::git_review_stage,
            commands::git::git_review_unstage,
            commands::git::git_review_revert,
            commands::git::git_review_rev_parse,
            commands::git::git_review_commit,
            commands::git::git_review_commit_context,
            commands::git::git_review_push,
            commands::git::git_review_ship_info,
            commands::git::git_review_create_pr,
            commands::git::git_worktree_list,
            commands::git::git_worktree_add,
            commands::git::git_worktree_remove,
            commands::git::git_branch_list,
            commands::git::git_branch_switch,
            commands::git::git_repo_status,
            commands::hot_update::hot_update_backend,
            commands::ui_update::ui_check_update,
            commands::ui_update::ui_install_update,
            commands::ui_update::ui_rollback,
        ])
        .on_window_event(move |window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. }
                if window.label() == tray::MAIN_WINDOW_LABEL
                    && !background::is_explicit_quit_requested()
                    && !close_quit_requested.load(Ordering::Relaxed) =>
            {
                let app_handle = tauri::Manager::app_handle(window);
                let hermes_home = app_handle
                    .state::<AppState>()
                    .inner
                    .lock()
                    .map(|inner| inner.hermes_home.clone())
                    .unwrap_or_default();
                let settings = background::read_settings(&hermes_home);
                let tray_ok = close_tray_available.load(Ordering::Relaxed);
                match (settings.close_behavior, tray_ok) {
                    (CloseWindowBehavior::KeepBackground | CloseWindowBehavior::HideOnly, true) => {
                        api.prevent_close();
                        tray::hide_main_window_to_tray(window);
                        if background::claim_one_shot_hint(
                            &hermes_home,
                            background::KV_CLOSE_TO_TRAY_HINT_SHOWN,
                        ) {
                            commands::notify::notify_background_system(
                                app_handle,
                                "Hermes 仍在后台运行",
                                close_to_tray_hint_body(),
                                false,
                            );
                        }
                    }
                    _ => {
                        api.prevent_close();
                        background::request_explicit_quit(app_handle);
                    }
                }
            }
            // 托盘以外的途径让收起的主窗口重新出现（拿到焦点）也算重新显示：
            // 通知页面核对收起期间的回合（F-19）。没收起过时什么都不做。
            tauri::WindowEvent::Focused(true) if window.label() == tray::MAIN_WINDOW_LABEL => {
                tray::note_main_window_shown(tauri::Manager::app_handle(window));
            }
            tauri::WindowEvent::Destroyed if window.label() == tray::MAIN_WINDOW_LABEL => {
                #[cfg(target_os = "macos")]
                hermes_agent_cn::macos_wheel::uninstall();
                log::info!("Main window destroyed");
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building Hermes Agent 中文社区桌面版");

    let code = app.run_return(move |app_handle, event| match event {
        tauri::RunEvent::ExitRequested { .. } => {
            quit_requested.store(true, Ordering::Relaxed);
            background::mark_explicit_quit_requested();
        }
        tauri::RunEvent::Exit => {
            shutdown_owned_runtime(app_handle, "app exit", dashboard::ShutdownBudget::Normal);
            drop(instance_guard.take());
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            tray::show_main_window(app_handle);
        }
        _ => {}
    });
    std::process::exit(commands::fatal_error::process_exit_code(code));
}

#[cfg(all(test, target_os = "macos"))]
mod macos_high_refresh_tests {
    use super::*;
    use objc2::rc::autoreleasepool;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::{msg_send, sel};

    #[test]
    fn null_preferences_pointer_is_safely_ignored() {
        // SAFETY: Passing null is explicitly guarded inside the helper.
        assert!(!unsafe { disable_prefer_60fps_on_wk_preferences(std::ptr::null()) });
    }

    #[test]
    fn object_without_wk_private_selectors_is_safely_skipped() {
        autoreleasepool(|_| {
            let ns_object_cls = AnyClass::get(c"NSObject").expect("NSObject class exists");
            // SAFETY: Standard ObjC alloc/init on `NSObject`, released below.
            // Verifies `respondsToSelector:` guards never invoke missing private
            // selectors (e.g. if a future macOS removes `_features`).
            unsafe {
                let obj: *mut AnyObject = msg_send![ns_object_cls, new];
                assert!(!obj.is_null());
                assert!(!disable_prefer_60fps_on_wk_preferences(obj.cast_const()));
                let _: () = msg_send![obj, release];
            }
        });
    }

    #[test]
    fn wk_preferences_class_responds_to_feature_selectors() {
        autoreleasepool(|_| {
            let Some(cls) = AnyClass::get(c"WKPreferences") else {
                return;
            };
            // SAFETY: Querying class selector metadata is thread-safe and does
            // not initialize WebKit2's main-thread runtime.
            unsafe {
                let has_features: Bool = msg_send![cls, respondsToSelector: sel!(_features)];
                let has_experimental: Bool =
                    msg_send![cls, respondsToSelector: sel!(_experimentalFeatures)];
                assert!(has_features.as_bool() || has_experimental.as_bool());
            }
        });
    }
}
