//! 窗口收进托盘时，回合完成通知的兜底（F-19）。
//!
//! 平时由页面处理网关帧、决定并发出完成通知（`web/src/lib/notifications.ts`）。
//! Windows 上窗口收进托盘后，WebView2 里的页面处理不到 Rust 中继转发过去的网关帧：
//! 页面计时器还在跑，回合的应答和事件却一直没处理（QA F-19，1.0.3-qa.3 Enzo-Win）。
//! 页面不处理完成事件，就不会发完成通知。
//!
//! 网关帧都经过 Rust 中继（`gateway_link.rs`），这里旁路观察，不改任何帧：
//! - 页面发出的 `prompt.submit` 记一个进行中的回合，带上用户问题的摘要（和页面通知正文一致）；
//! - 页面发出的 `session.interrupt` 把正在跑的回合标成用户已停止，不通知；
//! - 内核发来的 `message.complete` 结束回合。主窗口收在托盘里时，先给页面
//!   [`PAGE_GRACE`] 自己发；页面这段时间没发这条通知，就由 Rust 直接发系统通知。
//!
//! 去重：页面晚些时候处理到同一回合、再请求通知时，`desktop_notify` 按网关会话 id
//! 认出 Rust 已经发过，不再弹第二次（[`TurnWatch::page_notified`]）。

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

/// 页面自己发通知的宽限时间。页面正常工作时，处理完成事件到调用 `desktop_notify`
/// 只要几十毫秒；超过这个时间还没来，就当页面处理不到。
pub const PAGE_GRACE: Duration = Duration::from_secs(4);

/// Rust 发过通知的记录保留多久。页面在窗口重新打开后才处理到这一回合时用它去重。
const NATIVE_MARK_TTL: Duration = Duration::from_secs(60 * 60);

/// 与 `notifications.ts` 的 SUMMARY_CHARS / MAX_BODY_CHARS 一致。
const SUMMARY_CHARS: usize = 80;
const MAX_BODY_CHARS: usize = 120;

/// 与 `web/src/lib/composer-prompt.ts` 的工作区说明块一致；摘要里去掉它。
const WORKSPACE_BLOCK_START: &str = "[Hermes UI Workspace]";
const WORKSPACE_BLOCK_END: &str = "[/Hermes UI Workspace]";
const ATTACHED_FILE_PREFIX: &str = "[User attached file:";

/// 页面发给内核的帧里，跟回合有关的两种。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outbound {
    Answer(String),
    Prompt {
        rpc_id: Option<String>,
        execution_id: Option<String>,
        session_id: String,
        summary: Option<String>,
    },
    Interrupt {
        session_id: String,
    },
}

/// 内核发来的 `message.complete`。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Completion {
    pub execution_id: Option<String>,
    pub session_id: String,
    pub status: Option<String>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FinishedKind {
    Complete,
    Error,
}

impl FinishedKind {
    pub fn as_str(self) -> &'static str {
        match self {
            FinishedKind::Complete => "complete",
            FinishedKind::Error => "error",
        }
    }
}

/// 一个要通知的回合结束，文案与 `notifications.ts` 的 decideNotification 一致。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinishedTurn {
    pub session_id: String,
    pub kind: FinishedKind,
    pub title: String,
    pub body: String,
    pub completed_at: Instant,
}

#[derive(Debug, Clone)]
struct Turn {
    rpc_id: Option<String>,
    execution_id: Option<String>,
    summary: Option<String>,
    interrupted: bool,
}

/// One tap per installed link. The link registry verifies its backend,
/// principal and profile before forwarding either direction here.
#[derive(Debug, Default)]
struct TurnActivityTap {
    link_id: u64,
    requests: HashMap<String, String>,
    // Ignore repeated terminal events for the same execution. Never treat an
    // admission_id as an execution or turn identifier.
    completed: VecDeque<(String, String)>,
}

#[derive(Debug, Default)]
pub struct TurnWatch {
    tap: TurnActivityTap,
    /// 网关会话 id → 还没结束的回合（排队的 prompt 也算，按发出顺序结束）。
    turns: HashMap<String, VecDeque<Turn>>,
    /// 页面最近一次为这个会话请求完成/出错通知的时间。
    page_notified_at: HashMap<String, Instant>,
    /// Rust 替页面发过、页面还没认领的通知：会话 id → (条数, 最近一次的时间)。
    native_marks: HashMap<String, (u32, Instant)>,
}

