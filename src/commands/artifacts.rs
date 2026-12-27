//! Native Tauri commands for Artifact preview sandbox & local file actions:
//! - `artifact_sandbox_info`: returns `{ baseUrl, nonce, pureOffline }`
//! - `set_artifact_sandbox_offline`: persists `artifact_sandbox_offline` in `ui_store`
//!   and flips the sandbox's `AtomicBool` live without restart
//! - `reveal_in_file_manager`: validates & reveals a local file/directory in Finder/Explorer
//! - `open_artifact_in_browser`: opens ONLY the active loopback sandbox URL or a valid `https://` URL
//! - `save_artifact_export`: saves base64 artifact bytes through the native save dialog

use std::fs;
use std::path::PathBuf;

use base64::Engine;
use tauri::State;

use crate::commands::file_save::safe_download_name;
use crate::commands::kanban_attachments::reveal_in_os_file_manager;
use crate::error::{AppError, AppResult};
use crate::preview_sandbox::{self, parse_sandbox_path, ArtifactSandboxInfo, PreviewSandboxHandle};
use crate::state::AppState;
use crate::ui_store;

const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORT_BASE64_LEN: usize = MAX_EXPORT_BYTES.div_ceil(3) * 4;

fn ensure_sandbox_handle(
    app: &tauri::AppHandle,
    state: &State<'_, AppState>,
) -> AppResult<PreviewSandboxHandle> {
    let (existing, hermes_home) = {
        let inner = state.inner.lock()?;
        (inner.preview_sandbox.clone(), inner.hermes_home.clone())
    };
    if let Some(handle) = existing {
        return Ok(handle);
    }

    let initial_offline = ui_store::artifact_sandbox_offline(&hermes_home);
    let handle = preview_sandbox::start_for_app(app.clone(), initial_offline)?;
    let mut inner = state.inner.lock()?;
    if let Some(race_winner) = inner.preview_sandbox.clone() {
        return Ok(race_winner);
    }
    inner.preview_sandbox = Some(handle.clone());
    Ok(handle)
}

#[tauri::command]
pub fn artifact_sandbox_info(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ArtifactSandboxInfo, String> {
    let handle = ensure_sandbox_handle(&app, &state).map_err(|e| e.to_string())?;
    Ok(handle.info())
}

#[tauri::command]
pub fn set_artifact_sandbox_offline(
    offline: bool,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<ArtifactSandboxInfo, String> {
    let hermes_home = {
        let inner = state
            .inner
            .lock()
            .map_err(|_| AppError::StateLockPoisoned.to_string())?;
        inner.hermes_home.clone()
    };
    if !hermes_home.trim().is_empty() {
        ui_store::set_artifact_sandbox_offline(&hermes_home, offline).map_err(|e| e.to_string())?;
    }
    let handle = ensure_sandbox_handle(&app, &state).map_err(|e| e.to_string())?;
    handle.set_pure_offline(offline);
    Ok(handle.info())
}

fn looks_like_url_scheme(raw: &str) -> bool {
    if let Some(idx) = raw.find("://") {
        if idx > 0 {
            let scheme = &raw[..idx];
            if scheme
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
            {
                return true;
            }
        }
    }
    let lower = raw.to_ascii_lowercase();
    lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("file:")
        || lower.starts_with("vbscript:")
}

/// Validate and canonicalize a local filesystem path before revealing it in the
/// OS file manager. Rejects empty strings, control/NUL chars, URLs, and paths
/// that do not resolve to an existing file or directory.
pub fn resolve_reveal_path(raw: &str) -> AppResult<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidRequest("Empty path".to_string()));
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(AppError::InvalidRequest(
            "Path contains invalid control characters".to_string(),
        ));
    }
    if looks_like_url_scheme(trimmed) {
        return Err(AppError::InvalidRequest(format!(
            "Refusing to reveal URL target: {trimmed}"
        )));
    }
    let canonical = fs::canonicalize(trimmed)
        .map_err(|e| AppError::InvalidRequest(format!("路径不存在或无法访问: {e}")))?;
    if !canonical.is_file() && !canonical.is_dir() {
        return Err(AppError::InvalidRequest(
            "目标既不是文件也不是目录".to_string(),
        ));
    }
    Ok(canonical)
}

#[tauri::command]
pub async fn reveal_in_file_manager(
    path: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    {
        let inner = state
            .inner
            .lock()
            .map_err(|_| AppError::StateLockPoisoned.to_string())?;
        crate::connection::require_local_filesystem(inner.connection_mode, "在文件夹中显示文件")
            .map_err(|e| e.to_string())?;
    }
    let target = resolve_reveal_path(&path).map_err(|e| e.to_string())?;
    reveal_in_os_file_manager(&target).map_err(|e| format!("无法在文件夹中显示: {e}"))
}

