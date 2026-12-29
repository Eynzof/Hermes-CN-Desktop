//! Small, trusted-directory JSON stores. Keep one store per path under the
//! caller's read/modify/write lock. A failed load always closes the write gate.
use serde::{de::DeserializeOwned, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{Duration, Instant},
};

fn windows_busy(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

fn read_busy(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::Interrupted | io::ErrorKind::WouldBlock | io::ErrorKind::PermissionDenied
    ) || (cfg!(windows) && windows_busy(error))
}

fn retry<T>(
    mut operation: impl FnMut() -> io::Result<T>,
    transient: impl Fn(&io::Error) -> bool,
    mut sleep: impl FnMut(Duration),
) -> io::Result<T> {
    let start = Instant::now();
    let mut delays = [10, 20, 40, 80, 160, 160]
        .into_iter()
        .map(Duration::from_millis);
    loop {
        match operation() {
            Err(e) if transient(&e) => match delays.next() {
                Some(delay) if start.elapsed() + delay <= Duration::from_millis(500) => {
                    sleep(delay)
                }
                _ => return Err(e),
            },
            result => return result,
        }
    }
}

/// Atomic stores and mirror publication have the same Windows sharing policy.
pub(crate) fn retry_rename(operation: impl FnMut() -> io::Result<()>) -> io::Result<()> {
    retry(
        operation,
        |e| cfg!(windows) && windows_busy(e),
        std::thread::sleep,
    )
}

fn regular(meta: &fs::Metadata) -> bool {
    // Non-surrogate reparse points can be ordinary files in cloud folders.
    !meta.is_symlink() && meta.is_file()
}

fn inspect(path: &Path) -> io::Result<Option<fs::Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(meta) if regular(&meta) => Ok(Some(meta)),
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a regular file",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(crate) fn read_regular(path: &Path) -> io::Result<Option<Vec<u8>>> {
    if inspect(path)?.is_none() {
        return Ok(None);
    }
    read_after_inspect(path)
}

fn read_after_inspect(path: &Path) -> io::Result<Option<Vec<u8>>> {
    use std::io::Read;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = match options.open(path) {
        // A concurrent reset between symlink_metadata and open is still a reset.
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if !regular(&file.metadata()?) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "not a regular file",
        ));
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(Some(bytes))
}

#[cfg(unix)]
fn parent_sync_result(result: io::Result<()>) -> io::Result<()> {
    // Some mounts support fsync on files only. Keep every other error visible.
    match result {
        Err(e)
            if matches!(
                e.kind(),
                io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            ) =>
        {
            Ok(())
        }
        result => result,
    }
}

