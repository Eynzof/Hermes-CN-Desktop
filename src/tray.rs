//! System tray integration for the desktop app.
//!
//! Closing the main window should keep the managed runtime alive. The tray is
//! the visible affordance for bringing the UI back or explicitly quitting the
//! whole desktop runtime.

#[cfg(target_os = "windows")]
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::MenuBuilder;
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Emitter, Manager, Runtime, Window};

pub const MAIN_WINDOW_LABEL: &str = "main";

/// 主窗口从托盘重新显示出来时发给页面（F-19）。窗口收在托盘里时，Windows 上的
/// WebView2 页面处理不到网关帧；页面收到这个事件就核对一次进行中的回合，
/// 把收起期间结束的回复补出来。载荷见 [`MainWindowShown`]。
pub const MAIN_WINDOW_SHOWN_EVENT: &str = "main-window-shown";

const TRAY_ID: &str = "hermes-main-tray";
const MENU_OPEN_MAIN: &str = "hermes-tray-open-main";
const MENU_QUIT: &str = "hermes-tray-quit";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayMenuAction {
    OpenMainWindow,
    Quit,
}

fn action_for_menu_id(id: &str) -> Option<TrayMenuAction> {
    match id {
        MENU_OPEN_MAIN => Some(TrayMenuAction::OpenMainWindow),
        MENU_QUIT => Some(TrayMenuAction::Quit),
        _ => None,
    }
}

fn click_should_open_main(button: MouseButton, button_state: Option<MouseButtonState>) -> bool {
    button == MouseButton::Left
        && button_state
            .map(|state| state == MouseButtonState::Up)
            .unwrap_or(true)
}

fn tray_event_should_open_main(event: &TrayIconEvent) -> bool {
    match event {
        TrayIconEvent::Click {
            button,
            button_state,
            ..
        } => click_should_open_main(*button, Some(*button_state)),
        TrayIconEvent::DoubleClick { button, .. } => click_should_open_main(*button, None),
        _ => false,
    }
}

pub fn install(app: &App) -> tauri::Result<()> {
    let menu = MenuBuilder::new(app)
        .text(MENU_OPEN_MAIN, "打开主窗口")
        .separator()
        .text(MENU_QUIT, "退出 Hermes")
        .build()?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Hermes Agent 中文社区桌面版")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match action_for_menu_id(event.id().as_ref()) {
            Some(TrayMenuAction::OpenMainWindow) => show_main_window(app),
            Some(TrayMenuAction::Quit) => app.exit(0),
            None => {}
        })
        .on_tray_icon_event(|tray, event| {
            if tray_event_should_open_main(&event) {
                show_main_window(tray.app_handle());
            }
        });

    #[cfg(target_os = "windows")]
    let initial_windows_theme = current_windows_taskbar_theme();

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .icon(macos_tray_template_icon())
            .icon_as_template(true);
    }

    #[cfg(target_os = "windows")]
    {
        builder = builder.icon(windows_tray_icon_for_theme(initial_windows_theme));
    }

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        builder = builder.icon(linux_tray_icon());
    }

    builder.build(app)?;

    #[cfg(target_os = "windows")]
    install_windows_taskbar_theme_sync(app, initial_windows_theme);

    Ok(())
}

/// macOS 菜单栏专用单色透明模板图标（44×44 `@2x`，官网透视双棱精炼版金字塔）。
/// 配合 `.icon_as_template(true)` 由 macOS 原生按浅/深状态栏与壁纸自动反色，
/// 彻底去掉底框并与系统 Wi-Fi / 电池图标保持齐平体量。
#[cfg(any(target_os = "macos", test))]
fn macos_tray_template_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-macos-template.png")
}

/// Windows 系统任务栏主题（对应注册表 `SystemUsesLightTheme`）。
#[cfg(any(target_os = "windows", test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WindowsTaskbarTheme {
    Light,
    Dark,
}

/// 将 Windows 注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`
/// 下的 `SystemUsesLightTheme` (`REG_DWORD`) 映射为任务栏主题：
/// - `Some(1)` → 浅色任务栏（使用深石墨 `#111111` 透明金字塔）
/// - `Some(0)` 或读取失败 → 默认深色任务栏（使用纯白 `#FFFFFF` 透明金字塔）
#[cfg(any(target_os = "windows", test))]
fn windows_taskbar_theme_from_registry_value(raw_value: Option<u32>) -> WindowsTaskbarTheme {
    match raw_value {
        Some(1) => WindowsTaskbarTheme::Light,
        _ => WindowsTaskbarTheme::Dark,
    }
}

