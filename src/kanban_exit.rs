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
    let client = Client {
        api_base,
        token,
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
    token: Option<&'a str>,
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
        let mut stream = TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT.min(timeout))
            .map_err(|err| err.to_string())?;
        let _ = stream.set_read_timeout(Some(timeout));
        let _ = stream.set_write_timeout(Some(timeout));

        let body = body.unwrap_or("");
        let mut request = format!(
            "{method} {}{KANBAN_API}{path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
            url.path().trim_end_matches('/'),
            body.len()
        );
        if let Some(token) = self.token.filter(|token| !token.is_empty()) {
            request.push_str(&format!(
                "Authorization: Bearer {token}\r\nX-Hermes-Session-Token: {token}\r\n"
            ));
        }
        request.push_str("\r\n");
        request.push_str(body);
        stream
            .write_all(request.as_bytes())
            .map_err(|err| err.to_string())?;
        let mut response = Vec::new();
        stream
            .read_to_end(&mut response)
            .map_err(|err| err.to_string())?;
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
}
