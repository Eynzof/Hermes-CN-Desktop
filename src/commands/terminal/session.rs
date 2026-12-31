//! Session registration and PTY lifetime. The pool only protects membership;
//! blocking I/O, event delivery and process teardown always run outside it.
use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::sync::{Arc, Mutex, RwLock};
use std::task::Poll;
use std::thread;

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use super::output::{self, History, Output, SessionInfo, TerminalAttachResult};
use super::{now_ms, TerminalEventPayload, TerminalStartResult};

const MAX_EXITED: usize = 8;
const ENDED: &str = "终端会话已结束，请重新打开。";

type Writer = Arc<Mutex<Box<dyn Write + Send>>>;
type Master = Arc<Mutex<Box<dyn MasterPty + Send>>>;

struct Pty {
    child: Box<dyn Child + Send>,
    master: Master,
    writer: Writer,
}

impl Pty {
    fn stop(mut self) {
        if matches!(self.child.try_wait(), Ok(Some(_))) {
            return;
        }
        #[cfg(unix)]
        self.stop_jobs();
        let _ = self.child.kill();
        // portable-pty's kill may return before the child is reaped.
        let _ = self.child.wait();
    }

    #[cfg(unix)]
    fn stop_jobs(&self) {
        use crate::process::process_util::{process_kill_target, signal_process_group};
        let Some(pid) = self.child.process_id().and_then(process_kill_target) else {
            return;
        };
        // portable-pty starts a new session. Only signal groups verified to
        // belong to that unreaped shell, never our own process group.
        let foreground = self
            .master
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .process_group_leader();
        // SAFETY: getsid is a read-only query for validated positive PIDs.
        if unsafe { libc::getsid(pid) } != pid {
            return;
        }
        if let Some(fg) = foreground.filter(|&fg| fg > 1 && fg != pid) {
            if unsafe { libc::getsid(fg) } == pid {
                signal_process_group(fg as u32, libc::SIGKILL);
            }
        }
        signal_process_group(pid as u32, libc::SIGKILL);
    }
}

struct Session {
    pty: Mutex<Option<Pty>>,
    // Await this turn before scheduling blocking work. One stalled paste must
    // not fill the runtime's blocking pool with writers waiting on one lock.
    write_turn: tokio::sync::Mutex<()>,
    history: Mutex<History>,
}

impl Session {
    fn handle<T>(&self, get: impl FnOnce(&Pty) -> T) -> Result<T, String> {
        let pty = self.pty.lock().unwrap_or_else(|e| e.into_inner());
        pty.as_ref().map(get).ok_or_else(|| ENDED.into())
    }

    fn stop(&self) {
        let pty = self.pty.lock().unwrap_or_else(|e| e.into_inner()).take();
        if let Some(pty) = pty {
            pty.stop();
        }
    }

    fn poll_exit(&self) -> Poll<Option<i32>> {
        let mut slot = self.pty.lock().unwrap_or_else(|e| e.into_inner());
        let Some(pty) = slot.as_mut() else {
            return Poll::Ready(None);
        };
        let code = match pty.child.try_wait() {
            Ok(None) => return Poll::Pending,
            Ok(Some(status)) => Some(status.exit_code() as i32),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => return Poll::Pending,
            Err(_) => None,
        };
        let finished = slot.take();
        drop(slot);
        // ClosePseudoConsole can wait on the reader. The output pump must
        // keep draining the bounded queue while Windows closes the master.
        #[cfg(windows)]
        tauri::async_runtime::spawn_blocking(move || drop(finished));
        #[cfg(not(windows))]
        drop(finished);
        Poll::Ready(code)
    }

    fn record(&self, output: Output) -> TerminalEventPayload {
        self.history
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .record(output)
    }
}

#[derive(Default)]
struct Pool {
    sessions: HashMap<String, Arc<Session>>,
    exited: VecDeque<String>,
}

#[derive(Default)]
pub(super) struct TerminalManager {
    // A racing shutdown either prevents the spawn or sees its registered
    // child. Never hold this guard across initial input or a PTY read.
    stopped: RwLock<bool>,
    pool: Mutex<Pool>,
}

impl TerminalManager {
    fn pool(&self) -> std::sync::MutexGuard<'_, Pool> {
        self.pool.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn session(&self, key: &str) -> Result<Arc<Session>, String> {
        self.pool()
            .sessions
            .get(key)
            .cloned()
            .ok_or_else(|| ENDED.into())
    }

