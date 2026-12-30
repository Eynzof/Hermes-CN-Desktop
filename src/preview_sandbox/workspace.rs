//! Session-local workspace capabilities. Never use the file browser's home fallback.
use std::collections::VecDeque;
use std::fs::File;
use std::path::{Component, Path, PathBuf};

use super::{
    constant_time_eq, generate_nonce, AppError, AppResult, AppState, PreviewSandboxHandle,
};
use crate::connection::require_local_filesystem;
use serde::{Deserialize, Serialize};

const MAX_ROOTS: usize = 64;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRootInput {
    pub root_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePreviewRoot {
    pub base_url: String,
    pub nonce: String,
}

#[derive(Default)]
pub(super) struct RootRegistry(VecDeque<(String, PathBuf)>);

impl RootRegistry {
    fn register(&mut self, root: PathBuf) -> AppResult<String> {
        if let Some(entry) = self.touch(|(_, path)| path == &root) {
            return Ok(entry.0.clone());
        }
        let nonce = generate_nonce()?;
        self.0.push_front((nonce.clone(), root));
        self.0.truncate(MAX_ROOTS);
        Ok(nonce)
    }

    pub(super) fn lookup(&mut self, nonce: &str) -> Option<PathBuf> {
        self.touch(|(key, _)| constant_time_eq(key.as_bytes(), nonce.as_bytes()))
            .map(|(_, path)| path.clone())
    }

    fn touch(
        &mut self,
        matches: impl Fn(&(String, PathBuf)) -> bool,
    ) -> Option<&(String, PathBuf)> {
        let index = self.0.iter().position(matches)?;
        let entry = self.0.remove(index)?;
        self.0.push_front(entry);
        self.0.front()
    }
}

impl PreviewSandboxHandle {
    pub fn register_workspace_root(&self, root: &Path) -> AppResult<WorkspacePreviewRoot> {
        let root = canonical_root(root)?;
        let nonce = self.roots.lock()?.register(root)?;
        Ok(WorkspacePreviewRoot {
            base_url: format!("{}/w/{nonce}", self.base_url()),
            nonce,
        })
    }
}

#[tauri::command]
pub async fn register_workspace_preview_root(
    state: tauri::State<'_, AppState>,
    input: WorkspaceRootInput,
) -> AppResult<WorkspacePreviewRoot> {
    let handle = {
        let inner = state.inner.lock()?;
        require_local_filesystem(inner.connection_mode, "工作区预览")?;
        inner.preview_sandbox.clone().ok_or(AppError::NotReady)?
    };
    tokio::task::spawn_blocking(move || handle.register_workspace_root(Path::new(&input.root_path)))
        .await
        .map_err(|_| AppError::Internal("工作区预览注册中断".into()))?
}

fn denied() -> AppError {
    AppError::FileError("无法预览此工作区文件".into())
}

fn credential_dir(path: &Path) -> bool {
    const SENSITIVE: &[&str] = &[
        ".ssh",
        ".aws",
        ".gnupg",
        ".git",
        ".azure",
        ".kube",
        ".docker",
        ".gcloud",
        ".config",
        ".pki",
        ".password-store",
    ];
    path.components().any(|part| {
        let Component::Normal(name) = part else {
            return false;
        };
        let name = name.to_string_lossy();
        SENSITIVE
            .iter()
            .any(|s| name.trim_end_matches([' ', '.']).eq_ignore_ascii_case(s))
    })
}

pub(crate) fn canonical_root(path: &Path) -> AppResult<PathBuf> {
    let allowed = |p: &Path| {
        #[cfg(windows)]
        if !matches!(p.components().next(), Some(Component::Prefix(prefix)) if matches!(
            prefix.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
        )) {
            return false;
        }
        p.is_absolute()
            && p.parent().is_some()
            && !credential_dir(p)
            && !p.to_string_lossy().chars().any(char::is_control)
    };
    if !allowed(path) {
        return Err(denied());
    }
    let root = path.canonicalize().map_err(|_| denied())?;
    if !allowed(&root) || !root.is_dir() {
        return Err(denied());
    }
    Ok(root)
}

fn safe_segment(segment: &str) -> bool {
    if segment.is_empty()
        || segment.starts_with('.')
        || segment.ends_with([' ', '.'])
        || segment.contains(['\\', '/', ':'])
        || segment.chars().any(char::is_control)
    {
        return false;
    }
    let lower = segment.to_ascii_lowercase();
    !matches!(
        lower.as_str(),
        "id_rsa" | "id_ed25519" | "id_dsa" | "id_ecdsa" | "id_ed25519_sk" | "id_ecdsa_sk"
    ) && ![".pem", ".key", ".p12", ".pfx", ".ppk"]
        .iter()
        .any(|ext| lower.ends_with(ext))
        && !["%2e", "%2f", "%5c", "%00"]
            .iter()
            .any(|pattern| lower.contains(pattern))
}

/// Both entry points supply a canonical root and a decoded, slash-separated
/// relative name. Validate both sides of symlinks, then return the open handle
/// so neither consumer has to re-open the path after validation.
pub(crate) fn resolve_within_root_strict(root: &Path, relative: &str) -> AppResult<File> {
    if !relative.split('/').all(safe_segment) {
        return Err(denied());
    }
    let real = root.join(relative).canonicalize().map_err(|_| denied())?;
    let inside = real.strip_prefix(root).map_err(|_| denied())?;
    if inside.as_os_str().is_empty()
        || !inside
            .iter()
            .all(|part| part.to_str().is_some_and(safe_segment))
        || !real.is_file()
    {
        return Err(denied());
    }
    let file = open_verified(&real).map_err(|_| denied())?;
    if !file.metadata().is_ok_and(|meta| meta.is_file()) {
        return Err(denied());
    }
    Ok(file)
}

// Pin each directory while opening the next component. O_NOFOLLOW on just
// the last component would still let a swapped directory redirect the open.
#[cfg(unix)]
fn open_verified(real: &Path) -> std::io::Result<File> {
    use std::ffi::CString;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;

    let mut file = File::open("/")?;
    let mut parts = real.components().skip(1).peekable();
    while let Some(part) = parts.next() {
        let name = CString::new(part.as_os_str().as_bytes())?;
        let mut flags = libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK;
        if parts.peek().is_some() {
            flags |= libc::O_DIRECTORY;
        }
        // SAFETY: file and the NUL-terminated name live through openat. No
        // O_CREAT is used. Only successful, newly owned descriptors escape.
        let fd = unsafe { libc::openat(file.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: the openat result is owned and consumed exactly once.
        file = unsafe { File::from_raw_fd(fd) };
    }
    Ok(file)
}

#[cfg(windows)]
fn open_verified(real: &Path) -> std::io::Result<File> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

    let file = File::open(real)?;
    let mut buf = vec![0_u16; 32768];
    // SAFETY: the handle is kept open, and the buffer holds the advertised
    // number of UTF-16 units. Use canonicalize's normalized DOS path format.
    let n = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    if n == 0 || n >= buf.len() || std::ffi::OsString::from_wide(&buf[..n]) != real {
        return Err(std::io::ErrorKind::PermissionDenied.into());
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn roots_must_be_existing_local_non_sensitive_directories() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let volume = root.ancestors().last().unwrap();
        let file = root.join("file");
        fs::write(&file, b"").unwrap();
        for path in [
            Path::new(""),
            Path::new("."),
            volume,
            &file,
            &root.join("missing"),
        ] {
            assert!(canonical_root(path).is_err(), "{path:?}");
        }
        for name in [".ssh", ".AWS", ".gnupg", ".git"] {
            let sub = root.join(name).join("nested");
            fs::create_dir_all(&sub).unwrap();
            assert!(canonical_root(sub.parent().unwrap()).is_err());
            assert!(canonical_root(&sub).is_err());
        }
    }

    #[test]
    fn roots_are_session_scoped_bounded_and_recent_reads_refresh_them() {
        let mut roots = RootRegistry::default();
        let first = roots.register(PathBuf::from("0")).unwrap();
        let second = roots.register(PathBuf::from("1")).unwrap();
        for i in 2..MAX_ROOTS {
            roots.register(PathBuf::from(i.to_string())).unwrap();
        }
        roots.lookup(&first).unwrap();
        roots.register(PathBuf::from("new")).unwrap();
        assert!(roots.lookup(&second).is_none());
        assert_eq!(roots.register(PathBuf::from("0")).unwrap(), first);
        assert_eq!(roots.0.len(), MAX_ROOTS);
    }

    #[cfg(unix)]
    #[test]
    fn replaced_ancestor_cannot_redirect_an_already_checked_name() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let path = dir.path().join("dir");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("a"), "ok").unwrap();
        fs::write(outside.path().join("a"), "other").unwrap();
        let checked = path.join("a").canonicalize().unwrap();
        fs::rename(&path, dir.path().join("old")).unwrap();
        std::os::unix::fs::symlink(outside.path(), &path).unwrap();
        assert!(open_verified(&checked).is_err());
    }
}
