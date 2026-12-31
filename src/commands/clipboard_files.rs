//! File selections only. Never turn arbitrary clipboard text into file access.
//! Returned paths are attachment hints. Revalidate at upload time before opening.
use crate::{
    connection::require_local_filesystem,
    error::{AppError, AppResult},
    identity::APP_IDENTITY,
    state::AppState,
};
use serde::Serialize;
use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
};

// Same selection bounds as clipboard_media and byte limit as api_proxy.
const MAX_FILES: usize = 16;
const MAX_SCAN: usize = 256;
const MAX_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardFile {
    pub path: String,
    pub name: String,
    pub size: u64,
}

fn local_path(path: &Path) -> bool {
    let Some(s) = path.to_str() else { return false };
    if !path.is_absolute()
        || s.chars().any(char::is_control)
        || s.starts_with(['\\', '/']) && s[1..].starts_with(['\\', '/'])
        || path.components().any(|c| c == Component::ParentDir)
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return false;
        };
        let Prefix::Disk(drive) = prefix.kind() else {
            return false;
        };
        if s[2..].contains(':') || s.split(['/', '\\']).any(|part| part.ends_with(['.', ' '])) {
            return false;
        }
        let root = [u16::from(drive), 58, 92, 0];
        // Only removable, fixed, optical or RAM drives. Do this before stat
        // to avoid touching a mapped network share even for a missing file.
        matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6)
    }
    #[cfg(not(windows))]
    true
}

fn display_path(path: &Path) -> Option<&str> {
    let s = path.to_str()?;
    #[cfg(windows)]
    let s = s.strip_prefix(r"\\?\").unwrap_or(s);
    Some(s)
}

fn validate_one(candidate: &Path) -> Option<ClipboardFile> {
    let path = Path::new(display_path(candidate)?);
    if !local_path(path) {
        return None;
    }
    // Inspect from the root down. Canonicalizing first would already follow
    // a junction or a symlink into a different directory.
    let mut current = PathBuf::new();
    for component in path.parent()?.components() {
        current.push(component);
        if matches!(component, Component::Normal(_))
            && fs::symlink_metadata(&current).ok()?.is_symlink()
        {
            return None;
        }
    }
    // On Windows is_symlink checks name surrogates (including junctions).
    // Cloud filter tags on ordinary OneDrive files do not redirect the path.
    let original = fs::symlink_metadata(path).ok()?;
    if original.is_symlink() || !original.is_file() || original.len() > MAX_BYTES {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    let normalized = Path::new(display_path(&canonical)?);
    if !local_path(normalized) {
        return None;
    }
    let meta = fs::symlink_metadata(&canonical).ok()?;
    if meta.is_symlink() || !meta.is_file() || meta.len() > MAX_BYTES {
        return None;
    }
    #[cfg(unix)]
    if !same_file(&original, &meta) {
        return None;
    }
    #[cfg(windows)]
    if !same_windows_path(path, normalized) {
        return None;
    }
    #[cfg(not(any(unix, windows)))]
    if path != normalized {
        return None;
    }
    Some(ClipboardFile {
        name: normalized.file_name()?.to_str()?.to_owned(),
        path: normalized.to_str()?.to_owned(),
        size: meta.len(),
    })
}

pub fn validate_files(paths: impl IntoIterator<Item = PathBuf>) -> Vec<ClipboardFile> {
    let mut seen = HashSet::new();
    paths
        .into_iter()
        .take(MAX_SCAN)
        .filter_map(|path| validate_one(&path))
        .filter(|file| seen.insert(file.path.clone()))
        .take(MAX_FILES)
        .collect()
}

#[cfg(any(target_os = "linux", test))]
fn linux_paths(files: Vec<PathBuf>) -> Vec<PathBuf> {
    // arboard 3.6 splits text/uri-list on LF, strips file:// and already
    // percent-decodes. Remove just the CR delimiter, preserving spaces and %.
    files
        .into_iter()
        .take(MAX_SCAN)
        .filter_map(|file| {
            let decoded = file.to_str()?;
            let line = decoded.strip_suffix('\r').unwrap_or(decoded);
            let (host, _) = line.split_once('/')?;
            if !host.is_empty() && !host.eq_ignore_ascii_case("localhost") {
                return None;
            }
            let path = &line[host.len()..];
            if path.starts_with("//")
                || path.starts_with("/\\")
                || path.chars().any(char::is_control)
            {
                return None;
            }
            Some(PathBuf::from(path))
        })
        .collect()
}

#[cfg(any(windows, test))]
fn same_windows_path(a: &Path, b: &Path) -> bool {
    // local_path has already checked UTF-8, drive type and parent traversal.
    let fold = |part: &std::ffi::OsStr| part.to_string_lossy().to_lowercase();
    a.iter().map(fold).eq(b.iter().map(fold))
}

#[cfg(unix)]
fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    (a.dev(), a.ino()) == (b.dev(), b.ino())
}

#[cfg(target_os = "linux")]
fn selection() -> AppResult<Vec<PathBuf>> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| {
        AppError::FileError("无法读取剪贴板中的文件，请重新复制".into()).with_raw(e)
    })?;
    match clipboard.get().file_list() {
        Ok(files) => Ok(linux_paths(files)),
        Err(arboard::Error::ContentNotAvailable) => Ok(Vec::new()),
        Err(e) => Err(AppError::FileError("无法读取剪贴板中的文件，请重新复制".into()).with_raw(e)),
    }
}

