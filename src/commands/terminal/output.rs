//! One ordered stream for live delivery and reconnect. A separate blocking
//! reader lets a partially filled batch expire even when the PTY goes quiet.
use std::collections::VecDeque;
use std::io::{self, Read};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::task::Poll;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::{drain_utf8, TerminalEventPayload};

const HISTORY_BYTES: usize = 512 * 1024;
// Bound per-frame overhead too: half a million one-byte echoes would
// otherwise require tens of MiB and an impractically large attach response.
const HISTORY_FRAMES: usize = 4096;
const BATCH_BYTES: usize = 16 * 1024;
const BATCH_WINDOW: Duration = Duration::from_millis(16);
const CHILD_POLL: Duration = Duration::from_millis(200);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub terminal_id: String,
    pub profile: String,
    pub cwd: String,
    pub shell: String,
    pub hermes_home: String,
    pub hermes_bin: Option<String>,
    pub hermes_ready: bool,
    pub pid: Option<u32>,
    pub alive: bool,
    pub exit_code: Option<i32>,
    pub created_at_ms: u64,
    pub last_seq: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttachResult {
    pub terminal_id: String,
    pub hermes_home: String,
    pub hermes_bin: Option<String>,
    pub hermes_ready: bool,
    pub alive: bool,
    pub exit_code: Option<i32>,
    pub last_seq: u64,
    pub truncated: bool,
    pub chunks: Vec<TerminalEventPayload>,
}

pub(super) enum Output {
    Data(String),
    Error(String),
    Exit(Option<i32>),
}

pub(super) struct History {
    pub info: SessionInfo,
    chunks: VecDeque<TerminalEventPayload>,
    bytes: usize,
}

impl History {
    pub fn new(info: SessionInfo) -> Self {
        Self {
            info,
            chunks: VecDeque::new(),
            bytes: 0,
        }
    }

    // Record before emitting. A subscriber can subscribe first, attach, then
    // discard live duplicates through lastSeq without leaving a race window.
    pub fn record(&mut self, output: Output) -> TerminalEventPayload {
        self.info.last_seq += 1;
        let (kind, data, message) = match output {
            Output::Data(text) => ("data", Some(text), None),
            Output::Error(error) => ("error", None, Some(error)),
            Output::Exit(code) => {
                self.info.alive = false;
                self.info.exit_code = code;
                ("exit", None, None)
            }
        };
        let event = TerminalEventPayload {
            terminal_id: self.info.terminal_id.clone(),
            seq: self.info.last_seq,
            kind: kind.into(),
            data,
            exit_code: self.info.exit_code,
            message,
        };
        // Batches are at most 16 KiB. Evict complete frames, never a partial
        // character or the prefix of an event the client might already have.
        self.bytes += event.data.as_ref().map_or(0, String::len);
        self.chunks.push_back(event.clone());
        while self.bytes > HISTORY_BYTES || self.chunks.len() > HISTORY_FRAMES {
            let old = self.chunks.pop_front().unwrap();
            self.bytes -= old.data.as_ref().map_or(0, String::len);
        }
        event
    }

    pub fn attach(&self, after: u64) -> TerminalAttachResult {
        let start = self.chunks.partition_point(|event| event.seq <= after);
        TerminalAttachResult {
            terminal_id: self.info.terminal_id.clone(),
            hermes_home: self.info.hermes_home.clone(),
            hermes_bin: self.info.hermes_bin.clone(),
            hermes_ready: self.info.hermes_ready,
            alive: self.info.alive,
            exit_code: self.info.exit_code,
            last_seq: self.info.last_seq,
            truncated: self
                .chunks
                .front()
                .is_some_and(|event| event.seq > after.saturating_add(1)),
            chunks: self.chunks.range(start..).cloned().collect(),
        }
    }
}

#[derive(Default)]
struct Batch {
    data: String,
    // The first readable bytes after idle go straight to the webview. Only
    // subsequent reads inside this window wait for a coalesced trailing frame.
    next_emit: Option<Instant>,
}

