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

/// 诊断日志里托盘事件的简短写法（F-19 诊断包）。
fn describe_tray_event(event: &TrayIconEvent) -> String {
    match event {
        TrayIconEvent::Click {
            button,
            button_state,
            ..
        } => format!("Click({button:?},{button_state:?})"),
        TrayIconEvent::DoubleClick { button, .. } => format!("DoubleClick({button:?})"),
        TrayIconEvent::Enter { .. } => "Enter".to_string(),
        TrayIconEvent::Move { .. } => "Move".to_string(),
        TrayIconEvent::Leave { .. } => "Leave".to_string(),
        _ => "Other".to_string(),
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
        .on_menu_event(|app, event| {
            let action = action_for_menu_id(event.id().as_ref());
            crate::diag::event(
                "tray_menu_event",
                format!(
                    "id={:?} action={action:?} hidden_to_tray={}",
                    event.id().as_ref(),
                    main_window_hidden_to_tray()
                ),
            );
            match action {
                Some(TrayMenuAction::OpenMainWindow) => show_main_window(app),
                Some(TrayMenuAction::Quit) => app.exit(0),
                None => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            let opens = tray_event_should_open_main(&event);
            // 鼠标划过图标的 Move 事件太多，不记。
            if !matches!(event, TrayIconEvent::Move { .. }) {
                crate::diag::event(
                    "tray_icon_event",
                    format!(
                        "event={} opens_main={opens} hidden_to_tray={}",
                        describe_tray_event(&event),
                        main_window_hidden_to_tray()
                    ),
                );
            }
            if opens {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    } else {
        log::warn!("No default window icon available for system tray");
    }

    builder.build(app)?;
    Ok(())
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
    crate::diag::event(
        "main_window_shown_event",
        format!("hidden_for_ms={}", payload.hidden_for_ms),
    );
    if let Err(err) = app.emit(MAIN_WINDOW_SHOWN_EVENT, payload) {
        log::warn!("Failed to emit {}: {}", MAIN_WINDOW_SHOWN_EVENT, err);
    }
}

pub fn hide_main_window_to_tray<R: Runtime>(window: &Window<R>) {
    crate::diag::event("hide_to_tray_begin", "");
    let hidden = window.hide();
    crate::diag::event("hide_to_tray_end", format!("result={hidden:?}"));
    if let Err(err) = hidden {
        log::warn!("Failed to hide main window to tray: {}", err);
    } else {
        if let Ok(mut state) = HIDDEN_TO_TRAY.lock() {
            state.hide(Instant::now());
        }
        log::info!("Main window hidden to system tray");
    }
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    let t0 = Instant::now();
    crate::diag::event(
        "show_main_begin",
        format!("hidden_to_tray={}", main_window_hidden_to_tray()),
    );
    let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        crate::diag::event("show_main_end", "result=window_not_found");
        log::warn!("Main window not found while restoring from tray");
        return;
    };

    let unminimized = window.unminimize();
    if let Err(err) = &unminimized {
        log::debug!(
            "Failed to unminimize main window while restoring from tray: {}",
            err
        );
    }
    let shown = window.show();
    if let Err(err) = &shown {
        crate::diag::event(
            "show_main_end",
            format!(
                "result=show_failed unminimize={unminimized:?} show={shown:?} ms={}",
                t0.elapsed().as_millis()
            ),
        );
        log::warn!("Failed to show main window from tray: {}", err);
        return;
    }
    let focused = window.set_focus();
    if let Err(err) = &focused {
        log::debug!("Failed to focus main window after tray restore: {}", err);
    }
    note_main_window_shown(app);
    crate::diag::event(
        "show_main_end",
        format!(
            "result=ok unminimize={unminimized:?} show={shown:?} set_focus={focused:?} ms={}",
            t0.elapsed().as_millis()
        ),
    );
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
}
