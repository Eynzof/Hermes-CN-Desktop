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

/// 临时免打扰截止时间戳（Unix 毫秒，0 或缺失表示关闭），由前端同步至 `ui_store`。
pub const KV_NOTIFY_DND_UNTIL: &str = "hermes.notify-dnd-until";
/// 投屏隐私脱敏开关（布尔 / `"true"` / `"1"`），由前端同步至 `ui_store`。
pub const KV_NOTIFY_PRIVACY: &str = "hermes.notify-privacy";
/// 前端联合控制对象键（`{ dndUntil, dndPreset, privacyMode }`），作兼容回退读取。
pub const KV_NOTIFICATION_CONTROLS: &str = "hermes.notification-controls.v1";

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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
struct RelayNotifyControls {
    dnd_until_ms: Option<i64>,
    privacy_mode: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PreparedRelayNotification {
    kind: NotifyKind,
    title: String,
    body: String,
    with_sound: bool,
    activation: NotificationActivation,
}

fn current_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn parse_dnd_until_ms(value: &serde_json::Value) -> Option<i64> {
    match value {
        serde_json::Value::Number(n) => {
            let ms = n
                .as_i64()
                .or_else(|| n.as_u64().and_then(|u| i64::try_from(u).ok()))
                .or_else(|| n.as_f64().filter(|f| f.is_finite()).map(|f| f as i64))?;
            (ms > 0).then_some(ms)
        }
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            let ms = trimmed.parse::<i64>().ok().or_else(|| {
                trimmed
                    .parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite())
                    .map(|f| f as i64)
            })?;
            (ms > 0).then_some(ms)
        }
        _ => None,
    }
}

fn parse_privacy_flag(value: &serde_json::Value) -> Option<bool> {
    match value {
        serde_json::Value::Bool(b) => Some(*b),
        serde_json::Value::Null => Some(false),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i != 0)
            } else {
                n.as_u64().map(|u| u != 0)
            }
        }
        serde_json::Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "on" => Some(true),
            "false" | "0" | "no" | "off" | "" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn parse_controls_object(value: &serde_json::Value) -> Option<(Option<i64>, Option<bool>)> {
    let owned;
    let map = match value {
        serde_json::Value::Object(map) => map,
        serde_json::Value::String(raw) => {
            owned = serde_json::from_str::<serde_json::Value>(raw).ok()?;
            owned.as_object()?
        }
        _ => return None,
    };
    let dnd_until = map.get("dndUntil").and_then(parse_dnd_until_ms);
    let privacy = map.get("privacyMode").and_then(parse_privacy_flag);
    Some((dnd_until, privacy))
}

fn read_relay_notify_controls(hermes_home: &str) -> RelayNotifyControls {
    let dedicated_dnd = crate::ui_store::kv_value(hermes_home, KV_NOTIFY_DND_UNTIL)
        .ok()
        .flatten();
    let dedicated_privacy = crate::ui_store::kv_value(hermes_home, KV_NOTIFY_PRIVACY)
        .ok()
        .flatten();

    let combined = if dedicated_dnd.is_none() || dedicated_privacy.is_none() {
        crate::ui_store::kv_value(hermes_home, KV_NOTIFICATION_CONTROLS)
            .ok()
            .flatten()
            .as_ref()
            .and_then(parse_controls_object)
    } else {
        None
    };

    let dnd_until_ms = match dedicated_dnd.as_ref() {
        Some(value) => parse_dnd_until_ms(value),
        None => combined.and_then(|(dnd, _)| dnd),
    };
    let privacy_mode = match dedicated_privacy.as_ref().and_then(parse_privacy_flag) {
        Some(enabled) => enabled,
        None => combined.and_then(|(_, privacy)| privacy).unwrap_or(false),
    };

    RelayNotifyControls {
        dnd_until_ms,
        privacy_mode,
    }
}

fn is_dnd_active(dnd_until_ms: Option<i64>, now_ms: i64) -> bool {
    dnd_until_ms.is_some_and(|until| until > now_ms)
}

