// Desktop notification command (issue #194).
//
// 用户切到别的应用后，任务完成或卡在权限确认弹窗时毫无感知。`desktop_notify`
// 在一次 IPC 内原子完成「前台判定 → 系统通知（macOS 通知中心 / Windows
// toast，可带系统原生提示音）→ 请求窗口注意力（macOS dock 弹跳 / Windows
// 任务栏闪烁）」。
//
// 前台判定放在 Rust 侧：托盘隐藏 / 最小化时 webview 的 document.hasFocus()
// 不可靠，而 window.is_focused() 是权威信号；同时避免「前端查焦点 → 发通知」
// 之间的时间窗。
//
// 系统通知发送失败（例如 macOS 用户拒绝了通知授权）不算命令错误——写进
// 结果的 `error` 字段，前端据此回退到 WebAudio 提示音，绝不打断聊天主流程。
//
// 点击通知（#660）：Windows 上 tauri-plugin-notification 只 show()，不暴露
// toast 的点击回调，点了等于没点。这里在 Windows 改用底层
// tauri-winrt-notification 的 Toast 并注册 on_activated：唤回主窗口（托盘
// 隐藏 / 最小化都适用），再发 `desktop-notification-activated` 事件让前端切到
// 通知对应的会话。macOS / Linux 仍走插件。

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, UserAttentionType};
#[cfg(not(windows))]
use tauri_plugin_notification::NotificationExt;

use crate::error::AppError;
use crate::tray::MAIN_WINDOW_LABEL;

const MAX_TITLE_CHARS: usize = 120;
const MAX_BODY_CHARS: usize = 300;
const MAX_SESSION_ID_CHARS: usize = 200;

/// 点击系统通知后发给前端的事件，载荷见 [`NotificationActivation`]。
pub const NOTIFICATION_ACTIVATED_EVENT: &str = "desktop-notification-activated";

/// 直接从 cargo target 目录运行时没有安装注册过的 AUMID，Windows 不显示用应用
/// identifier 发的 toast；沿用插件（notify-rust）的做法借用 PowerShell 的 AUMID。
const POWERSHELL_APP_ID: &str =
    "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotifyInput {
    /// "approval" | "complete" | "error" | "cron" | "kanban" | "test"
    pub kind: String,
    pub title: String,
    pub body: String,
    /// 设置「系统通知」开关；关闭时仍可请求窗口注意力。
    pub show_system_notification: bool,
    /// 设置「提示音」开关：系统通知自带的原生声音。
    pub with_sound: bool,
    /// 设置「仅窗口在后台时通知」；测试按钮传 false 以便前台也能看到效果。
    pub respect_focus: bool,
    pub request_attention: bool,
    /// 通知对应的会话（持久化 id）。点击通知后前端据此切到该会话。
    #[serde(default)]
    pub session_id: Option<String>,
    /// 通知对应的定时任务（`档案:任务 id`）。点击通知后前端据此打开它的结果。
    #[serde(default)]
    pub cron_job: Option<String>,
    /// 回合完成/出错通知对应的网关会话 id（事件里的 session_id）。窗口收在托盘里时
    /// Rust 可能已经替页面发过这条（见 `turn_notify`），据此去重。
    #[serde(default)]
    pub gateway_session_id: Option<String>,
    /// 看板提醒对应的事件（`<看板>#<事件 id>`）。窗口收在托盘里时 Rust 可能已经替页面
    /// 发过这条（见 `kanban_notify`），据此去重。
    #[serde(default)]
    pub kanban_event: Option<String>,
}