    pub fn start(
        self: &Arc<Self>,
        cmd: CommandBuilder,
        size: PtySize,
        meta: &TerminalStartResult,
        initial: Option<String>,
        emit: impl Fn(TerminalEventPayload) + Send + 'static,
    ) -> Result<(), String> {
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|e| format!("无法打开终端：{e}"))?;
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("无法读取终端输出：{e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("无法写入终端：{e}"))?;

        let stopped = self.stopped.read().unwrap_or_else(|e| e.into_inner());
        if *stopped {
            return Err("应用正在退出，无法启动终端。".into());
        }
        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("无法启动终端 Shell：{e}"))?;
        drop(pair.slave);
        let key = meta.terminal_id.clone();
        let info = SessionInfo {
            terminal_id: key.clone(),
            shell: meta.shell.clone(),
            cwd: meta.cwd.clone(),
            profile: meta.profile.clone(),
            hermes_home: meta.hermes_home.clone(),
            hermes_bin: meta.hermes_bin.clone(),
            hermes_ready: meta.hermes_ready,
            pid: child.process_id(),
            created_at_ms: now_ms(),
            alive: true,
            last_seq: 0,
            exit_code: None,
        };
        let session = Arc::new(Session {
            history: Mutex::new(History::new(info)),
            write_turn: tokio::sync::Mutex::new(()),
            pty: Mutex::new(Some(Pty {
                child,
                master: Arc::new(Mutex::new(pair.master)),
                writer: Arc::new(Mutex::new(writer)),
            })),
        });
        self.pool().sessions.insert(key.clone(), session.clone());
        drop(stopped);

        // Start draining before initial input: an echoing shell can otherwise
        // fill both directions of the PTY and deadlock startup.
        let manager = self.clone();
        let pump = output::read_pty(reader).and_then(|rx| {
            thread::Builder::new()
                .name("pty-output".into())
                .spawn(move || {
                    let code = output::pump(
                        rx,
                        || session.poll_exit(),
                        |output| emit(session.record(output)),
                    );
                    let event = session.record(Output::Exit(code));
                    manager.remember_exit(&key);
                    emit(event);
                })
        });
        let result = pump
            .map_err(|e| format!("无法启动终端输出线程：{e}"))
            .and_then(|_| {
                if let Some(input) = initial {
                    self.write(&meta.terminal_id, &input)?;
                }
                Ok(())
            });
        if result.is_err() {
            self.close(&meta.terminal_id);
        }
        result
    }

    fn remember_exit(&self, key: &str) {
        let mut pool = self.pool();
        if pool.sessions.contains_key(key) {
            pool.exited.push_back(key.into());
            if pool.exited.len() > MAX_EXITED {
                let oldest = pool.exited.pop_front().unwrap();
                pool.sessions.remove(&oldest);
            }
        }
    }

    pub fn list(&self) -> Vec<SessionInfo> {
        let sessions: Vec<_> = self.pool().sessions.values().cloned().collect();
        let mut info: Vec<_> = sessions
            .iter()
            .map(|session| {
                session
                    .history
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .info
                    .clone()
            })
            .collect();
        info.sort_by(|a, b| {
            (a.created_at_ms, &a.terminal_id).cmp(&(b.created_at_ms, &b.terminal_id))
        });
        info
    }

    pub fn attach(&self, key: &str, after: u64) -> Result<TerminalAttachResult, String> {
        Ok(self
            .session(key)?
            .history
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .attach(after))
    }

    pub async fn write_input(self: &Arc<Self>, key: String, data: String) -> Result<(), String> {
        let session = self.session(&key)?;
        let _turn = session.write_turn.lock().await;
        let manager = self.clone();
        tauri::async_runtime::spawn_blocking(move || manager.write(&key, &data))
            .await
            .map_err(|e| crate::error::logged_error("写入终端任务失败，请重试", e))?
    }

    fn write(&self, key: &str, data: &str) -> Result<(), String> {
        let writer = self.session(key)?.handle(|pty| pty.writer.clone())?;
        let mut writer = writer
            .lock()
            .map_err(|e| crate::error::AppError::from(e).to_string())?;
        writer
            .write_all(data.as_bytes())
            .and_then(|_| writer.flush())
            .map_err(|e| format!("写入终端失败：{e}"))
    }

    pub fn resize(&self, key: &str, size: PtySize) -> Result<(), String> {
        let master = self.session(key)?.handle(|pty| pty.master.clone())?;
        let master = master
            .lock()
            .map_err(|e| crate::error::AppError::from(e).to_string())?;
        master
            .resize(size)
            .map_err(|e| format!("调整终端大小失败：{e}"))
    }

    pub fn close(&self, key: &str) {
        // If a close wins the race, shutdown must still wait for that child
        // to be reaped even though it has already left the pool.
        let _closing = self.stopped.read().unwrap_or_else(|e| e.into_inner());
        let session = {
            let mut pool = self.pool();
            pool.exited.retain(|id| id != key);
            pool.sessions.remove(key)
        };
        if let Some(session) = session {
            session.stop();
        }
    }

    pub fn shutdown(&self) {
        let pool = {
            let mut stopped = self.stopped.write().unwrap_or_else(|e| e.into_inner());
            *stopped = true;
            std::mem::take(&mut *self.pool())
        };
        for session in pool.sessions.into_values() {
            session.stop();
        }
    }
}

