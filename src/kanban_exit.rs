//! App exit (and 停止内核, and an in-app update): hand the kernel's running
//! kanban tasks back to the queue before their workers are stopped.
//!
//! A worker stopped from outside ends its run as a crash in the kernel's books
//! (cn.4 `hermes_cli/kanban_db_dispatch._dead_worker`): two in a row block the
//! task, and three in one dispatcher tick look systemic there and block them all
//! for good (`_account_crashes`, `sticky`). The dashboard's reclaim
//! (`POST /tasks/{id}/reclaim`, `kanban_db.reclaim_task`) stops the worker
//! itself, ends the run as `reclaimed`, puts the task back where it came from
//! (ready, or review) and clears its failure count. So app exit reclaims every
//! running task while the dashboard is still up; the worker sweep in
//! `gateway_watchdog::stop_kanban_workers` only stops what is left.
//!
//! Synchronous on purpose: app exit runs outside any async runtime it could
//! block on. Every request has a deadline, and a dashboard that does not answer
//! costs at most `PROBE_TIMEOUT`.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use serde_json::Value;

const KANBAN_API: &str = "/api/plugins/kanban";
/// The reason the kernel records on the reclaimed run.
pub const REQUEUE_REASON: &str = "desktop_exit";
/// The first pass, before the gateways stop.
pub const FIRST_PASS_BUDGET: Duration = Duration::from_secs(8);
/// The second pass, after the gateways have ended (tasks a dispatcher started
/// in the meantime).
pub const SECOND_PASS_BUDGET: Duration = Duration::from_secs(4);
/// The longest a listing request may take: the kernel answers those at once.
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const CONNECT_TIMEOUT: Duration = Duration::from_millis(800);

/// Reclaim every running task on every live board of the dashboard at
/// `api_base`, within `budget`. `None` when the dashboard could not be asked
/// (down, not answering, no kanban plugin); otherwise how many tasks went back
/// to the queue.
pub fn requeue_running_tasks(
    api_base: &str,
    token: Option<&str>,
    budget: Duration,
) -> Option<usize> {
    requeue_running_tasks_with_auth(api_base, Auth::LegacyToken(token), budget)
}

/// Structured outcome of freezing Kanban dispatch and reclaiming running
/// workers before stopping a unified Managed Gateway (#10).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FreezeReclaimResult {
    /// `true` unless Core returned HTTP 404 (legacy runtime lacking `/dispatch/freeze`).
    pub freeze_supported: bool,
    /// `true` only when Core explicitly confirmed `frozen == true && drained == true && in_flight == 0`.
    pub freeze_confirmed_drained: bool,
    /// Remaining in-flight dispatch count reported by Core, if known.
    pub in_flight: Option<usize>,
    /// Number of running Kanban tasks handed back to the queue, if reclaim ran.
    pub reclaimed: Option<usize>,
}

/// Single-process managed Gateway shutdown helper:
/// 1. Freeze embedded Kanban dispatch (`POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=...`)
///    with an HTTP client timeout strictly longer than `timeout_seconds`, and
///    verify Core confirms `frozen: true, drained: true` (#10).
/// 2. Reclaim every running task on every board using fresh single-use
///    `X-Hermes-Gateway-Ticket` headers (strictly originless).
pub fn freeze_and_requeue_running_tasks_with_ticket(
    api_base: &str,
    mint_ticket: &dyn Fn() -> Result<String, String>,
    budget: Duration,
) -> FreezeReclaimResult {
    let deadline = Instant::now() + budget;
    let freeze_client = Client {
        api_base,
        auth: Auth::GatewayTicket(mint_ticket),
        deadline,
    };
    // Choose a server drain wait that leaves headroom for HTTP round-trip and
    // subsequent task reclaims, while ensuring HTTP timeout > server timeout (#10).
    let budget_secs = budget.as_secs_f64();
    let server_timeout_secs = if budget_secs >= 3.0 {
        (budget_secs * 0.5).clamp(1.0, 5.0)
    } else {
        (budget_secs * 0.5).clamp(0.1, 1.0)
    };
    let freeze_http_timeout = Duration::from_secs_f64(server_timeout_secs) + Duration::from_secs(1);
    let freeze_path = format!("/dispatch/freeze?timeout_seconds={server_timeout_secs:.2}");

    let (freeze_supported, freeze_confirmed_drained, in_flight) = match freeze_client.send(
        "POST",
        &freeze_path,
        Some("{}"),
        freeze_http_timeout,
    ) {
        Ok(val) => {
            let frozen = val.get("frozen").and_then(Value::as_bool).unwrap_or(false);
            let drained = val.get("drained").and_then(Value::as_bool).unwrap_or(false);
            let in_flight = val
                .get("in_flight")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            // Require explicit `in_flight == Some(0)` so malformed/partial
            // responses missing `in_flight` are never treated as drained (#10).
            let confirmed = frozen && drained && in_flight == Some(0);
            if !confirmed {
                log::warn!(
                        "app exit: kanban dispatch freeze did not confirm drain (frozen={frozen}, drained={drained}, in_flight={in_flight:?})"
                    );
            }
            (true, confirmed, in_flight)
        }
        Err(err) if err.contains("-> HTTP 404") => {
            log::info!(
                "app exit: kanban dispatch freeze unsupported (404), continuing legacy reclaim"
            );
            (false, false, None)
        }
        Err(err) => {
            log::warn!("app exit: kanban dispatch freeze failed: {err}");
            (true, false, None)
        }
    };

    if freeze_supported && !freeze_confirmed_drained {
        return FreezeReclaimResult {
            freeze_supported,
            freeze_confirmed_drained: false,
            in_flight,
            reclaimed: None,
        };
    }

    let remaining = deadline.saturating_duration_since(Instant::now());
    let reclaimed = if remaining.is_zero() {
        Some(0)
    } else {
        requeue_running_tasks_with_auth(api_base, Auth::GatewayTicket(mint_ticket), remaining)
    };
    FreezeReclaimResult {
        freeze_supported,
        freeze_confirmed_drained,
        in_flight,
        reclaimed,
    }
}

