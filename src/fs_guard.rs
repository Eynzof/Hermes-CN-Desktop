//! Single containment and handle verification boundary for the preview IPC and HTTP server.
use crate::error::{AppError, AppResult};
use std::fs::File;
use std::path::{Component, Path, PathBuf};

#[derive(Clone)]
pub(crate) struct WorkspaceRoot {
    pub(crate) path: PathBuf,
    excluded: Vec<PathBuf>,
}

impl WorkspaceRoot {
    pub(crate) fn checked(path: &Path, private: &[PathBuf]) -> AppResult<Self> {
        if path.as_os_str().is_empty() {
            return Err(AppError::InvalidRequest("未指定工作区".into()));
        }
        let root = canonical_root(path)?;
        let mut excluded = Vec::new();
        for dir in private.iter().filter(|dir| !dir.as_os_str().is_empty()) {
            let real = canonical_exclusion(dir)?;
            if root.starts_with(&real) {
                return Err(denied());
            }
            // A normal parent workspace may itself contain a custom data directory.
            if real.starts_with(&root) {
                excluded.push(real);
            }
        }
        Ok(Self {
            path: root,
            excluded,
        })
    }
}

// A custom data root may not exist until after a workspace is granted.
// Resolve aliases (including macOS /var) on its nearest existing ancestor.
fn canonical_exclusion(path: &Path) -> AppResult<PathBuf> {
    for ancestor in path.ancestors() {
        match ancestor.canonicalize() {
            Ok(base) => {
                let tail = path.strip_prefix(ancestor).map_err(|_| denied())?;
                if tail
                    .components()
                    .any(|c| !matches!(c, Component::Normal(_)))
                {
                    return Err(denied());
                }
                return Ok(base.join(tail));
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(denied()),
        }
    }
    Err(denied())
}

fn denied() -> AppError {
    AppError::FileError("无法预览此工作区文件".into())
}

fn credential_dir(path: &Path) -> bool {
    const SENSITIVE: &[&str] = &[
        ".hermes",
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

fn local_path(path: &Path) -> bool {
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(Component::Prefix(prefix)) if matches!(
        prefix.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
    )) {
        return false;
    }
    path.is_absolute()
        && !credential_dir(path)
        && !path.to_string_lossy().chars().any(char::is_control)
}

pub(crate) fn canonical_root(path: &Path) -> AppResult<PathBuf> {
    let allowed = |p: &Path| local_path(p) && p.parent().is_some();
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
pub(crate) struct VerifiedFile {
    pub path: PathBuf,
    pub file: File,
}

impl WorkspaceRoot {
    pub(crate) fn open(&self, input: &str) -> AppResult<VerifiedFile> {
        let name = Path::new(input);
        if name.components().any(|c| c == Component::ParentDir) {
            return Err(AppError::OriginViolation("路径超出工作区".into()));
        }
        if !name.is_absolute() {
            return resolve_within_root_strict(self, &normalize_relative(input));
        }
        if !local_path(name) {
            return Err(denied());
        }
        // Absolute paths from the browser may use /var vs /private/var or the
        // non-verbatim Windows drive spelling. Never use them as a boundary.
        let real = name.canonicalize().map_err(|_| denied())?;
        let relative = real.strip_prefix(&self.path).map_err(|_| denied())?;
        resolve_within_root_strict(
            self,
            &normalize_relative(relative.to_str().ok_or_else(denied)?),
        )
    }
}

fn normalize_relative(path: &str) -> String {
    if cfg!(windows) {
        path.replace('\\', "/")
    } else {
        path.to_owned()
    }
}

pub(crate) fn resolve_within_root_strict(
    root: &WorkspaceRoot,
    relative: &str,
) -> AppResult<VerifiedFile> {
    if !relative.split('/').all(safe_segment) {
        return Err(denied());
    }
    let candidate = root.path.join(relative);
    let real = candidate.canonicalize().map_err(|_| denied())?;
    let inside = real.strip_prefix(&root.path).map_err(|_| denied())?;
    if root
        .excluded
        .iter()
        .any(|dir| candidate.starts_with(dir) || real.starts_with(dir))
        || inside.as_os_str().is_empty()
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
    Ok(VerifiedFile { path: real, file })
}

// Pin each directory while opening the next component. O_NOFOLLOW on just
// the last component would still let a swapped directory redirect the open.
#[cfg(unix)]
pub(crate) fn open_verified(real: &Path) -> std::io::Result<File> {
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
pub(crate) fn open_verified(real: &Path) -> std::io::Result<File> {
    let file = File::open(real)?;
    verify_handle(&file, real)?;
    Ok(file)
}

#[cfg(windows)]
fn verify_handle(file: &File, real: &Path) -> std::io::Result<()> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

    let mut buf = vec![0_u16; 32768];
    // SAFETY: the handle is kept open, and the buffer holds the advertised
    // number of UTF-16 units. Use canonicalize's normalized DOS path format.
    let n = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    if n == 0 || n >= buf.len() || std::ffi::OsString::from_wide(&buf[..n]) != real {
        return Err(std::io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

// This identity survives an in-place edit, but never an ordinary path replacement.
#[cfg(unix)]
pub(crate) fn identity(file: &File) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let meta = file.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

#[cfg(windows)]
pub(crate) fn identity(file: &File) -> std::io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: the file owns the handle and info lives through this synchronous call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((
        info.dwVolumeSerialNumber as u64,
        ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64,
    ))
}

pub(crate) enum SingleFileAccess {
    NativeSelection,
    Media,
}

fn hidden_component(path: &Path) -> bool {
    path.components().any(
        |part| matches!(part, Component::Normal(name) if name.as_encoded_bytes().starts_with(b".")),
    )
}

/// An unprompted media read must not enter hidden directories, even through
/// an alias. Native selections still require a checked, individual file grant.
pub(crate) fn single_file(
    path: &Path,
    private: &[PathBuf],
    access: SingleFileAccess,
) -> AppResult<VerifiedFile> {
    let allowed = |p: &Path| {
        local_path(p)
            && (matches!(access, SingleFileAccess::NativeSelection) || !hidden_component(p))
    };
    if !allowed(path) || path.components().any(|c| c == Component::ParentDir) {
        return Err(denied());
    }
    let real = path.canonicalize().map_err(|_| denied())?;
    if !allowed(&real)
        || !real
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(safe_segment)
    {
        return Err(denied());
    }
    for dir in private.iter().filter(|dir| !dir.as_os_str().is_empty()) {
        if real.starts_with(canonical_exclusion(dir)?) {
            return Err(denied());
        }
    }
    let file = open_verified(&real).map_err(|_| denied())?;
    if !file.metadata()?.is_file() {
        return Err(denied());
    }
    Ok(VerifiedFile { file, path: real })
}

// Keep sibling creation, cleanup and rename relative to a pinned directory.
// A directory replaced after validation cannot redirect the staged contents.
#[cfg(unix)]
pub(crate) struct Sibling {
    dir: File,
    name: std::ffi::CString,
    file: File,
    committed: bool,
}
#[cfg(unix)]
impl Sibling {
    pub fn create(dir: &Path) -> std::io::Result<Self> {
        use std::os::fd::{AsRawFd, FromRawFd};
        let dir = open_verified(dir)?;
        let name = std::ffi::CString::new(format!(".preview-{}", uuid::Uuid::new_v4()))?;
        // SAFETY: the directory descriptor and NUL-terminated name are live,
        // and O_CREAT is accompanied by its variadic mode argument.
        let fd = unsafe {
            libc::openat(
                dir.as_raw_fd(),
                name.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC | libc::O_NOFOLLOW,
                0o600 as libc::c_uint,
            )
        };
        if fd < 0 {
            return Err(std::io::Error::last_os_error());
        }
        // SAFETY: this fresh descriptor transfers ownership exactly once.
        let file = unsafe { File::from_raw_fd(fd) };
        Ok(Self {
            dir,
            name,
            file,
            committed: false,
        })
    }
    pub fn file(&mut self) -> &mut File {
        &mut self.file
    }
    pub fn replace(mut self, target: &Path) -> std::io::Result<()> {
        use std::os::fd::AsRawFd;
        use std::os::unix::ffi::OsStrExt;
        let name = std::ffi::CString::new(
            target
                .file_name()
                .ok_or(std::io::ErrorKind::InvalidInput)?
                .as_bytes(),
        )?;
        if identity(&open_verified(
            target.parent().ok_or(std::io::ErrorKind::InvalidInput)?,
        )?)? != identity(&self.dir)?
        {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        let fd = self.dir.as_raw_fd();
        // SAFETY: both names are live C strings relative to this owned directory.
        if unsafe { libc::renameat(fd, self.name.as_ptr(), fd, name.as_ptr()) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        self.committed = true;
        Ok(())
    }
}
#[cfg(unix)]
impl Drop for Sibling {
    fn drop(&mut self) {
        use std::os::fd::AsRawFd;
        if !self.committed {
            // SAFETY: same pinned directory and name as create.
            unsafe {
                libc::unlinkat(self.dir.as_raw_fd(), self.name.as_ptr(), 0);
            }
        }
    }
}

#[cfg(windows)]
pub(crate) struct Sibling {
    temp: tempfile::NamedTempFile,
    parent: File,
}
#[cfg(windows)]
impl Sibling {
    pub fn create(dir: &Path) -> std::io::Result<Self> {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_READ, FILE_SHARE_WRITE,
        };
        let parent = File::options()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(dir)?;
        verify_handle(&parent, dir)?;
        let temp = tempfile::NamedTempFile::new_in(dir)?;
        verify_handle(temp.as_file(), temp.path())?;
        Ok(Self { temp, parent })
    }
    pub fn file(&mut self) -> &mut File {
        self.temp.as_file_mut()
    }
    /// A false result means a retry encountered a different destination.
    pub fn replace(
        self,
        target: &Path,
        mut still_current: impl FnMut() -> bool,
    ) -> std::io::Result<bool> {
        let mut staged = Some(self.temp);
        let mut retrying = false;
        crate::store_atomic::retry_rename(|| {
            if retrying && !still_current() {
                return Ok(());
            }
            retrying = true;
            verify_handle(
                &self.parent,
                target.parent().ok_or(std::io::ErrorKind::InvalidInput)?,
            )?;
            let tmp = staged.as_ref().expect("staged file retained until rename");
            verify_handle(tmp.as_file(), tmp.path())?;
            let tmp = staged.take().expect("verified staged file");
            match tmp.persist(target) {
                Ok(_) => Ok(()),
                Err(error) => {
                    staged = Some(error.file);
                    Err(error.error)
                }
            }
        })?;
        Ok(staged.is_none())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[cfg(windows)]
    #[test]
    fn windows_busy_rename_revalidates_before_retry() {
        use std::io::Write;
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

        let dir = tempfile::tempdir().unwrap();
        let parent = dir.path().canonicalize().unwrap();
        let target = parent.join("note.txt");
        for changed in [false, true] {
            fs::write(&target, "initial").unwrap();
            let mut tmp = Sibling::create(&parent).unwrap();
            tmp.file().write_all(b"saved").unwrap();
            // Deny delete sharing until the first rename attempt is over.
            let mut lock = Some(
                File::options()
                    .read(true)
                    .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                    .open(&target)
                    .unwrap(),
            );
            let replaced = tmp
                .replace(&target, || {
                    drop(lock.take());
                    if changed {
                        fs::write(&target, "external").unwrap();
                    }
                    fs::read_to_string(&target).unwrap() == "initial"
                })
                .unwrap();
            assert!(lock.is_none());
            assert_eq!(replaced, !changed);
            assert_eq!(
                fs::read_to_string(&target).unwrap(),
                if changed { "external" } else { "saved" }
            );
            assert_eq!(fs::read_dir(&parent).unwrap().count(), 1);
        }
    }

    #[cfg(unix)]
    #[test]
    fn missing_private_path_is_resolved_from_existing_ancestor() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("project");
        std::fs::create_dir(&real).unwrap();
        let alias = dir.path().join("alias");
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        let guarded = WorkspaceRoot::checked(&real, &[alias.join("custom/profiles")]).unwrap();
        std::fs::create_dir_all(real.join("custom/profiles")).unwrap();
        std::fs::write(real.join("custom/profiles/note"), b"private").unwrap();
        std::fs::write(real.join("custom/ordinary"), b"public").unwrap();
        assert!(guarded.open("custom/profiles/note").is_err());
        assert!(guarded.open("custom/ordinary").is_ok());
    }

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
    fn hermes_home_is_denied_before_and_after_canonicalization() {
        let temp = tempfile::tempdir().unwrap();
        for name in [".hermes", ".HERMES", ".hermes/profiles/default"] {
            let root = temp.path().join(name);
            fs::create_dir_all(&root).unwrap();
            assert!(canonical_root(&root).is_err(), "{name}");
        }
        #[cfg(unix)]
        {
            let alias = temp.path().join("alias");
            std::os::unix::fs::symlink(temp.path().join(".hermes"), &alias).unwrap();
            assert!(canonical_root(&alias).is_err());
        }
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
