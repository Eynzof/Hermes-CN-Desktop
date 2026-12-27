//! Windows: ask a gateway to shut down, and end it outright only when it does
//! not. (On unix the callers send SIGTERM, which the gateway handles itself.)
//!
//! A console-less Windows process gets no signal it could handle, so the app
//! used to `taskkill /F` its gateways. A gateway ended that way records
//! nothing: the kanban tasks it was running count as crashed, and three at
//! once are blocked until someone unblocks them.
//!
//! The kernel has a channel for this. `hermes gateway stop` writes
//! `.gateway-planned-stop.json` into the gateway's home, and the gateway looks
//! for it twice a second (`gateway/run.py::_run_planned_stop_watcher`). This
//! writes the same file instead of running that command, which costs a kernel
//! start first and refuses while a turn or a task is running
//! (`refuse_while_sessions_live`), the very case that matters here.
//!
//! The file names a pid and lies in one home, so a gateway of another install,
//! or of another Windows user, never acts on it. A kernel that does not know
//! the file, and a wedged gateway, are ended as before once the wait is over.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System};

const MARKER_FILE: &str = ".gateway-planned-stop.json";
/// How long a helper process (an MCP server, a tool) gets to follow a gateway
/// that has shut down, and a killed gateway to disappear.
const LEFTOVER_GRACE: Duration = Duration::from_millis(500);
const POLL: Duration = Duration::from_millis(100);

/// A gateway the caller identified as this app's, and the home it runs in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub home: String,
    pub pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stopped {
    pub pid: u32,
    /// It shut down by itself; otherwise it was ended outright.
    pub graceful: bool,
    pub took: Duration,
}

/// Stop `targets`, waiting at most `wait` in total for them to shut down.
/// `after_request` runs once they have been asked, inside that wait. A target
/// that is not running is left out of the result. Blocking.
pub fn stop_gateways(targets: &[Target], wait: Duration, after_request: &dyn Fn()) -> Vec<Stopped> {
    stop_gateways_with_leftover_grace(targets, wait, LEFTOVER_GRACE, after_request)
}

/// Like [`stop_gateways`], with a caller-specified `leftover_grace` (used by
/// fast OS-shutdown budgets so Windows `WM_ENDSESSION` stays within 3.5s).
pub fn stop_gateways_with_leftover_grace(
    targets: &[Target],
    wait: Duration,
    leftover_grace: Duration,
    after_request: &dyn Fn(),
) -> Vec<Stopped> {
    let begun = Instant::now();
    let mut processes = Processes::new();
    // Start times, so that a pid another process got since is never touched.
    let running: Vec<(&Target, u64)> = targets
        .iter()
        .filter_map(|target| Some((target, processes.started(target.pid)?)))
        .collect();
    let mut family: HashMap<u32, u64> = HashMap::new();
    for (target, started) in &running {
        family.insert(target.pid, *started);
        if let Err(err) = request_stop(target) {
            log::warn!("could not ask gateway {} to stop: {err}", target.pid);
        }
    }
    after_request();

    let mut stopped = Vec::new();
    let mut waiting = running.clone();
    while !waiting.is_empty() {
        processes.refresh();
        // `taskkill /T` took the processes a gateway started with it. A gateway
        // that shuts down ends its own; remember them for the ones it misses.
        processes.add_descendants(&mut family);
        waiting.retain(|(target, started)| {
            let alive = processes.is(target.pid, *started);
            if !alive {
                stopped.push(Stopped {
                    pid: target.pid,
                    graceful: true,
                    took: begun.elapsed(),
                });
            }
            alive
        });
        if waiting.is_empty() || begun.elapsed() >= wait {
            break;
        }
        std::thread::sleep(POLL);
    }
    for (target, _) in &waiting {
        super::gateway::terminate_pid(target.pid, true);
        stopped.push(Stopped {
            pid: target.pid,
            graceful: false,
            took: begun.elapsed(),
        });
    }
    end_leftovers(&mut processes, &family, leftover_grace);
    for (target, _) in &running {
        remove_marker(target);
    }
    stopped
}

/// End what is left of `family` (pid, start time) after a short grace.
fn end_leftovers(processes: &mut Processes, family: &HashMap<u32, u64>, grace: Duration) {
    let deadline = Instant::now() + grace;
    loop {
        processes.refresh();
        let left: Vec<u32> = family
            .iter()
            .filter(|(pid, started)| processes.is(**pid, **started))
            .map(|(pid, _)| *pid)
            .collect();
        if left.is_empty() {
            return;
        }
        if Instant::now() >= deadline {
            for pid in left {
                log::info!("ending process {pid} left behind by a stopped gateway");
                super::gateway::terminate_pid(pid, true);
            }
            return;
        }
        std::thread::sleep(POLL);
    }
}