/// Best-effort task reclaim over originless single-use native tickets, used
/// during irreversible process exit if Kanban freeze did not confirm drain so
/// running tasks are still handed back before the Gateway is stopped.
pub fn requeue_running_tasks_with_ticket(
    api_base: &str,
    mint_ticket: &dyn Fn() -> Result<String, String>,
    budget: Duration,
) -> Option<usize> {
    requeue_running_tasks_with_auth(api_base, Auth::GatewayTicket(mint_ticket), budget)
}

/// Best-effort rollback when a managed Gateway planned stop fails/aborts after
/// freezing Kanban dispatch: calls `POST /api/plugins/kanban/dispatch/unfreeze`
/// over an originless single-use native ticket so the still-running Gateway does
/// not remain permanently unable to dispatch Kanban tasks.
pub fn unfreeze_kanban_dispatch_with_ticket(
    api_base: &str,
    mint_ticket: &dyn Fn() -> Result<String, String>,
    budget: Duration,
) -> bool {
    let client = Client {
        api_base,
        auth: Auth::GatewayTicket(mint_ticket),
        deadline: Instant::now() + budget,
    };
    match client.send("POST", "/dispatch/unfreeze", Some("{}"), PROBE_TIMEOUT) {
        Ok(_) => true,
        Err(err) => {
            log::warn!("app exit: kanban dispatch unfreeze after aborted stop failed: {err}");
            false
        }
    }
}