/// 点击通知时随 [`NOTIFICATION_ACTIVATED_EVENT`] 发给前端的载荷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationActivation {
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cron_job: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopNotifyResult {
    /// 系统通知已实际发出。
    pub delivered: bool,
    /// 调用时主窗口是否在前台（前端据此决定要不要补播提示音）。
    pub focused: bool,
    pub attention_requested: bool,
    /// 系统通知发送失败的原因（非致命，不走 Err）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// 窗口收在托盘里时 Rust 已经替页面发过这一回合的通知，这次没有再弹。
    /// 前端据此也不补播提示音。
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub duplicate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NotifyKind {
    Approval,
    Complete,
    Error,
    Cron,
    /// 看板任务完成 / 受阻 / 失败（点击后打开看板）。
    Kanban,
    /// 后台守护状态提醒（点击后打开「后台服务」页）。
    Background,
    Test,
}

fn parse_kind(kind: &str) -> Option<NotifyKind> {
    match kind {
        "approval" => Some(NotifyKind::Approval),
        "complete" => Some(NotifyKind::Complete),
        "error" => Some(NotifyKind::Error),
        "cron" => Some(NotifyKind::Cron),
        "kanban" => Some(NotifyKind::Kanban),
        "background" => Some(NotifyKind::Background),
        "test" => Some(NotifyKind::Test),
        _ => None,
    }
}

fn kind_name(kind: NotifyKind) -> &'static str {
    match kind {
        NotifyKind::Approval => "approval",
        NotifyKind::Complete => "complete",
        NotifyKind::Error => "error",
        NotifyKind::Cron => "cron",
        NotifyKind::Kanban => "kanban",
        NotifyKind::Background => "background",
        NotifyKind::Test => "test",
    }
}

fn clean_id(id: Option<&str>) -> Option<String> {
    id.map(str::trim)
        .filter(|id| {
            !id.is_empty()
                && id.chars().count() <= MAX_SESSION_ID_CHARS
                && !id.chars().any(char::is_control)
        })
        .map(str::to_string)
}

fn activation_for(
    kind: NotifyKind,
    session_id: Option<&str>,
    cron_job: Option<&str>,
) -> NotificationActivation {
    NotificationActivation {
        kind: kind_name(kind),
        session_id: clean_id(session_id),
        cron_job: clean_id(cron_job),
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn toast_app_id(exe_dir: Option<&str>, identifier: &str) -> String {
    let uninstalled = exe_dir.is_some_and(|dir| {
        let dir = dir.replace('\\', "/");
        let dir = dir.trim_end_matches('/');
        dir.ends_with("/target/debug") || dir.ends_with("/target/release")
    });
    if uninstalled {
        POWERSHELL_APP_ID.to_string()
    } else {
        identifier.to_string()
    }
}

/// 点击通知：唤回主窗口，再让前端切到通知对应的会话。toast 回调跑在系统
/// 线程上，窗口操作统一切回主线程。
pub fn activate_from_notification<R: Runtime>(
    app: &AppHandle<R>,
    activation: NotificationActivation,
) {
    let handle = app.clone();
    let scheduled = app.run_on_main_thread(move || {
        crate::tray::show_main_window(&handle);
        if let Err(err) = handle.emit(NOTIFICATION_ACTIVATED_EVENT, &activation) {
            log::warn!("Failed to emit notification activation: {}", err);
        }
    });
    if let Err(err) = scheduled {
        log::warn!("Failed to schedule notification activation: {}", err);
    }
}

#[cfg(windows)]
fn show_system_notification(
    app: &AppHandle,
    title: &str,
    body: &str,
    with_sound: bool,
    activation: NotificationActivation,
) -> Result<(), String> {
    use tauri_winrt_notification::{Duration, Sound, Toast};

    let exe_dir = tauri::utils::platform::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.display().to_string()));
    let app_id = toast_app_id(exe_dir.as_deref(), &app.config().identifier);
    let handle = app.clone();
    // 与插件（notify-rust）在 Windows 上生成的 toast 一致，只多一个点击回调。
    Toast::new(&app_id)
        .title(title)
        .text1("")
        .text2(body)
        .sound(if with_sound {
            Some(Sound::Default)
        } else {
            None
        })
        .duration(Duration::Short)
        .on_activated(move |_action| {
            activate_from_notification(&handle, activation.clone());
            Ok(())
        })
        .show()
        .map_err(|err| format!("{err:?}"))
}

#[cfg(not(windows))]
fn show_system_notification(
    app: &AppHandle,
    title: &str,
    body: &str,
    with_sound: bool,
    _activation: NotificationActivation,
) -> Result<(), String> {
    let mut builder = app.notification().builder().title(title).body(body);
    if with_sound {
        builder = builder.sound(system_sound_name());
    }
    builder.show().map_err(|err| err.to_string())
}