/// 投屏隐私脱敏文案（与前端 `web/src/lib/notification-dnd.ts::redactNotificationCopy` 对齐）。
fn redact_notification_copy(
    kind: NotifyKind,
    title: &str,
    body: &str,
    privacy_mode: bool,
) -> (String, String) {
    if !privacy_mode {
        return (title.to_string(), body.to_string());
    }
    match kind {
        NotifyKind::Approval => (
            "有待处理操作".to_string(),
            "已开启投屏脱敏，点击查看具体内容".to_string(),
        ),
        NotifyKind::Error | NotifyKind::Background => (
            "收到一条状态提醒".to_string(),
            "已开启投屏脱敏，点击查看详情".to_string(),
        ),
        NotifyKind::Complete | NotifyKind::Kanban | NotifyKind::Cron | NotifyKind::Test => (
            "收到一条新消息".to_string(),
            "已开启投屏脱敏，内容已隐藏".to_string(),
        ),
    }
}

fn prepare_finished_turn_relay_notification(
    hermes_home: &str,
    finished: &crate::turn_notify::FinishedTurn,
    now_ms: i64,
) -> Option<PreparedRelayNotification> {
    use crate::turn_notify::{notify_flag, FinishedKind};

    let flag = |key: &str| {
        notify_flag(
            crate::ui_store::kv_value(hermes_home, key)
                .ok()
                .flatten()
                .as_ref(),
        )
    };
    if !flag("hermes.notify-system") || !flag("hermes.notify-on-complete") {
        return None;
    }
    let controls = read_relay_notify_controls(hermes_home);
    if is_dnd_active(controls.dnd_until_ms, now_ms) {
        return None;
    }
    let with_sound = flag("hermes.notify-sound");
    let kind = match finished.kind {
        FinishedKind::Complete => NotifyKind::Complete,
        FinishedKind::Error => NotifyKind::Error,
    };
    let raw_title = sanitize_text(&finished.title, MAX_TITLE_CHARS);
    let raw_body = sanitize_text(&finished.body, MAX_BODY_CHARS);
    let (title, body) =
        redact_notification_copy(kind, &raw_title, &raw_body, controls.privacy_mode);
    let activation = activation_for(kind, Some(&finished.session_id), None);
    Some(PreparedRelayNotification {
        kind,
        title,
        body,
        with_sound,
        activation,
    })
}

fn prepare_kanban_relay_notification(
    hermes_home: &str,
    title: &str,
    body: &str,
    now_ms: i64,
) -> Option<PreparedRelayNotification> {
    use crate::turn_notify::notify_flag;

    let flag = |key: &str| {
        notify_flag(
            crate::ui_store::kv_value(hermes_home, key)
                .ok()
                .flatten()
                .as_ref(),
        )
    };
    if !flag("hermes.notify-system") {
        return None;
    }
    let controls = read_relay_notify_controls(hermes_home);
    if is_dnd_active(controls.dnd_until_ms, now_ms) {
        return None;
    }
    let with_sound = flag("hermes.notify-sound");
    let raw_title = sanitize_text(title, MAX_TITLE_CHARS);
    let raw_body = sanitize_text(body, MAX_BODY_CHARS);
    let (title, body) = redact_notification_copy(
        NotifyKind::Kanban,
        &raw_title,
        &raw_body,
        controls.privacy_mode,
    );
    let activation = activation_for(NotifyKind::Kanban, None, None);
    Some(PreparedRelayNotification {
        kind: NotifyKind::Kanban,
        title,
        body,
        with_sound,
        activation,
    })
}

fn prepare_background_system_notification(
    hermes_home: Option<&str>,
    title: &str,
    body: &str,
    with_sound: bool,
    now_ms: i64,
) -> Option<PreparedRelayNotification> {
    let raw_title = sanitize_text(title, MAX_TITLE_CHARS);
    let raw_body = sanitize_text(body, MAX_BODY_CHARS);
    if raw_title.is_empty() {
        return None;
    }
    let controls = hermes_home
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .map(read_relay_notify_controls)
        .unwrap_or_default();
    if is_dnd_active(controls.dnd_until_ms, now_ms) {
        return None;
    }
    let (title, body) = redact_notification_copy(
        NotifyKind::Background,
        &raw_title,
        &raw_body,
        controls.privacy_mode,
    );
    let activation = activation_for(NotifyKind::Background, None, None);
    Some(PreparedRelayNotification {
        kind: NotifyKind::Background,
        title,
        body,
        with_sound,
        activation,
    })
}

