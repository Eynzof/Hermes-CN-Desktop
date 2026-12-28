//! Process birth fingerprints use gateway.status units. The OS image, not argv,
//! authorizes destructive fallback. A virtualenv interpreter outside the root
//! can still cooperate via its authenticated control socket.
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::dashboard;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Peer {
    pub pid: u32,
    pub start_time: u64,
    pub executable_path: PathBuf,
}

impl Peer {
    pub fn read(pid: u32) -> Option<Self> {
        if pid <= 1 || i32::try_from(pid).is_err() {
            return None;
        }
        let start_time = birth(pid)?;
        let executable_path = image_path(pid)?.canonicalize().ok()?;
        (start_time != 0 && birth(pid)? == start_time).then_some(Self {
            pid,
            start_time,
            executable_path,
        })
    }

    /// Python's psutil rounds a floating-point epoch to centiseconds on
    /// Windows. Keep Linux /proc ticks and macOS process births exact.
    pub fn matches_start_time(&self, recorded: u64) -> bool {
        self.start_time.abs_diff(recorded) <= u64::from(cfg!(windows))
    }

    pub fn verify(&self) -> bool {
        Self::read(self.pid).is_some_and(|live| {
            self.matches_start_time(live.start_time) && live.executable_path == self.executable_path
        })
    }

    pub fn exited(&self) -> bool {
        if birth(self.pid).is_some_and(|now| !self.matches_start_time(now)) {
            return true;
        }
        #[cfg(unix)]
        {
            dashboard::pid_has_exited(self.pid)
        }
        #[cfg(windows)]
        {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::{
                Foundation::{ERROR_INVALID_PARAMETER, STILL_ACTIVE},
                System::Threading::GetExitCodeProcess,
            };
            let Some(handle) = process(self.pid) else {
                // A denied query does not prove the process has gone.
                return std::io::Error::last_os_error().raw_os_error()
                    == Some(ERROR_INVALID_PARAMETER as i32);
            };
            let mut code = 0;
            // SAFETY: the process handle remains borrowed for the query.
            unsafe {
                GetExitCodeProcess(handle.as_raw_handle(), &mut code) != 0
                    && code != STILL_ACTIVE as u32
            }
        }
    }

    pub fn verify_inside(&self, root: &Path) -> Result<(), String> {
        if self.pid == std::process::id()
            || !self
                .executable_path
                .starts_with(root.canonicalize().map_err(|e| e.to_string())?)
            || !self.verify()
        {
            return Err("无法核实托管网关的进程身份，已取消停止操作".into());
        }
        Ok(())
    }

    pub fn wait(&self, budget: Duration) -> bool {
        let until = Instant::now() + budget;
        while !self.exited() {
            if Instant::now() >= until {
                return false;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        true
    }

    #[cfg(unix)]
    pub fn signal(&self, root: &Path, signal: i32) -> Result<(), String> {
        let raw_pid = libc::pid_t::try_from(self.pid).map_err(|e| e.to_string())?;
        if raw_pid <= 1 {
            return Err("拒绝向无效 PID 发送信号".into());
        }
        self.verify_inside(root)?;
        // SAFETY: validated positive pid. Only escalate to the process group
        // if the verified detached gateway is that group's leader.
        unsafe {
            if signal == libc::SIGKILL && libc::getpgid(raw_pid) == raw_pid {
                dashboard::signal_process_group(self.pid, signal);
            } else if libc::kill(raw_pid, signal) != 0 && !self.exited() {
                return Err(std::io::Error::last_os_error().to_string());
            }
        }
        Ok(())
    }

    pub fn wait_then_escalate(&self, root: &Path, budget: Duration) -> Result<(), String> {
        if self.wait(budget) {
            return Ok(());
        }
        #[cfg(unix)]
        self.signal(root, libc::SIGKILL)?;
        #[cfg(windows)]
        {
            // Keep the process object pinned across the taskkill handoff.
            let _handle = process(self.pid).ok_or("无法锁定托管网关进程")?;
            self.verify_inside(root)?;
            dashboard::force_kill_process_tree_until(
                self.pid,
                Instant::now() + Duration::from_secs(2),
            );
        }
        if !self.wait(Duration::from_secs(2)) {
            return Err("未确认托管网关已退出，已取消更改".into());
        }
        Ok(())
    }
}

#[cfg(target_os = "linux")]
fn birth(pid: u32) -> Option<u64> {
    // Field 22. comm may include whitespace, closing parentheses and invalid UTF-8.
    let stat = std::fs::read(format!("/proc/{pid}/stat")).ok()?;
    let suffix = stat.rsplit(|b| *b == b')').next()?;
    std::str::from_utf8(suffix)
        .ok()?
        .split_ascii_whitespace()
        .nth(19)?
        .parse()
        .ok()
}

#[cfg(target_os = "linux")]
fn image_path(pid: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{pid}/exe")).ok()
}

#[cfg(target_os = "macos")]
fn birth(pid: u32) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::uninit();
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: assume initialization only after a full BSD info record.
    let info = unsafe {
        if libc::proc_pidinfo(
            pid.try_into().ok()?,
            libc::PROC_PIDTBSDINFO,
            0,
            info.as_mut_ptr().cast(),
            size,
        ) != size
        {
            return None;
        }
        info.assume_init()
    };
    Some(
        ((info.pbi_start_tvsec as f64 + info.pbi_start_tvusec as f64 / 1e6) * 100.)
            .round_ties_even() as u64,
    )
}

#[cfg(target_os = "macos")]
fn image_path(pid: u32) -> Option<PathBuf> {
    use std::os::unix::ffi::OsStrExt;
    let mut path = [0u8; 4096];
    // SAFETY: proc_pidpath writes at most the supplied buffer length.
    let n = unsafe {
        libc::proc_pidpath(
            pid.try_into().ok()?,
            path.as_mut_ptr().cast(),
            path.len() as u32,
        )
    };
    (n > 0).then(|| PathBuf::from(std::ffi::OsStr::from_bytes(&path[..n as usize])))
}

#[cfg(windows)]
fn process(pid: u32) -> Option<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: transfer exactly one non-null handle into OwnedHandle.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        (!h.is_null()).then(|| OwnedHandle::from_raw_handle(h))
    }
}