enum Auth<'a> {
    LegacyToken(Option<&'a str>),
    GatewayTicket(&'a dyn Fn() -> Result<String, String>),
}

fn requeue_running_tasks_with_auth(
    api_base: &str,
    auth: Auth<'_>,
    budget: Duration,
) -> Option<usize> {
    let client = Client {
        api_base,
        auth,
        deadline: Instant::now() + budget,
    };
    let boards = match client.send("GET", "/boards", None, PROBE_TIMEOUT) {
        Ok(boards) => boards,
        Err(err) => {
            log::info!("app exit: kanban boards not listed, tasks not handed back: {err}");
            return None;
        }
    };
    let slugs: Vec<String> = boards["boards"]
        .as_array()
        .map(|boards| {
            boards
                .iter()
                .filter_map(|board| board["slug"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let mut requeued = 0;
    for slug in &slugs {
        let board = encode(slug);
        let active = match client.send(
            "GET",
            &format!("/workers/active?board={board}"),
            None,
            PROBE_TIMEOUT,
        ) {
            Ok(active) => active,
            Err(err) => {
                log::info!("app exit: running kanban tasks of board {slug} not listed: {err}");
                continue;
            }
        };
        let tasks = active["workers"]
            .as_array()
            .map(|workers| {
                workers
                    .iter()
                    .filter_map(|worker| worker["task_id"].as_str().map(str::to_string))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        for task in tasks {
            let body = serde_json::json!({ "reason": REQUEUE_REASON }).to_string();
            // The kernel stops the worker before it answers (SIGTERM, then up
            // to five seconds before SIGKILL; a worker has no handler for it).
            match client.send(
                "POST",
                &format!("/tasks/{}/reclaim?board={board}", encode(&task)),
                Some(&body),
                client.remaining(),
            ) {
                Ok(_) => {
                    requeued += 1;
                    log::info!("app exit: kanban task {task} (board {slug}) back in the queue");
                }
                // 409: it ended in the meantime.
                Err(err) => log::info!("app exit: kanban task {task} not handed back: {err}"),
            }
        }
    }
    Some(requeued)
}

fn encode(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

struct Client<'a> {
    api_base: &'a str,
    auth: Auth<'a>,
    deadline: Instant,
}

impl Client<'_> {
    fn remaining(&self) -> Duration {
        self.deadline.saturating_duration_since(Instant::now())
    }

    fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<&str>,
        timeout: Duration,
    ) -> Result<Value, String> {
        let timeout = timeout.min(self.remaining());
        if timeout.is_zero() {
            return Err("out of time".to_string());
        }
        let url = url::Url::parse(self.api_base).map_err(|err| err.to_string())?;
        if url.scheme() != "http" {
            return Err(format!("unsupported scheme {}", url.scheme()));
        }
        let host = url.host_str().ok_or("no host")?;
        let port = url.port_or_known_default().unwrap_or(80);
        let addr = (host, port)
            .to_socket_addrs()
            .map_err(|err| err.to_string())?
            .next()
            .ok_or("no address")?;
        let body = body.unwrap_or("");
        let auth_headers = match self.auth {
            Auth::LegacyToken(Some(token)) if !token.is_empty() => {
                format!("Authorization: Bearer {token}\r\nX-Hermes-Session-Token: {token}\r\n")
            }
            Auth::LegacyToken(_) => String::new(),
            Auth::GatewayTicket(mint) => {
                let ticket = mint()?;
                if ticket.is_empty() {
                    String::new()
                } else {
                    format!("X-Hermes-Gateway-Ticket: {ticket}\r\n")
                }
            }
        };

        let timeout = timeout.min(self.remaining());
        if timeout.is_zero() {
            return Err("out of time".to_string());
        }
        let request_deadline = Instant::now() + timeout;
        let mut stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT.min(timeout))
            .map_err(|err| err.to_string())?;

        let mut request = format!(
            "{method} {}{KANBAN_API}{path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
            url.path().trim_end_matches('/'),
            body.len()
        );
        request.push_str(&auth_headers);
        request.push_str("\r\n");
        request.push_str(body);
        let bytes = request.as_bytes();
        let mut written = 0usize;
        while written < bytes.len() {
            let rem = request_deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err("out of time".to_string());
            }
            let _ = stream.set_write_timeout(Some(rem));
            match stream.write(&bytes[written..]) {
                Ok(0) => return Err("short write".to_string()),
                Ok(n) => written += n,
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err.to_string()),
            }
        }

        // Enforce the overall request_deadline across every read chunk instead
        // of relying on SO_RCVTIMEO alone (which resets per recv() on slow
        // trickle responses and can overrun Fast shutdown budgets, #15).
        let mut response = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let rem = request_deadline.saturating_duration_since(Instant::now());
            if rem.is_zero() {
                return Err("out of time".to_string());
            }
            let _ = stream.set_read_timeout(Some(rem));
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    response.extend_from_slice(&buf[..n]);
                    if response.len() > 4 * 1024 * 1024 {
                        return Err("response too large".to_string());
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err.to_string()),
            }
        }
        let (status, body) = parse_response(&response)?;
        if !(200..300).contains(&status) {
            return Err(format!("{method} {path} -> HTTP {status}"));
        }
        serde_json::from_slice(&body).map_err(|err| err.to_string())
    }
}

/// Status and body of a `Connection: close` HTTP/1.1 response (chunked or not).
fn parse_response(response: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let split = response
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("incomplete response")?;
    let head = String::from_utf8_lossy(&response[..split]);
    let body = &response[split + 4..];
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("no status")?;
    let chunked = head.lines().skip(1).any(|line| {
        let line = line.to_ascii_lowercase();
        line.starts_with("transfer-encoding:") && line.contains("chunked")
    });
    Ok((
        status,
        if chunked {
            dechunk(body)?
        } else {
            body.to_vec()
        },
    ))
}