/// Windows 浅色任务栏专用深色透明单色金字塔图标（32×32，`#111111`）。
#[cfg(any(target_os = "windows", test))]
fn windows_light_taskbar_tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-windows-light-taskbar.png")
}

/// Windows 深色任务栏专用纯白透明单色金字塔图标（32×32，`#FFFFFF`）。
#[cfg(any(target_os = "windows", test))]
fn windows_dark_taskbar_tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-windows-dark-taskbar.png")
}

#[cfg(any(target_os = "windows", test))]
fn windows_tray_icon_for_theme(theme: WindowsTaskbarTheme) -> tauri::image::Image<'static> {
    match theme {
        WindowsTaskbarTheme::Light => windows_light_taskbar_tray_icon(),
        WindowsTaskbarTheme::Dark => windows_dark_taskbar_tray_icon(),
    }
}

/// Linux 系统托盘专用高对比透明金字塔图标（32×32，适配主流深色面板）。
#[cfg(any(all(not(target_os = "macos"), not(target_os = "windows")), test))]
fn linux_tray_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-windows-dark-taskbar.png")
}

#[cfg(target_os = "windows")]
const WINDOWS_PERSONALIZE_SUBKEY: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

#[cfg(target_os = "windows")]
const WINDOWS_SYSTEM_USES_LIGHT_THEME_VALUE: &str = "SystemUsesLightTheme";

#[cfg(target_os = "windows")]
fn read_windows_system_uses_light_theme() -> Option<u32> {
    use winreg::enums::HKEY_CURRENT_USER;

    winreg::RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(WINDOWS_PERSONALIZE_SUBKEY)
        .ok()?
        .get_value::<u32, _>(WINDOWS_SYSTEM_USES_LIGHT_THEME_VALUE)
        .ok()
}

#[cfg(target_os = "windows")]
fn current_windows_taskbar_theme() -> WindowsTaskbarTheme {
    windows_taskbar_theme_from_registry_value(read_windows_system_uses_light_theme())
}

#[cfg(target_os = "windows")]
fn refresh_windows_tray_icon<R: Runtime>(
    app: &AppHandle<R>,
    last_theme: &Mutex<WindowsTaskbarTheme>,
) {
    let mut current = last_theme
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let next_theme = current_windows_taskbar_theme();
    if *current == next_theme {
        return;
    }
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        log::debug!("System tray handle unavailable during Windows taskbar theme refresh");
        return;
    };
    match tray.set_icon(Some(windows_tray_icon_for_theme(next_theme))) {
        Ok(()) => {
            *current = next_theme;
            log::info!(
                "Updated Windows system tray icon for {:?} taskbar",
                next_theme
            );
        }
        Err(err) => {
            log::warn!(
                "Failed to update Windows system tray icon for {:?} taskbar: {}",
                next_theme,
                err
            );
        }
    }
}

#[cfg(target_os = "windows")]
struct OwnedRegKey(windows_sys::Win32::System::Registry::HKEY);

#[cfg(target_os = "windows")]
impl Drop for OwnedRegKey {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: `self.0` was opened by `RegOpenKeyExW` and is uniquely owned here.
            unsafe {
                windows_sys::Win32::System::Registry::RegCloseKey(self.0);
            }
        }
    }
}

/// 安装 Windows 任务栏浅/深主题动态同步：
/// 1. 监听主窗口 `ThemeChanged` 事件并在后台线程触发刷新（避免在主线程事件回调内重入阻塞）；
/// 2. 在轻量内核阻塞线程中通过 `RegNotifyChangeKeyValue` 监听 `Personalize` 注册表键变更，
///    零轮询、零后台 CPU 占用，同时覆盖「Windows 自定义模式下仅切换任务栏颜色」场景。
#[cfg(target_os = "windows")]
fn install_windows_taskbar_theme_sync(app: &App, initial_theme: WindowsTaskbarTheme) {
    let last_theme = Arc::new(Mutex::new(initial_theme));

    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let app_handle = app.handle().clone();
        let shared_theme = Arc::clone(&last_theme);
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::ThemeChanged(_)) {
                let app_handle = app_handle.clone();
                let shared_theme = Arc::clone(&shared_theme);
                tauri::async_runtime::spawn_blocking(move || {
                    refresh_windows_tray_icon(&app_handle, &shared_theme);
                });
            }
        });
    }

    let app_handle = app.handle().clone();
    let watcher_theme = Arc::clone(&last_theme);
    let spawn_result = std::thread::Builder::new()
        .name("windows-tray-theme-watch".into())
        .spawn(move || {
            watch_windows_taskbar_theme_registry(app_handle, watcher_theme);
        });
    if let Err(err) = spawn_result {
        log::warn!(
            "Failed to spawn Windows taskbar theme watcher thread: {}",
            err
        );
    }
}