/// 窗口收在托盘里、页面没在宽限期内发出回合完成通知时，由中继直接发（F-19）。
/// 开关和页面一致：读界面设置里的「系统通知」「回复完成时」「提示音」，并遵守
/// 「临时免打扰」与「投屏隐私脱敏」。
/// 「系统通知」关掉时不发：页面那边是用提示音兜底，Rust 这里播不了。
pub fn notify_finished_turn_from_relay(
    app: &AppHandle,
    finished: crate::turn_notify::FinishedTurn,
) {
    let hermes_home = match app.state::<crate::state::AppState>().inner.lock() {
        Ok(inner) => inner.hermes_home.clone(),
        Err(_) => return,
    };
    let Some(prepared) =
        prepare_finished_turn_relay_notification(&hermes_home, &finished, current_unix_ms())
    else {
        return;
    };
    match show_system_notification(
        app,
        &prepared.title,
        &prepared.body,
        prepared.with_sound,
        prepared.activation,
    ) {
        Ok(()) => log::info!(
            "Turn {} notification sent natively while the window is in the tray",
            finished.kind.as_str()
        ),
        Err(err) => log::warn!("Native turn notification failed: {}", err),
    }
}

/// 窗口收在托盘里、页面没在宽限期内发出看板提醒时，由事件流中继直接发（同 F-19）。
/// 开关和看板页一致：读「系统通知」「提示音」，并遵守「临时免打扰」与「投屏隐私脱敏」。
pub fn notify_kanban_event_from_relay(app: &AppHandle, title: &str, body: &str) {
    let hermes_home = match app.state::<crate::state::AppState>().inner.lock() {
        Ok(inner) => inner.hermes_home.clone(),
        Err(_) => return,
    };
    let Some(prepared) =
        prepare_kanban_relay_notification(&hermes_home, title, body, current_unix_ms())
    else {
        return;
    };
    match show_system_notification(
        app,
        &prepared.title,
        &prepared.body,
        prepared.with_sound,
        prepared.activation,
    ) {
        Ok(()) => log::info!("Kanban notification sent natively while the window is in the tray"),
        Err(err) => log::warn!("Native kanban notification failed: {}", err),
    }
}

