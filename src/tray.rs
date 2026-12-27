//! System tray integration for the desktop app.
//!
//! Closing the main window should keep the managed runtime alive. The tray is
//! the visible affordance for bringing the UI back or explicitly quitting the
//! whole desktop runtime.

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

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .icon(macos_tray_template_icon())
            .icon_as_template(true);
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(icon) = app.default_window_icon().cloned() {
            builder = builder.icon(icon);
        } else {
            log::warn!("No default window icon available for system tray");
        }
    }

    builder.build(app)?;
    Ok(())
}

/// macOS 菜单栏专用单色透明模板图标（44×44 `@2x`，18pt 视觉框）。
/// 配合 `.icon_as_template(true)` 由 macOS 原生按浅/深状态栏自动反色，
/// 避免直接复用白底 App 图标导致状态栏出现突兀白块。
#[cfg(target_os = "macos")]
fn macos_tray_template_icon() -> tauri::image::Image<'static> {
    tauri::include_image!("icons/tray-macos-template.png")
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

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_tray_template_icon_is_44x44_monochrome_with_transparent_margin() {
        let icon = macos_tray_template_icon();
        assert_eq!(icon.width(), 44);
        assert_eq!(icon.height(), 44);
        let rgba = icon.rgba();
        assert_eq!(rgba.len(), 44 * 44 * 4);
        // 四个外角必须完全透明（无不透明白底方块）。
        for (x, y) in [(0usize, 0usize), (43, 0), (0, 43), (43, 43)] {
            let offset = (y * 44 + x) * 4;
            assert_eq!(rgba[offset + 3], 0, "corner ({x}, {y}) must be transparent");
        }
        // 模板图标有效像素必须为纯黑单色（仅靠 alpha 表达轮廓，交给 macOS 自动反色）。
        let mut opaque_pixels = 0usize;
        for px in rgba.chunks_exact(4) {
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
    }
}