impl Batch {
    fn push(&mut self, mut text: &str, now: Instant, emit: &mut impl FnMut(String)) {
        while !text.is_empty() {
            let room = BATCH_BYTES - self.data.len();
            let split = text.floor_char_boundary(room.min(text.len()));
            self.data.push_str(&text[..split]);
            text = &text[split..];
            if self.data.len() == BATCH_BYTES
                || !text.is_empty()
                || self.next_emit.is_none_or(|t| now >= t)
            {
                self.flush(now, emit);
            }
        }
    }

    fn remaining(&self, now: Instant) -> Option<Duration> {
        if self.data.is_empty() {
            return None;
        }
        self.next_emit.map(|t| t.saturating_duration_since(now))
    }

    fn flush(&mut self, now: Instant, emit: &mut impl FnMut(String)) {
        if !self.data.is_empty() {
            self.next_emit = Some(now + BATCH_WINDOW);
            emit(std::mem::take(&mut self.data));
        }
    }
}

pub(super) fn read_pty(
    mut reader: Box<dyn Read + Send>,
) -> io::Result<Receiver<io::Result<String>>> {
    // Bound queued reads independently of the history so slow webviews exert
    // backpressure instead of accumulating unbounded pending JSON events.
    let (tx, rx) = mpsc::sync_channel(8);
    thread::Builder::new()
        .name("pty-reader".into())
        .spawn(move || {
            let mut buf = [0; 8192];
            let mut pending = Vec::new();
            let result = loop {
                match reader.read(&mut buf) {
                    Ok(0) => break Ok(()),
                    Ok(n) => {
                        pending.extend_from_slice(&buf[..n]);
                        let data = drain_utf8(&mut pending);
                        if !data.is_empty() && tx.send(Ok(data)).is_err() {
                            return;
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => break Err(e),
                }
            };
            if !pending.is_empty() {
                let _ = tx.send(Ok(String::from_utf8_lossy(&pending).into_owned()));
            }
            if let Err(e) = result {
                let _ = tx.send(Err(e));
            }
        })?;
    Ok(rx)
}

pub(super) fn pump(
    rx: Receiver<io::Result<String>>,
    mut poll_exit: impl FnMut() -> Poll<Option<i32>>,
    mut emit: impl FnMut(Output),
) -> Option<i32> {
    let mut batch = Batch::default();
    let mut status = Poll::Pending;
    let mut next_check = Instant::now() + CHILD_POLL;
    loop {
        let now = Instant::now();
        if status.is_pending() && now >= next_check {
            // ConPTY may not close its output handle until the master is
            // dropped. Reap independently of EOF while continuing to drain.
            status = poll_exit();
            next_check = now + CHILD_POLL;
        }
        let remaining = batch.remaining(now).unwrap_or(CHILD_POLL);
        if remaining.is_zero() {
            batch.flush(Instant::now(), &mut |s| emit(Output::Data(s)));
            continue;
        }
        match rx.recv_timeout(remaining) {
            Ok(Ok(data)) => batch.push(&data, Instant::now(), &mut |s| emit(Output::Data(s))),
            Ok(Err(error)) => {
                batch.flush(Instant::now(), &mut |s| emit(Output::Data(s)));
                emit(Output::Error(error.to_string()));
            }
            Err(RecvTimeoutError::Timeout) => {
                batch.flush(Instant::now(), &mut |s| emit(Output::Data(s)));
                // A descendant may have inherited the slave. After the shell
                // exits, finish the session once queued output has drained.
                if status.is_ready() && remaining == CHILD_POLL {
                    break;
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
    batch.flush(Instant::now(), &mut |s| emit(Output::Data(s)));
    // EOF and process exit may arrive in either order. Don't hold a session
    // lock across wait(): close/shutdown must still be able to kill the child.
    loop {
        if let Poll::Ready(code) = status {
            return code;
        }
        status = poll_exit();
        if status.is_pending() {
            thread::sleep(Duration::from_millis(10));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::time::{Duration, Instant};

    #[test]
    fn replay_evicts_whole_utf8_frames_and_tracks_every_event() {
        let mut history = History::new(SessionInfo {
            terminal_id: "t".into(),
            profile: "p".into(),
            cwd: ".".into(),
            shell: "sh".into(),
            hermes_home: "home".into(),
            hermes_bin: Some("desktop-bin/hermes".into()),
            hermes_ready: true,
            pid: Some(123),
            alive: true,
            exit_code: None,
            created_at_ms: 1,
            last_seq: 0,
        });
        let data = "🍀".repeat(BATCH_BYTES / 4);
        for _ in 0..=HISTORY_BYTES / BATCH_BYTES {
            history.record(Output::Data(data.clone()));
        }
        let snapshot = history.attach(0);
        assert!(snapshot.truncated);
        assert_eq!(snapshot.chunks[0].seq, 2);
        assert!(snapshot
            .chunks
            .iter()
            .all(|chunk| chunk.data.as_ref() == Some(&data)));
        assert!(!history.attach(1).truncated);
        let cursor = snapshot.last_seq;
        history.record(Output::Error("test".into()));
        history.record(Output::Exit(Some(13)));
        let delta = history.attach(cursor);
        assert!(!delta.alive);
        assert!(!delta.truncated);
        assert_eq!(delta.exit_code, Some(13));
        assert_eq!(delta.last_seq, cursor + 2);
        assert_eq!(
            serde_json::to_value(&delta.chunks).unwrap(),
            serde_json::json!([
                {"terminalId":"t","kind":"error","message":"test","seq":cursor+1},
                {"terminalId":"t","kind":"exit","exitCode":13,"seq":cursor+2}
            ])
        );
        assert!(history.attach(u64::MAX).chunks.is_empty());
    }

    #[test]
    fn idle_echo_is_immediate_and_a_burst_keeps_the_first_deadline() {
        let mut batch = Batch::default();
        let mut frames = Vec::new();
        let start = Instant::now();
        batch.push("h", start, &mut |s| frames.push(s));
        assert_eq!(frames, vec!["h"]);
        assert_eq!(batch.remaining(start), None);

        for ms in 1..16 {
            batch.push("中", start + Duration::from_millis(ms), &mut |s| {
                frames.push(s)
            });
        }
        assert_eq!(frames.len(), 1);
        assert_eq!(batch.remaining(start + BATCH_WINDOW), Some(Duration::ZERO));
        batch.flush(start + BATCH_WINDOW, &mut |s| frames.push(s));
        assert_eq!(frames[1], "中".repeat(15));

        batch.push("e", start + BATCH_WINDOW * 3, &mut |s| frames.push(s));
        assert_eq!(frames[2], "e");
        assert_eq!(batch.remaining(start + BATCH_WINDOW * 3), None);
    }

    #[test]
    fn batch_flushes_on_first_deadline_or_size_without_splitting_utf8() {
        let mut batch = Batch::default();
        let start = Instant::now();
        let mut frames = Vec::new();
        let mut emit = |s| frames.push(s);
        batch.push("中", start, &mut emit);
        batch.push("a", start + Duration::from_millis(15), &mut emit);
        assert_eq!(
            batch.remaining(start + Duration::from_millis(15)),
            Some(Duration::from_millis(1))
        );
        assert_eq!(
            batch.remaining(start + Duration::from_millis(16)),
            Some(Duration::ZERO)
        );
        batch.flush(start + BATCH_WINDOW, &mut emit);
        let large = "x".repeat(16 * 1024 - 1) + "🌍" + &"y".repeat(16 * 1024);
        batch.push(&large, start + BATCH_WINDOW, &mut emit);
        batch.flush(start + BATCH_WINDOW, &mut emit);
        assert_eq!(frames[0], "中");
        assert_eq!(frames[1], "a");
        assert_eq!(frames[2].len(), 16 * 1024 - 1);
        assert_eq!(frames[3].len(), 16 * 1024);
        assert_eq!(frames[2..].concat(), large);
        assert_eq!(batch.remaining(start), None);
    }
}