/// 权限确认会阻塞任务，用 Critical（macOS dock 持续弹跳 / Windows 任务栏持续
/// 闪烁直到用户回来）；其余场景 Informational 提醒一次即可。
fn attention_type(kind: NotifyKind) -> UserAttentionType {
    match kind {
        NotifyKind::Approval => UserAttentionType::Critical,
        _ => UserAttentionType::Informational,
    }
}

/// 去掉控制字符并按 char 截断（多字节字符不会被截半）。
fn sanitize_text(input: &str, max_chars: usize) -> String {
    let cleaned: String = input
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

fn is_foreground(focused: bool, minimized: bool, visible: bool) -> bool {
    focused && !minimized && visible
}

fn should_suppress(respect_focus: bool, foreground: bool) -> bool {
    respect_focus && foreground
}

#[cfg_attr(windows, allow(dead_code))]
fn system_sound_name() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "Glass"
    }
    #[cfg(not(target_os = "macos"))]
    {
        "Default"
    }
}

// async + spawn_blocking：同步 command 在主线程上执行，而 `builder.show()`
// 是阻塞的系统调用（Linux 上经 zbus 走同步 D-Bus 往返），通知系统卡顿时会
// 冻结整个 UI；挪到阻塞线程池后主线程和 async runtime 都不受影响。
#[tauri::command]
pub async fn desktop_notify(
    app: AppHandle,
    input: DesktopNotifyInput,
) -> Result<DesktopNotifyResult, AppError> {
    let kind = parse_kind(&input.kind)
        .ok_or_else(|| AppError::InvalidRequest(format!("unknown notify kind: {}", input.kind)))?;
    let title = sanitize_text(&input.title, MAX_TITLE_CHARS);
    if title.is_empty() {
        return Err(AppError::InvalidRequest(
            "notify title must not be empty".to_string(),
        ));
    }
    let body = sanitize_text(&input.body, MAX_BODY_CHARS);

    if matches!(kind, NotifyKind::Complete | NotifyKind::Error) {
        if let Some(gateway_session_id) = clean_id(input.gateway_session_id.as_deref()) {
            let duplicate = crate::turn_notify::watch()
                .lock()
                .map(|mut watch| {
                    watch.page_notified(&gateway_session_id, std::time::Instant::now())
                })
                .unwrap_or(false);
            if duplicate {
                return Ok(DesktopNotifyResult {
                    delivered: false,
                    focused: false,
                    attention_requested: false,
                    error: None,
                    duplicate: true,
                });
            }
        }
    }

    if kind == NotifyKind::Kanban {
        if let Some(key) = clean_id(input.kanban_event.as_deref()) {
            let duplicate = crate::kanban_notify::watch()
                .lock()
                .map(|mut watch| watch.page_notified(&key, std::time::Instant::now()))
                .unwrap_or(false);
            if duplicate {
                return Ok(DesktopNotifyResult {
                    delivered: false,
                    focused: false,
                    attention_requested: false,
                    error: None,
                    duplicate: true,
                });
            }
        }
    }

    tauri::async_runtime::spawn_blocking(move || notify_blocking(&app, kind, &title, &body, &input))
        .await
        .map_err(|e| AppError::Internal(format!("desktop_notify task failed: {e}")))
}

fn notify_blocking(
    app: &AppHandle,
    kind: NotifyKind,
    title: &str,
    body: &str,
    input: &DesktopNotifyInput,
) -> DesktopNotifyResult {
    let window = app.get_webview_window(MAIN_WINDOW_LABEL);
    let foreground = window
        .as_ref()
        .map(|w| {
            // On a Tauri query error, bias every signal toward "not
            // foreground" so an uncertain window state still delivers the
            // notification: missing an approval prompt is the failure this
            // feature exists to prevent, a redundant toast is harmless.
            is_foreground(
                w.is_focused().unwrap_or(false),
                w.is_minimized().unwrap_or(true),
                w.is_visible().unwrap_or(false),
            )
        })
        .unwrap_or(false);

    if should_suppress(input.respect_focus, foreground) {
        return DesktopNotifyResult {
            delivered: false,
            focused: foreground,
            attention_requested: false,
            error: None,
            duplicate: false,
        };
    }

    let mut delivered = false;
    let mut error = None;
    if input.show_system_notification {
        let activation =
            activation_for(kind, input.session_id.as_deref(), input.cron_job.as_deref());
        match show_system_notification(app, title, body, input.with_sound, activation) {
            Ok(()) => delivered = true,
            Err(err) => {
                log::warn!("System notification failed: {}", err);
                error = Some(err);
            }
        }
    }

    let mut attention_requested = false;
    if input.request_attention && !foreground {
        if let Some(window) = window.as_ref() {
            match window.request_user_attention(Some(attention_type(kind))) {
                Ok(()) => attention_requested = true,
                Err(err) => log::debug!("request_user_attention failed: {}", err),
            }
        }
    }

    DesktopNotifyResult {
        delivered,
        focused: foreground,
        attention_requested,
        error,
        duplicate: false,
    }
}

