//! Refuse aliases before probing. Never resolve an untrusted UNC or NT path first.
use super::Result;
use std::{
    fs::{self, Metadata, OpenOptions},
    io::{self, Read},
    path::{Component, Path},
};

pub(super) fn local(path: &Path) -> bool {
    let raw = path.to_string_lossy().replace('\\', "/");
    path.is_absolute()
        && !raw.starts_with("//")
        && !raw.starts_with("/??/")
        && !raw
            .split('/')
            .any(|part| part.eq_ignore_ascii_case("GLOBALROOT"))
        && !path
            .components()
            .any(|part| matches!(part, Component::ParentDir))
        && !raw.get(2..).is_some_and(|rest| rest.contains(':'))
}

/// Stage 0 injects only lstat. In particular, no canonicalize, opening a
/// directory, or touching a nested marker until its parent passes.
pub(super) fn inspect(
    path: &Path,
    mut stat: impl FnMut(&Path) -> io::Result<Metadata>,
) -> Result<Option<Metadata>> {
    if !local(path) {
        return Err("只支持本机绝对路径");
    }
    let mut current = std::path::PathBuf::new();
    let mut result = None;
    for component in path.components() {
        current.push(component);
        if matches!(component, Component::Prefix(_) | Component::RootDir) {
            continue;
        }
        match stat(&current) {
            Ok(meta)
                if !meta.is_symlink() && (meta.is_dir() || current == path && meta.is_file()) =>
            {
                result = Some(meta)
            }
            Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
            _ => return Err("路径不可用或含链接"),
        }
    }
    Ok(result)
}

pub(super) fn check(path: &Path) -> Result<Option<Metadata>> {
    inspect(path, |p| fs::symlink_metadata(p))
}

pub(super) fn directory(path: &Path) -> Result<()> {
    if !check(path)?.is_some_and(|m| m.is_dir()) {
        return Err("本机目录不存在或不安全");
    }
    Ok(())
}

pub(super) fn contained(root: &Path, path: &Path) -> Result<()> {
    let root = root.canonicalize().map_err(|_| "无法确认根目录")?;
    let canonical = path.canonicalize().map_err(|_| "无法确认文件位置")?;
    if !canonical.starts_with(&root) || canonical == root {
        return Err("文件超出授权目录");
    }
    Ok(())
}

/// Cap reads on the open handle too: the file can grow after stat.
pub(super) fn read(root: &Path, path: &Path, limit: usize) -> Result<Vec<u8>> {
    let before = check(path)?
        .filter(|m| m.is_file())
        .ok_or("文件不存在或类型不支持")?;
    contained(root, path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path).map_err(|_| "文件无法打开")?;
    let meta = file.metadata().map_err(|_| "文件不可用")?;
    if meta.is_symlink() || !meta.is_file() || meta.len() != before.len() {
        return Err("文件已变化");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.dev() != before.dev() || meta.ino() != before.ino() || meta.nlink() != 1 {
            return Err("文件已替换或含硬链接");
        }
    }
    contained(root, path)?;
    let mut bytes = Vec::new();
    file.take(limit as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "文件无法读取")?;
    Ok(bytes)
}
