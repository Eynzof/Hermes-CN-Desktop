//! Platform integration, window resources and early startup helpers.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(target_os = "macos")]
use crate::background;
use crate::process::{process_util, runtime, ui_update};
use crate::state::AppState;
#[cfg(target_os = "macos")]
use crate::{commands, tray};

static RUNTIME_SHUTDOWN_STARTED: AtomicBool = AtomicBool::new(false);

/// Final UI cleanup only. A confirmed quit has already awaited Core. Shell
/// recovery, restarts and fatal exits must not initiate a drain here.
pub(super) fn shutdown_owned_runtime(app: &tauri::AppHandle, reason: &str) {
    use tauri::Manager;

    if RUNTIME_SHUTDOWN_STARTED.swap(true, Ordering::SeqCst) {
        log::debug!("Skipping duplicate runtime shutdown ({reason})");
        return;
    }

    process_util::mark_app_exiting();
    app.state::<AppState>().detach_for_exit();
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
pub(super) fn configure_macos_titlebar(window: &tauri::WebviewWindow) {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSTitlebarSeparatorStyle, NSToolbar, NSWindow, NSWindowToolbarStyle};
    use objc2_foundation::NSString;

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
            &NSString::from_str(crate::identity::APP_IDENTITY.toolbar_id),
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
pub(super) fn configure_macos_high_refresh_rate(window: &tauri::WebviewWindow) {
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
pub(super) fn install_macos_app_menu(app: &tauri::App) -> tauri::Result<()> {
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

    let (menu_title, about_label, hide_label) =
        macos_app_menu_labels(crate::identity::APP_IDENTITY.product_name);
    let app_submenu = SubmenuBuilder::new(app, menu_title)
        .item(&PredefinedMenuItem::about(
            app,
            Some(about_label.as_str()),
            None,
        )?)
        .separator()
        .item(&open_background)
        .item(&open_preferences)
        .separator()
        .item(&PredefinedMenuItem::services(app, Some("服务"))?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some(hide_label.as_str()))?)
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
                if settings.close_behavior.hide_on_cmd_q(tray::is_installed()) {
                    if let Some(window) = app_handle.get_webview_window(tray::MAIN_WINDOW_LABEL) {
                        tray::hide_webview_window_to_tray(&window);
                    }
                    if background::claim_one_shot_hint(&hermes_home, background::KV_CMD_Q_HINT_SHOWN)
                    {
                        commands::notify::notify_background_system(
                            app_handle,
                            "Hermes 已转入菜单栏后台",
                            "Hermes 已转入菜单栏，继续在后台运行定时任务与消息通道，如需彻底退出请点击状态栏图标 → 停止后台服务并完全退出。",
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
pub(super) mod win_end_session {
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
                        // Windows can terminate us as soon as this handler
                        // returns. Share the async drain, with a short OS
                        // budget and no UI calls or nested runtime here.
                        let (done, wait) = std::sync::mpsc::channel();
                        tauri::async_runtime::spawn(async move {
                            crate::background::drain_before_exit(&app.state::<super::AppState>())
                                .await;
                            let _ = done.send(());
                        });
                        let _ = wait.recv_timeout(std::time::Duration::from_millis(2800));
                        super::shutdown_owned_runtime(app, "WM_ENDSESSION");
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

pub(super) fn close_to_tray_hint_body() -> &'static str {
    if cfg!(target_os = "windows") {
        "Hermes 已转入系统托盘，继续在后台运行定时任务与消息通道，可在右下角系统托盘或 ^ 折叠图标中找回；如需彻底停止请右键托盘选择「停止后台服务并完全退出」。"
    } else if cfg!(target_os = "macos") {
        "Hermes 已转入顶部菜单栏，继续在后台运行定时任务与消息通道，点击状态栏图标可随时找回；如需彻底停止请点击「停止后台服务并完全退出」。"
    } else {
        "Hermes 已转入系统托盘，继续在后台运行定时任务与消息通道，如需彻底停止请在托盘菜单选择「停止后台服务并完全退出」。"
    }
}

fn create_and_return(path: PathBuf) -> PathBuf {
    let _ = fs::create_dir_all(&path);
    path
}

pub(super) fn resolve_hermes_home() -> PathBuf {
    if std::env::var_os("HERMES_DESKTOP_HERMES_HOME").is_some()
        || std::env::var_os("HERMES_HOME").is_some()
    {
        log::warn!(
            "Ignoring external HERMES_HOME overrides; desktop uses isolated managed runtime home"
        );
    }

    create_and_return(runtime::hermes_home_dir())
}

pub(super) fn profile_hermes_home(base: &Path, profile: &str) -> PathBuf {
    if profile == "default" {
        base.to_path_buf()
    } else {
        base.join("profiles").join(profile)
    }
}

pub(super) fn seed_curated_skills_on_startup<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    backend: &crate::connection::ConnectionBackend,
    base: PathBuf,
) {
    // Before bootstrap finishes AppState still defaults to Managed.
    if matches!(backend, crate::connection::ConnectionBackend::Managed) {
        // The managed preflight initializes SOUL.md synchronously before Core.
        enqueue_managed(app, base, SeedScope::All);
    }
}

/// Startup and a successful transition back to Managed must cover the same homes.
pub(crate) fn seed_managed_homes<R: tauri::Runtime>(app: &tauri::AppHandle<R>, base: PathBuf) {
    // Restarts and reinstall can bypass the initial bootstrap preflight.
    use tauri::Manager;
    if app
        .state::<AppState>()
        .inner
        .lock()
        .is_ok_and(|inner| inner.connection_mode == crate::connection::ConnectionMode::Managed)
    {
        crate::environment::seed_managed_souls(&base);
    }
    enqueue_managed(app, base, SeedScope::All);
}

/// Restore, migration and profile switches never need to enumerate siblings.
pub(crate) fn seed_managed_profile(state: &AppState, home: PathBuf, is_named: bool) {
    if state.inner.lock().is_ok_and(|inner| {
        let base = Path::new(&inner.hermes_home_base);
        inner.connection_mode == crate::connection::ConnectionMode::Managed
            && if is_named {
                home.parent() == Some(base.join("profiles").as_path())
            } else {
                home == base
            }
    }) {
        crate::environment::seed_managed_soul(&home, is_named);
    }
    if let Some(app) = state.desktop.get() {
        enqueue_managed(app, home, SeedScope::One { is_named });
    }
}

fn enqueue_managed<R: tauri::Runtime>(app: &tauri::AppHandle<R>, home: PathBuf, scope: SeedScope) {
    use tauri::Manager;

    let handle = app.clone();
    let managed =
        move || {
            handle.state::<AppState>().inner.lock().is_ok_and(|inner| {
                inner.connection_mode == crate::connection::ConnectionMode::Managed
            })
        };
    if !managed() {
        return;
    }
    if matches!(scope, SeedScope::One { .. })
        && crate::bundled_skills_ledger::is_seeded_and_ledger_present(&home)
    {
        return;
    }
    enqueue_curated_skills(home, app.path().resource_dir().ok(), scope, managed);
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum SeedScope {
    All,
    One { is_named: bool },
}

struct SeedTask {
    home: PathBuf,
    resources: Option<PathBuf>,
    scope: SeedScope,
    managed: Box<dyn Fn() -> bool + Send>,
}

#[derive(Default)]
struct SeedQueue {
    started: bool,
    pending: std::collections::VecDeque<SeedTask>,
    #[cfg(test)]
    busy: bool,
}

static SEED_QUEUE: std::sync::LazyLock<std::sync::Mutex<SeedQueue>> =
    std::sync::LazyLock::new(Default::default);
static SEED_CHANGED: std::sync::Condvar = std::sync::Condvar::new();

fn enqueue_curated_skills(
    home: PathBuf,
    resources: Option<PathBuf>,
    scope: SeedScope,
    managed: impl Fn() -> bool + Send + 'static,
) {
    let mut queue = SEED_QUEUE.lock().unwrap_or_else(|err| err.into_inner());
    // Only coalesce pending tasks. A publication during an in-flight seed
    // must still get a turn even if it reuses the very same profile name.
    if queue
        .pending
        .iter()
        .any(|task| task.home == home && task.resources == resources && task.scope == scope)
    {
        return;
    }
    if !queue.started {
        if let Err(err) = std::thread::Builder::new()
            .name("desktop-curated-skills".into())
            .spawn(curated_skills_worker)
        {
            log::warn!("Cannot start curated skills worker: {err}");
            return;
        }
        queue.started = true;
    }
    queue.pending.push_back(SeedTask {
        home,
        resources,
        scope,
        managed: Box::new(managed),
    });
    SEED_CHANGED.notify_all();
}

fn curated_skills_worker() {
    loop {
        let task = {
            let mut queue = SEED_QUEUE.lock().unwrap_or_else(|err| err.into_inner());
            #[cfg(test)]
            {
                queue.busy = false;
                SEED_CHANGED.notify_all();
            }
            while queue.pending.is_empty() {
                queue = SEED_CHANGED
                    .wait(queue)
                    .unwrap_or_else(|err| err.into_inner());
            }
            #[cfg(test)]
            {
                queue.busy = true;
            }
            queue.pending.pop_front().expect("non-empty seed queue")
        };
        // Never hold the queue mutex across I/O, hashing or a profile lock.
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| run_seed_task(task))).is_err() {
            log::warn!("Curated skills worker panicked while processing a request");
        }
    }
}

fn run_seed_task(task: SeedTask) {
    let SeedTask {
        home,
        resources,
        scope,
        managed,
    } = task;
    if !managed() {
        return;
    }
    let Some(source) = runtime::bundled_curated_skills_dir(resources.as_deref()) else {
        return;
    };
    let batch = crate::bundled_skills_ledger::SeedBatch::new(&source);
    let seed = |profile: &Path, is_named| {
        if let Some(report) = batch.seed_profile(profile, is_named, &managed) {
            if !report.errors.is_empty() {
                log::warn!(
                    "Curated skills for {}: {:?}",
                    profile.display(),
                    report.errors
                );
            }
        }
    };
    if let SeedScope::One { is_named } = scope {
        seed(&home, is_named);
        return;
    }
    seed(&home, false);
    let profiles = home.join("profiles");
    if !managed() || !fs::symlink_metadata(&profiles).is_ok_and(|m| m.is_dir()) {
        return;
    }
    match fs::read_dir(&profiles) {
        Ok(entries) => {
            for entry in entries {
                if !managed() {
                    return;
                }
                match entry {
                    Ok(entry) => seed(&entry.path(), true),
                    Err(err) => log::warn!("Cannot inspect profile for curated skills: {err}"),
                }
            }
        }
        Err(err) => log::warn!(
            "Cannot enumerate {} for curated skills: {err}",
            profiles.display()
        ),
    }
}

/// Resolve the Vite dev-server URL when the desktop runs against it: the
/// explicit `HERMES_DESKTOP_DEV_URL` override wins, otherwise any debug build
/// (tauri dev / cargo run) assumes the standard 9545 dev server. `None` in
/// release builds — the window then loads the `hermesui:` scheme.
pub(super) fn resolve_dev_url() -> Option<String> {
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

// Keep the static fallback closed. Only the actual listener can extend these
// three directives. Use the build's UI scheme (also for isolated editions).
fn build_ui_csp(exact_sandbox_origin: &str) -> String {
    static TEMPLATE: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).expect("Tauri config");
        config["app"]["security"]["csp"]
            .as_str()
            .expect("UI CSP")
            .replace("hermesui", env!("DESKTOP_UI_SCHEME"))
    });
    TEMPLATE
        .split("; ")
        .map(|directive| match directive.split_whitespace().next() {
            Some("img-src" | "media-src" | "frame-src") => {
                format!("{directive} {exact_sandbox_origin}")
            }
            _ => directive.to_owned(),
        })
        .collect::<Vec<_>>()
        .join("; ")
}

fn ui_asset_response(
    path: &Path,
    mime: &str,
    bytes: Vec<u8>,
    origin: &str,
) -> tauri::http::Response<Vec<u8>> {
    let mutable = path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("index.html") || name == "theme-boot.js");
    tauri::http::Response::builder()
        .header("Content-Type", mime)
        .header("Content-Security-Policy", build_ui_csp(origin))
        .header(
            "Cache-Control",
            if mutable {
                "no-cache"
            } else {
                "public, max-age=31536000, immutable"
            },
        )
        .body(bytes)
        .unwrap_or_else(|_| empty_hermesui_response(500))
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
pub(super) fn build_hermesui_response(
    app: &tauri::AppHandle,
    request_path: &str,
) -> tauri::http::Response<Vec<u8>> {
    if resolve_dev_url().is_some() {
        return empty_hermesui_response(404);
    }

    use tauri::Manager;
    let Some(origin) = app.state::<AppState>().inner.lock().ok().and_then(|inner| {
        inner
            .preview_sandbox
            .as_ref()
            .map(|sandbox| sandbox.base_url())
    }) else {
        return empty_hermesui_response(503);
    };
    serve_ui(
        request_path,
        &origin,
        ui_update::ui_serving_version_dir().as_deref(),
        |key| {
            let asset = app.asset_resolver().get(key.to_owned())?;
            Some((asset.mime_type().to_owned(), asset.bytes))
        },
    )
}

fn serve_ui(
    request_path: &str,
    origin: &str,
    version_dir: Option<&Path>,
    embedded: impl FnOnce(&str) -> Option<(String, Vec<u8>)>,
) -> tauri::http::Response<Vec<u8>> {
    if let Some(version_dir) = version_dir {
        if let Some(asset_path) = ui_update::resolve_ui_asset(version_dir, request_path) {
            match std::fs::read(&asset_path) {
                Ok(bytes) => {
                    return ui_asset_response(
                        &asset_path,
                        hermesui_content_type(&asset_path),
                        bytes,
                        origin,
                    );
                }
                Err(_) => return empty_hermesui_response(404),
            }
        }
    }

    // Embedded frontendDist fallback (tauri:// scheme assets), so a clean
    // install / first launch / bad package still renders the app.
    let relative = request_path.trim_start_matches('/');
    let asset_key = if relative.is_empty() {
        "index.html"
    } else {
        relative
    };
    if let Some((mime, bytes)) = embedded(asset_key) {
        return ui_asset_response(Path::new(asset_key), &mime, bytes, origin);
    }
    empty_hermesui_response(404)
}

/// Record Rust panics before the default hook runs (#196, Core #136). A panic
/// that crosses the WebView/FFI boundary aborts the process with 0xC0000409 and
/// no dialog; without this file users and maintainers have nothing to go on.
/// The path is resolved once here so the hook itself cannot panic again.
pub(super) fn install_panic_log() {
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

#[cfg(test)]
pub(crate) mod curated_skills_tests {
    use super::*;
    use crate::bundled_skills_ledger::{read_ledger, LEDGER_FILE, LOCK_FILE, META_FILE};
    use crate::connection::{
        ConnectionBackend, LocalBackend, RemoteAuth, RemoteBackend, RemoteSource,
    };
    use serial_test::serial;
    use tempfile::TempDir;

    const SKILL: &str = "skills/evidence-gate";

    // Use an actual manifest entry, in the flat layout produced by --curated-out.
    fn stage(resources: &Path) -> PathBuf {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("curated-skills");
        let bundle = resources.join("bundled-curated-skills");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(source.join("manifest.json")).unwrap()).unwrap();
        manifest["skills"]
            .as_array_mut()
            .unwrap()
            .retain(|s| s["name"] == "evidence-gate");
        let target = bundle.join("evidence-gate");
        fs::create_dir_all(&target).unwrap();
        for file in ["SKILL.md", "LICENSE"] {
            fs::copy(
                source.join("vendor/evidence-gate").join(file),
                target.join(file),
            )
            .unwrap();
        }
        fs::write(bundle.join("manifest.json"), manifest.to_string()).unwrap();
        bundle
    }

    fn wait_for_seeds() {
        let queue = SEED_QUEUE.lock().unwrap();
        let (_queue, timeout) = SEED_CHANGED
            .wait_timeout_while(queue, std::time::Duration::from_secs(15), |q| {
                q.busy || !q.pending.is_empty()
            })
            .unwrap();
        assert!(!timeout.timed_out(), "curated worker did not drain");
    }

    fn start(base: &Path, resources: &Path) {
        enqueue_curated_skills(base.into(), Some(resources.into()), SeedScope::All, || true);
        wait_for_seeds();
    }

    fn enqueue_named(home: &Path, resources: &Path) {
        enqueue_curated_skills(
            home.into(),
            Some(resources.into()),
            SeedScope::One { is_named: true },
            || true,
        );
    }

    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        use tauri::test::{mock_builder, mock_context, noop_assets};
        mock_builder()
            .manage(AppState::new())
            .build(mock_context(noop_assets()))
            .unwrap()
    }

    const CURATED_OVERRIDE: &str = "HERMES_DESKTOP_BUNDLED_CURATED_SKILLS_DIR";

    struct RestoreSource(Option<std::ffi::OsString>);

    impl RestoreSource {
        fn use_bundle(source: &Path) -> Self {
            let previous = Self(std::env::var_os(CURATED_OVERRIDE));
            std::env::set_var(CURATED_OVERRIDE, source);
            previous
        }
    }

    impl Drop for RestoreSource {
        fn drop(&mut self) {
            match &self.0 {
                Some(source) => std::env::set_var(CURATED_OVERRIDE, source),
                None => std::env::remove_var(CURATED_OVERRIDE),
            }
        }
    }

    #[test]
    #[serial]
    fn curated_managed_reentry_scans_live_homes_and_rechecks_mode_under_lock() {
        use crate::connection::ConnectionMode;
        use tauri::Manager;

        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        let home = profile(&base, "work", ".env");
        let ghost = profile(&base, "ghost", "");
        let source = stage(tmp.path());
        let _restore = RestoreSource::use_bundle(&source);
        let app = mock_app();
        let state = app.state::<AppState>();
        let switch = |mode| state.inner.lock().unwrap().connection_mode = mode;
        let scan = || seed_managed_homes(app.handle(), base.clone());
        for mode in [ConnectionMode::Local, ConnectionMode::Remote] {
            switch(mode);
            scan();
            wait_for_seeds();
            assert!(loads(&source).is_empty());
            assert!(!base.join(LOCK_FILE).exists());
        }

        switch(ConnectionMode::Managed);
        let lock = fs::File::create(base.join(LOCK_FILE)).unwrap();
        fs2::FileExt::lock_exclusive(&lock).unwrap();
        scan();
        // The command has already returned while the worker is blocked.
        {
            use crate::bundled_skills_ledger::{LOCK_ATTEMPTED, LOCK_ATTEMPTS};
            let (_attempts, timeout) = LOCK_ATTEMPTED
                .wait_timeout_while(
                    LOCK_ATTEMPTS.lock().unwrap(),
                    std::time::Duration::from_secs(10),
                    |attempts| !attempts.contains(&base),
                )
                .unwrap();
            assert!(!timeout.timed_out(), "worker did not start");
        }
        assert!(!crate::bundled_skills_ledger::is_seeded_and_ledger_present(
            &base
        ));
        switch(ConnectionMode::Local);
        fs2::FileExt::unlock(&lock).unwrap();
        wait_for_seeds();
        assert!(!base.join("skills").exists());
        assert!(!home.join(LOCK_FILE).exists());

        switch(ConnectionMode::Managed);
        scan();
        wait_for_seeds();
        assert!(base.join(SKILL).join(META_FILE).is_file());
        assert!(home.join(SKILL).join(META_FILE).is_file());
        assert!(!ghost.join(LOCK_FILE).exists());
        assert_eq!(loads(&source).len(), 2);
    }

    fn profile(base: &Path, name: &str, marker: &str) -> PathBuf {
        let home = base.join("profiles").join(name);
        fs::create_dir_all(&home).unwrap();
        if !marker.is_empty() {
            fs::write(home.join(marker), "").unwrap();
        }
        home
    }

    fn loads(source: &Path) -> Vec<std::thread::ThreadId> {
        crate::bundled_skills_ledger::BUNDLE_LOADS
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(path, id)| (path == source).then_some(*id))
            .collect()
    }

    pub(crate) fn assert_curated_republished(publish: impl FnOnce(&Path, &Path)) {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        let home = profile(&base, "restored-default", "config.yaml");
        stage(tmp.path());
        start(&base, tmp.path());
        assert!(home.join(SKILL).join(META_FILE).is_file());
        fs::remove_dir_all(&home).unwrap();
        let staging = tmp.path().join("staging");
        fs::create_dir(&staging).unwrap();
        fs::write(staging.join("config.yaml"), "model: test").unwrap();
        fs::write(staging.join(LEDGER_FILE), r#"{"skills":{}}"#).unwrap();
        publish(&staging, &home);
        assert!(home.join(LEDGER_FILE).is_file());
        start(&base, tmp.path());
        assert!(
            home.join(SKILL).join(META_FILE).is_file(),
            "old cache masked a new ledger"
        );
    }

    #[test]
    fn curated_managed_entrypoints_schedule_after_success() {
        // Command wiring is Wry-only. Check the success branches, including the
        // delegation from managed_runtime_start, separately from worker behavior.
        let connection = include_str!("../commands/connection.rs");
        let runtime = include_str!("../commands/runtime_manager.rs");
        let gateway = include_str!("../commands/gateway.rs");
        let branch = |src: &'static str, begin: &str, end: &str| {
            src.split_once(begin).unwrap().1.split_once(end).unwrap().0
        };
        // The already-managed fast path has its own scan. It must not satisfy
        // the assertion for a new connection or hide a scan on failed handoff.
        let apply = branch(connection, "async fn apply_managed(", "\n}");
        let after_fast_path = apply.split_once("if already_managed {").unwrap().1;
        let (_, handoff) = after_fast_path.split_once("\n    }").unwrap();
        let (call, outcome) = handoff.split_once("if !result.ok {").unwrap();
        assert!(call
            .trim_start()
            .starts_with("let result = apply_managed_with(state,"));
        assert!(call.trim_end().ends_with(".await?;"));
        assert!(!call.contains("seed_managed_homes("));
        let (failure, success) = outcome.split_once('}').unwrap();
        assert_eq!(failure.trim(), "return Ok(result);");
        let switch = success.split_once("Ok(result)").unwrap().0;

        let delegate = branch(connection, "async fn apply_managed_with<", "\n}");
        let (acquire, published) = delegate
            .split_once("crate::bootstrap::publish_managed_switch(state, backend).await?;")
            .unwrap();
        assert!(!acquire.contains("ok: true"));
        assert!(published
            .trim_start()
            .starts_with("Ok(ApplyConnectionResult {"));
        assert!(published.contains("ok: true,"));

        let bootstrap = include_str!("../bootstrap.rs");
        let entry = branch(bootstrap, "async fn publish_managed_switch(", "\n}");
        assert!(entry
            .trim_end()
            .ends_with("publish_managed(state, backend, LaunchGate::ExplicitSwitch).await"));
        let publish = branch(bootstrap, "async fn publish_managed(", "\n}");
        let commit = branch(
            publish,
            "let mut inner = state.inner.lock()?;",
            "drop(inner);",
        );
        assert!(!commit.contains(".await"));
        let switching = branch(commit, "let previous = if switching {", "} else {");
        let mode = "inner.connection_mode = ConnectionMode::Managed;";
        assert!(publish.contains("let switching = matches!(gate, LaunchGate::ExplicitSwitch);"));
        assert!(switching
            .split_once(mode)
            .unwrap()
            .0
            .contains("commit_explicit_switch()?;"));
        assert!(commit
            .split_once(mode)
            .unwrap()
            .1
            .contains("restart::adopt_backend(&mut inner,"));
        assert!(publish.trim_end().ends_with("Ok(urls)"));
        let reinstall = branch(
            runtime,
            "fn managed_runtime_reinstall(",
            "crate::tray::sync_menu_from_runtime",
        )
        .split_once("if result.ok {")
        .unwrap()
        .1
        .split_once("if was_managed {")
        .unwrap()
        .1;
        let recovery = branch(gateway, "restart_dashboard(state).await?;", "app.emit");
        assert!(
            branch(runtime, "fn managed_runtime_start(", "match result").contains("apply_managed(")
        );
        let missing: Vec<_> = [
            ("switch", switch),
            ("reinstall", reinstall),
            ("recover", recovery),
        ]
        .into_iter()
        .filter_map(|(name, code)| (!code.contains("seed_managed_homes(")).then_some(name))
        .collect();
        assert!(missing.is_empty(), "no full managed scan on {missing:?}");
    }

    #[test]
    #[serial]
    fn curated_recreated_home_without_ledger_is_seeded_again() {
        use crate::bundled_skills_ledger::ensure_seeded_from_paths;
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        let source = stage(tmp.path());
        let home = profile(&base, "work", "config.yaml");
        let seed = || {
            ensure_seeded_from_paths(
                &home.join("skills"),
                &home,
                &source,
                &source.join("manifest.json"),
            )
        };
        assert!(seed().unwrap().errors.is_empty());
        assert!(seed().is_none());
        assert!(crate::bundled_skills_ledger::is_seeded_and_ledger_present(
            &home
        ));
        fs::remove_dir_all(&home).unwrap();
        profile(&base, "work", "config.yaml");
        assert!(!crate::bundled_skills_ledger::is_seeded_and_ledger_present(
            &home
        ));
        assert!(
            seed().is_some(),
            "a reused path with no ledger must not hit the old cache"
        );
        assert!(home.join(SKILL).join(META_FILE).is_file());
        assert!(seed().is_none());
    }

    #[test]
    #[serial]
    fn curated_default_under_profiles_root_does_not_need_a_marker() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("profiles/hermes-home");
        let ghost = profile(&base, "ghost", "");
        stage(tmp.path());
        start(&base, tmp.path());
        assert!(base.join(SKILL).join(META_FILE).is_file());
        assert!(!ghost.join(LOCK_FILE).exists());
    }

    #[test]
    #[serial]
    fn curated_batch_verifies_once_and_skips_fully_seeded_scans() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        let source = stage(tmp.path());
        let a = profile(&base, "a", "profile.yaml");
        let b = profile(&base, "b", "state.db");
        let empty = profile(&base, "empty", "");
        start(&base, tmp.path());
        assert_eq!(
            loads(&source).len(),
            1,
            "one verified bundle for default, a and b"
        );
        for home in [&base, &a, &b] {
            assert!(home.join(SKILL).join(META_FILE).is_file());
        }
        start(&base, tmp.path());
        assert_eq!(loads(&source).len(), 1, "no work left");
        assert!(!empty.join(LOCK_FILE).exists());
        fs::remove_dir_all(&a).unwrap();
        profile(&base, "a", ".env");
        start(&base, tmp.path());
        assert!(a.join(SKILL).join(META_FILE).is_file());
        assert_eq!(loads(&source).len(), 2);
    }

    #[test]
    #[serial]
    fn curated_switches_share_one_worker() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        let source = stage(tmp.path());
        let a = profile(&base, "a", "profile.yaml");
        let b = profile(&base, "b", "state.db");
        // Block the first root. Pending requests for b must coalesce even
        // while the worker is stuck behind another process's lock.
        let lock = fs::File::create(a.join(LOCK_FILE)).unwrap();
        fs2::FileExt::lock_exclusive(&lock).unwrap();
        for _ in 0..64 {
            enqueue_named(&a, tmp.path());
            enqueue_named(&b, tmp.path());
        }
        {
            let queue = SEED_QUEUE.lock().unwrap();
            assert!(queue.pending.len() <= 2);
            assert_eq!(queue.pending.iter().filter(|job| job.home == b).count(), 1);
        }
        fs2::FileExt::unlock(&lock).unwrap();
        wait_for_seeds();
        let ids = loads(&source);
        assert_eq!(ids.len(), 2);
        assert_eq!(
            ids[0], ids[1],
            "switches must use the same background worker"
        );
    }

    #[test]
    #[serial]
    fn curated_corrupt_ledger_defers_rehash_until_repair() {
        let tmp = TempDir::new().unwrap();
        let source = stage(tmp.path());
        let home = profile(tmp.path(), "work", "config.yaml");
        let ledger = home.join(LEDGER_FILE);
        fs::write(&ledger, "{").unwrap();
        let seed = || {
            enqueue_named(&home, tmp.path());
            wait_for_seeds();
        };
        seed();
        let first = loads(&source).len();
        seed();
        seed();
        assert_eq!(
            loads(&source).len(),
            first,
            "unchanged corrupt ledger retried"
        );
        assert_eq!(fs::read_to_string(&ledger).unwrap(), "{");
        // A publisher can reuse a path with identical file metadata.
        crate::bundled_skills_ledger::invalidate_seeded_root(&home.join("./skills"));
        seed();
        assert_eq!(loads(&source).len(), first + 1);
        fs::write(&ledger, r#"{"skills":{}}"#).unwrap();
        seed();
        assert!(home.join(SKILL).join(META_FILE).is_file());
        assert_eq!(loads(&source).len(), first + 2);
    }

    #[test]
    #[serial]
    fn only_live_profiles_get_their_own_skills_and_ledger() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        stage(tmp.path());
        let mut live = vec![base.clone()];
        for (i, marker) in [
            "config.yaml",
            ".env",
            "SOUL.md",
            "profile.yaml",
            "auth.json",
            "state.db",
        ]
        .iter()
        .enumerate()
        {
            live.push(profile(&base, &format!("work-{i}"), marker));
        }
        let skipped = [
            profile(&base, "empty", ""),
            profile(&base, "ghost", "cron.log"),
            profile(&base, "deleted", "config.yaml"),
            profile(&base, "opt-out", "profile.yaml"),
            profile(&base, ".staging", "auth.json"),
            profile(&base, "default", ".env"),
            profile(&base, "Upper", "state.db"),
        ];
        profile(&base, ".deleted", "deleted");
        fs::write(base.join("profiles/opt-out/.no-bundled-skills"), "").unwrap();
        let broken = profile(&base, "broken", ".env");
        fs::write(broken.join(LEDGER_FILE), "{").unwrap();
        let foreign = profile(&base, "foreign", "SOUL.md");
        fs::create_dir_all(foreign.join(SKILL)).unwrap();
        fs::write(foreign.join(SKILL).join("SKILL.md"), "user").unwrap();
        let deleted = profile(&base, "removed-skill", "config.yaml");
        fs::write(
            deleted.join(LEDGER_FILE),
            r#"{"skills":{"evidence-gate":{"state":"deleted"}}}"#,
        )
        .unwrap();

        start(&base, tmp.path());
        for home in live {
            assert!(
                home.join(SKILL).join(META_FILE).is_file(),
                "{}",
                home.display()
            );
            let ledger = read_ledger(&home.join(LEDGER_FILE)).unwrap();
            assert_eq!(ledger.skills["evidence-gate"].state, "managed");
        }
        for home in skipped {
            for entry in ["skills", LOCK_FILE, LEDGER_FILE] {
                assert!(
                    !home.join(entry).exists(),
                    "unexpected {entry} in {}",
                    home.display()
                );
            }
        }
        assert_eq!(fs::read_to_string(broken.join(LEDGER_FILE)).unwrap(), "{");
        assert!(!broken.join(SKILL).exists());
        assert_eq!(
            fs::read_to_string(foreign.join(SKILL).join("SKILL.md")).unwrap(),
            "user"
        );
        assert!(!foreign.join(SKILL).join(META_FILE).exists());
        assert!(!deleted.join(SKILL).exists());
    }

    #[test]
    #[serial]
    fn external_connections_and_missing_or_bad_manifests_leave_homes_alone() {
        let tmp = TempDir::new().unwrap();
        let base = tmp.path().join("hermes-home");
        fs::create_dir(&base).unwrap();
        let bundle = stage(tmp.path());
        let _restore = RestoreSource::use_bundle(&bundle);
        let app = mock_app();
        for backend in [
            ConnectionBackend::Local(LocalBackend {
                base_url: "http://localhost".into(),
            }),
            ConnectionBackend::Remote(RemoteBackend {
                base_url: "https://example.invalid".into(),
                auth: RemoteAuth::Token(String::new()),
                source: RemoteSource::Settings,
            }),
        ] {
            seed_curated_skills_on_startup(app.handle(), &backend, base.clone());
            wait_for_seeds();
            assert!(loads(&bundle).is_empty());
        }
        let manifest = bundle.join("manifest.json");
        fs::remove_file(&manifest).unwrap();
        start(&base, tmp.path());
        fs::write(&manifest, "{").unwrap();
        start(&base, tmp.path());
        assert_eq!(fs::read_dir(&base).unwrap().count(), 0);
        stage(tmp.path());
        start(&base, tmp.path());
        assert!(base.join(SKILL).join("SKILL.md").is_file());
    }

    #[test]
    #[serial]
    fn single_profile_work_does_not_seed_siblings_or_wait_on_the_startup_thread() {
        use fs2::FileExt;
        let tmp = TempDir::new().unwrap();
        stage(tmp.path());
        let base = tmp.path().join("hermes-home");
        let home = profile(&base, "imported", "profile.yaml");
        let sibling = profile(&base, "later", "state.db");
        let lock = fs::File::create(home.join(LOCK_FILE)).unwrap();
        lock.lock_exclusive().unwrap();
        enqueue_named(&home, tmp.path());
        assert!(!home.join("skills").exists());
        profile(&base, ".deleted", "imported");
        FileExt::unlock(&lock).unwrap();
        wait_for_seeds();
        assert!(!home.join("skills").exists());
        assert!(!sibling.join("skills").exists());
        fs::remove_file(base.join("profiles/.deleted/imported")).unwrap();
        enqueue_named(&home, tmp.path());
        wait_for_seeds();
        assert!(home.join(SKILL).join("SKILL.md").is_file());
        assert!(!sibling.join("skills").exists());
    }

    #[cfg(unix)]
    #[test]
    #[serial]
    fn never_follow_profile_directory_links_but_accept_a_dangling_identity_marker() {
        use std::os::unix::fs::symlink;
        let tmp = TempDir::new().unwrap();
        stage(tmp.path());
        let base = tmp.path().join("hermes-home");
        let live = profile(&base, "linked-marker", "");
        symlink("missing", live.join(".env")).unwrap();
        let outside = profile(&tmp.path().join("other"), "elsewhere", "SOUL.md");
        symlink(&outside, base.join("profiles/linked")).unwrap();
        start(&base, tmp.path());
        assert!(live.join(SKILL).join("SKILL.md").is_file());
        assert!(!outside.join("skills").exists());
        let second = tmp.path().join("second");
        fs::create_dir(&second).unwrap();
        symlink(outside.parent().unwrap(), second.join("profiles")).unwrap();
        start(&second, tmp.path());
        assert!(!outside.join(LOCK_FILE).exists());
    }
}