/// Strictly allow ONLY:
/// 1. The active loopback sandbox URL (`http://127.0.0.1:<port>/p/<nonce>/a/<slug>/v/<version>/<path>`)
/// 2. Valid `https://` URLs with a host
///
/// Rejects `file://`, `javascript:`, `data:`, arbitrary `http://`, wrong port,
/// wrong/missing nonce, or traversal segments.
pub fn validate_artifact_browser_url(
    raw: &str,
    sandbox: Option<&ArtifactSandboxInfo>,
) -> AppResult<String> {
    let target = raw.trim();
    if target.is_empty() {
        return Err(AppError::InvalidRequest("Empty URL".to_string()));
    }
    if target.contains('\0') || target.chars().any(char::is_control) {
        return Err(AppError::InvalidRequest(
            "URL contains invalid control characters".to_string(),
        ));
    }

    let parsed = url::Url::parse(target)
        .map_err(|e| AppError::InvalidRequest(format!("Invalid URL: {e}")))?;

    match parsed.scheme() {
        "https" => {
            if parsed.host().is_none() {
                return Err(AppError::InvalidRequest(
                    "HTTPS URL must include a host".to_string(),
                ));
            }
            Ok(parsed.to_string())
        }
        "http" => {
            let Some(info) = sandbox else {
                return Err(AppError::InvalidRequest(
                    "Refusing to open non-sandbox http URL".to_string(),
                ));
            };
            let base = url::Url::parse(&info.base_url).map_err(|e| {
                AppError::Internal(format!("Invalid sandbox base URL configuration: {e}"))
            })?;
            let expected_port = base.port_or_known_default();
            if parsed.host_str() != Some("127.0.0.1")
                || parsed.port_or_known_default() != expected_port
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err(AppError::InvalidRequest(
                    "Only the local artifact preview sandbox http://127.0.0.1:<port>/p/<nonce>/... or https:// URLs are allowed"
                        .to_string(),
                ));
            }

            // Inspect the raw path before dot-segment normalization too so
            // `http://127.0.0.1:<port>/p/<nonce>/a/s/v/1/sub/../index.html` is rejected.
            let raw_path_before_query = extract_raw_http_path(target);
            parse_sandbox_path(raw_path_before_query, &info.nonce).map_err(|_| {
                AppError::InvalidRequest(
                    "Sandbox URL must match /p/<nonce>/a/<slug>/v/<version>/<path> with valid nonce and no traversal"
                        .to_string(),
                )
            })?;
            parse_sandbox_path(parsed.path(), &info.nonce).map_err(|_| {
                AppError::InvalidRequest("Sandbox URL path failed security validation".to_string())
            })?;
            Ok(parsed.to_string())
        }
        scheme => Err(AppError::InvalidRequest(format!(
            "Refusing to open unsupported URL scheme: {scheme}"
        ))),
    }
}

fn extract_raw_http_path(raw_url: &str) -> &str {
    let without_scheme = raw_url
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(raw_url);
    let after_authority = match without_scheme.find('/') {
        Some(idx) => &without_scheme[idx..],
        None => "/",
    };
    after_authority.split(['?', '#']).next().unwrap_or("/")
}

#[tauri::command]
pub async fn open_artifact_in_browser(
    url: String,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let sandbox_info = ensure_sandbox_handle(&app, &state).map(|h| h.info()).ok();
    let validated =
        validate_artifact_browser_url(&url, sandbox_info.as_ref()).map_err(|e| e.to_string())?;
    open::that(&validated).map_err(|e| format!("无法在系统浏览器中打开: {e}"))
}

/// Decode and size-check base64 payload for `save_artifact_export`.
pub fn decode_export_payload(content_base64: &str) -> AppResult<Vec<u8>> {
    let trimmed = content_base64.trim();
    if trimmed.len() > MAX_EXPORT_BASE64_LEN {
        return Err(AppError::InvalidRequest(format!(
            "Export payload exceeds {} MiB limit",
            MAX_EXPORT_BYTES / 1024 / 1024
        )));
    }
    let data = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| AppError::InvalidRequest(format!("invalid base64 content: {e}")))?;
    if data.len() > MAX_EXPORT_BYTES {
        return Err(AppError::InvalidRequest(format!(
            "Export payload exceeds {} MiB limit",
            MAX_EXPORT_BYTES / 1024 / 1024
        )));
    }
    Ok(data)
}

/// Sanitize default filename for the native export dialog.
pub fn safe_export_filename(default_filename: &str) -> String {
    let candidate = safe_download_name(default_filename);
    if candidate == "attachment" && default_filename.trim() != "attachment" {
        "artifact".to_string()
    } else {
        candidate
    }
}

