//! 窗口收进托盘时，看板终态提醒的兜底（同对话那条线的 `turn_notify`，F-19）。
//!
//! 平时由看板页处理事件流帧、决定并发出提醒（`web/src/lib/kanban/completion-notify.ts`）。
//! Windows 上窗口收进托盘后，WebView2 里的页面处理不到 Rust 中继转发的帧，提醒就丢了。
//! 事件流都经过 Rust 中继（`commands/kanban_events.rs`），这里旁路观察终态事件
//! （完成、受阻、放弃、崩溃、超时、受阻循环）：主窗口收在托盘里时先给页面
//! [`crate::turn_notify::PAGE_GRACE`] 自己发；页面这段时间没发，就由 Rust 发系统通知。
//!
//! 去重的键是 `<看板>#<事件 id>`（事件 id 在一个看板里唯一）。页面请求通知时带上同一个键，
//! `desktop_notify` 据此认出 Rust 已经发过，不再弹第二次（[`KanbanWatch::page_notified`]）。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

/// 去重记录保留多久：窗口重新打开后页面才处理到积压的帧时用它去重。
const MARK_TTL: Duration = Duration::from_secs(60 * 60);

/// 终态事件的标题，与 `web/src/lib/kanban/text.ts` 的 `K.notify` 一致。
fn title_for(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "completed" => "任务已完成",
        "blocked" => "任务受阻 — 需要你的输入",
        "block_loop_detected" => "任务已转入分类 — 需要人工决定",
        "gave_up" => "任务已停止",
        "crashed" => "任务遇到问题 — Hermes 将自动重试",
        "timed_out" => "任务耗时过长 — Hermes 将自动重试",
        _ => return None,
    })
}

const GAVE_UP_BODY: &str = "Hermes 无法完成这个任务。打开看板查看原因并重新分配。";

/// 一条需要提醒的终态事件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TerminalEvent {
    /// 去重键 `<看板>#<事件 id>`。
    pub key: String,
    pub title: &'static str,
    pub body: String,
}

/// 页面和 Rust 共用的去重键。
pub fn event_key(board: &str, event_id: u64) -> String {
    format!("{board}#{event_id}")
}

fn trimmed(value: Option<&Value>) -> String {
    value
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

/// 从一帧 `{events, cursor}` 里挑出终态事件。正文和页面一致：完成取摘要，受阻取原因，
/// 放弃用固定说明，都没有就用任务 id。
pub fn parse_terminal_events(board: &str, frame: &str) -> Vec<TerminalEvent> {
    let Ok(value) = serde_json::from_str::<Value>(frame) else {
        return Vec::new();
    };
    let Some(events) = value.get("events").and_then(Value::as_array) else {
        return Vec::new();
    };
    events
        .iter()
        .filter_map(|event| {
            let id = event.get("id").and_then(Value::as_u64)?;
            let kind = event.get("kind").and_then(Value::as_str)?;
            let title = title_for(kind)?;
            let payload = event.get("payload");
            let body = match kind {
                "completed" => trimmed(payload.and_then(|p| p.get("summary"))),
                "blocked" | "block_loop_detected" => trimmed(payload.and_then(|p| p.get("reason"))),
                "gave_up" => GAVE_UP_BODY.to_string(),
                _ => String::new(),
            };
            let body = if body.is_empty() {
                trimmed(event.get("task_id"))
            } else {
                body
            };
            Some(TerminalEvent {
                key: event_key(board, id),
                title,
                body,
            })
        })
        .collect()
}

/// 页面与 Rust 谁先发了哪条提醒。
#[derive(Debug, Default)]
pub struct KanbanWatch {
    native: HashMap<String, Instant>,
    page: HashMap<String, Instant>,
}

impl KanbanWatch {
    /// 页面请求了这条提醒。返回 true 表示 Rust 已经替它发过，这次不要再弹。
    pub fn page_notified(&mut self, key: &str, now: Instant) -> bool {
        self.prune(now);
        if self.native.remove(key).is_some() {
            return true;
        }
        self.page.insert(key.to_string(), now);
        false
    }

    /// 宽限期过了，要不要由 Rust 发：页面已经发过就不用。返回 true 时记下“Rust 已发”。
    pub fn claim_fallback(&mut self, key: &str, now: Instant) -> bool {
        self.prune(now);
        if self.page.contains_key(key) || self.native.contains_key(key) {
            return false;
        }
        self.native.insert(key.to_string(), now);
        true
    }

    fn prune(&mut self, now: Instant) {
        self.native
            .retain(|_, at| now.saturating_duration_since(*at) < MARK_TTL);
        self.page
            .retain(|_, at| now.saturating_duration_since(*at) < MARK_TTL);
    }
}

/// 全进程共用一份：中继读任务和 `desktop_notify` 都要访问。
pub fn watch() -> &'static Mutex<KanbanWatch> {
    static WATCH: OnceLock<Mutex<KanbanWatch>> = OnceLock::new();
    WATCH.get_or_init(|| Mutex::new(KanbanWatch::default()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn picks_terminal_events_with_page_matching_bodies() {
        let frame = r#"{"cursor":9,"events":[
            {"id":3,"kind":"created","task_id":"t_1"},
            {"id":4,"kind":"heartbeat","task_id":"t_1"},
            {"id":5,"kind":"completed","task_id":"t_1","payload":{"summary":" 写好了 "}},
            {"id":6,"kind":"blocked","task_id":"t_2","payload":{"reason":"需要 API key"}},
            {"id":7,"kind":"gave_up","task_id":"t_3","payload":{"error":"Traceback"}},
            {"id":8,"kind":"crashed","task_id":"t_4"},
            {"id":9,"kind":"timed_out","task_id":"t_5","payload":null}
        ]}"#;
        let events = parse_terminal_events("team", frame);
        assert_eq!(
            events
                .iter()
                .map(|e| (e.key.as_str(), e.title, e.body.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("team#5", "任务已完成", "写好了"),
                ("team#6", "任务受阻 — 需要你的输入", "需要 API key"),
                ("team#7", "任务已停止", GAVE_UP_BODY),
                ("team#8", "任务遇到问题 — Hermes 将自动重试", "t_4"),
                ("team#9", "任务耗时过长 — Hermes 将自动重试", "t_5"),
            ]
        );
        assert!(parse_terminal_events("team", "not json").is_empty());
        assert!(parse_terminal_events("team", r#"{"events":null}"#).is_empty());
    }

    #[test]
    fn page_that_notified_first_suppresses_the_fallback() {
        let mut watch = KanbanWatch::default();
        let t0 = Instant::now();
        assert!(!watch.page_notified("b#1", t0));
        assert!(!watch.claim_fallback("b#1", t0 + Duration::from_secs(4)));
    }

    #[test]
    fn fallback_once_then_page_request_is_a_duplicate() {
        let mut watch = KanbanWatch::default();
        let t0 = Instant::now();
        assert!(watch.claim_fallback("b#2", t0));
        assert!(!watch.claim_fallback("b#2", t0 + Duration::from_secs(1)));
        // 窗口重新打开后页面处理到积压的帧：认出 Rust 发过，只认一次。
        assert!(watch.page_notified("b#2", t0 + Duration::from_secs(600)));
        assert!(!watch.page_notified("b#2", t0 + Duration::from_secs(601)));
    }

    #[test]
    fn marks_expire() {
        let mut watch = KanbanWatch::default();
        let t0 = Instant::now();
        assert!(watch.claim_fallback("b#3", t0));
        assert!(!watch.page_notified("b#3", t0 + MARK_TTL + Duration::from_secs(1)));
    }
}