fn dechunk(mut body: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let line_end = body
            .windows(2)
            .position(|window| window == b"\r\n")
            .ok_or("bad chunk")?;
        let size_text = String::from_utf8_lossy(&body[..line_end]);
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| "bad chunk size")?;
        body = &body[line_end + 2..];
        if size == 0 {
            return Ok(out);
        }
        if body.len() < size {
            return Err("short chunk".to_string());
        }
        out.extend_from_slice(&body[..size]);
        body = body.get(size + 2..).unwrap_or(&[]);
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// A dashboard that answers the kanban routes below and records each
    /// request (request line, headers and body).
    pub(crate) fn fake_dashboard(
        respond: impl Fn(&str) -> (u16, String) + Send + 'static,
    ) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                let mut buf = vec![0u8; 8192];
                let mut got = Vec::new();
                loop {
                    let n = stream.read(&mut buf).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    got.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&got).to_string();
                    if let Some(end) = text.find("\r\n\r\n") {
                        let length = text[..end]
                            .lines()
                            .find_map(|line| {
                                line.to_ascii_lowercase()
                                    .strip_prefix("content-length:")
                                    .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                            })
                            .unwrap_or(0);
                        if got.len() >= end + 4 + length {
                            break;
                        }
                    }
                }
                let text = String::from_utf8_lossy(&got).to_string();
                let line = text.lines().next().unwrap_or("").to_string();
                log.lock().unwrap().push(text);
                let (status, body) = respond(&line);
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        (base, seen)
    }

    #[test]
    fn hands_every_running_task_back_through_the_kernels_reclaim() {
        let (base, seen) = fake_dashboard(|line| {
            let ok = |body: &str| (200, body.to_string());
            match line {
                l if l.starts_with("GET /api/plugins/kanban/boards ") => {
                    ok(r#"{"boards":[{"slug":"default"},{"slug":"team a"}],"current":"default"}"#)
                }
                l if l.starts_with("GET /api/plugins/kanban/workers/active?board=default ") => {
                    ok(r#"{"workers":[{"task_id":"t_1"},{"task_id":"t_2"}],"count":2}"#)
                }
                l if l.starts_with("GET /api/plugins/kanban/workers/active?board=team+a ") => {
                    ok(r#"{"workers":[{"task_id":"t_3"}],"count":1}"#)
                }
                l if l.starts_with("POST /api/plugins/kanban/tasks/t_2/reclaim") => {
                    (409, r#"{"detail":"not running"}"#.to_string())
                }
                l if l.starts_with("POST ") => ok(r#"{"ok":true}"#),
                _ => (404, "{}".to_string()),
            }
        });
        let requeued = requeue_running_tasks(&base, Some("tok"), Duration::from_secs(5));
        assert_eq!(requeued, Some(2));
        let seen = seen.lock().unwrap();
        let posts: Vec<&String> = seen.iter().filter(|r| r.starts_with("POST ")).collect();
        assert_eq!(posts.len(), 3);
        assert!(posts[0].starts_with("POST /api/plugins/kanban/tasks/t_1/reclaim?board=default "));
        assert!(posts[2].starts_with("POST /api/plugins/kanban/tasks/t_3/reclaim?board=team+a "));
        for post in &posts {
            assert!(post.contains("X-Hermes-Session-Token: tok"));
            assert!(post.ends_with(r#"{"reason":"desktop_exit"}"#));
        }
    }

    #[test]
    fn no_dashboard_costs_nothing() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        drop(listener);
        let started = Instant::now();
        assert_eq!(
            requeue_running_tasks(&base, None, Duration::from_secs(5)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn a_dashboard_that_does_not_answer_is_given_up_on_in_time() {
        // Accepts, never answers.
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let started = Instant::now();
        assert_eq!(
            requeue_running_tasks(&base, None, Duration::from_millis(300)),
            None
        );
        assert!(started.elapsed() < Duration::from_secs(2));
        drop(listener);
    }

    #[test]
    fn reads_plain_and_chunked_responses() {
        let plain = b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}";
        assert_eq!(parse_response(plain).unwrap(), (200, b"{}".to_vec()));
        let chunked =
            b"HTTP/1.1 409 Conflict\r\nTransfer-Encoding: chunked\r\n\r\n4\r\n{\"a\"\r\n3\r\n:1}\r\n0\r\n\r\n";
        assert_eq!(
            parse_response(chunked).unwrap(),
            (409, b"{\"a\":1}".to_vec())
        );
        assert!(parse_response(b"HTTP/1.1 200").is_err());
    }

    #[test]
    fn freeze_and_requeue_with_ticket_freezes_first_and_mints_fresh_originless_tickets() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        let (base, log) = fake_dashboard(|req| {
            let line = req.lines().next().unwrap_or("");
            if line.starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=") {
                (
                    200,
                    r#"{"ok":true,"frozen":true,"drained":true,"in_flight":0}"#.to_string(),
                )
            } else if line.starts_with("GET /api/plugins/kanban/boards ") {
                (200, r#"{"boards":[{"slug":"default"}]}"#.to_string())
            } else if line.starts_with("GET /api/plugins/kanban/workers/active?board=default ") {
                (200, r#"{"workers":[{"task_id":"t_9"}]}"#.to_string())
            } else if line.starts_with("POST /api/plugins/kanban/tasks/t_9/reclaim?board=default ")
            {
                (200, r#"{"ok":true}"#.to_string())
            } else {
                (404, "{}".to_string())
            }
        });

        let seq = AtomicUsize::new(0);
        let mint = || {
            let n = seq.fetch_add(1, Ordering::SeqCst) + 1;
            Ok(format!("single-use-t{n}"))
        };

        let res =
            freeze_and_requeue_running_tasks_with_ticket(&base, &mint, Duration::from_secs(5));
        assert!(res.freeze_supported);
        assert!(res.freeze_confirmed_drained);
        assert_eq!(res.in_flight, Some(0));
        assert_eq!(res.reclaimed, Some(1));

        let seen = log.lock().unwrap();
        assert_eq!(seen.len(), 4);
        assert!(seen[0].starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds="));
        assert!(seen[1].starts_with("GET /api/plugins/kanban/boards "));
        assert!(seen[2].starts_with("GET /api/plugins/kanban/workers/active?board=default "));
        assert!(seen[3].starts_with("POST /api/plugins/kanban/tasks/t_9/reclaim?board=default "));
        for (i, req) in seen.iter().enumerate() {
            assert!(
                req.contains(&format!("X-Hermes-Gateway-Ticket: single-use-t{}", i + 1)),
                "missing fresh ticket on request {i}: {req}"
            );
            assert!(!req.to_ascii_lowercase().contains("origin:"));
            assert!(!req.to_ascii_lowercase().contains("authorization:"));
            assert!(!req.to_ascii_lowercase().contains("x-hermes-session-token:"));
        }
    }

    #[test]
    fn freeze_and_requeue_reports_unconfirmed_when_in_flight_not_drained() {
        let (base, log) = fake_dashboard(|req| {
            let line = req.lines().next().unwrap_or("");
            if line.starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=") {
                (
                    200,
                    r#"{"ok":true,"frozen":true,"drained":false,"in_flight":2}"#.to_string(),
                )
            } else {
                (200, r#"{"boards":[]}"#.to_string())
            }
        });
        let mint = || Ok("single-use-t1".to_string());
        let res =
            freeze_and_requeue_running_tasks_with_ticket(&base, &mint, Duration::from_secs(5));
        assert!(res.freeze_supported);
        assert!(!res.freeze_confirmed_drained);
        assert_eq!(res.in_flight, Some(2));
        assert_eq!(res.reclaimed, None);
        // Must stop immediately without proceeding to boards/reclaim when drain failed (#10).
        assert_eq!(log.lock().unwrap().len(), 1);
    }

    #[test]
    fn freeze_requires_explicit_zero_in_flight() {
        let (base, log) = fake_dashboard(|req| {
            let line = req.lines().next().unwrap_or("");
            if line.starts_with("POST /api/plugins/kanban/dispatch/freeze?timeout_seconds=") {
                (
                    200,
                    r#"{"ok":true,"frozen":true,"drained":true}"#.to_string(),
                )
            } else {
                (200, r#"{"boards":[]}"#.to_string())
            }
        });
        let mint = || Ok("single-use-t1".to_string());
        let res =
            freeze_and_requeue_running_tasks_with_ticket(&base, &mint, Duration::from_secs(5));
        assert!(res.freeze_supported);
        assert!(!res.freeze_confirmed_drained);
        assert_eq!(res.in_flight, None);
        assert_eq!(res.reclaimed, None);
        assert_eq!(log.lock().unwrap().len(), 1);
    }

    #[test]
    fn slow_drip_response_respects_total_budget_deadline() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut req = [0u8; 1024];
                let _ = stream.read(&mut req);
                let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n");
                for _ in 0..25 {
                    std::thread::sleep(Duration::from_millis(80));
                    if stream.write_all(b" ").is_err() {
                        break;
                    }
                    let _ = stream.flush();
                }
            }
        });

        let base = format!("http://{addr}");
        let mint = || Ok("single-use-t1".to_string());
        let started = Instant::now();
        let res =
            freeze_and_requeue_running_tasks_with_ticket(&base, &mint, Duration::from_millis(300));
        let elapsed = started.elapsed();
        assert!(!res.freeze_confirmed_drained);
        assert!(
            elapsed < Duration::from_millis(900),
            "slow-drip response must abort near 300ms budget, took {elapsed:?}"
        );
        let _ = server.join();
    }
}