#[cfg(target_os = "windows")]
fn watch_windows_taskbar_theme_registry(
    app_handle: AppHandle,
    last_theme: Arc<Mutex<WindowsTaskbarTheme>>,
) {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegNotifyChangeKeyValue, RegOpenKeyExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, KEY_READ,
        REG_NOTIFY_CHANGE_LAST_SET,
    };

    let subkey_wide: Vec<u16> = WINDOWS_PERSONALIZE_SUBKEY
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut raw_key: HKEY = std::ptr::null_mut();
    // SAFETY: `subkey_wide` is NUL-terminated UTF-16 and `raw_key` is a valid out-pointer.
    let open_status = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            subkey_wide.as_ptr(),
            0,
            KEY_READ | KEY_NOTIFY,
            &mut raw_key,
        )
    };
    if open_status != ERROR_SUCCESS || raw_key.is_null() {
        log::debug!(
            "Unable to watch Windows Personalize registry key (win32 error {})",
            open_status
        );
        return;
    }
    let key = OwnedRegKey(raw_key);

    // 防止启动首次读取与注册表监听建立之间的瞬时切换漏掉。
    refresh_windows_tray_icon(&app_handle, &last_theme);

    loop {
        // 同步内核阻塞等待：注册表值未变化时不消耗任何 CPU。
        // SAFETY: `key.0` is an open registry key handle with `KEY_NOTIFY` access.
        let wait_status = unsafe {
            RegNotifyChangeKeyValue(
                key.0,
                0,
                REG_NOTIFY_CHANGE_LAST_SET,
                std::ptr::null_mut(),
                0,
            )
        };
        if wait_status != ERROR_SUCCESS {
            log::debug!(
                "Stopping Windows taskbar theme registry watch (win32 error {})",
                wait_status
            );
            break;
        }
        refresh_windows_tray_icon(&app_handle, &last_theme);
    }
}

/// 主窗口什么时候收进托盘的；没收起时是 None。
#[derive(Debug, Default)]
struct HiddenToTray {
    since: Option<Instant>,
}

impl HiddenToTray {
    fn hide(&mut self, now: Instant) {
        // 已经收着时再收一次（重复的关闭请求）不重置时间。
        self.since.get_or_insert(now);
    }

    /// 窗口重新显示：返回收起了多久，并清掉记录。
    fn show(&mut self, now: Instant) -> Option<Duration> {
        self.since
            .take()
            .map(|since| now.saturating_duration_since(since))
    }
}

static HIDDEN_TO_TRAY: Mutex<HiddenToTray> = Mutex::new(HiddenToTray { since: None });