fn marker_path(home: &str) -> PathBuf {
    Path::new(home).join(MARKER_FILE)
}

/// The record `gateway/status.py::write_planned_stop_marker` writes. The kernel
/// takes a missing start time as "match by pid"; it ignores a file older than a
/// minute.
fn request_stop(target: &Target) -> std::io::Result<()> {
    let written_at = crate::gateway_watchdog::utc_timestamp(SystemTime::now());
    let record = serde_json::json!({
        "target_pid": target.pid,
        "target_start_time": null,
        "stopper_pid": std::process::id(),
        "written_at": written_at.replace('Z', "+00:00"),
    });
    // Renamed into place: the gateway deletes a file it cannot parse.
    let path = marker_path(&target.home);
    let partial = path.with_extension(format!("{}.tmp", std::process::id()));
    std::fs::write(&partial, record.to_string())?;
    std::fs::rename(&partial, &path).inspect_err(|_| {
        let _ = std::fs::remove_file(&partial);
    })
}

/// Remove the request if the gateway did not (it was ended outright), unless
/// the file has come to name another process.
fn remove_marker(target: &Target) {
    let path = marker_path(&target.home);
    let names_target = std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|record| record.get("target_pid")?.as_u64())
        == Some(u64::from(target.pid));
    if names_target {
        let _ = std::fs::remove_file(&path);
    }
}

struct Processes(System);

impl Processes {
    fn new() -> Self {
        let mut processes = Self(System::new());
        processes.refresh();
        processes
    }