fn str_field<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|s| !s.is_empty())
}

/// 解析页面发出的一帧。只认 `prompt.submit` / `session.interrupt`，其余返回 None。
pub fn parse_outbound(frame: &str) -> Option<Outbound> {
    // 绝大多数帧不相关，先做字符串预筛，省掉 JSON 解析。
    if !frame.contains("prompt.submit")
        && !frame.contains("session.interrupt")
        && !frame.contains("srq-")
    {
        return None;
    }
    let value: Value = serde_json::from_str(frame).ok()?;
    if value.get("method").is_none()
        && (value.get("result").is_some() || value.get("error").is_some())
    {
        return Some(Outbound::Answer(request_id(&value)?.into()));
    }
    let method = str_field(&value, "method")?;
    let params = value.get("params")?;
    let session_id = non_empty(str_field(params, "session_id"))?.to_string();
    match method {
        "prompt.submit" => Some(Outbound::Prompt {
            rpc_id: rpc_id(&value),
            execution_id: execution_id(params),
            session_id,
            summary: str_field(params, "text").and_then(prompt_summary),
        }),
        "session.interrupt" => Some(Outbound::Interrupt { session_id }),
        _ => None,
    }
}

#[derive(Debug)]
pub(crate) enum Activity {
    Request {
        id: String,
        session_id: String,
    },
    Cancel(String),
    Receipt {
        id: String,
        refused: bool,
        execution_id: Option<String>,
    },
    Finish(Completion),
}

fn rpc_id(value: &Value) -> Option<String> {
    match value.get("id")? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

fn request_id(value: &Value) -> Option<&str> {
    str_field(value, "id").filter(|id| id.starts_with("srq-") && id.len() > 4)
}

fn execution_id(value: &Value) -> Option<String> {
    non_empty(str_field(value, "execution_id").or_else(|| str_field(value, "turn_id")))
        .map(str::to_owned)
}

pub(crate) fn parse_inbound(frame: &str) -> Option<Activity> {
    if ![
        "message.complete",
        "interrupted",
        "srq-",
        "request.cancel",
        "\"error\"",
        "\"result\"",
    ]
    .iter()
    .any(|key| frame.contains(key))
    {
        return None;
    }
    let value: Value = serde_json::from_str(frame).ok()?;
    if value.get("method").is_none() {
        let result = &value["result"];
        let refused = value.get("error").is_some()
            || result["accepted"] == false
            || matches!(
                str_field(result, "status"),
                Some("refused" | "rejected" | "error")
            );
        let execution_id = execution_id(result);
        if !refused && execution_id.is_none() {
            return None;
        }
        return Some(Activity::Receipt {
            id: rpc_id(&value)?,
            refused,
            execution_id,
        });
    }
    let params = value.get("params")?;
    let session = || non_empty(str_field(params, "session_id")).map(str::to_owned);
    match str_field(&value, "method")? {
        "approval" | "clarify" | "sudo" | "secret" => {
            return Some(Activity::Request {
                id: request_id(&value)?.into(),
                session_id: session()?,
            })
        }
        "request.cancel" => return Some(Activity::Cancel(request_id(params)?.into())),
        "event" => (),
        _ => return None,
    }
    let payload = &params["payload"];
    let status = match str_field(params, "type")? {
        "request.cancel" => return Some(Activity::Cancel(request_id(payload)?.into())),
        "message.complete" => str_field(payload, "status"),
        terminal @ ("error" | "interrupted") => Some(terminal),
        _ => return None,
    };
    let detail = ["error", "message", "warning", "detail"]
        .iter()
        .find_map(|key| non_empty(str_field(payload, key)))
        .map(str::to_owned);
    Some(Activity::Finish(Completion {
        session_id: session()?,
        status: status.map(str::to_owned),
        detail,
        execution_id: execution_id(params).or_else(|| execution_id(payload)),
    }))
}

#[cfg(test)]
fn parse_completion(frame: &str) -> Option<Completion> {
    match parse_inbound(frame)? {
        Activity::Finish(completion) => Some(completion),
        _ => None,
    }
}

/// 用户问题的摘要：去掉工作区说明块和附件行，压缩空白，截到 [`SUMMARY_CHARS`]。
pub fn prompt_summary(text: &str) -> Option<String> {
    let mut rest = text.trim();
    if rest.starts_with(WORKSPACE_BLOCK_START) {
        rest = match rest.find(WORKSPACE_BLOCK_END) {
            Some(end) => &rest[end + WORKSPACE_BLOCK_END.len()..],
            None => "",
        };
    }
    let kept: Vec<&str> = rest
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with(ATTACHED_FILE_PREFIX))
        .collect();
    let joined = kept.join(" ");
    let collapsed = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        None
    } else {
        Some(truncate_chars(&collapsed, SUMMARY_CHARS))
    }
}

