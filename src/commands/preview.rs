//! Checked workspace reads, binary IPC, native attachment selection and revisioned saves.
use crate::capability_registry::{self, MediaGrant};
use crate::fs_guard::{self, WorkspaceRoot};
use crate::preview_sandbox::workspace::workspace;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use base64::Engine;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Tauri event emitted to the renderer whenever a watched file changes.
const PREVIEW_FILE_CHANGED: &str = "preview-file-changed";

/// Match the upstream `TEXT_PREVIEW_MAX_BYTES` (512 KB). Larger files are
/// truncated for the text preview rather than streamed in full.
const TEXT_PREVIEW_MAX_BYTES: u64 = 512 * 1024;
/// Cap inline image data URLs so a giant asset can't balloon the IPC payload.
const IMAGE_PREVIEW_MAX_BYTES: u64 = 8 * 1024 * 1024;
/// Match Core's image.attach_bytes limit for native selections and transcodes.
const FILE_DATA_URL_MAX_BYTES: u64 = 25 * 1024 * 1024;
/// Media previews and workspace reads have a separate IPC budget.
const FILE_PREVIEW_MAX_BYTES: u64 = 16 * 1024 * 1024;
/// Bytes sampled from the head of a file to decide text vs binary.
const BINARY_SNIFF_BYTES: usize = 4096;
/// Match the upstream `hermes:fs:writeText` cap (1 MB). The spot editor's save
/// is the only writer, so this is a hard ceiling that keeps the command from
/// being abused as a bulk-write primitive.
const TEXT_WRITE_MAX_BYTES: usize = 1_000_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadWorkspaceFileInput {
    pub path: String,
    pub grant: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentInput {
    pub path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaInput {
    pub path: String,
    pub profile: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
    /// UTF-8 text content, when the file is textual. Lossy (�-substituted)
    /// when `lossy_utf8` is set — display-only in that case.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// `data:<mime>;base64,...` for previewable images.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data_url: Option<String>,
    /// Full size on disk in bytes (independent of how much was read).
    pub byte_size: u64,
    /// True when the content is binary (no text preview available).
    pub binary: bool,
    /// True when `text` was cut at `TEXT_PREVIEW_MAX_BYTES`.
    pub truncated: bool,
    /// True when the bytes were not valid UTF-8 (e.g. GBK) and `text` was
    /// produced by a lossy conversion. Such a preview must never be edited and
    /// written back: saving the � text as UTF-8 would irreversibly corrupt the
    /// original bytes.
    pub lossy_utf8: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteWorkspaceFileInput {
    pub path: String,
    pub grant: String,
    pub expected_sha256: String,
    pub content: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteWorkspaceFileResult {
    pub sha256: String,
    /// Canonical path actually written.
    pub path: String,
}

pub type WatchPreviewFileInput = ReadWorkspaceFileInput;
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchPreviewFileResult {
    pub watch_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StopPreviewFileWatchInput {
    pub watch_id: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewFileChangedPayload {
    watch_id: String,
    path: String,
}

/// Map a lowercase file extension to an image MIME type, when previewable.
fn image_mime(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "ico" => Some("image/x-icon"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

fn data_url_mime(ext: &str) -> &'static str {
    match ext {
        "apng" => "image/apng",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "gif" => "image/gif",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "ico" => "image/x-icon",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "tif" | "tiff" => "image/tiff",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "csv" => "text/csv",
        "htm" | "html" => "text/html",
        "json" => "application/json",
        "md" | "markdown" => "text/markdown",
        "txt" => "text/plain",
        "xml" => "application/xml",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

fn decode_file_url_path(raw: &str) -> AppResult<PathBuf> {
    if !raw.starts_with("file://") {
        return Ok(PathBuf::from(raw));
    }
    let parsed = url::Url::parse(raw)?;
    parsed
        .to_file_path()
        .map_err(|_| AppError::InvalidRequest("文件链接无效".to_string()))
}

fn bounded_bytes(file: fs::File, limit: u64) -> AppResult<Vec<u8>> {
    let too_large = || AppError::InvalidRequest("文件过大，无法读取".into());
    if file.metadata()?.len() > limit {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(too_large());
    }
    Ok(bytes)
}

fn data_url(mime: &str, bytes: Vec<u8>) -> String {
    format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

#[tauri::command]
pub fn read_attachment_data_url(
    input: AttachmentInput,
    state: State<'_, AppState>,
) -> AppResult<String> {
    let path = decode_file_url_path(&input.path)?;
    let (handle, epoch) = capability_registry::context(&state)?;
    let private = capability_registry::private_dirs(&state)?;
    let selected = handle.attachments.lock()?.open(epoch, &path, &private)?;
    let ext = selected
        .path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let bytes = bounded_bytes(selected.file, FILE_DATA_URL_MAX_BYTES).map_err(|err| {
        if !matches!(err, AppError::InvalidRequest(_)) {
            return err;
        }
        let message = if crate::image_transcode::is_heic_extension(&ext) {
            crate::image_transcode::HEIC_TOO_LARGE_ERROR
        } else {
            "文件过大，超过 25 MB，请压缩后重试。"
        };
        AppError::InvalidRequest(message.into())
    })?;
    if let Some(transcoded) = crate::image_transcode::transcode_non_web_image_for_upload(
        &bytes,
        &ext,
        FILE_DATA_URL_MAX_BYTES as usize,
    )? {
        return Ok(data_url(transcoded.mime, transcoded.bytes));
    }
    Ok(data_url(data_url_mime(&ext), bytes))
}

#[tauri::command]
pub fn read_media_data_url(input: MediaInput, state: State<'_, AppState>) -> AppResult<String> {
    {
        let inner = state.inner.lock()?;
        crate::connection::require_local_filesystem(inner.connection_mode, "本机图片预览")?;
        if input.profile != inner.current_profile {
            return Err(capability_registry::denied());
        }
    }
    let media = MediaGrant::checked(
        &decode_file_url_path(&input.path)?,
        &capability_registry::private_dirs(&state)?,
        FILE_PREVIEW_MAX_BYTES,
    )?;
    if media.mime == "image/heic" || crate::image_transcode::is_heic_isobmff(&media.bytes) {
        let transcoded = crate::image_transcode::transcode_heic_for_upload(
            &media.bytes,
            FILE_PREVIEW_MAX_BYTES as usize,
        )?;
        return Ok(data_url(transcoded.mime, transcoded.bytes));
    }
    Ok(data_url(media.mime, media.bytes))
}

/// Heuristic binary sniff over a head sample: any NUL byte, or a high ratio of
/// non-text control characters, marks the content binary.
fn looks_binary(sample: &[u8]) -> bool {
    if sample.is_empty() {
        return false;
    }
    if sample.contains(&0) {
        return true;
    }
    let suspicious = sample
        .iter()
        .filter(|&&b| b < 0x09 || (b > 0x0d && b < 0x20))
        .count();
    suspicious * 100 / sample.len() > 30
}

/// Core, AppHandle-free read logic so it can be unit-tested directly.
fn preview(root: &WorkspaceRoot, path: &str) -> AppResult<FilePreview> {
    let fs_guard::VerifiedFile {
        file,
        path: resolved,
    } = root.open(path)?;
    let meta = file.metadata()?;
    let byte_size = meta.len();

    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    if let Some(mime) = ext.as_deref().and_then(image_mime) {
        if byte_size > IMAGE_PREVIEW_MAX_BYTES {
            return Ok(FilePreview {
                binary: true,
                byte_size,
                ..Default::default()
            });
        }
        let bytes = bounded_bytes(file, IMAGE_PREVIEW_MAX_BYTES)?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        return Ok(FilePreview {
            data_url: Some(format!("data:{mime};base64,{b64}")),
            binary: true,
            byte_size,
            ..Default::default()
        });
    }

    // Read at most the text cap + 1 byte (the extra byte only signals "there is
    // more", it is never surfaced).
    let mut buf = Vec::new();
    file.take(TEXT_PREVIEW_MAX_BYTES + 1)
        .read_to_end(&mut buf)?;

    let sniff_len = buf.len().min(BINARY_SNIFF_BYTES);
    if looks_binary(&buf[..sniff_len]) {
        return Ok(FilePreview {
            binary: true,
            byte_size,
            ..Default::default()
        });
    }

    let keep = buf.len().min(TEXT_PREVIEW_MAX_BYTES as usize);
    // Strict UTF-8 first: only a byte-exact decode may be treated as editable
    // source. Anything else (GBK, Latin-1, …) still gets a lossy preview for
    // display, but is flagged so the spot editor refuses to write it back.
    let (text, lossy_utf8) = match std::str::from_utf8(&buf[..keep]) {
        Ok(s) => (s.to_owned(), false),
        Err(_) => (String::from_utf8_lossy(&buf[..keep]).into_owned(), true),
    };
    Ok(FilePreview {
        sha256: (!lossy_utf8 && buf.len() == keep && byte_size == keep as u64)
            .then(|| digest(&buf)),
        text: Some(text),
        byte_size,
        truncated: byte_size > TEXT_PREVIEW_MAX_BYTES,
        binary: false,
        lossy_utf8,
        ..Default::default()
    })
}

#[tauri::command]
pub fn read_workspace_file(
    input: ReadWorkspaceFileInput,
    state: State<'_, AppState>,
) -> AppResult<FilePreview> {
    preview(&workspace(&state, &input.grant)?, &input.path)
}

#[tauri::command]
pub fn read_workspace_file_bytes(
    input: ReadWorkspaceFileInput,
    state: State<'_, AppState>,
) -> AppResult<tauri::ipc::Response> {
    let opened = workspace(&state, &input.grant)?.open(&input.path)?;
    Ok(tauri::ipc::Response::new(bounded_bytes(
        opened.file,
        FILE_PREVIEW_MAX_BYTES,
    )?))
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum SaveError {
    Conflict {
        code: &'static str,
        message: &'static str,
    },
    Other(AppError),
}
impl From<AppError> for SaveError {
    fn from(error: AppError) -> Self {
        Self::Other(error)
    }
}
impl From<io::Error> for SaveError {
    fn from(error: io::Error) -> Self {
        Self::Other(error.into())
    }
}

fn conflict() -> SaveError {
    SaveError::Conflict {
        code: "preview_conflict",
        message: "文件已在磁盘上发生变化，请重新加载或确认覆盖",
    }
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn check_revision(file: &mut fs::File, expected: &str) -> Result<(), SaveError> {
    file.rewind()?;
    let mut bytes = Vec::new();
    file.take(TEXT_WRITE_MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > TEXT_WRITE_MAX_BYTES || digest(&bytes) != expected {
        return Err(conflict());
    }
    Ok(())
}

fn write_file_text(
    root: &WorkspaceRoot,
    path: &str,
    content: &str,
    expected: &str,
) -> Result<WriteWorkspaceFileResult, SaveError> {
    // Serialize the whole read/compare/replace cycle, including aliases of
    // the same file. Do not hold the application state lock during disk I/O.
    static SAVES: Mutex<()> = Mutex::new(());
    if content.len() > TEXT_WRITE_MAX_BYTES {
        return Err(AppError::InvalidRequest("文件内容过大，无法保存".into()).into());
    }
    let _guard = SAVES.lock().map_err(|_| AppError::StateLockPoisoned)?;
    let mut target = root.open(path)?;
    check_revision(&mut target.file, expected)?;
    let original = fs_guard::identity(&target.file)?;
    let permissions = target.file.metadata()?.permissions();
    let dir = target.path.parent().ok_or_else(conflict)?;
    let mut tmp = fs_guard::Sibling::create(dir)?;
    tmp.file().write_all(content.as_bytes())?;
    tmp.file().set_permissions(permissions)?;
    tmp.file().sync_all()?;
    // The editor or a sync tool may have replaced the directory entry or
    // modified the same inode while the temporary file was being synced.
    let current = root.open(path).map_err(|_| conflict())?;
    if current.path != target.path || fs_guard::identity(&current.file)? != original {
        return Err(conflict());
    }
    check_revision(&mut target.file, expected)?;
    // Windows cannot replace an open destination. Release both of our
    // destination handles only after the final same-handle digest check.
    let target_path = target.path;
    drop(current);
    drop(target.file);
    #[cfg(unix)]
    tmp.replace(&target_path)?;
    #[cfg(windows)]
    if !tmp.replace(&target_path, || {
        // A sharing violation may have outlived an external edit.
        root.open(path).is_ok_and(|mut retry| {
            retry.path == target_path
                && fs_guard::identity(&retry.file).is_ok_and(|id| id == original)
                && check_revision(&mut retry.file, expected).is_ok()
        })
    })? {
        return Err(conflict());
    }
    Ok(WriteWorkspaceFileResult {
        path: target_path.to_string_lossy().into_owned(),
        sha256: digest(content.as_bytes()),
    })
}

#[tauri::command]
pub fn write_workspace_file(
    input: WriteWorkspaceFileInput,
    state: State<'_, AppState>,
) -> Result<WriteWorkspaceFileResult, SaveError> {
    write_file_text(
        &workspace(&state, &input.grant)?,
        &input.path,
        &input.content,
        &input.expected_sha256,
    )
}

/// Live watcher registry. Keeping the `RecommendedWatcher` alive is what keeps
/// the OS watch active; dropping it (via stop / app exit) tears it down.
fn watchers() -> &'static Mutex<HashMap<String, RecommendedWatcher>> {
    static WATCHERS: OnceLock<Mutex<HashMap<String, RecommendedWatcher>>> = OnceLock::new();
    WATCHERS.get_or_init(|| Mutex::new(HashMap::new()))
}

static WATCH_SEQ: AtomicU64 = AtomicU64::new(0);

/// Build a non-recursive file watcher whose change events are routed to
/// `on_change`. Split out from the command so tests can assert change
/// detection without a Tauri `AppHandle`.
fn spawn_file_watcher(
    path: &Path,
    on_change: impl Fn() + Send + 'static,
) -> AppResult<RecommendedWatcher> {
    // File replacement moves the inode. Watch its directory and filter by
    // entry so subsequent atomic saves keep notifying the same subscriber.
    let watched = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let directory = watched
        .parent()
        .ok_or_else(capability_registry::denied)?
        .to_owned();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            use notify::EventKind;
            if matches!(
                event.kind,
                EventKind::Modify(_) | EventKind::Create(_) | EventKind::Remove(_)
            ) && event.paths.iter().any(|p| {
                // FSEvents reports canonical directories. After a deletion
                // only the parent can be canonicalized, not the file itself.
                p == &watched
                    || (p.file_name() == watched.file_name()
                        && p.parent()
                            .and_then(|dir| dir.canonicalize().ok())
                            .as_deref()
                            == watched.parent())
            }) {
                on_change();
            }
        }
    })
    .map_err(|e| AppError::FileError("无法启动文件监控".into()).with_raw(e))?;

    watcher
        .watch(&directory, RecursiveMode::NonRecursive)
        .map_err(|e| AppError::FileError("无法监控指定路径".into()).with_raw(e))?;

    Ok(watcher)
}

#[tauri::command]
pub fn watch_preview_file(
    app: AppHandle,
    input: WatchPreviewFileInput,
    state: State<'_, AppState>,
) -> AppResult<WatchPreviewFileResult> {
    let opened = workspace(&state, &input.grant)?.open(&input.path)?;
    let path = opened.path;
    let watch_id = format!("watch-{}", WATCH_SEQ.fetch_add(1, Ordering::Relaxed));
    let emit_id = watch_id.clone();
    let emit_path = input.path;

    let watcher = spawn_file_watcher(&path, move || {
        let _ = app.emit(
            PREVIEW_FILE_CHANGED,
            PreviewFileChangedPayload {
                watch_id: emit_id.clone(),
                path: emit_path.clone(),
            },
        );
    })?;

    watchers().lock()?.insert(watch_id.clone(), watcher);
    Ok(WatchPreviewFileResult { watch_id })
}

#[tauri::command]
pub fn stop_preview_file_watch(input: StopPreviewFileWatchInput) -> AppResult<bool> {
    Ok(watchers().lock()?.remove(&input.watch_id).is_some())
}

#[cfg(test)]
fn read_file_preview(root: &str, path: &str) -> AppResult<FilePreview> {
    preview(&WorkspaceRoot::checked(Path::new(root), &[])?, path)
}
#[cfg(test)]
fn save(
    root: &str,
    path: &str,
    content: &str,
    baseline: &str,
) -> AppResult<WriteWorkspaceFileResult> {
    write_file_text(
        &WorkspaceRoot::checked(Path::new(root), &[])?,
        path,
        content,
        &digest(baseline.as_bytes()),
    )
    .map_err(|e| match e {
        SaveError::Other(err) => err,
        _ => panic!("unexpected conflict"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn reads_small_text_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        std::fs::write(dir.path().join("a.txt"), b"hello world").unwrap();

        let preview = read_file_preview(&root, "a.txt").unwrap();
        assert_eq!(preview.text.as_deref(), Some("hello world"));
        assert!(!preview.binary);
        assert!(!preview.truncated);
        assert!(!preview.lossy_utf8);
        assert_eq!(preview.byte_size, 11);
    }

    #[test]
    fn flags_lossy_for_non_utf8_text() {
        // "你好" in GBK — textual (no NULs / control chars) but invalid UTF-8.
        // The preview must stay displayable yet be flagged lossy so the spot
        // editor never writes the �-substituted text back over the GBK bytes.
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        std::fs::write(
            dir.path().join("gbk.txt"),
            [b'h', b'i', 0xc4, 0xe3, 0xba, 0xc3],
        )
        .unwrap();

        let preview = read_file_preview(&root, "gbk.txt").unwrap();
        assert!(preview.lossy_utf8, "non-UTF-8 text must be flagged lossy");
        assert!(!preview.binary);
        let text = preview.text.expect("lossy preview still carries text");
        assert!(text.starts_with("hi"));
        assert!(
            text.contains('\u{fffd}'),
            "lossy conversion should substitute replacement chars"
        );
    }

    #[test]
    fn truncates_large_text_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let big = "x".repeat((TEXT_PREVIEW_MAX_BYTES as usize) + 4096);
        std::fs::write(dir.path().join("big.txt"), big.as_bytes()).unwrap();

        let preview = read_file_preview(&root, "big.txt").unwrap();
        assert!(preview.truncated);
        assert!(!preview.binary);
        assert_eq!(
            preview.text.as_ref().map(|t| t.len()),
            Some(TEXT_PREVIEW_MAX_BYTES as usize)
        );
        assert_eq!(
            preview.byte_size,
            (TEXT_PREVIEW_MAX_BYTES as usize + 4096) as u64
        );
    }

    #[test]
    fn detects_binary_content() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        std::fs::write(dir.path().join("blob.bin"), [0u8, 1, 2, 3, 0, 9]).unwrap();

        let preview = read_file_preview(&root, "blob.bin").unwrap();
        assert!(preview.binary);
        assert!(preview.text.is_none());
        assert!(preview.data_url.is_none());
    }

    #[test]
    fn encodes_small_image_as_data_url() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        // 1x1 transparent PNG header bytes are enough to exercise the path.
        std::fs::write(dir.path().join("pixel.png"), [0x89, 0x50, 0x4e, 0x47]).unwrap();

        let preview = read_file_preview(&root, "pixel.png").unwrap();
        assert!(preview.binary);
        assert!(preview
            .data_url
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,"));
    }

    #[test]
    fn rejects_path_escaping_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("ws");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(dir.path().join("secret.txt"), b"nope").unwrap();

        let err = read_file_preview(&root.to_string_lossy(), "../secret.txt").unwrap_err();
        assert!(
            matches!(err, AppError::OriginViolation(_)),
            "expected OriginViolation, got {err:?}"
        );
    }

    #[test]
    fn rejects_empty_root() {
        let err = read_file_preview("", "a.txt").unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(_)));
    }

    #[test]
    fn stale_or_blank_root_never_grants_home() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("note");
        fs::write(&file, "fixture").unwrap();
        for root in ["", "/no/such/root-xyz-404"] {
            assert!(read_file_preview(root, &file.to_string_lossy()).is_err());
        }
    }

    #[test]
    fn writes_text_file_in_place() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let file = dir.path().join("note.md");
        std::fs::write(&file, b"old").unwrap();

        let result = save(&root, "note.md", "new content", "old").unwrap();
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "new content",
            "the on-disk file should reflect the saved buffer"
        );
        assert!(result.path.ends_with("note.md"));
    }

    #[test]
    fn write_replaces_content_atomically_without_leftovers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let file = dir.path().join("doc.txt");
        std::fs::write(&file, b"before").unwrap();

        save(&root, "doc.txt", "after", "before").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "after");
        // The temp file must have been renamed over the target, not left behind.
        let names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(names, vec!["doc.txt".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn write_preserves_file_permissions() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let file = dir.path().join("script.sh");
        std::fs::write(&file, b"echo hi").unwrap();
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();

        save(&root, "script.sh", "echo bye", "echo hi").unwrap();
        let mode = std::fs::metadata(&file).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o755, "atomic replace must not reset the mode");
    }

    #[test]
    fn write_rejects_empty_root() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("target.txt");
        std::fs::write(&file, b"keep").unwrap();

        let err = save("", &file.to_string_lossy(), "pwned", "keep").unwrap_err();
        assert!(
            matches!(err, AppError::InvalidRequest(_)),
            "expected InvalidRequest, got {err:?}"
        );
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "keep",
            "a rejected write must not touch the file"
        );
    }

    #[test]
    fn write_rejects_uncanonicalizable_root() {
        // writes must fail hard instead of falling through to the target.
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("target.txt");
        std::fs::write(&file, b"keep").unwrap();

        let err = save(
            "/no/such/root-xyz-404",
            &file.to_string_lossy(),
            "pwned",
            "keep",
        )
        .unwrap_err();
        assert!(
            err.code() == "file_error",
            "expected FileError, got {err:?}"
        );
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "keep",
            "a rejected write must not touch the file"
        );
    }

    #[test]
    fn write_rejects_path_escaping_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("ws");
        std::fs::create_dir_all(&root).unwrap();
        let secret = dir.path().join("secret.txt");
        std::fs::write(&secret, b"keep").unwrap();

        let err = save(&root.to_string_lossy(), "../secret.txt", "pwned", "keep").unwrap_err();
        assert!(
            matches!(err, AppError::OriginViolation(_)),
            "expected OriginViolation, got {err:?}"
        );
        assert_eq!(
            std::fs::read_to_string(&secret).unwrap(),
            "keep",
            "a rejected write must not touch the file"
        );
    }

    #[test]
    fn write_rejects_oversized_content() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let file = dir.path().join("big.txt");
        std::fs::write(&file, b"small").unwrap();

        let huge = "x".repeat(TEXT_WRITE_MAX_BYTES + 1);
        let err = save(&root, "big.txt", &huge, "small").unwrap_err();
        assert!(matches!(err, AppError::InvalidRequest(_)));
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "small",
            "an oversized write must be rejected before touching disk"
        );
    }

    #[test]
    fn write_rejects_missing_file() {
        // The spot editor only saves files it previewed; a path that doesn't
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();

        let err = save(&root, "does-not-exist.txt", "data", "").unwrap_err();
        assert!(err.code() == "file_error");
    }

    #[cfg(unix)]
    #[test]
    fn watcher_follows_a_directory_alias_across_atomic_saves() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("project");
        std::fs::create_dir(&real).unwrap();
        let alias = dir.path().join("alias");
        std::os::unix::fs::symlink(&real, &alias).unwrap();
        let file = real.join("note.txt");
        std::fs::write(&file, b"init").unwrap();
        let (tx, rx) = mpsc::channel::<()>();
        let _watcher = spawn_file_watcher(&alias.join("note.txt"), move || {
            let _ = tx.send(());
        })
        .unwrap();
        // Flush any pre-watch macOS FSEvents creation delivery for `note.txt`
        // before asserting that sibling writes stay silent.
        std::thread::sleep(Duration::from_millis(200));
        std::fs::write(&file, b"one").unwrap();
        rx.recv_timeout(Duration::from_secs(15))
            .expect("initial modification");
        while rx.recv_timeout(Duration::from_millis(400)).is_ok() {}
        std::fs::write(real.join("other.txt"), b"unrelated").unwrap();
        assert!(rx.recv_timeout(Duration::from_millis(250)).is_err());
        save(&real.to_string_lossy(), "note.txt", "two", "one").unwrap();
        rx.recv_timeout(Duration::from_secs(15))
            .expect("atomic save");
    }

    #[test]
    fn watcher_fires_on_modification() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("watched.txt");
        std::fs::write(&file, b"v1").unwrap();

        let (tx, rx) = mpsc::channel::<()>();
        let _watcher = spawn_file_watcher(&file, move || {
            let _ = tx.send(());
        })
        .unwrap();

        // Give the watcher a moment to register before mutating.
        std::thread::sleep(Duration::from_millis(200));
        std::fs::write(&file, b"v2-changed").unwrap();

        assert!(
            rx.recv_timeout(Duration::from_secs(15)).is_ok(),
            "watcher should fire on file modification"
        );
    }
}