#[cfg(all(test, unix))]
pub(super) mod tests {
    use super::super::TERMINALS;
    use super::*;
    use pretty_assertions::assert_eq;
    use std::path::Path;
    use std::time::{Duration, Instant};

    pub(in crate::commands::terminal) fn test_terminal(key: &str) -> u32 {
        let dir = tempfile::tempdir().unwrap();
        *TERMINALS.stopped.write().unwrap() = false;
        shell(&TERMINALS, dir.path(), key, "", |_| {}).unwrap();
        TERMINALS
            .list()
            .iter()
            .find(|s| s.terminal_id == key)
            .unwrap()
            .pid
            .unwrap()
    }

    fn until(mut check: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !check() {
            assert!(Instant::now() < deadline, "timed out waiting for PTY");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn shell(
        manager: &Arc<TerminalManager>,
        dir: &Path,
        key: &str,
        script: &str,
        emit: impl Fn(TerminalEventPayload) + Send + 'static,
    ) -> Result<(), String> {
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.env_clear();
        cmd.env("HOME", dir);
        cmd.env("PATH", "/usr/bin:/bin");
        cmd.cwd(dir);
        if !script.is_empty() {
            cmd.args(["-c", script]);
        }
        let meta = TerminalStartResult {
            terminal_id: key.into(),
            profile: "test".into(),
            cwd: dir.display().to_string(),
            shell: "/bin/sh".into(),
            hermes_home: dir.display().to_string(),
            hermes_bin: None,
            hermes_ready: false,
            managed_runtime: None,
        };
        manager.start(cmd, PtySize::default(), &meta, None, emit)
    }

    #[test]
    #[serial_test::serial]
    fn real_pty_reconnect_replays_exactly_the_missing_live_events_and_exit() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        let (tx, rx) = std::sync::mpsc::channel();
        shell(
            &manager,
            dir.path(),
            "a",
            "printf '首段'; read -r line; printf '尾段🌍'; exit 7",
            move |event| {
                tx.send(event).unwrap();
            },
        )
        .unwrap();
        let first = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(first.data.as_deref(), Some("首段"));
        let list = manager.list();
        assert_eq!(list.len(), 1);
        let pid = list[0].pid.unwrap();
        assert!(crate::process::process_util::pid_is_running(pid));
        let value = serde_json::to_value(&list[0]).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "terminalId":"a", "profile":"test", "cwd":dir.path(), "shell":"/bin/sh",
                "hermesHome":dir.path(), "hermesBin":null, "hermesReady":false,
                "pid":pid, "alive":true, "exitCode":null, "createdAtMs":list[0].created_at_ms, "lastSeq":1
            })
        );
        assert_eq!(manager.attach("a", 0).unwrap().chunks[0].seq, 1);
        assert!(manager.attach("a", first.seq).unwrap().chunks.is_empty());
        manager.resize("a", PtySize::default()).unwrap();
        assert_eq!(manager.list()[0].pid, Some(pid));
        manager.write("a", "go\r").unwrap();
        let mut events = Vec::new();
        loop {
            let event = rx.recv_timeout(Duration::from_secs(5)).unwrap();
            let exited = event.kind == "exit";
            events.push(event);
            if exited {
                break;
            }
        }
        let delta = manager.attach("a", first.seq).unwrap();
        assert_eq!(
            serde_json::to_value(&delta.chunks).unwrap(),
            serde_json::to_value(&events).unwrap()
        );
        assert_eq!(delta.chunks.last().unwrap().kind, "exit");
        assert!(delta
            .chunks
            .iter()
            .filter_map(|e| e.data.as_deref())
            .collect::<String>()
            .contains("尾段🌍"));
        assert_eq!(delta.exit_code, Some(7));
        assert!(!delta.alive);
        assert!(!manager.list()[0].alive);
        assert!(manager.write("a", "late").is_err());
        assert!(!crate::process::process_util::pid_is_running(pid));
        manager.close("a");
        assert!(manager.attach("a", 0).is_err());
    }

    #[test]
    #[serial_test::serial]
    fn real_pty_early_and_concurrent_close_reap_every_child() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        for i in 0..20 {
            let key = format!("close-{i}");
            shell(&manager, dir.path(), &key, "", |_| {}).unwrap();
            let pid = manager.list()[0].pid.unwrap();
            std::thread::scope(|scope| {
                scope.spawn(|| manager.close(&key));
                manager.close(&key);
            });
            assert!(manager.list().is_empty());
            assert!(
                !crate::process::process_util::pid_is_running(pid),
                "unreaped PID {pid}"
            );
        }
        manager.shutdown();
        assert!(shell(&manager, dir.path(), "late", "", |_| {}).is_err());
    }

    #[test]
    #[serial_test::serial]
    fn explicit_close_reaps_even_a_shell_ignoring_hangup() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        shell(
            &manager,
            dir.path(),
            "hup",
            "trap '' HUP; printf ready; exec sleep 30",
            |_| {},
        )
        .unwrap();
        until(|| manager.list()[0].last_seq > 0);
        let pid = manager.list()[0].pid.unwrap();
        manager.close("hup");
        assert!(!crate::process::process_util::pid_is_running(pid));
    }

    #[test]
    #[serial_test::serial]
    fn blocked_writer_cannot_hold_another_terminal_or_shutdown() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        for id in ["busy", "free"] {
            shell(&manager, dir.path(), id, "read -r line", |_| {}).unwrap();
        }
        let writer = manager
            .session("busy")
            .unwrap()
            .handle(|pty| pty.writer.clone())
            .unwrap();
        let held = writer.lock().unwrap();
        let busy = manager.clone();
        let worker = thread::spawn(move || busy.write("busy", "blocked"));
        until(|| Arc::strong_count(&writer) >= 3);
        let (tx, rx) = std::sync::mpsc::channel();
        let free = manager.clone();
        let control = thread::spawn(move || {
            free.write("free", "ready\r").unwrap();
            free.attach("busy", 0).unwrap();
            free.shutdown();
            tx.send(()).unwrap();
        });
        let result = rx.recv_timeout(Duration::from_secs(5));
        drop(held);
        result.unwrap();
        let _ = worker.join().unwrap();
        control.join().unwrap();
        assert!(manager.list().is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn real_pty_bulk_output_is_complete_but_replay_is_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        let (tx, rx) = std::sync::mpsc::channel();
        shell(
            &manager,
            dir.path(),
            "bulk",
            r"head -c 5242880 /dev/zero | tr '\000' x",
            move |event| {
                tx.send(event).unwrap();
            },
        )
        .unwrap();
        let mut total = 0;
        let mut seq = 0;
        loop {
            let event = rx.recv_timeout(Duration::from_secs(10)).unwrap();
            seq += 1;
            assert_eq!(event.seq, seq);
            if event.kind == "exit" {
                assert_eq!(event.exit_code, Some(0));
                break;
            }
            let data = event.data.unwrap();
            assert!(data.len() <= 16 * 1024);
            total += data.len();
        }
        assert_eq!(total, 5 * 1024 * 1024);
        let started = Instant::now();
        let replay = manager.attach("bulk", 0).unwrap();
        eprintln!(
            "5 MiB PTY: {} data events, attach {:?}",
            seq - 1,
            started.elapsed()
        );
        assert!(replay.truncated);
        assert_eq!(replay.last_seq, seq);
        let retained: usize = replay
            .chunks
            .iter()
            .filter_map(|e| e.data.as_ref())
            .map(String::len)
            .sum();
        assert!((496 * 1024..=512 * 1024).contains(&retained));
    }

    #[test]
    #[serial_test::serial]
    fn shutdown_racing_start_never_leaves_a_session_registered() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        let barrier = std::sync::Barrier::new(2);
        thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                let _ = shell(&manager, dir.path(), "race", "", |_| {});
            });
            barrier.wait();
            manager.shutdown();
        });
        assert!(manager.list().is_empty());
    }

    #[test]
    #[serial_test::serial]
    fn retains_only_the_last_eight_natural_exits() {
        let dir = tempfile::tempdir().unwrap();
        let manager = Arc::new(TerminalManager::default());
        for i in 0..10 {
            let key = format!("exit-{i}");
            shell(&manager, dir.path(), &key, "exit 0", |_| {}).unwrap();
            until(|| !manager.attach(&key, 0).unwrap().alive);
        }
        assert_eq!(manager.list().len(), 8);
        assert!(manager.attach("exit-1", 0).is_err());
        assert!(manager.attach("exit-2", 0).is_ok());
    }
}