/// 按字符截断，超出时以 `…` 结尾（与 notifications.ts 的 truncate 一致）。
fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

impl TurnWatch {
    pub(crate) fn begin(&mut self, link_id: u64) {
        self.tap = TurnActivityTap {
            link_id,
            ..Default::default()
        };
        self.turns.clear();
    }

    pub(crate) fn retire(&mut self, link_id: u64) {
        if self.tap.link_id == link_id {
            self.begin(0);
        }
    }

    // Page acknowledgements and delayed native notifications can cross a redial.
    pub(crate) fn clear_notification_history(&mut self) {
        self.page_notified_at.clear();
        self.native_marks.clear();
    }

    pub(crate) fn sent(&mut self, link_id: u64, frame: Outbound) {
        if self.tap.link_id == link_id {
            self.on_outbound(frame);
        }
    }

    pub(crate) fn observe(
        &mut self,
        link_id: u64,
        activity: Activity,
        now: Instant,
    ) -> Option<FinishedTurn> {
        if self.tap.link_id != link_id {
            return None;
        }
        match activity {
            Activity::Request { id, session_id } => {
                self.tap.requests.insert(id, session_id);
            }
            Activity::Cancel(id) => {
                self.tap.requests.remove(&id);
            }
            Activity::Finish(completion) => return self.on_completion(completion, now),
            Activity::Receipt {
                id,
                refused,
                execution_id,
            } => {
                for turns in self.turns.values_mut() {
                    if let Some(i) = turns.iter().position(|t| t.rpc_id.as_deref() == Some(&id)) {
                        if refused {
                            turns.remove(i);
                        } else {
                            turns[i].execution_id = execution_id;
                        }
                        break;
                    }
                }
                self.turns.retain(|_, turns| !turns.is_empty());
            }
        }
        None
    }

    pub fn on_outbound(&mut self, frame: Outbound) {
        match frame {
            Outbound::Answer(id) => {
                self.tap.requests.remove(&id);
            }
            Outbound::Prompt {
                rpc_id,
                execution_id,
                session_id,
                summary,
            } => {
                // 新的提问开始了：之前替页面发过的通知不会再被认领，清掉，免得误吞下一回合的通知。
                self.native_marks.remove(&session_id);
                self.turns.entry(session_id).or_default().push_back(Turn {
                    rpc_id,
                    execution_id,
                    summary,
                    interrupted: false,
                });
            }
            Outbound::Interrupt { session_id } => {
                if let Some(turn) = self
                    .turns
                    .get_mut(&session_id)
                    .and_then(|turns| turns.front_mut())
                {
                    turn.interrupted = true;
                }
            }
        }
    }