/// 窗口收在托盘里、页面没在宽限期内发出回合完成通知时，由中继直接发（F-19）。
/// 开关和页面一致：读界面设置里的「系统通知」「回复完成时」「提示音」。
/// 「系统通知」关掉时不发：页面那边是用提示音兜底，Rust 这里播不了。
pub fn notify_finished_turn_from_relay(
    app: &AppHandle,
    finished: crate::turn_notify::FinishedTurn,
) {
    use crate::turn_notify::{notify_flag, FinishedKind};

    let hermes_home = match app.state::<crate::state::AppState>().inner.lock() {
        Ok(inner) => inner.hermes_home.clone(),
        Err(_) => return,
    };
    let flag = |key: &str| {
        notify_flag(
            crate::ui_store::kv_value(&hermes_home, key)
                .ok()
                .flatten()
                .as_ref(),
        )
    };
    if !flag("hermes.notify-system") || !flag("hermes.notify-on-complete") {
        return;
    }
    let with_sound = flag("hermes.notify-sound");
    let kind = match finished.kind {
        FinishedKind::Complete => NotifyKind::Complete,
        FinishedKind::Error => NotifyKind::Error,
    };
    let title = sanitize_text(&finished.title, MAX_TITLE_CHARS);
    let body = sanitize_text(&finished.body, MAX_BODY_CHARS);
    let activation = activation_for(kind, Some(&finished.session_id), None);
    match show_system_notification(app, &title, &body, with_sound, activation) {
        Ok(()) => log::info!(
            "Turn {} notification sent natively while the window is in the tray",
            finished.kind.as_str()
        ),
        Err(err) => log::warn!("Native turn notification failed: {}", err),
    }
}

/// 窗口收在托盘里、页面没在宽限期内发出看板提醒时，由事件流中继直接发（同 F-19）。
/// 开关和看板页一致：只看「系统通知」「提示音」；「系统通知」关掉时不发。
pub fn notify_kanban_event_from_relay(app: &AppHandle, title: &str, body: &str) {
    use crate::turn_notify::notify_flag;

    let hermes_home = match app.state::<crate::state::AppState>().inner.lock() {
        Ok(inner) => inner.hermes_home.clone(),
        Err(_) => return,
    };
    let flag = |key: &str| {
        notify_flag(
            crate::ui_store::kv_value(&hermes_home, key)
                .ok()
                .flatten()
                .as_ref(),
        )
    };
    if !flag("hermes.notify-system") {
        return;
    }
    let with_sound = flag("hermes.notify-sound");
    let title = sanitize_text(title, MAX_TITLE_CHARS);
    let body = sanitize_text(body, MAX_BODY_CHARS);
    let activation = activation_for(NotifyKind::Kanban, None, None);
    match show_system_notification(app, &title, &body, with_sound, activation) {
        Ok(()) => log::info!("Kanban notification sent natively while the window is in the tray"),
        Err(err) => log::warn!("Native kanban notification failed: {}", err),
    }
}