#[cfg(windows)]
fn birth(pid: u32) -> Option<u64> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{Foundation::FILETIME, System::Threading::GetProcessTimes};
    let (mut start, mut end, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    let handle = process(pid)?;
    // SAFETY: all out-pointers are initialized and the borrowed handle is live.
    if unsafe {
        GetProcessTimes(
            handle.as_raw_handle(),
            &mut start,
            &mut end,
            &mut kernel,
            &mut user,
        )
    } == 0
    {
        return None;
    }
    let ticks = (u64::from(start.dwHighDateTime) << 32) | u64::from(start.dwLowDateTime);
    let epoch_seconds = ticks.checked_sub(116444736000000000)? as f64 / 10_000_000.;
    Some((epoch_seconds * 100.).round_ties_even() as u64)
}

#[cfg(windows)]
fn image_path(pid: u32) -> Option<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::System::Threading::QueryFullProcessImageNameW;
    let mut path = vec![0u16; 32768];
    let mut len = path.len() as u32;
    let handle = process(pid)?;
    // SAFETY: buffer contains len writable UTF-16 code units.
    if unsafe { QueryFullProcessImageNameW(handle.as_raw_handle(), 0, path.as_mut_ptr(), &mut len) }
        == 0
    {
        return None;
    }
    Some(std::ffi::OsString::from_wide(&path[..len as usize]).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn escalation_requires_a_live_matching_image_and_respects_deadline() {
        use std::os::unix::process::CommandExt;
        let tmp = tempfile::tempdir().unwrap();
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("10")
            .process_group(0)
            .spawn()
            .unwrap();
        let peer = Peer::read(child.id()).unwrap();
        let root = peer.executable_path.parent().unwrap();
        assert!(peer.wait_then_escalate(tmp.path(), Duration::ZERO).is_err());
        assert!(peer.verify());
        let mut wrong = peer.clone();
        wrong.executable_path = tmp.path().join("wrong");
        assert!(wrong
            .wait_then_escalate(tmp.path(), Duration::ZERO)
            .is_err());
        assert!(peer.verify());
        let start = Instant::now();
        peer.wait_then_escalate(root, Duration::from_millis(100))
            .unwrap();
        assert!(start.elapsed() >= Duration::from_millis(100));
        assert!(!child.wait().unwrap().success());
    }

    #[test]
    fn verifies_image_and_birth_and_refuses_reused_pid() {
        for p in [0, 1, u32::MAX] {
            assert!(Peer::read(p).is_none());
        }
        let mut peer = Peer::read(std::process::id()).unwrap();
        assert!(peer.verify());
        assert_eq!(
            peer.executable_path,
            std::env::current_exe().unwrap().canonicalize().unwrap()
        );
        assert_eq!(peer.matches_start_time(peer.start_time + 1), cfg!(windows));
        assert_eq!(peer.matches_start_time(peer.start_time - 1), cfg!(windows));
        peer.start_time += 2;
        assert!(!peer.verify());
        assert!(peer.exited());
    }
}
