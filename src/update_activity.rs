//! Shared with Core's hermes_cli.update_activity; lock covers admission and apply.
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, OpenOptions};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use fs2::FileExt;
use serde::{Deserialize, Serialize};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub session_id: String,
    pub pid: u32,
    pub started: Option<f64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Maintenance {
    pid: u32,
    started: Option<f64>,
    expires: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct Registry {
    entries: Vec<Activity>,
    maintenance: Option<Maintenance>,
}

pub fn root() -> PathBuf {
    crate::process::runtime::runtime_root().join("update-activity")
}

fn lock() -> Result<File, String> {
    fs::create_dir_all(root()).map_err(|e| e.to_string())?;
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root().join("activity.lock"))
        .map_err(|e| e.to_string())?;
    file.lock_exclusive().map_err(|e| e.to_string())?;
    Ok(file)
}

fn alive(start_times: &HashMap<u32, u64>, pid: u32, started: Option<f64>) -> bool {
    start_times
        .get(&pid)
        .is_some_and(|&actual| started.is_none_or(|start| actual.abs_diff(start as u64) <= 1))
}

fn probe_start_times(pids: &[u32]) -> HashMap<u32, u64> {
    let targets: Vec<Pid> = pids.iter().copied().map(Pid::from_u32).collect();
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&targets),
        true,
        ProcessRefreshKind::nothing(),
    );
    pids.iter()
        .copied()
        .filter_map(|pid| {
            system
                .process(Pid::from_u32(pid))
                .map(|p| (pid, p.start_time()))
        })
        .collect()
}

fn prune<F>(registry: &mut Registry, now_secs: u64, mut probe: F)
where
    F: FnMut(&[u32]) -> HashMap<u32, u64>,
{
    if registry
        .maintenance
        .as_ref()
        .is_some_and(|m| m.expires <= now_secs)
    {
        registry.maintenance = None;
    }

    let mut seen = HashSet::new();
    let mut pids = Vec::new();
    for entry in &registry.entries {
        if seen.insert(entry.pid) {
            pids.push(entry.pid);
        }
    }
    if let Some(m) = registry.maintenance.as_ref() {
        if seen.insert(m.pid) {
            pids.push(m.pid);
        }
    }
    if pids.is_empty() {
        return;
    }

    let start_times = probe(&pids);
    registry
        .entries
        .retain(|e| alive(&start_times, e.pid, e.started));
    if registry
        .maintenance
        .as_ref()
        .is_some_and(|m| !alive(&start_times, m.pid, m.started))
    {
        registry.maintenance = None;
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn read() -> Result<Registry, String> {
    let path = root().join("activity.json");
    let mut registry: Registry = serde_json::from_str(
        &fs::read_to_string(path)
            .map_err(|_| "当前内核尚未提供任务状态，请先停止内核再应用更新".to_string())?,
    )
    .map_err(|e| format!("无法读取内核任务状态：{e}"))?;
    prune(&mut registry, now(), probe_start_times);
    Ok(registry)
}

fn write(registry: &Registry) -> Result<(), String> {
    // Readers hold the same lock, so truncation is never visible to Core.
    fs::write(
        root().join("activity.json"),
        serde_json::to_vec(registry).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

pub fn snapshot() -> Result<Vec<Activity>, String> {
    let _lock = lock()?;
    Ok(read()?.entries)
}

pub struct MaintenanceGuard;
impl MaintenanceGuard {
    pub fn begin() -> Result<Self, String> {
        let _lock = lock()?;
        let mut registry = read()?;
        if !registry.entries.is_empty() {
            return Err("仍有任务正在运行，请在任务结束后应用更新".into());
        }
        if registry.maintenance.is_some() {
            return Err("已有更新正在生效".into());
        }
        registry.maintenance = Some(Maintenance {
            pid: std::process::id(),
            started: None,
            expires: now() + 300,
        });
        write(&registry)?;
        Ok(Self)
    }
}
impl Drop for MaintenanceGuard {
    fn drop(&mut self) {
        if let Ok(_lock) = lock() {
            if let Ok(mut registry) = read() {
                if registry
                    .maintenance
                    .as_ref()
                    .is_some_and(|m| m.pid == std::process::id())
                {
                    registry.maintenance = None;
                    let _ = write(&registry);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn activity(id: &str, pid: u32, started: Option<f64>) -> Activity {
        Activity {
            id: id.into(),
            kind: "turn".into(),
            session_id: "s1".into(),
            pid,
            started,
        }
    }

    #[test]
    fn prune_skips_probe_when_empty_or_only_expired_maintenance() {
        let mut empty = Registry::default();
        prune(&mut empty, 100, |_| {
            panic!("probe must not run for empty registry")
        });

        let mut expired = Registry {
            entries: vec![],
            maintenance: Some(Maintenance {
                pid: 42,
                started: None,
                expires: 100,
            }),
        };
        prune(&mut expired, 100, |_| {
            panic!("probe must not run when maintenance is already expired")
        });
        assert!(expired.maintenance.is_none());
    }

    #[test]
    fn prune_respects_start_time_tolerance_and_maintenance_liveness() {
        let mut reg = Registry {
            entries: vec![
                activity("exact", 10, Some(1000.0)),
                activity("within-1s", 10, Some(1001.0)),
                activity("wrong-start", 10, Some(1005.0)),
                activity("no-start", 10, None),
                activity("dead", 20, None),
            ],
            maintenance: Some(Maintenance {
                pid: 30,
                started: Some(2000.0),
                expires: 500,
            }),
        };

        let mut probed = Vec::new();
        prune(&mut reg, 100, |pids| {
            probed = pids.to_vec();
            HashMap::from([(10, 1000), (30, 2000)])
        });

        assert_eq!(probed, vec![10, 20, 30]);
        let kept: Vec<&str> = reg.entries.iter().map(|e| e.id.as_str()).collect();
        assert_eq!(kept, vec!["exact", "within-1s", "no-start"]);
        assert!(reg.maintenance.is_some());

        // Dead maintenance PID gets cleared.
        prune(&mut reg, 100, |_| HashMap::from([(10, 1000)]));
        assert!(reg.maintenance.is_none());
    }

    #[test]
    fn probe_start_times_finds_current_process_and_omits_exited_child() {
        let self_pid = std::process::id();
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) {
                &["/C", "exit 0"][..]
            } else {
                &[][..]
            })
            .spawn()
            .expect("spawn short-lived child");
        let dead_pid = child.id();
        let _ = child.wait();

        let times = probe_start_times(&[self_pid, dead_pid]);
        assert!(
            times.contains_key(&self_pid),
            "current process must be found"
        );
        assert!(
            !times.contains_key(&dead_pid),
            "exited child must not be found"
        );
    }
}