/// Non-blocking high-signal background daemon notification (first close-to-tray
/// hint, macOS `⌘Q` menu bar hint, watchdog paused alert, supervisor crash-loop
/// alert). Runs on the blocking pool so it never stalls the UI/event loop.
pub fn notify_background_system(app: &AppHandle, title: &str, body: &str, with_sound: bool) {
    let app = app.clone();
    let title = sanitize_text(title, MAX_TITLE_CHARS);
    let body = sanitize_text(body, MAX_BODY_CHARS);
    if title.is_empty() {
        return;
    }
    tauri::async_runtime::spawn_blocking(move || {
        let activation = activation_for(NotifyKind::Background, None, None);
        if let Err(err) = show_system_notification(&app, &title, &body, with_sound, activation) {
            log::debug!("Background system notification failed: {err}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn parse_kind_accepts_known_kinds() {
        assert_eq!(parse_kind("approval"), Some(NotifyKind::Approval));
        assert_eq!(parse_kind("complete"), Some(NotifyKind::Complete));
        assert_eq!(parse_kind("error"), Some(NotifyKind::Error));
        assert_eq!(parse_kind("cron"), Some(NotifyKind::Cron));
        assert_eq!(parse_kind("kanban"), Some(NotifyKind::Kanban));
        assert_eq!(kind_name(NotifyKind::Kanban), "kanban");
        assert_eq!(parse_kind("test"), Some(NotifyKind::Test));
    }

    #[test]
    fn parse_kind_rejects_unknown_kinds() {
        assert_eq!(parse_kind(""), None);
        assert_eq!(parse_kind("Approval"), None);
        assert_eq!(parse_kind("warn"), None);
    }

    #[test]
    fn approval_uses_critical_attention_others_informational() {
        assert!(matches!(
            attention_type(NotifyKind::Approval),
            UserAttentionType::Critical
        ));
        assert!(matches!(
            attention_type(NotifyKind::Complete),
            UserAttentionType::Informational
        ));
        assert!(matches!(
            attention_type(NotifyKind::Error),
            UserAttentionType::Informational
        ));
        assert!(matches!(
            attention_type(NotifyKind::Test),
            UserAttentionType::Informational
        ));
    }

    #[test]
    fn sanitize_text_strips_control_chars_and_trims() {
        assert_eq!(
            sanitize_text("  hello\nworld\t!\u{0007} ", 100),
            "hello world !"
        );
    }

    #[test]
    fn sanitize_text_truncates_by_chars_not_bytes() {
        // 5 个中文字符截到 4：保留 3 个 + 省略号，不会在多字节边界 panic。
        assert_eq!(sanitize_text("一二三四五", 4), "一二三…");
        assert_eq!(sanitize_text("一二三四", 4), "一二三四");
    }

    #[test]
    fn sanitize_text_empty_input_stays_empty() {
        assert_eq!(sanitize_text("   \n\t  ", 10), "");
    }

    #[test]
    fn is_foreground_truth_table() {
        // Exhaustive: only (focused, !minimized, visible) is foreground.
        assert!(is_foreground(true, false, true));
        assert!(!is_foreground(false, false, true));
        assert!(!is_foreground(true, true, true));
        assert!(!is_foreground(true, false, false));
        assert!(!is_foreground(false, true, false));
        assert!(!is_foreground(true, true, false));
        assert!(!is_foreground(false, true, true));
        assert!(!is_foreground(false, false, false));
    }

    #[test]
    fn should_suppress_only_when_respecting_focus_in_foreground() {
        assert!(should_suppress(true, true));
        assert!(!should_suppress(true, false));
        assert!(!should_suppress(false, true));
        assert!(!should_suppress(false, false));
    }

    #[test]
    fn system_sound_name_matches_platform() {
        #[cfg(target_os = "macos")]
        assert_eq!(system_sound_name(), "Glass");
        #[cfg(not(target_os = "macos"))]
        assert_eq!(system_sound_name(), "Default");
    }

    #[test]
    fn input_deserializes_from_camel_case() {
        let input: DesktopNotifyInput = serde_json::from_value(serde_json::json!({
            "kind": "approval",
            "title": "需要权限确认",
            "body": "rm -rf build",
            "showSystemNotification": true,
            "withSound": true,
            "respectFocus": true,
            "requestAttention": true,
        }))
        .unwrap();
        assert_eq!(input.kind, "approval");
        assert!(input.show_system_notification);
        assert!(input.with_sound);
        assert!(input.respect_focus);
        assert!(input.request_attention);
    }

    #[test]
    fn input_session_id_is_optional() {
        let base = serde_json::json!({
            "kind": "test",
            "title": "t",
            "body": "",
            "showSystemNotification": true,
            "withSound": false,
            "respectFocus": false,
            "requestAttention": false,
        });
        let input: DesktopNotifyInput = serde_json::from_value(base.clone()).unwrap();
        assert_eq!(input.session_id, None);

        let mut with_session = base;
        with_session["sessionId"] = serde_json::json!("20261206_101500_abcd");
        let input: DesktopNotifyInput = serde_json::from_value(with_session).unwrap();
        assert_eq!(input.session_id.as_deref(), Some("20261206_101500_abcd"));
    }

    #[test]
    fn cron_notification_carries_its_job() {
        assert_eq!(
            serde_json::to_value(activation_for(
                NotifyKind::Cron,
                None,
                Some("default:a7fe92254b68")
            ))
            .unwrap(),
            serde_json::json!({ "kind": "cron", "cronJob": "default:a7fe92254b68" })
        );
    }

    #[test]
    fn activation_carries_kind_and_clean_session_id() {
        assert_eq!(
            serde_json::to_value(activation_for(NotifyKind::Approval, Some(" s-1 "), None))
                .unwrap(),
            serde_json::json!({ "kind": "approval", "sessionId": "s-1" })
        );
        assert_eq!(
            serde_json::to_value(activation_for(NotifyKind::Complete, None, None)).unwrap(),
            serde_json::json!({ "kind": "complete" })
        );
        assert_eq!(
            activation_for(NotifyKind::Error, Some("   "), None).session_id,
            None
        );
        assert_eq!(
            activation_for(NotifyKind::Error, Some("a\nb"), None).session_id,
            None
        );
        let long = "x".repeat(MAX_SESSION_ID_CHARS + 1);
        assert_eq!(
            activation_for(NotifyKind::Test, Some(&long), None).session_id,
            None
        );
    }

    #[test]
    fn toast_app_id_uses_identifier_when_installed() {
        let id = "com.hermes.agent.cn.desktop";
        assert_eq!(toast_app_id(Some("C:\\Program Files\\Hermes"), id), id);
        assert_eq!(toast_app_id(Some("E:\\HermesAgent-Desktop"), id), id);
        assert_eq!(toast_app_id(None, id), id);
    }

    #[test]
    fn toast_app_id_borrows_powershell_when_run_from_target_dir() {
        let id = "com.hermes.agent.cn.desktop";
        for dir in [
            "C:\\src\\desktop\\target\\debug",
            "C:\\src\\desktop\\target\\release\\",
            "/home/u/desktop/target/release",
        ] {
            assert_eq!(toast_app_id(Some(dir), id), POWERSHELL_APP_ID, "{dir}");
        }
    }

    #[test]
    fn result_serializes_to_camel_case_and_skips_empty_error() {
        let ok = DesktopNotifyResult {
            delivered: true,
            focused: false,
            attention_requested: true,
            error: None,
            duplicate: false,
        };
        assert_eq!(
            serde_json::to_value(&ok).unwrap(),
            serde_json::json!({
                "delivered": true,
                "focused": false,
                "attentionRequested": true,
            })
        );

        let failed = DesktopNotifyResult {
            delivered: false,
            focused: false,
            attention_requested: false,
            error: Some("denied".to_string()),
            duplicate: false,
        };
        assert_eq!(
            serde_json::to_value(&failed).unwrap()["error"],
            serde_json::json!("denied")
        );

        let duplicate = DesktopNotifyResult {
            delivered: false,
            focused: false,
            attention_requested: false,
            error: None,
            duplicate: true,
        };
        assert_eq!(
            serde_json::to_value(&duplicate).unwrap()["duplicate"],
            serde_json::json!(true)
        );
    }

    #[test]
    fn input_accepts_optional_gateway_session_id() {
        let input: DesktopNotifyInput = serde_json::from_value(serde_json::json!({
            "kind": "complete",
            "title": "回复完成",
            "body": "hi",
            "showSystemNotification": true,
            "withSound": true,
            "respectFocus": true,
            "requestAttention": true,
            "sessionId": "20261219_205536_274ade",
            "gatewaySessionId": "274ade01",
        }))
        .unwrap();
        assert_eq!(input.gateway_session_id.as_deref(), Some("274ade01"));
        let legacy: DesktopNotifyInput = serde_json::from_value(serde_json::json!({
            "kind": "complete",
            "title": "t",
            "body": "b",
            "showSystemNotification": true,
            "withSound": false,
            "respectFocus": true,
            "requestAttention": false,
        }))
        .unwrap();
        assert_eq!(legacy.gateway_session_id, None);
    }
}