/// Non-blocking high-signal background daemon notification (first close-to-tray
/// hint, macOS `⌘Q` menu bar hint, watchdog paused alert, supervisor crash-loop
/// alert). Runs on the blocking pool so it never stalls the UI/event loop, and
/// obeys temporary DND & screen-share privacy redaction from `ui_store`.
pub fn notify_background_system(app: &AppHandle, title: &str, body: &str, with_sound: bool) {
    let app = app.clone();
    let title = title.to_string();
    let body = body.to_string();
    let hermes_home = app.try_state::<crate::state::AppState>().and_then(|state| {
        state
            .inner
            .lock()
            .ok()
            .map(|inner| inner.hermes_home.clone())
    });
    tauri::async_runtime::spawn_blocking(move || {
        let Some(prepared) = prepare_background_system_notification(
            hermes_home.as_deref(),
            &title,
            &body,
            with_sound,
            current_unix_ms(),
        ) else {
            return;
        };
        if let Err(err) = show_system_notification(
            &app,
            &prepared.title,
            &prepared.body,
            prepared.with_sound,
            prepared.activation,
        ) {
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

    fn set_test_kv(home: &str, key: &str, value: serde_json::Value) {
        crate::ui_store::set_kv(
            home,
            crate::ui_store::UiStoreSetKvInput {
                key: key.to_string(),
                value,
                profile: None,
            },
        )
        .unwrap();
    }

    fn sample_finished_turn(
        kind: crate::turn_notify::FinishedKind,
    ) -> crate::turn_notify::FinishedTurn {
        crate::turn_notify::FinishedTurn {
            session_id: "sess-secret-42".to_string(),
            kind,
            title: match kind {
                crate::turn_notify::FinishedKind::Complete => "回复完成".to_string(),
                crate::turn_notify::FinishedKind::Error => "回复出错".to_string(),
            },
            body: "QA-DEMO-741 机密财报合并脚本已跑完".to_string(),
            completed_at: std::time::Instant::now(),
        }
    }

    #[test]
    fn relay_suppresses_popup_and_chime_when_dnd_until_is_in_future_via_dedicated_keys() {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().to_string_lossy().to_string();
        let now_ms = 1_800_000_000_000_i64;
        set_test_kv(&home, "hermes.notify-system", serde_json::json!(true));
        set_test_kv(&home, "hermes.notify-on-complete", serde_json::json!(true));
        set_test_kv(&home, "hermes.notify-sound", serde_json::json!(true));
        set_test_kv(
            &home,
            KV_NOTIFY_DND_UNTIL,
            serde_json::json!(now_ms + 60_000),
        );

        let complete = sample_finished_turn(crate::turn_notify::FinishedKind::Complete);
        let err = sample_finished_turn(crate::turn_notify::FinishedKind::Error);

        assert_eq!(
            prepare_finished_turn_relay_notification(&home, &complete, now_ms),
            None
        );
        assert_eq!(
            prepare_finished_turn_relay_notification(&home, &err, now_ms),
            None
        );
        assert_eq!(
            prepare_kanban_relay_notification(&home, "看板任务完成", "QA-DEMO-741 board", now_ms),
            None
        );
        assert_eq!(
            prepare_background_system_notification(
                Some(&home),
                "内置内核已自动回滚恢复",
                "details",
                true,
                now_ms
            ),
            None
        );

        // Stringified Unix ms timestamp also suppresses DND cleanly.
        set_test_kv(
            &home,
            KV_NOTIFY_DND_UNTIL,
            serde_json::json!((now_ms + 30_000).to_string()),
        );
        assert_eq!(
            prepare_finished_turn_relay_notification(&home, &complete, now_ms),
            None
        );

        // Expired DND (<= now_ms) allows delivery again.
        assert!(
            prepare_finished_turn_relay_notification(&home, &complete, now_ms + 30_000).is_some()
        );
        assert!(
            prepare_kanban_relay_notification(&home, "看板", "完成", now_ms + 30_000).is_some()
        );
        assert!(prepare_background_system_notification(
            Some(&home),
            "提示",
            "正文",
            true,
            now_ms + 30_000
        )
        .is_some());
    }

    #[test]
    fn relay_redacts_title_and_body_when_privacy_mode_is_truthy() {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().to_string_lossy().to_string();
        let now_ms = 1_800_000_000_000_i64;
        set_test_kv(&home, "hermes.notify-system", serde_json::json!(true));
        set_test_kv(&home, "hermes.notify-on-complete", serde_json::json!(true));
        set_test_kv(&home, "hermes.notify-sound", serde_json::json!(true));

        let complete = sample_finished_turn(crate::turn_notify::FinishedKind::Complete);
        let err = sample_finished_turn(crate::turn_notify::FinishedKind::Error);

        for truthy in [
            serde_json::json!(true),
            serde_json::json!("true"),
            serde_json::json!("1"),
            serde_json::json!(1),
        ] {
            set_test_kv(&home, KV_NOTIFY_PRIVACY, truthy.clone());

            let turn_out = prepare_finished_turn_relay_notification(&home, &complete, now_ms)
                .expect("complete notification should still deliver with redacted copy");
            assert_eq!(turn_out.title, "收到一条新消息");
            assert_eq!(turn_out.body, "已开启投屏脱敏，内容已隐藏");
            assert!(!turn_out.body.contains("QA-DEMO-741"));
            assert!(turn_out.with_sound);

            let err_out = prepare_finished_turn_relay_notification(&home, &err, now_ms)
                .expect("error notification should still deliver with redacted copy");
            assert_eq!(err_out.title, "收到一条状态提醒");
            assert_eq!(err_out.body, "已开启投屏脱敏，点击查看详情");
            assert!(!err_out.body.contains("QA-DEMO-741"));

            let kanban_out = prepare_kanban_relay_notification(
                &home,
                "融资模型评审",
                "QA-DEMO-741 board",
                now_ms,
            )
            .expect("kanban notification should still deliver with redacted copy");
            assert_eq!(kanban_out.title, "收到一条新消息");
            assert_eq!(kanban_out.body, "已开启投屏脱敏，内容已隐藏");
            assert!(!kanban_out.title.contains("融资"));
            assert!(!kanban_out.body.contains("QA-DEMO-741"));

            let bg_out = prepare_background_system_notification(
                Some(&home),
                "内置内核已自动回滚恢复",
                "内核版本 1.0.9 异常退出",
                false,
                now_ms,
            )
            .expect("background notification should deliver redacted copy");
            assert_eq!(bg_out.title, "收到一条状态提醒");
            assert_eq!(bg_out.body, "已开启投屏脱敏，点击查看详情");
            assert!(!bg_out.body.contains("1.0.9"));
        }

        // Turning privacy off restores raw sanitized copy.
        set_test_kv(&home, KV_NOTIFY_PRIVACY, serde_json::json!(false));
        let raw_turn = prepare_finished_turn_relay_notification(&home, &complete, now_ms).unwrap();
        assert_eq!(raw_turn.title, "回复完成");
        assert!(raw_turn.body.contains("QA-DEMO-741"));
    }

    #[test]
    fn relay_also_honors_combined_controls_object_and_dedicated_key_precedence() {
        let dir = tempfile::TempDir::new().unwrap();
        let home = dir.path().to_string_lossy().to_string();
        let now_ms = 1_800_000_000_000_i64;
        set_test_kv(&home, "hermes.notify-system", serde_json::json!(true));
        set_test_kv(&home, "hermes.notify-on-complete", serde_json::json!(true));
        set_test_kv(&home, "hermes.notify-sound", serde_json::json!(true));

        let complete = sample_finished_turn(crate::turn_notify::FinishedKind::Complete);

        // Matches QA's relay-probe.py shape (only `hermes.notification-controls.v1` written).
        set_test_kv(
            &home,
            KV_NOTIFICATION_CONTROLS,
            serde_json::json!({
                "dndUntil": now_ms + 300_000_i64,
                "dndPreset": "30m",
                "privacyMode": false
            }),
        );
        assert_eq!(
            prepare_finished_turn_relay_notification(&home, &complete, now_ms),
            None
        );
        assert_eq!(
            prepare_kanban_relay_notification(&home, "Kanban", "QA-DEMO-741 board", now_ms),
            None
        );

        // Combined object privacyMode=true with dndUntil=0 redacts both turn and kanban.
        set_test_kv(
            &home,
            KV_NOTIFICATION_CONTROLS,
            serde_json::json!({
                "dndUntil": 0,
                "dndPreset": "30m",
                "privacyMode": true
            }),
        );
        let turn_redacted =
            prepare_finished_turn_relay_notification(&home, &complete, now_ms).unwrap();
        assert_eq!(turn_redacted.title, "收到一条新消息");
        assert_eq!(turn_redacted.body, "已开启投屏脱敏，内容已隐藏");
        let kanban_redacted =
            prepare_kanban_relay_notification(&home, "Kanban", "QA-DEMO-741 board", now_ms)
                .unwrap();
        assert_eq!(kanban_redacted.title, "收到一条新消息");
        assert_eq!(kanban_redacted.body, "已开启投屏脱敏，内容已隐藏");

        // Explicit dedicated keys override combined object when cleared.
        set_test_kv(&home, KV_NOTIFY_DND_UNTIL, serde_json::json!(0));
        set_test_kv(&home, KV_NOTIFY_PRIVACY, serde_json::json!(false));
        let unredacted =
            prepare_finished_turn_relay_notification(&home, &complete, now_ms).unwrap();
        assert_eq!(unredacted.title, "回复完成");
        assert!(unredacted.body.contains("QA-DEMO-741"));
    }
}