    fn refresh(&mut self) {
        self.0.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing(),
        );
    }

    /// When the live process `pid` started (a zombie has ended).
    fn started(&self, pid: u32) -> Option<u64> {
        self.0
            .process(Pid::from_u32(pid))
            .filter(|process| process.status() != ProcessStatus::Zombie)
            .map(|process| process.start_time())
    }

    fn is(&self, pid: u32, started: u64) -> bool {
        self.started(pid) == Some(started)
    }

    /// Add the live descendants of `family`. A child older than its parent has
    /// a parent pid that was reused; this app itself is never one.
    fn add_descendants(&self, family: &mut HashMap<u32, u64>) {
        loop {
            let found: Vec<(u32, u64)> = self
                .0
                .processes()
                .iter()
                .filter_map(|(pid, process)| {
                    let pid = pid.as_u32();
                    let parent = process.parent()?.as_u32();
                    let started = self.started(pid)?;
                    let parent_started = *family.get(&parent)?;
                    (pid != std::process::id()
                        && !family.contains_key(&pid)
                        && self.is(parent, parent_started)
                        && started >= parent_started)
                        .then_some((pid, started))
                })
                .collect();
            if found.is_empty() {
                return;
            }
            family.extend(found);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::win_console::HideConsoleWindow;
    use std::process::{Child, Command, Stdio};

    const MODE: &str = "HERMES_TEST_FAKE_GATEWAY";

    /// Not a test: the process the tests below start as a gateway (this test
    /// binary again, so that it runs on Windows too). It does what its mode
    /// says about the stop request in its HERMES_HOME.
    #[test]
    #[ignore = "started by the other tests"]
    #[allow(clippy::zombie_processes)] // it leaves a child behind on purpose
    fn fake_gateway() {
        let Ok(mode) = std::env::var(MODE) else {
            return;
        };
        let home = std::env::var("HERMES_HOME").unwrap();
        if mode == "leaves a child" {
            let child = spawn_fake(&home, "deaf");
            std::fs::write(Path::new(&home).join("child"), child.id().to_string()).unwrap();
        }
        std::fs::write(Path::new(&home).join(format!("up-{mode}")), "").unwrap();
        let deadline = Instant::now() + Duration::from_secs(60);
        while Instant::now() < deadline {
            let asked = std::fs::read_to_string(marker_path(&home))
                .ok()
                .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
                .is_some_and(|record| record["target_pid"] == std::process::id());
            if asked && mode != "deaf" {
                std::fs::remove_file(marker_path(&home)).unwrap();
                std::fs::write(Path::new(&home).join("drained"), "").unwrap();
                std::process::exit(0);
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// `… gateway run` for `home`, carrying the app's marker, once it is up.
    pub(crate) fn spawn_fake(home: &str, mode: &str) -> Child {
        let child = Command::new(std::env::current_exe().unwrap())
            .hide_console_window()
            .args(["--ignored", "--exact"])
            .arg("process::gateway_stop::tests::fake_gateway")
            .args(["gateway", "run"])
            .env(MODE, mode)
            .env("HERMES_HOME", home)
            .env("HERMES_DESKTOP_MANAGED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let up = Path::new(home).join(format!("up-{mode}"));
        let deadline = Instant::now() + Duration::from_secs(20);
        while !up.exists() {
            assert!(Instant::now() < deadline, "the fake gateway did not start");
            std::thread::sleep(Duration::from_millis(20));
        }
        child
    }

    fn home() -> (tempfile::TempDir, String) {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().to_string_lossy().into_owned();
        (dir, home)
    }

    fn stop(home: &str, pid: u32, wait: Duration) -> Vec<Stopped> {
        let target = Target {
            home: home.to_string(),
            pid,
        };
        stop_gateways(&[target], wait, &|| {})
    }

    fn alive(pid: u32) -> bool {
        Processes::new().started(pid).is_some()
    }

    #[test]
    fn a_gateway_that_answers_shuts_down_by_itself() {
        let (dir, home) = home();
        let mut gateway = spawn_fake(&home, "answers");

        let stopped = stop(&home, gateway.id(), Duration::from_secs(20));

        println!("answered: {stopped:?}");
        assert_eq!(stopped.len(), 1);
        assert!(stopped[0].graceful, "{stopped:?}");
        assert!(gateway.wait().unwrap().success());
        assert!(dir.path().join("drained").exists());
        assert!(!marker_path(&home).exists());
    }

    /// A wedged gateway, and one of a kernel that does not know the request:
    /// both leave it unanswered.
    #[test]
    fn a_gateway_that_does_not_answer_is_ended_when_the_wait_is_over() {
        let (_dir, home) = home();
        let mut gateway = spawn_fake(&home, "deaf");

        let wait = Duration::from_millis(700);
        let begun = Instant::now();
        let stopped = stop(&home, gateway.id(), wait);

        println!("unanswered, in all {:?}: {stopped:?}", begun.elapsed());
        assert!(!stopped[0].graceful, "{stopped:?}");
        assert!(stopped[0].took >= wait, "{stopped:?}");
        assert!(begun.elapsed() < Duration::from_secs(10));
        assert!(!gateway.wait().unwrap().success());
        // Not left for a later gateway that gets the same pid.
        assert!(!marker_path(&home).exists());
    }

    #[test]
    fn a_gateway_that_is_not_running_costs_nothing() {
        let (_dir, home) = home();
        let mut gone = spawn_fake(&home, "deaf");
        gone.kill().unwrap();
        gone.wait().unwrap();

        let asked = std::cell::Cell::new(false);
        let target = Target {
            home: home.clone(),
            pid: gone.id(),
        };
        let begun = Instant::now();
        let stopped = stop_gateways(&[target], Duration::from_secs(20), &|| asked.set(true));

        assert_eq!(stopped, vec![]);
        assert!(asked.get(), "the caller's own step still runs");
        assert!(begun.elapsed() < Duration::from_secs(5));
        assert!(!marker_path(&home).exists());
    }

    #[test]
    fn what_a_gateway_leaves_behind_is_ended_too() {
        let (dir, home) = home();
        let mut gateway = spawn_fake(&home, "leaves a child");
        let child: u32 = std::fs::read_to_string(dir.path().join("child"))
            .unwrap()
            .parse()
            .unwrap();
        assert!(alive(child));

        let stopped = stop(&home, gateway.id(), Duration::from_secs(20));

        assert!(stopped[0].graceful, "{stopped:?}");
        gateway.wait().unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while alive(child) {
            assert!(Instant::now() < deadline, "the child outlived the gateway");
            std::thread::sleep(POLL);
        }
    }

    #[test]
    fn one_wait_covers_every_gateway() {
        let (_one, first) = home();
        let (_two, second) = home();
        let mut gateways = [spawn_fake(&first, "deaf"), spawn_fake(&second, "deaf")];
        let targets = [
            Target {
                home: first,
                pid: gateways[0].id(),
            },
            Target {
                home: second,
                pid: gateways[1].id(),
            },
        ];

        let wait = Duration::from_secs(2);
        let stopped = stop_gateways(&targets, wait, &|| {});

        assert_eq!(stopped.len(), 2);
        assert!(stopped.iter().all(|one| one.took < wait * 2), "{stopped:?}");
        for gateway in &mut gateways {
            gateway.wait().unwrap();
        }
    }
}