/// 主窗口现在是否收在托盘里（关闭按钮收起，还没被重新显示）。
pub fn main_window_hidden_to_tray() -> bool {
    HIDDEN_TO_TRAY
        .lock()
        .map(|state| state.since.is_some())
        .unwrap_or(false)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MainWindowShown {
    pub hidden_for_ms: u64,
}

/// 主窗口重新显示出来了（托盘、点通知、再次启动，或别的途径让它拿到焦点）。
/// 之前收在托盘里时，告诉页面收起了多久。
pub fn note_main_window_shown<R: Runtime>(app: &AppHandle<R>) {
    let hidden_for = HIDDEN_TO_TRAY
        .lock()
        .ok()
        .and_then(|mut state| state.show(Instant::now()));
    let Some(hidden_for) = hidden_for else {
        return;
    };
    let payload = MainWindowShown {
        hidden_for_ms: u64::try_from(hidden_for.as_millis()).unwrap_or(u64::MAX),
    };
    if let Err(err) = app.emit(MAIN_WINDOW_SHOWN_EVENT, payload) {
        log::warn!("Failed to emit {}: {}", MAIN_WINDOW_SHOWN_EVENT, err);
    }
}

pub fn hide_main_window_to_tray<R: Runtime>(window: &Window<R>) {
    if let Err(err) = window.hide() {
        log::warn!("Failed to hide main window to tray: {}", err);
    } else {
        if let Ok(mut state) = HIDDEN_TO_TRAY.lock() {
            state.hide(Instant::now());
        }
        log::info!("Main window hidden to system tray");
    }
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        log::warn!("Main window not found while restoring from tray");
        return;
    };

    if let Err(err) = window.unminimize() {
        log::debug!(
            "Failed to unminimize main window while restoring from tray: {}",
            err
        );
    }
    if let Err(err) = window.show() {
        log::warn!("Failed to show main window from tray: {}", err);
        return;
    }
    if let Err(err) = window.set_focus() {
        log::debug!("Failed to focus main window after tray restore: {}", err);
    }
    note_main_window_shown(app);
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn count_center_visible_pixels(icon: &tauri::image::Image<'_>) -> usize {
        let w = icon.width() as usize;
        let h = icon.height() as usize;
        let rgba = icon.rgba();
        let mut count = 0usize;
        for y in (h / 4)..(3 * h / 4) {
            for x in (w / 4)..(3 * w / 4) {
                let offset = (y * w + x) * 4;
                if rgba[offset + 3] > 0 {
                    count += 1;
                }
            }
        }
        count
    }

    fn average_visible_luminance(icon: &tauri::image::Image<'_>) -> f64 {
        let mut weighted_sum = 0.0f64;
        let mut alpha_sum = 0.0f64;
        for px in icon.rgba().as_chunks::<4>().0 {
            if px[3] > 0 {
                let a = f64::from(px[3]);
                let lum = 0.2126 * f64::from(px[0])
                    + 0.7152 * f64::from(px[1])
                    + 0.0722 * f64::from(px[2]);
                weighted_sum += lum * a;
                alpha_sum += a;
            }
        }
        assert!(alpha_sum > 0.0, "icon must contain visible pixels");
        weighted_sum / alpha_sum
    }

    fn assert_transparent_outer_border(icon: &tauri::image::Image<'_>, label: &str) {
        let w = icon.width() as usize;
        let h = icon.height() as usize;
        let rgba = icon.rgba();
        for x in 0..w {
            for y in [0usize, h - 1] {
                let offset = (y * w + x) * 4;
                assert_eq!(
                    rgba[offset + 3],
                    0,
                    "{label}: border pixel ({x}, {y}) must be transparent"
                );
            }
        }
        for y in 0..h {
            for x in [0usize, w - 1] {
                let offset = (y * w + x) * 4;
                assert_eq!(
                    rgba[offset + 3],
                    0,
                    "{label}: border pixel ({x}, {y}) must be transparent"
                );
            }
        }
    }

    #[test]
    fn maps_known_tray_menu_ids() {
        assert_eq!(
            action_for_menu_id(MENU_OPEN_MAIN),
            Some(TrayMenuAction::OpenMainWindow)
        );
        assert_eq!(action_for_menu_id(MENU_QUIT), Some(TrayMenuAction::Quit));
        assert_eq!(action_for_menu_id("unrelated"), None);
    }

    #[test]
    fn only_left_button_release_opens_main_window() {
        assert!(click_should_open_main(
            MouseButton::Left,
            Some(MouseButtonState::Up)
        ));
        assert!(click_should_open_main(MouseButton::Left, None));
        assert!(!click_should_open_main(
            MouseButton::Left,
            Some(MouseButtonState::Down)
        ));
        assert!(!click_should_open_main(
            MouseButton::Right,
            Some(MouseButtonState::Up)
        ));
        assert!(!click_should_open_main(MouseButton::Middle, None));
    }

    #[test]
    fn hidden_to_tray_reports_duration_once() {
        let mut state = HiddenToTray::default();
        let t0 = Instant::now();
        assert_eq!(state.show(t0), None);
        state.hide(t0);
        // 重复收起不重置起点。
        state.hide(t0 + Duration::from_secs(5));
        assert_eq!(
            state.show(t0 + Duration::from_secs(700)),
            Some(Duration::from_secs(700))
        );
        // 已经显示过：之后的焦点变化不再算一次“重新显示”。
        assert_eq!(state.show(t0 + Duration::from_secs(800)), None);
    }

    #[test]
    fn macos_tray_template_icon_is_44x44_monochrome_with_transparent_margin() {
        let icon = macos_tray_template_icon();
        assert_eq!(icon.width(), 44);
        assert_eq!(icon.height(), 44);
        let rgba = icon.rgba();
        assert_eq!(rgba.len(), 44 * 44 * 4);
        assert_transparent_outer_border(&icon, "tray-macos-template");

        // 模板图标有效像素必须为纯黑单色（仅靠 alpha 表达轮廓，交给 macOS 自动反色）。
        let mut opaque_pixels = 0usize;
        for px in rgba.as_chunks::<4>().0 {
            if px[3] > 0 {
                assert_eq!(px[0], 0, "template red channel must be 0");
                assert_eq!(px[1], 0, "template green channel must be 0");
                assert_eq!(px[2], 0, "template blue channel must be 0");
                if px[3] == 255 {
                    opaque_pixels += 1;
                }
            }
        }
        assert!(
            opaque_pixels > 200,
            "expected visible opaque glyph pixels, got {opaque_pixels}"
        );
        assert!(
            count_center_visible_pixels(&icon) > 100,
            "expected non-empty center silhouette for macOS template icon"
        );
    }

    #[test]
    fn windows_taskbar_icons_decode_with_transparent_margin_and_correct_polarity() {
        let light_taskbar = windows_light_taskbar_tray_icon();
        let dark_taskbar = windows_dark_taskbar_tray_icon();

        for (label, icon) in [
            ("tray-windows-light-taskbar", &light_taskbar),
            ("tray-windows-dark-taskbar", &dark_taskbar),
        ] {
            assert_eq!(icon.width(), 32, "{label} width");
            assert_eq!(icon.height(), 32, "{label} height");
            assert_eq!(icon.rgba().len(), 32 * 32 * 4, "{label} rgba byte length");
            assert_transparent_outer_border(icon, label);
            assert!(
                count_center_visible_pixels(icon) > 50,
                "{label} center region must be non-empty"
            );
        }

        // 浅色任务栏图标必须为深色像素（#111111），深色任务栏图标必须为亮色像素（#FFFFFF）。
        let light_lum = average_visible_luminance(&light_taskbar);
        let dark_lum = average_visible_luminance(&dark_taskbar);
        assert!(
            light_lum < 32.0,
            "light-taskbar tray icon should use dark strokes, got luminance {light_lum:.1}"
        );
        assert!(
            dark_lum > 240.0,
            "dark-taskbar tray icon should use bright white strokes, got luminance {dark_lum:.1}"
        );

        // 两套 Windows 图标必须源自同一份几何轮廓（alpha 通道逐像素一致）。
        let light_alphas: Vec<u8> = light_taskbar
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| p[3])
            .collect();
        let dark_alphas: Vec<u8> = dark_taskbar
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|p| p[3])
            .collect();
        assert_eq!(light_alphas, dark_alphas);
    }

    #[test]
    fn maps_windows_system_uses_light_theme_registry_values() {
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(1)),
            WindowsTaskbarTheme::Light
        );
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(0)),
            WindowsTaskbarTheme::Dark
        );
        assert_eq!(
            windows_taskbar_theme_from_registry_value(None),
            WindowsTaskbarTheme::Dark
        );
        // 非 0/1 异常值安全回退深色任务栏默认项。
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(2)),
            WindowsTaskbarTheme::Dark
        );
        assert_eq!(
            windows_taskbar_theme_from_registry_value(Some(u32::MAX)),
            WindowsTaskbarTheme::Dark
        );

        assert!(
            average_visible_luminance(&windows_tray_icon_for_theme(WindowsTaskbarTheme::Light))
                < 32.0
        );
        assert!(
            average_visible_luminance(&windows_tray_icon_for_theme(WindowsTaskbarTheme::Dark))
                > 240.0
        );
    }

    #[test]
    fn linux_tray_icon_decodes_as_transparent_high_contrast_pyramid() {
        let icon = linux_tray_icon();
        assert_eq!(icon.width(), 32);
        assert_eq!(icon.height(), 32);
        assert_transparent_outer_border(&icon, "linux-tray");
        assert!(count_center_visible_pixels(&icon) > 50);
        assert!(average_visible_luminance(&icon) > 240.0);
    }
}