    /// 一个回合结束。返回需要通知的回合；不是本机发起的回合、或用户已经停止的回合返回 None。
    pub fn on_completion(&mut self, completion: Completion, now: Instant) -> Option<FinishedTurn> {
        if let Some(execution) = &completion.execution_id {
            let key = (completion.session_id.clone(), execution.clone());
            if self.tap.completed.contains(&key) {
                return None;
            }
            if self.tap.completed.len() == 256 {
                self.tap.completed.pop_front();
            }
            self.tap.completed.push_back(key);
        }
        if !self.turns.contains_key(&completion.session_id) {
            self.tap
                .requests
                .retain(|_, session| session != &completion.session_id);
            return None;
        }
        let turns = self.turns.get_mut(&completion.session_id)?;
        let index = match &completion.execution_id {
            Some(id) => turns
                .iter()
                .position(|t| t.execution_id.as_ref() == Some(id))
                .or_else(|| turns.iter().position(|t| t.execution_id.is_none()))?,
            None => 0,
        };
        let turn = turns.remove(index)?;
        self.tap
            .requests
            .retain(|_, session| session != &completion.session_id);
        if turns.is_empty() {
            self.turns.remove(&completion.session_id);
        }
        let status = completion.status.as_deref().unwrap_or("complete");
        if turn.interrupted || matches!(status, "interrupted" | "cancelled" | "canceled") {
            return None;
        }
        let (kind, title, body) = if status == "error" {
            (
                FinishedKind::Error,
                "回复出错",
                completion
                    .detail
                    .map(|detail| truncate_chars(&detail, MAX_BODY_CHARS))
                    .unwrap_or_else(|| "这次回复没有完成，点击查看详情".to_string()),
            )
        } else {
            (
                FinishedKind::Complete,
                "回复完成",
                turn.summary
                    .unwrap_or_else(|| "Hermes 已经回复".to_string()),
            )
        };
        Some(FinishedTurn {
            session_id: completion.session_id,
            kind,
            title: title.to_string(),
            body,
            completed_at: now,
        })
    }

    /// 页面请求了这个会话的完成/出错通知。返回 true 表示 Rust 已经替它发过，这次不要再弹。
    pub fn page_notified(&mut self, session_id: &str, now: Instant) -> bool {
        self.prune(now);
        match self.native_marks.get(session_id).map(|(count, _)| *count) {
            Some(count) if count > 1 => {
                if let Some(mark) = self.native_marks.get_mut(session_id) {
                    mark.0 -= 1;
                }
                true
            }
            Some(_) => {
                self.native_marks.remove(session_id);
                true
            }
            None => {
                self.page_notified_at.insert(session_id.to_string(), now);
                false
            }
        }
    }

    /// 宽限期过了，要不要由 Rust 发：页面在回合结束之后已经自己发过就不用。
    /// 返回 true 时同时记下“Rust 已发”，供之后页面的请求去重。
    pub fn claim_fallback(&mut self, finished: &FinishedTurn, now: Instant) -> bool {
        self.prune(now);
        if self
            .page_notified_at
            .get(&finished.session_id)
            .is_some_and(|at| *at >= finished.completed_at)
        {
            return false;
        }
        let mark = self
            .native_marks
            .entry(finished.session_id.clone())
            .or_insert((0, now));
        mark.0 += 1;
        mark.1 = now;
        true
    }

    fn prune(&mut self, now: Instant) {
        self.native_marks
            .retain(|_, (_, at)| now.saturating_duration_since(*at) < NATIVE_MARK_TTL);
        self.page_notified_at
            .retain(|_, at| now.saturating_duration_since(*at) < NATIVE_MARK_TTL);
    }

    pub fn active_turn_count(&self) -> usize {
        let active: usize = self
            .turns
            .values()
            .map(|turns| turns.iter().filter(|turn| !turn.interrupted).count())
            .sum();
        let waiting = self
            .tap
            .requests
            .values()
            .filter(|id| !self.turns.contains_key(*id))
            .collect::<std::collections::HashSet<_>>()
            .len();
        active + waiting
    }

    #[cfg(test)]
    fn pending_turns(&self, session_id: &str) -> usize {
        self.turns.get(session_id).map_or(0, VecDeque::len)
    }
}

/// 全进程共用一份：中继读写任务和 `desktop_notify` 都要访问。
pub fn watch() -> &'static Mutex<TurnWatch> {
    static WATCH: OnceLock<Mutex<TurnWatch>> = OnceLock::new();
    WATCH.get_or_init(|| Mutex::new(TurnWatch::default()))
}

/// Number of currently active (non-interrupted) turns observed on the WS relay.
pub fn active_turn_count() -> usize {
    watch()
        .lock()
        .map(|watch| watch.active_turn_count())
        .unwrap_or(0)
}