#[cfg(target_os = "macos")]
fn pasteboard_files(board: &objc2_app_kit::NSPasteboard) -> Vec<PathBuf> {
    use objc2_app_kit::NSPasteboardTypeFileURL;
    use objc2_foundation::NSURL;

    board
        .pasteboardItems()
        .into_iter()
        .flatten()
        .take(MAX_SCAN)
        .filter_map(|item| {
            // Request this type explicitly. A pasted string that happens to
            // look like a URL must never grant access to a file.
            let raw = item.stringForType(unsafe { NSPasteboardTypeFileURL })?;
            let url = NSURL::URLWithString(&raw)?;
            if !url.isFileURL()
                || url.host().is_some_and(|host| {
                    let host = host.to_string();
                    !host.is_empty() && !host.eq_ignore_ascii_case("localhost")
                })
            {
                return None;
            }
            Some(PathBuf::from(
                url.filePathURL().unwrap_or(url).path()?.to_string(),
            ))
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn selection() -> AppResult<Vec<PathBuf>> {
    Ok(objc2::rc::autoreleasepool(|_| {
        pasteboard_files(&objc2_app_kit::NSPasteboard::generalPasteboard())
    }))
}

#[cfg(windows)]
fn selection() -> AppResult<Vec<PathBuf>> {
    use std::{ffi::OsString, os::windows::ffi::OsStringExt, ptr};
    use windows_sys::Win32::{
        System::{
            DataExchange::{CloseClipboard, GetClipboardData, OpenClipboard},
            Ole::CF_HDROP,
        },
        UI::Shell::DragQueryFileW,
    };
    struct ClipboardGuard;
    impl Drop for ClipboardGuard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }

    let _guard = (0..5)
        .find_map(|attempt| {
            if attempt > 0 {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            (unsafe { OpenClipboard(ptr::null_mut()) } != 0).then(|| ClipboardGuard)
        })
        .ok_or_else(|| AppError::FileError("剪贴板正在使用中".into()))?;
    // SAFETY: the OS owns HDROP until CloseClipboard. Never free it, and
    // bound both the number of queries and each UTF-16 allocation.
    unsafe {
        let handle = GetClipboardData(u32::from(CF_HDROP));
        if handle.is_null() {
            return Ok(Vec::new());
        }
        let count = DragQueryFileW(handle, u32::MAX, ptr::null_mut(), 0);
        let mut paths = Vec::new();
        for i in 0..count.min(MAX_SCAN as u32) {
            let len = DragQueryFileW(handle, i, ptr::null_mut(), 0);
            if !(1..=32_767).contains(&len) {
                continue;
            }
            let mut buf = vec![0; len as usize + 1];
            if DragQueryFileW(handle, i, buf.as_mut_ptr(), len + 1) == len {
                paths.push(PathBuf::from(OsString::from_wide(&buf[..len as usize])));
            }
        }
        Ok(paths)
    }
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
fn selection() -> AppResult<Vec<PathBuf>> {
    Ok(Vec::new())
}

fn local_ui(url: &url::Url) -> bool {
    let origin = (url.scheme(), url.host_str());
    let packaged = origin == (APP_IDENTITY.ui_scheme, Some("localhost"))
        || cfg!(windows)
            && matches!(url.scheme(), "http" | "https")
            && url
                .host_str()
                .and_then(|host| host.strip_suffix(".localhost"))
                == Some(APP_IDENTITY.ui_scheme);
    (packaged && url.port().is_none())
        || cfg!(debug_assertions)
            && matches!(
                origin,
                ("http" | "https", Some("localhost" | "127.0.0.1" | "[::1]"))
            )
}

#[tauri::command]
pub async fn read_clipboard_files(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> AppResult<Vec<ClipboardFile>> {
    if window.label() != "main" || !window.url().is_ok_and(|url| local_ui(&url)) {
        return Err(AppError::InvalidRequest("仅主窗口可粘贴文件".into()));
    }
    require_local_filesystem(state.inner.lock()?.connection_mode, "文件粘贴")?;
    let epoch = crate::capability_registry::context(&state)?.1;
    let files = tauri::async_runtime::spawn_blocking(|| selection().map(validate_files))
        .await
        .map_err(|e| {
            AppError::FileError("无法读取剪贴板中的文件，请重新复制".into()).with_raw(e)
        })??;
    require_local_filesystem(state.inner.lock()?.connection_mode, "文件粘贴")?;
    crate::capability_registry::grant_attachments(
        &state,
        Some(epoch),
        files.iter().map(|f| &f.path),
    )?;
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[cfg(target_os = "macos")]
    #[test]
    fn isolated_pasteboard_accepts_finder_urls_but_never_file_url_text() {
        use objc2::{rc::Retained, runtime::ProtocolObject};
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        use objc2_foundation::{NSArray, NSString, NSURL};
        struct Board(Retained<NSPasteboard>);
        impl Drop for Board {
            fn drop(&mut self) {
                // SAFETY: release the named test pasteboard, never the system clipboard.
                let _: () = unsafe { objc2::msg_send![&*self.0, releaseGlobally] };
            }
        }
        let board = Board(NSPasteboard::pasteboardWithUniqueName());
        let dir = TempDir::new().unwrap();
        let path = dir.path().canonicalize().unwrap().join("报价 2026.pdf");
        fs::write(&path, "ok").unwrap();
        let file = NSURL::fileURLWithPath(&NSString::from_str(path.to_str().unwrap()));
        board.0.clearContents();
        assert!(board
            .0
            .setString_forType(&file.absoluteString().unwrap(), unsafe {
                NSPasteboardTypeString
            }));
        assert!(pasteboard_files(&board.0).is_empty());
        board.0.clearContents();
        let items = NSArray::from_retained_slice(&[ProtocolObject::from_retained(file)]);
        assert!(board.0.writeObjects(&items));
        let files = validate_files(pasteboard_files(&board.0));
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].name, "报价 2026.pdf");
    }

    #[test]
    fn linux_uri_list_keeps_local_crlf_entries_and_rejects_remote_hosts() {
        // arboard 3.6.1 strips file:// and decodes percent escapes before
        // returning one path for each LF-delimited URI.
        let input = "file:///home/me/a%20b.txt\r\nfile://localhost/home/me/100%2525.txt\r\nfile://remote/home/private\r\nfile:///home/me/trailing%20\r\n";
        let decoded = input
            .split('\n')
            .filter_map(|line| {
                let raw = line.strip_prefix("file://")?;
                Some(PathBuf::from(urlencoding::decode(raw).unwrap().as_ref()))
            })
            .collect();
        assert_eq!(
            linux_paths(decoded),
            [
                PathBuf::from("/home/me/a b.txt"),
                PathBuf::from("/home/me/100%25.txt"),
                PathBuf::from("/home/me/trailing "),
            ]
        );
        assert!(linux_paths(
            [
                "//server/path",
                "localhost//host/x",
                "localhost.evil/a",
                "/a\rb",
                "/bad\r\r",
                "relative"
            ]
            .map(PathBuf::from)
            .into()
        )
        .is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn equivalent_spellings_must_refer_to_the_same_inode() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let original = root.join("Résumé.txt");
        let alias = root.join("RE\u{301}SUME\u{301}.TXT");
        let different = root.join("unrelated");
        fs::write(&original, "a").unwrap();
        fs::write(&different, "a").unwrap();
        if !alias.exists() {
            fs::hard_link(&original, &alias).unwrap();
        }
        let before = fs::symlink_metadata(&original).unwrap();
        assert!(same_file(&before, &fs::symlink_metadata(&alias).unwrap()));
        assert!(!same_file(
            &before,
            &fs::symlink_metadata(&different).unwrap()
        ));
        assert_eq!(validate_files([alias]).len(), 1);
    }

    #[test]
    fn windows_components_ignore_drive_and_directory_case_only() {
        let a = Path::new("c:/Users/Über/OneDrive/DeskTop/报告.pdf");
        assert!(same_windows_path(
            a,
            Path::new("C:/users/über/onedrive/desktop/报告.PDF")
        ));
        assert!(!same_windows_path(
            a,
            Path::new("D:/users/über/onedrive/desktop/报告.pdf")
        ));
        assert!(!same_windows_path(
            a,
            Path::new("C:/users/über/onedrive/desktop/other.pdf")
        ));
    }

    #[test]
    fn reject_remote_pages_even_if_the_main_window_was_navigated() {
        assert!(local_ui(&APP_IDENTITY.ui_url().parse().unwrap()));
        for scheme in ["http", "https"] {
            let page = format!("{scheme}://{}.localhost/", APP_IDENTITY.ui_scheme);
            assert_eq!(local_ui(&page.parse().unwrap()), cfg!(windows));
        }
        for url in [
            "http://hermesui.localhost:4321/",
            "https://hermesui.localhost:1234/",
            "hermesui://localhost:8080/",
            "https://hermesui.localhost.example.org/",
            "file:///tmp/x",
            "https://example.org/",
        ] {
            assert!(!local_ui(&url.parse().unwrap()));
        }
    }

    #[test]
    fn rejects_relative_paths_parent_traversal_and_network_or_device_paths() {
        for path in [
            r"\\server\share\doc",
            "//host/doc",
            r"\\?\UNC\host\share\x",
            r"\\.\pipe\x",
            r"\/host\share",
            "../secret",
            "file://host/file",
            "relative",
        ] {
            assert!(!local_path(Path::new(path)), "{path}");
        }
        let dir = TempDir::new().unwrap();
        assert!(!local_path(&dir.path().join("foo/../bar")));
    }

    #[test]
    fn cap_candidates_results_and_bytes_without_reading_contents() {
        let dir = TempDir::new().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let big = root.join("large");
        let file = fs::File::create(&big).unwrap();
        file.set_len(MAX_BYTES + 1).unwrap();
        assert!(validate_files([big.clone()]).is_empty());
        file.set_len(MAX_BYTES).unwrap();
        assert_eq!(validate_files([big.clone()])[0].size, MAX_BYTES);
        assert!(
            validate_files(std::iter::repeat_n(root.clone(), MAX_SCAN).chain([big])).is_empty()
        );
        let files = validate_files((0..MAX_FILES + 3).map(|i| {
            let path = root.join(i.to_string());
            fs::write(&path, "a").unwrap();
            path
        }));
        assert_eq!(files.len(), MAX_FILES);
        assert_eq!(files[0].name, "0");
    }

    #[cfg(unix)]
    #[test]
    fn links_in_any_component_cannot_escape() {
        use std::os::unix::fs::symlink;
        let dir = TempDir::new().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("nested")).unwrap();
        fs::write(root.join("nested/secret"), "x").unwrap();
        symlink(root.join("nested/secret"), root.join("leaf")).unwrap();
        symlink(root.join("nested"), root.join("parent")).unwrap();
        assert!(validate_files([root.join("leaf"), root.join("parent/secret")]).is_empty());
    }
}