#[cfg(any(target_os = "macos", test))]
fn macos_app_menu_labels(product_name: &str) -> (&str, String, String) {
    let hide_target = if product_name.split_whitespace().count() >= 3 {
        product_name
            .split_whitespace()
            .next()
            .unwrap_or(product_name)
    } else {
        product_name
    };
    (
        product_name,
        format!("关于 {product_name}"),
        format!("隐藏 {hide_target}"),
    )
}

#[cfg(test)]
mod app_identity_label_tests {
    use super::macos_app_menu_labels;
    use crate::identity::{APP_IDENTITY, COMMUNITY_APP_IDENTIFIER};

    #[test]
    fn macos_menu_labels_match_compiled_identity() {
        let (title, about, hide) = macos_app_menu_labels(APP_IDENTITY.product_name);
        assert_eq!(title, APP_IDENTITY.product_name);
        assert_eq!(about, format!("关于 {}", APP_IDENTITY.product_name));
        if APP_IDENTITY.app_identifier == COMMUNITY_APP_IDENTIFIER {
            assert_eq!(hide, "隐藏 Hermes");
        } else {
            assert!(!hide.contains("Hermes"));
        }

        let (custom_title, custom_about, custom_hide) = macos_app_menu_labels("Example Reader");
        assert_eq!(custom_title, "Example Reader");
        assert_eq!(custom_about, "关于 Example Reader");
        assert_eq!(custom_hide, "隐藏 Example Reader");
    }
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

#[cfg(test)]
mod h310_regressions {
    #[test]
    fn identical_csp_for_both_ui_packages() {
        let origin = "http://127.0.0.1:45237";
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("index.html"), b"updated").unwrap();
        let responses = [None, Some(dir.path())].map(|path| {
            super::serve_ui("/", origin, path, |key| {
                assert_eq!(key, "index.html");
                Some(("text/html".into(), b"embedded".to_vec()))
            })
        });
        assert_eq!(responses[0].body(), b"embedded");
        assert_eq!(responses[1].body(), b"updated");
        let [embedded, hot] = responses
            .each_ref()
            .map(|r| &r.headers()["Content-Security-Policy"]);
        assert_eq!(embedded.as_bytes(), hot.as_bytes());
        let csp = hot.to_str().unwrap();
        for prefix in ["frame-src ", "media-src ", "img-src "] {
            let directive = csp.split("; ").find(|s| s.starts_with(prefix)).unwrap();
            assert!(directive.contains(origin));
            assert!(!directive.contains(":*") && !directive.contains("https:"));
        }
        assert!(!csp.contains("script-src 'self' 'unsafe-inline'"));
        assert!(csp.contains("connect-src ") && csp.contains("http://127.0.0.1:*"));
    }
    #[test]
    fn first_paint_uses_blocking_same_origin_script() {
        let html = include_str!("../../web/index.html");
        assert!(html.contains(r#"<script src="./theme-boot.js"></script>"#));
        assert!(!html.contains("<script>"));
    }
    #[test]
    fn no_wildcard_loopback_for_ui_media() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
        for directive in conf["app"]["security"]["csp"].as_str().unwrap().split(';') {
            if matches!(
                directive.split_whitespace().next(),
                Some("img-src" | "media-src" | "frame-src")
            ) {
                assert!(!directive.contains(":*"));
            }
        }
    }
}