/// 页面的通知开关（`web/src/stores/ui.ts` 的 readNotifyFlag）：没设置过算开，只有明确存了 false 才算关。
pub fn notify_flag(value: Option<&Value>) -> bool {
    !matches!(value, Some(Value::Bool(false)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(session: &str, text: &str) -> String {
        serde_json::json!({
            "jsonrpc": "2.0", "id": "w7", "method": "prompt.submit",
            "params": { "session_id": session, "text": text }
        })
        .to_string()
    }

    fn complete(session: &str, payload: Value) -> String {
        serde_json::json!({
            "jsonrpc": "2.0", "method": "event",
            "params": { "type": "message.complete", "session_id": session, "payload": payload }
        })
        .to_string()
    }

    fn watch_with_prompt(session: &str, text: &str) -> TurnWatch {
        let mut watch = TurnWatch::default();
        watch.on_outbound(parse_outbound(&prompt(session, text)).unwrap());
        watch
    }

    #[test]
    fn parses_only_turn_frames() {
        assert_eq!(
            parse_outbound(&prompt("s1", "你好")),
            Some(Outbound::Prompt {
                rpc_id: Some("w7".into()),
                execution_id: None,
                session_id: "s1".into(),
                summary: Some("你好".into())
            })
        );
        let interrupt = serde_json::json!({
            "jsonrpc": "2.0", "id": "w8", "method": "session.interrupt",
            "params": { "session_id": "s1" }
        })
        .to_string();
        assert_eq!(
            parse_outbound(&interrupt),
            Some(Outbound::Interrupt {
                session_id: "s1".into()
            })
        );
        let other =
            r#"{"jsonrpc":"2.0","id":"w9","method":"session.usage","params":{"session_id":"s1"}}"#;
        assert_eq!(parse_outbound(other), None);
        // 文本里碰巧有 prompt.submit 字样，但方法不是它。
        let mention = r#"{"jsonrpc":"2.0","id":"w10","method":"session.title","params":{"session_id":"s1","title":"prompt.submit"}}"#;
        assert_eq!(parse_outbound(mention), None);
        assert_eq!(parse_outbound("not json prompt.submit"), None);

        let delta = r#"{"jsonrpc":"2.0","method":"event","params":{"type":"message.delta","session_id":"s1","payload":{"text":"hi"}}}"#;
        assert_eq!(parse_completion(delta), None);
        let reply = r#"{"jsonrpc":"2.0","id":"w7","result":{"status":"streaming","note":"message.complete"}}"#;
        assert_eq!(parse_completion(reply), None);
        assert_eq!(
            parse_completion(&complete(
                "s1",
                serde_json::json!({ "status": "complete", "text": "OK" })
            )),
            Some(Completion {
                execution_id: None,
                session_id: "s1".into(),
                status: Some("complete".into()),
                detail: None
            })
        );
    }

    #[test]
    fn summary_strips_workspace_block_and_attachments() {
        let text = "[Hermes UI Workspace]\nworkspace=/tmp/a\ninstruction=x\n[/Hermes UI Workspace]\n\n[User attached file: /tmp/a/b.png]\n\n  帮我看看\n这张图  ";
        assert_eq!(prompt_summary(text).as_deref(), Some("帮我看看 这张图"));
        assert_eq!(prompt_summary("   "), None);
        let long: String = "长".repeat(200);
        let summary = prompt_summary(&long).unwrap();
        assert_eq!(summary.chars().count(), SUMMARY_CHARS);
        assert!(summary.ends_with('…'));
    }

    #[test]
    fn completion_of_own_turn_yields_complete_notice() {
        let mut watch = watch_with_prompt("s1", "RDQA 只回复 OK");
        let now = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({ "status": "complete" })))
                    .unwrap(),
                now,
            )
            .unwrap();
        assert_eq!(finished.kind, FinishedKind::Complete);
        assert_eq!(finished.title, "回复完成");
        assert_eq!(finished.body, "RDQA 只回复 OK");
        assert_eq!(watch.pending_turns("s1"), 0);
    }

    #[test]
    fn error_completion_uses_detail() {
        let mut watch = watch_with_prompt("s1", "hi");
        let finished = watch
            .on_completion(
                parse_completion(&complete(
                    "s1",
                    serde_json::json!({ "status": "error", "error": "模型超时" }),
                ))
                .unwrap(),
                Instant::now(),
            )
            .unwrap();
        assert_eq!(finished.kind, FinishedKind::Error);
        assert_eq!(finished.title, "回复出错");
        assert_eq!(finished.body, "模型超时");
    }

    #[test]
    fn ignores_turns_this_app_did_not_start_or_the_user_stopped() {
        let mut watch = TurnWatch::default();
        let done = parse_completion(&complete("other", serde_json::json!({}))).unwrap();
        assert_eq!(watch.on_completion(done, Instant::now()), None);

        let mut watch = watch_with_prompt("s1", "hi");
        watch.on_outbound(Outbound::Interrupt {
            session_id: "s1".into(),
        });
        let done =
            parse_completion(&complete("s1", serde_json::json!({ "status": "complete" }))).unwrap();
        assert_eq!(watch.on_completion(done, Instant::now()), None);

        let mut watch = watch_with_prompt("s1", "hi");
        let done = parse_completion(&complete(
            "s1",
            serde_json::json!({ "status": "interrupted" }),
        ))
        .unwrap();
        assert_eq!(watch.on_completion(done, Instant::now()), None);
    }

    #[test]
    fn queued_prompts_finish_in_order() {
        let mut watch = watch_with_prompt("s1", "第一个");
        watch.on_outbound(parse_outbound(&prompt("s1", "第二个")).unwrap());
        let now = Instant::now();
        let first = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                now,
            )
            .unwrap();
        let second = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                now,
            )
            .unwrap();
        assert_eq!(first.body, "第一个");
        assert_eq!(second.body, "第二个");
        assert_eq!(
            watch.on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                now
            ),
            None
        );
    }

    #[test]
    fn page_that_notified_in_time_wins() {
        let mut watch = watch_with_prompt("s1", "hi");
        let t0 = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t0,
            )
            .unwrap();
        // 页面在宽限期内自己发了。
        assert!(!watch.page_notified("s1", t0 + Duration::from_millis(30)));
        assert!(!watch.claim_fallback(&finished, t0 + PAGE_GRACE));
    }

    #[test]
    fn notification_dedup_survives_retire_and_begin_until_expiry() {
        let mut watch = TurnWatch::default();
        watch.begin(1);
        let now = Instant::now();
        let finish = |session_id: &str| FinishedTurn {
            session_id: session_id.into(),
            kind: FinishedKind::Complete,
            title: String::new(),
            body: String::new(),
            completed_at: now,
        };
        assert!(!watch.page_notified("page", now));
        assert!(watch.claim_fallback(&finish("native"), now));
        watch.retire(1);
        assert!(watch.page_notified_at.contains_key("page"));
        assert!(watch.native_marks.contains_key("native"));
        watch.begin(2);
        assert!(!watch.claim_fallback(&finish("page"), now + PAGE_GRACE));
        assert!(watch.page_notified("native", now + PAGE_GRACE));

        assert!(watch.claim_fallback(&finish("native"), now + PAGE_GRACE));
        let later = now + PAGE_GRACE + NATIVE_MARK_TTL;
        assert!(!watch.page_notified("native", later));
        assert!(watch.claim_fallback(&finish("page"), later));
        watch.clear_notification_history();
        assert!(watch.page_notified_at.is_empty() && watch.native_marks.is_empty());
    }

    #[test]
    fn hidden_page_gets_native_fallback_once() {
        let mut watch = watch_with_prompt("s1", "hi");
        let t0 = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t0,
            )
            .unwrap();
        // 页面一直没处理：Rust 兜底。
        assert!(watch.claim_fallback(&finished, t0 + PAGE_GRACE));
        // 窗口打开后页面才处理到这一回合：认出 Rust 发过，不再弹。
        assert!(watch.page_notified("s1", t0 + Duration::from_secs(600)));
        // 之后同一会话的通知照常。
        assert!(!watch.page_notified("s1", t0 + Duration::from_secs(700)));
    }

    #[test]
    fn earlier_page_notice_for_previous_turn_does_not_block_fallback() {
        let mut watch = watch_with_prompt("s1", "上一轮");
        let t0 = Instant::now();
        assert!(!watch.page_notified("s1", t0));
        watch.on_outbound(parse_outbound(&prompt("s1", "这一轮")).unwrap());
        let t1 = t0 + Duration::from_secs(5);
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t1,
            )
            .unwrap();
        assert!(watch.claim_fallback(&finished, t1 + PAGE_GRACE));
    }

    #[test]
    fn new_prompt_clears_unclaimed_native_marks() {
        let mut watch = watch_with_prompt("s1", "hi");
        let t0 = Instant::now();
        let finished = watch
            .on_completion(
                parse_completion(&complete("s1", serde_json::json!({}))).unwrap(),
                t0,
            )
            .unwrap();
        assert!(watch.claim_fallback(&finished, t0 + PAGE_GRACE));
        // 页面一直没处理到上一回合（帧丢了），用户又发了一条：下一回合的页面通知照常发。
        watch.on_outbound(parse_outbound(&prompt("s1", "again")).unwrap());
        assert!(!watch.page_notified("s1", t0 + Duration::from_secs(60)));
    }

    #[test]
    fn canonical_questions_and_answers_have_link_scoped_lifetimes() {
        let mut watch = TurnWatch::default();
        watch.begin(10);
        for method in ["approval", "clarify", "sudo", "secret"] {
            let request =
                serde_json::json!({"id":"srq-123","method":method,"params":{"session_id":"s"}});
            let observe = |watch: &mut TurnWatch, link| {
                watch.observe(
                    link,
                    parse_inbound(&request.to_string()).unwrap(),
                    Instant::now(),
                );
            };
            observe(&mut watch, 9);
            assert_eq!(watch.active_turn_count(), 0);
            observe(&mut watch, 10);
            observe(&mut watch, 10);
            assert_eq!(watch.active_turn_count(), 1);
            let cancel = r#"{"method":"event","params":{"type":"request.cancel","session_id":"s","payload":{"id":"srq-123"}}}"#;
            watch.observe(10, parse_inbound(cancel).unwrap(), Instant::now());
            assert_eq!(watch.active_turn_count(), 0);
            observe(&mut watch, 10);
            watch.sent(
                10,
                parse_outbound(r#"{"id":"srq-123","result":{"choice":"ok"}}"#).unwrap(),
            );
            assert_eq!(watch.active_turn_count(), 0);
        }
    }

    #[test]
    fn terminal_execution_events_and_refusals_cannot_end_the_next_turn() {
        let mut watch = TurnWatch::default();
        watch.begin(4);
        let now = Instant::now();
        let first = parse_outbound(&prompt("s", "first")).unwrap();
        watch.sent(4, first.clone());
        watch.observe(
            4,
            parse_inbound(r#"{"id":"w7","error":{"code":4009}}"#).unwrap(),
            now,
        );
        assert_eq!(watch.active_turn_count(), 0);
        watch.sent(4, first);
        watch.observe(
            4,
            parse_inbound(r#"{"id":"w7","result":{"execution_id":"a"}}"#).unwrap(),
            now,
        );
        watch.sent(
            4,
            parse_outbound(&prompt("s", "second").replace("w7", "w8")).unwrap(),
        );
        let error = r#"{"method":"event","params":{"type":"error","session_id":"s","payload":{"execution_id":"a","message":"oops"}}}"#;
        let notice = watch
            .observe(4, parse_inbound(error).unwrap(), now)
            .unwrap();
        assert_eq!(notice.kind, FinishedKind::Error);
        assert_eq!(notice.body, "oops");
        assert!(watch
            .observe(4, parse_inbound(error).unwrap(), now)
            .is_none());
        assert_eq!(watch.active_turn_count(), 1);
        let stopped = r#"{"method":"event","params":{"type":"interrupted","session_id":"s","execution_id":"b"}}"#;
        assert!(watch
            .observe(4, parse_inbound(stopped).unwrap(), now)
            .is_none());
        assert_eq!(watch.active_turn_count(), 0);
        watch.sent(4, parse_outbound(&prompt("s", "late")).unwrap());
        watch.begin(5);
        watch.sent(5, parse_outbound(&prompt("s", "new")).unwrap());
        watch.retire(4);
        assert!(watch
            .observe(4, parse_inbound(error).unwrap(), now)
            .is_none());
        assert_eq!(watch.active_turn_count(), 1);
        watch.retire(5);
        assert_eq!(watch.active_turn_count(), 0);
    }

    #[test]
    fn notify_flag_defaults_to_on() {
        assert!(notify_flag(None));
        assert!(notify_flag(Some(&Value::Bool(true))));
        assert!(notify_flag(Some(&Value::String("false".into()))));
        assert!(!notify_flag(Some(&Value::Bool(false))));
    }
}