#[cfg(test)]
mod h310_regressions {
    use super::*;

    #[test]
    fn renderer_root_and_revisionless_write_are_rejected() {
        let input = serde_json::json!({"root":"/somewhere","path":"a","content":"x"});
        assert!(serde_json::from_value::<WriteWorkspaceFileInput>(input.clone()).is_err());
        assert!(serde_json::from_value::<ReadWorkspaceFileInput>(input.clone()).is_err());
        assert!(serde_json::from_value::<WatchPreviewFileInput>(input).is_err());
    }

    #[test]
    fn credential_directories_are_denied() {
        let home = tempfile::tempdir().unwrap();
        for sub in [".ssh", ".hermes"] {
            let dir = home.path().join(sub);
            std::fs::create_dir(&dir).unwrap();
            std::fs::write(dir.join("sample"), b"fixture").unwrap();
            assert!(read_file_preview(&dir.to_string_lossy(), "sample").is_err());
        }
    }

    #[test]
    fn concurrent_stale_writer_cannot_overwrite() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("note");
        std::fs::write(&file, "before").unwrap();
        let checked = WorkspaceRoot::checked(root.path(), &[]).unwrap();
        let barrier = std::sync::Barrier::new(2);
        let save = |content: &str| {
            barrier.wait();
            write_file_text(&checked, "note", content, &digest(b"before"))
        };
        std::thread::scope(|scope| {
            let a = scope.spawn(|| save("first"));
            let b = scope.spawn(|| save("second"));
            let current = match (a.join().unwrap(), b.join().unwrap()) {
                (Ok(_), Err(SaveError::Conflict { .. })) => "first",
                (Err(SaveError::Conflict { .. }), Ok(_)) => "second",
                other => panic!("expected exactly one winner: {other:?}"),
            };
            assert_eq!(fs::read_to_string(&file).unwrap(), current);
        });
        fs::write(&file, "external edit").unwrap();
        assert!(matches!(
            write_file_text(&checked, "note", "stale", &digest(b"before")),
            Err(SaveError::Conflict { .. })
        ));
        assert_eq!(fs::read_to_string(file).unwrap(), "external edit");
    }

    #[test]
    fn read_attachment_data_url_accepts_large_images_but_keeps_inline_previews_small() {
        use crate::preview_sandbox::PreviewSandboxHandle;
        use tauri::Manager;

        let state = AppState::new();
        state.inner.lock().unwrap().preview_sandbox =
            Some(PreviewSandboxHandle::dummy_for_tests(false));
        let app = tauri::test::mock_app();
        app.manage(state);
        let state = app.state::<AppState>();
        let dir = tempfile::tempdir().unwrap();
        let mib = 1024 * 1024;
        assert_eq!(IMAGE_PREVIEW_MAX_BYTES, 8 * mib);
        for bytes in [20 * mib, 25 * mib, 25 * mib + 1] {
            let name = format!("{bytes}.png");
            let path = dir.path().join(&name);
            fs::File::create(&path).unwrap().set_len(bytes).unwrap();
            capability_registry::grant_attachments(&state, None, [&path]).unwrap();
            let preview = read_file_preview(dir.path().to_str().unwrap(), &name).unwrap();
            assert!(preview.data_url.is_none());
            let result = read_attachment_data_url(
                AttachmentInput {
                    path: path.to_string_lossy().into_owned(),
                },
                state.clone(),
            );
            if bytes > 25 * mib {
                let err = result.unwrap_err();
                assert_eq!(err.code(), "invalid_request");
                assert!(err.to_string().contains("25 MB"));
            } else {
                let url = result.unwrap();
                let encoded = url.strip_prefix("data:image/png;base64,").unwrap();
                assert_eq!(encoded.len() as u64, bytes.div_ceil(3) * 4);
            }
        }
    }

    #[test]
    fn read_attachment_data_url_rejects_invalid_heic_with_clear_chinese_message() {
        use crate::preview_sandbox::PreviewSandboxHandle;
        use tauri::Manager;

        let state = AppState::new();
        state.inner.lock().unwrap().preview_sandbox =
            Some(PreviewSandboxHandle::dummy_for_tests(false));
        let app = tauri::test::mock_app();
        app.manage(state);
        let state = app.state::<AppState>();

        let dir = tempfile::tempdir().unwrap();
        let heic_path = dir.path().join("broken.heic");
        std::fs::write(
            &heic_path,
            b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heicBAD",
        )
        .unwrap();
        capability_registry::grant_attachments(&state, None, [&heic_path]).unwrap();

        let err = read_attachment_data_url(
            AttachmentInput {
                path: heic_path.to_string_lossy().into_owned(),
            },
            state,
        )
        .unwrap_err();
        let msg = err.to_string();
        assert!(
            msg.contains("HEIC") && msg.contains("JPG/PNG"),
            "expected readable Chinese HEIC error, got: {msg}"
        );
    }

    #[test]
    fn read_attachment_data_url_reports_heic_too_large_and_skips_mp4_attachments() {
        use crate::preview_sandbox::PreviewSandboxHandle;
        use tauri::Manager;

        let state = AppState::new();
        state.inner.lock().unwrap().preview_sandbox =
            Some(PreviewSandboxHandle::dummy_for_tests(false));
        let app = tauri::test::mock_app();
        app.manage(state);
        let state = app.state::<AppState>();

        let dir = tempfile::tempdir().unwrap();

        // 1. Oversized (> 25 MiB) `.heic` must surface HEIC_TOO_LARGE_ERROR instead of generic/unsupported.
        let big_heic = dir.path().join("48mp_photo.HEIC");
        {
            let file = fs::File::create(&big_heic).unwrap();
            file.set_len(FILE_DATA_URL_MAX_BYTES + 1).unwrap();
        }
        capability_registry::grant_attachments(&state, None, [&big_heic]).unwrap();
        let size_err = read_attachment_data_url(
            AttachmentInput {
                path: big_heic.to_string_lossy().into_owned(),
            },
            state.clone(),
        )
        .unwrap_err();
        assert!(
            size_err
                .to_string()
                .contains(crate::image_transcode::HEIC_TOO_LARGE_ERROR),
            "expected HEIC_TOO_LARGE_ERROR, got: {size_err}"
        );

        // 2. `.mp4` attachments (both ftypmp42+hevc and even ftypmif1+heic) must NOT be routed
        //    through HEIC image transcode.
        for (name, bytes) in [
            (
                "clip_hevc.mp4",
                b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1".as_slice(),
            ),
            (
                "weird_box.mp4",
                b"\x00\x00\x00\x18ftypmif1\x00\x00\x00\x00mif1heic".as_slice(),
            ),
        ] {
            let mp4_path = dir.path().join(name);
            fs::write(&mp4_path, bytes).unwrap();
            capability_registry::grant_attachments(&state, None, [&mp4_path]).unwrap();
            let url = read_attachment_data_url(
                AttachmentInput {
                    path: mp4_path.to_string_lossy().into_owned(),
                },
                state.clone(),
            )
            .expect("mp4 attachment should read verbatim without HEIC transcode");
            assert!(
                url.starts_with("data:application/octet-stream;base64,"),
                "unexpected data URL for {name}: {url}"
            );
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_read_attachment_and_media_data_url_transcode_real_heic_to_jpeg() {
        use crate::preview_sandbox::PreviewSandboxHandle;
        use image::codecs::png::PngEncoder;
        use image::{ExtendedColorType, ImageEncoder};
        use tauri::Manager;

        let state = AppState::new();
        state.inner.lock().unwrap().preview_sandbox =
            Some(PreviewSandboxHandle::dummy_for_tests(false));
        let app = tauri::test::mock_app();
        app.manage(state);
        let state = app.state::<AppState>();

        let dir = tempfile::Builder::new().prefix("heic-").tempdir().unwrap();
        let png_path = dir.path().join("src.png");
        let heic_path = dir.path().join("IMG_001.HEIC");
        let mut png = Vec::new();
        let rgb = vec![120u8; 8 * 6 * 3];
        PngEncoder::new(&mut png)
            .write_image(&rgb, 8, 6, ExtendedColorType::Rgb8)
            .unwrap();
        std::fs::write(&png_path, &png).unwrap();

        let status = std::process::Command::new("/usr/bin/sips")
            .args([
                "-s",
                "format",
                "heic",
                &png_path.to_string_lossy(),
                "--out",
                &heic_path.to_string_lossy(),
            ])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("run /usr/bin/sips");
        assert!(status.success() && heic_path.exists());

        capability_registry::grant_attachments(&state, None, [&heic_path]).unwrap();
        let attachment_url = read_attachment_data_url(
            AttachmentInput {
                path: heic_path.to_string_lossy().into_owned(),
            },
            state.clone(),
        )
        .unwrap();
        let b64 = attachment_url
            .strip_prefix("data:image/jpeg;base64,")
            .expect("expected data:image/jpeg;base64,... prefix");
        let decoded_jpg = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .unwrap();
        assert!(
            decoded_jpg.starts_with(&[0xff, 0xd8, 0xff]),
            "expected JPEG magic bytes FF D8 FF"
        );

        let media_url = read_media_data_url(
            MediaInput {
                path: heic_path.to_string_lossy().into_owned(),
                profile: "default".to_string(),
            },
            state,
        )
        .unwrap();
        assert!(media_url.starts_with("data:image/jpeg;base64,"));
    }

    #[test]
    fn read_attachment_data_url_rejects_spoofed_heic_with_decode_failed_error() {
        use crate::preview_sandbox::PreviewSandboxHandle;
        use tauri::Manager;

        let state = AppState::new();
        state.inner.lock().unwrap().preview_sandbox =
            Some(PreviewSandboxHandle::dummy_for_tests(false));
        let app = tauri::test::mock_app();
        app.manage(state);
        let state = app.state::<AppState>();

        let dir = tempfile::Builder::new()
            .prefix("spoofed-heic-")
            .tempdir()
            .unwrap();

        for (name, bytes) in [
            (
                "fake_isom.heic",
                b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41".as_slice(),
            ),
            (
                "fake_mp42.heic",
                b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x00mp42hevcmif1".as_slice(),
            ),
            (
                "fake_iso5.heic",
                b"\x00\x00\x00\x18ftypiso5\x00\x00\x00\x00iso5hevc".as_slice(),
            ),
            (
                "fake_box_size_zero.heic",
                b"\x00\x00\x00\x00ftypheic\x00\x00\x00\x00mif1heic".as_slice(),
            ),
            (
                "fake_box_size_oversized.heic",
                b"\x00\x00\x10\x00ftypheic\x00\x00\x00\x00mif1heic".as_slice(),
            ),
            ("garbage.heif", b"not-a-valid-heic-payload".as_slice()),
            ("empty.heic", b"".as_slice()),
        ] {
            let file_path = dir.path().join(name);
            fs::write(&file_path, bytes).unwrap();
            capability_registry::grant_attachments(&state, None, [&file_path]).unwrap();
            let err = read_attachment_data_url(
                AttachmentInput {
                    path: file_path.to_string_lossy().into_owned(),
                },
                state.clone(),
            )
            .expect_err(&format!("{name} must fail with HEIC_DECODE_FAILED_ERROR"));
            let msg = err.to_string();
            assert!(
                msg.contains(crate::image_transcode::HEIC_DECODE_FAILED_ERROR),
                "{name}: expected HEIC_DECODE_FAILED_ERROR, got: {msg}"
            );
            assert!(
                !msg.contains(crate::image_transcode::HEIC_UNSUPPORTED_ERROR),
                "{name}: must NOT report HEIC_UNSUPPORTED_ERROR, got: {msg}"
            );
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_wic_transcode_pipeline_encodes_opaque_as_jpeg_and_alpha_as_png() {
        use image::codecs::png::PngEncoder;
        use image::{ExtendedColorType, ImageEncoder};

        // Opaque RGB PNG routed through WIC transcode pipeline -> JPEG (FF D8 FF).
        let mut rgb_png = Vec::new();
        PngEncoder::new(&mut rgb_png)
            .write_image(&[200u8; 4 * 4 * 3], 4, 4, ExtendedColorType::Rgb8)
            .unwrap();
        let jpeg = crate::image_transcode::transcode_via_platform_for_test(&rgb_png, 1024 * 1024)
            .expect("WIC should decode RGB PNG and encode JPEG");
        assert_eq!(jpeg.mime, "image/jpeg");
        assert!(jpeg.bytes.starts_with(&[0xff, 0xd8, 0xff]));

        // Transparent RGBA PNG routed through WIC transcode pipeline -> PNG.
        let mut rgba_png = Vec::new();
        let mut rgba = vec![255u8; 4 * 4 * 4];
        rgba[3] = 0;
        PngEncoder::new(&mut rgba_png)
            .write_image(&rgba, 4, 4, ExtendedColorType::Rgba8)
            .unwrap();
        let png = crate::image_transcode::transcode_via_platform_for_test(&rgba_png, 1024 * 1024)
            .expect("WIC should decode RGBA PNG and encode PNG");
        assert_eq!(png.mime, "image/png");
        assert!(png.bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
    }
}