async fn choose_export_save_path(
    app: tauri::AppHandle,
    file_name: String,
) -> AppResult<Option<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("导出产物")
        .set_file_name(file_name)
        .save_file(move |path| {
            let result = path.and_then(|p| p.as_path().map(|path| path.to_path_buf()));
            let _ = tx.send(result);
        });
    rx.await.map_err(|e| AppError::Internal(e.to_string()))
}

#[tauri::command]
pub async fn save_artifact_export(
    default_filename: String,
    content_base64: String,
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    let data = decode_export_payload(&content_base64).map_err(|e| e.to_string())?;
    let file_name = safe_export_filename(&default_filename);
    let Some(path) = choose_export_save_path(app, file_name)
        .await
        .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };

    let write_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || fs::write(&write_path, data))
        .await
        .map_err(|e| format!("保存任务异常: {e}"))?
        .map_err(|e| format!("写入文件失败: {e}"))?;

    Ok(Some(path.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    fn sample_sandbox() -> ArtifactSandboxInfo {
        ArtifactSandboxInfo {
            base_url: "http://127.0.0.1:45678".to_string(),
            nonce: "0123456789abcdef0123456789abcdef".to_string(),
            pure_offline: false,
        }
    }

    #[test]
    fn open_artifact_in_browser_allows_sandbox_and_https_urls() {
        let sandbox = sample_sandbox();
        let valid_sandbox_url =
            "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo-1/v/2/index.html?mode=dark&theme=dark-modern";
        assert_eq!(
            validate_artifact_browser_url(valid_sandbox_url, Some(&sandbox)).unwrap(),
            valid_sandbox_url
        );

        let valid_https = "https://hermesagent.org.cn/docs/artifacts?tab=1";
        assert_eq!(
            validate_artifact_browser_url(valid_https, Some(&sandbox)).unwrap(),
            valid_https
        );
    }

    #[test]
    fn open_artifact_in_browser_rejects_forbidden_protocols_and_tampered_sandbox_urls() {
        let sandbox = sample_sandbox();
        for bad in [
            "",
            "   ",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "blob:https://example.com/123",
            "ftp://example.com/file.zip",
            "mailto:user@example.com",
            "obsidian://open?vault=x",
            "tauri://localhost/index.html",
            "hermesui://localhost/index.html",
            "http://example.com/page",
            "http://127.0.0.1:9120/api/status",
            "http://localhost:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/index.html",
            "http://127.0.0.1:45678/p/wrongnonce0000000000000000000000/a/demo/v/1/index.html",
            "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/../secret.txt",
            "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/sub/../index.html",
            "http://user:pass@127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/index.html",
            "https://example.com/\nX-Injected: 1",
        ] {
            assert!(
                validate_artifact_browser_url(bad, Some(&sandbox)).is_err(),
                "expected rejection for {bad:?}"
            );
        }
        // Without an active sandbox, even a local http URL is rejected.
        assert!(validate_artifact_browser_url(
            "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/index.html",
            None
        )
        .is_err());
    }

    #[test]
    fn resolve_reveal_path_validates_existence_and_rejects_urls() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("report.pdf");
        fs::write(&file, b"%PDF-1.7").unwrap();

        assert_eq!(
            resolve_reveal_path(file.to_str().unwrap()).unwrap(),
            fs::canonicalize(&file).unwrap()
        );
        assert_eq!(
            resolve_reveal_path(dir.path().to_str().unwrap()).unwrap(),
            fs::canonicalize(dir.path()).unwrap()
        );

        for bad in [
            "",
            "   ",
            "file:///etc/passwd",
            "https://example.com",
            "javascript:alert(1)",
            dir.path().join("does-not-exist.txt").to_str().unwrap(),
            "/tmp/a\0b",
        ] {
            assert!(
                resolve_reveal_path(bad).is_err(),
                "expected error for {bad:?}"
            );
        }
    }

    #[test]
    fn export_payload_decoding_and_filename_sanitization_work() {
        let encoded = base64::engine::general_purpose::STANDARD.encode(b"hello artifact");
        assert_eq!(decode_export_payload(&encoded).unwrap(), b"hello artifact");
        assert!(decode_export_payload("not-valid-base64!!!").is_err());

        assert_eq!(safe_export_filename("Q4 报告.pdf"), "Q4 报告.pdf");
        assert_eq!(safe_export_filename("../evil/out.html"), "_evil_out.html");
        assert_eq!(safe_export_filename(".."), "artifact");
        assert_eq!(safe_export_filename(""), "artifact");
    }
}