fn writable(path: &Path) -> io::Result<()> {
    if inspect(path)?.is_some_and(|m| m.permissions().readonly()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn cleanup(parent: &Path, prefix: &str) {
    let Ok(entries) = fs::read_dir(parent) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some((pid, seq)) = name
            .to_str()
            .and_then(|s| s.strip_prefix(prefix))
            .and_then(|s| s.strip_suffix(".tmp"))
            .and_then(|s| s.split_once('-'))
        else {
            continue;
        };
        if [pid, seq]
            .iter()
            .any(|s| s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()))
        {
            continue;
        }
        if fs::symlink_metadata(entry.path()).is_ok_and(|meta| {
            regular(&meta)
                && meta
                    .modified()
                    .ok()
                    .and_then(|m| m.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(60))
        }) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// Never fall back to truncating the destination, including on a busy volume.
pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    static SEQUENCE: AtomicU64 = AtomicU64::new(0);
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or(io::ErrorKind::InvalidInput)?;
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    writable(path)?;
    let prefix = format!(".{name}.saving-");
    cleanup(parent, &prefix);
    let mut options = OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    // A PID may be reused while a crash remnant is still too new to remove.
    for _ in 0..32 {
        let seq = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let tmp = parent.join(format!("{prefix}{}-{seq}.tmp", std::process::id()));
        let mut file = match options.open(&tmp) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            result => result?,
        };
        let result = file.write_all(bytes).and_then(|()| file.sync_all());
        drop(file);
        let result = result.and_then(|()| {
            retry_rename(|| {
                writable(path)?;
                fs::rename(&tmp, path)
            })
        });
        if result.is_err() {
            let _ = fs::remove_file(&tmp);
        }
        result?;
        #[cfg(unix)]
        parent_sync_result(fs::File::open(parent)?.sync_all())?;
        return Ok(());
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

#[derive(Debug, PartialEq)]
pub enum Load<T> {
    Missing,
    Healthy(T),
    Restored(T),
}

#[derive(PartialEq)]
enum Gate {
    Blocked,
    Missing,
    Loaded,
}

pub struct JsonStore<T> {
    path: PathBuf,
    good: PathBuf,
    gate: Gate,
    validate: fn(&T) -> bool,
}

impl<T: DeserializeOwned> JsonStore<T> {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        let path = path.into();
        let mut good = path.as_os_str().to_owned();
        good.push(".good");
        Self {
            path,
            good: good.into(),
            gate: Gate::Blocked,
            validate: |_| true,
        }
    }

    /// Check a store-specific schema version before refreshing or using a mirror.
    pub fn with_validator(mut self, validate: fn(&T) -> bool) -> Self {
        self.validate = validate;
        self.gate = Gate::Blocked;
        self
    }

    fn checked(&self, data: T) -> io::Result<T> {
        if !(self.validate)(&data) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unsupported store schema",
            ));
        }
        Ok(data)
    }

    /// I/O errors are never evidence of corruption. A syntactically valid
    /// document with an unrecognized schema may have come from a newer build.
    pub fn heal_json_file(&mut self) -> io::Result<Load<T>> {
        self.load_with(|_| Ok(None))
    }

    pub(crate) fn has_mirror(&self) -> io::Result<bool> {
        Ok(inspect(&self.good)?.is_some())
    }

    /// Apply a store's privacy policy before any recovered bytes reach the primary.
    pub(crate) fn heal_with_repair(&mut self, repair: impl FnOnce(&mut T)) -> io::Result<Load<T>>
    where
        T: Serialize,
    {
        self.load_with(|data| {
            repair(data);
            Ok(Some(serde_json::to_vec_pretty(data)?))
        })
    }

    fn load_with(
        &mut self,
        restore: impl FnOnce(&mut T) -> io::Result<Option<Vec<u8>>>,
    ) -> io::Result<Load<T>> {
        self.gate = Gate::Blocked;
        let read = |path: &Path| retry(|| read_regular(path), read_busy, std::thread::sleep);
        let Some(bytes) = read(&self.path)? else {
            self.gate = Gate::Missing;
            return Ok(Load::Missing);
        };
        let report = match serde_json::from_slice::<T>(&bytes) {
            Ok(data) => {
                let data = self.checked(data)?;
                if read(&self.good)?.as_deref() != Some(&bytes) {
                    write_atomic(&self.good, &bytes)?;
                }
                Load::Healthy(data)
            }
            Err(e) if serde_json::from_slice::<serde_json::Value>(&bytes).is_ok() => {
                return Err(e.into())
            }
            Err(_) => {
                let backup = read(&self.good)?.ok_or(io::ErrorKind::InvalidData)?;
                let mut data = self.checked(serde_json::from_slice(&backup)?)?;
                let repaired = restore(&mut data)?;
                let data = self.checked(data)?;
                // A reset or concurrent replacement wins over our earlier read.
                if read(&self.path)?.as_deref() != Some(&bytes) {
                    return Err(io::ErrorKind::WouldBlock.into());
                }
                let restored = repaired.as_deref().unwrap_or(&backup);
                write_atomic(&self.path, restored)?;
                if restored != backup {
                    write_atomic(&self.good, restored)?;
                }
                Load::Restored(data)
            }
        };
        self.gate = Gate::Loaded;
        Ok(report)
    }

    /// A failed commit (including a failed mirror after the primary commit)
    /// requires reloading from disk before the caller may attempt another save.
    pub fn save_json_atomic_with_good(&mut self, value: &T) -> io::Result<()>
    where
        T: Serialize,
    {
        self.save_with_mirror(value, write_atomic)
    }

    fn save_with_mirror(
        &mut self,
        value: &T,
        mirror: impl FnOnce(&Path, &[u8]) -> io::Result<()>,
    ) -> io::Result<()>
    where
        T: Serialize,
    {
        let previous = std::mem::replace(&mut self.gate, Gate::Blocked);
        if previous == Gate::Blocked || (previous == Gate::Loaded) != inspect(&self.path)?.is_some()
        {
            return Err(io::Error::other("reload the store before saving"));
        }
        let bytes = serde_json::to_vec_pretty(value)?;
        self.checked(serde_json::from_slice(&bytes)?)?;
        writable(&self.good)?;
        write_atomic(&self.path, &bytes)?;
        mirror(&self.good, &bytes)?;
        self.gate = Gate::Loaded;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn failed_mirror_after_primary_commit_blocks_all_writes_until_reload() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("prefs.json");
        let good = dir.path().join("prefs.json.good");
        let mut store = JsonStore::<u32>::new(&path);
        store.heal_json_file().unwrap();
        store.save_json_atomic_with_good(&10).unwrap();
        let result = store.save_with_mirror(&20, |target, _| {
            assert_eq!(target, good);
            assert_eq!(fs::read(&path).unwrap(), b"20");
            Err(std::io::ErrorKind::StorageFull.into())
        });
        assert_eq!(result.unwrap_err().kind(), std::io::ErrorKind::StorageFull);
        assert_eq!(fs::read(&good).unwrap(), b"10");
        assert!(store.save_json_atomic_with_good(&0).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"20");
        assert_eq!(store.heal_json_file().unwrap(), Load::Healthy(20));
        assert_eq!(fs::read(&good).unwrap(), b"20");
        store.save_json_atomic_with_good(&30).unwrap();
        assert_eq!(fs::read(&good).unwrap(), b"30");
    }

    #[test]
    fn missing_between_inspection_and_open_is_a_reset() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("vanishing");
        fs::write(&path, "1").unwrap();
        assert!(inspect(&path).unwrap().is_some());
        fs::remove_file(&path).unwrap();
        assert_eq!(read_after_inspect(&path).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn directory_sync_ignores_only_unsupported_operations() {
        for kind in [io::ErrorKind::InvalidInput, io::ErrorKind::Unsupported] {
            assert!(parent_sync_result(Err(kind.into())).is_ok());
        }
        for kind in [
            io::ErrorKind::PermissionDenied,
            io::ErrorKind::StorageFull,
            io::ErrorKind::Other,
        ] {
            assert_eq!(
                parent_sync_result(Err(kind.into())).unwrap_err().kind(),
                kind
            );
        }
    }

    #[test]
    fn sharing_errors_back_off_for_less_than_half_a_second() {
        for code in [5, 32, 33, 87] {
            let mut waits = vec![];
            let result: io::Result<()> = retry(
                || Err(io::Error::from_raw_os_error(code)),
                windows_busy,
                |delay| waits.push(delay),
            );
            assert!(result.is_err());
            assert_eq!(waits.is_empty(), code == 87);
            assert!(waits.windows(2).all(|w| w[1] >= w[0]));
            assert!(waits.iter().sum::<Duration>() <= Duration::from_millis(500));
        }
    }

    #[test]
    fn a_busy_startup_read_can_recover_but_missing_is_not_retried() {
        let mut calls = 0;
        let bytes = retry(
            || {
                calls += 1;
                if calls == 1 {
                    Err(io::ErrorKind::WouldBlock.into())
                } else {
                    Ok(b"{}")
                }
            },
            read_busy,
            |_| {},
        )
        .unwrap();
        assert_eq!(bytes, b"{}");
        assert_eq!(calls, 2);
        assert!(!read_busy(&io::ErrorKind::NotFound.into()));
    }

    #[test]
    fn cleanup_only_removes_our_own_stale_regular_files() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("config.json");
        let fresh = ".config.json.saving-12-2.tmp";
        for name in [
            fresh,
            ".config.json.saving-12-1.tmp",
            ".config.json.saving-extra.tmp",
            ".other.saving-12-1.tmp",
        ] {
            let file = fs::File::create(dir.path().join(name)).unwrap();
            if name != fresh {
                file.set_modified(std::time::SystemTime::now() - Duration::from_secs(65))
                    .unwrap();
            }
        }
        write_atomic(&path, b"test").unwrap();
        assert!(!dir.path().join(".config.json.saving-12-1.tmp").exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 4);
        assert!(dir.path().join(fresh).exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn never_downgrade_newer_schemas_or_mirror_an_unknown_version() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("preferences");
        let good = dir.path().join("preferences.good");
        fs::write(&path, "2").unwrap();
        fs::write(&good, "1").unwrap();
        let mut store = JsonStore::<u32>::new(&path).with_validator(|version| *version == 1);
        assert!(store.heal_json_file().is_err());
        assert!(store.save_json_atomic_with_good(&1).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"2");
        assert_eq!(fs::read(&good).unwrap(), b"1");
        fs::write(&path, "{").unwrap();
        assert_eq!(store.heal_json_file().unwrap(), Load::Restored(1));
        assert!(store.save_json_atomic_with_good(&2).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"1");
        fs::write(&path, "null").unwrap();
        assert!(store.heal_json_file().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"null");
    }

    #[test]
    fn a_failed_read_cannot_turn_into_an_empty_save_even_when_the_file_returns() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("prefs");
        let mut store = JsonStore::<u32>::new(&path);
        fs::write(&path, "1").unwrap();
        store.heal_json_file().unwrap();
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(store.heal_json_file().is_err());
        fs::remove_dir(&path).unwrap();
        fs::write(&path, "2").unwrap();
        assert!(store.save_json_atomic_with_good(&0).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"2");
        assert_eq!(store.heal_json_file().unwrap(), Load::Healthy(2));
    }

    #[test]
    fn refuse_non_files_and_reappearing_main_after_missing_load() {
        let dir = TempDir::new().unwrap();
        assert!(write_atomic(dir.path(), b"bad").is_err());
        let path = dir.path().join("a");
        let mut store = JsonStore::<i32>::new(&path);
        store.heal_json_file().unwrap();
        fs::write(&path, "123").unwrap();
        assert!(store.save_json_atomic_with_good(&0).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"123");
    }

    #[cfg(unix)]
    #[test]
    fn links_are_never_read_or_replaced_including_good_and_cleanup() {
        use std::os::unix::fs::symlink;
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("prefs");
        let victim = dir.path().join("other");
        fs::write(&victim, "42").unwrap();
        symlink(&victim, &path).unwrap();
        let mut store = JsonStore::<i32>::new(&path);
        assert!(store.heal_json_file().is_err());
        assert!(write_atomic(&path, b"1").is_err());
        assert!(path.is_symlink());
        fs::remove_file(&path).unwrap();
        fs::write(&path, "{").unwrap();
        symlink(&victim, dir.path().join("prefs.good")).unwrap();
        assert!(store.heal_json_file().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"{");
        assert_eq!(fs::read(&victim).unwrap(), b"42");
    }
}
