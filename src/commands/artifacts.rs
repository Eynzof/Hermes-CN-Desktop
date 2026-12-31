//! Native Tauri commands for Artifact preview sandbox & local file actions:
//! - `artifact_sandbox_info`: returns `{ baseUrl, pureOffline }`
//! - `set_artifact_sandbox_offline`: persists `artifact_sandbox_offline` in `ui_store`
//!   and flips the sandbox's `AtomicBool` live without restart
//! - `reveal_in_file_manager`: validates & reveals a local file/directory in Finder/Explorer
//! - `open_artifact_in_browser`: opens only a valid `https://` URL
//! - `save_artifact_export`: saves base64 artifact bytes through the native save dialog

use std::fs;
use std::path::PathBuf;

use base64::Engine;
use tauri::State;

use crate::capability_registry::{authenticated_get, context, denied, ArtifactGrant};
use crate::commands::file_save::safe_download_name;
use crate::commands::kanban_attachments::reveal_in_os_file_manager;
use crate::error::{AppError, AppResult};
use crate::preview_sandbox::{is_safe_slug, ArtifactSandboxInfo};
use crate::state::AppState;
use crate::ui_store;

const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;
const MAX_EXPORT_BASE64_LEN: usize = MAX_EXPORT_BYTES.div_ceil(3) * 4;

#[tauri::command]
pub fn artifact_sandbox_info(state: State<'_, AppState>) -> AppResult<ArtifactSandboxInfo> {
    Ok(context(&state)?.0.info())
}

#[derive(serde::Serialize)]
pub struct GrantedPreview {
    #[serde(flatten)]
    info: ArtifactSandboxInfo,
    #[serde(flatten)]
    scope: ArtifactGrant,
    nonce: String,
}

#[tauri::command]
pub async fn grant_artifact_preview<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, AppState>,
    input: ArtifactGrant,
) -> AppResult<GrantedPreview> {
    let (handle, epoch) = context(&state)?;
    if !is_safe_slug(&input.slug) || input.version == 0 {
        return Err(denied());
    }
    // Check the version with the same credential and profile policy used by
    // the desktop REST proxy. The URL cannot supply or override these fields.
    let result = authenticated_get(
        &app,
        &state,
        &input.profile,
        format!("/api/artifacts/{}/versions", input.slug),
    )
    .await?;
    if result["slug"] != input.slug
        || !result["versions"]
            .as_array()
            .is_some_and(|versions| versions.iter().any(|v| v["version"] == input.version))
        || context(&state)?.1 != epoch
    {
        return Err(denied());
    }
    let nonce = handle.artifacts.lock()?.grant(epoch, &input)?;
    Ok(GrantedPreview {
        info: handle.info(),
        scope: input,
        nonce,
    })
}

#[tauri::command]
pub fn set_artifact_sandbox_offline(
    offline: bool,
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
    let handle = context(&state).map_err(|e| e.to_string())?.0;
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
        return Err(AppError::InvalidRequest("路径不能为空".to_string()));
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(AppError::InvalidRequest("路径包含非法控制字符".to_string()));
    }
    if looks_like_url_scheme(trimmed) {
        return Err(AppError::InvalidRequest(format!(
            "不支持在文件管理器中定位 URL：{trimmed}"
        )));
    }
    let canonical = fs::canonicalize(trimmed)
        .map_err(|e| AppError::InvalidRequest("路径不存在或无法访问".into()).with_raw(e))?;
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
    reveal_in_os_file_manager(&target)
        .map_err(|e| crate::error::logged_error("无法在文件夹中显示该文件", e))
}

/// Capability links are never handed to another application.
pub fn validate_artifact_browser_url(raw: &str) -> AppResult<String> {
    let target = raw.trim();
    if target.is_empty() {
        return Err(AppError::InvalidRequest("链接不能为空".to_string()));
    }
    if target.contains('\0') || target.chars().any(char::is_control) {
        return Err(AppError::InvalidRequest("链接包含非法控制字符".to_string()));
    }

    let parsed = url::Url::parse(target)
        .map_err(|e| AppError::InvalidRequest("链接格式无效".into()).with_raw(e))?;

    match parsed.scheme() {
        "https" => {
            if parsed.host().is_none() {
                return Err(AppError::InvalidRequest(
                    "HTTPS 链接缺少主机地址".to_string(),
                ));
            }
            Ok(parsed.to_string())
        }
        scheme => Err(AppError::InvalidRequest(format!(
            "不支持此链接类型：{scheme}"
        ))),
    }
}

#[tauri::command]
pub async fn open_artifact_in_browser(url: String) -> Result<(), String> {
    let validated = validate_artifact_browser_url(&url).map_err(|e| e.to_string())?;
    open::that(&validated).map_err(|e| crate::error::logged_error("无法在系统浏览器中打开链接", e))
}

/// Decode and size-check base64 payload for `save_artifact_export`.
pub fn decode_export_payload(content_base64: &str) -> AppResult<Vec<u8>> {
    let trimmed = content_base64.trim();
    if trimmed.len() > MAX_EXPORT_BASE64_LEN {
        return Err(AppError::InvalidRequest(format!(
            "导出内容超过 {} MB 上限",
            MAX_EXPORT_BYTES / 1024 / 1024
        )));
    }
    let data = base64::engine::general_purpose::STANDARD
        .decode(trimmed)
        .map_err(|e| AppError::InvalidRequest("导出内容编码无效".into()).with_raw(e))?;
    if data.len() > MAX_EXPORT_BYTES {
        return Err(AppError::InvalidRequest(format!(
            "导出内容超过 {} MB 上限",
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
    rx.await
        .map_err(|e| AppError::Internal("无法获取保存位置，请重试".into()).with_raw(e))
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
        .map_err(|e| crate::error::logged_error("保存任务异常结束，请重试", e))?
        .map_err(|e| AppError::from(e).to_string())?;

    Ok(Some(path.to_string_lossy().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[tokio::test]
    #[serial_test::serial]
    async fn only_authenticated_artifact_versions_receive_grants() {
        use tauri::Manager;
        use wiremock::{
            matchers::{header, path, query_param},
            Mock, MockServer, ResponseTemplate,
        };
        let core = MockServer::start().await;
        Mock::given(path("/api/artifacts/demo/versions"))
            .and(query_param("profile", "default"))
            .and(header("authorization", "Bearer fixture"))
            .respond_with(
                ResponseTemplate::new(200)
                    .insert_header("connection", "close")
                    .set_body_json(serde_json::json!({
                        "slug":"demo","versions":[{"version":3}]
                    })),
            )
            .expect(2)
            .mount(&core)
            .await;
        let app = tauri::test::mock_app();
        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.preview_sandbox =
                Some(crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false));
            inner.connection_mode = crate::connection::ConnectionMode::Local;
            inner.api_base_url = core.uri();
            inner.session_token = Some("fixture".into());
        }
        app.manage(state);
        let grant = |version| {
            grant_artifact_preview(
                app.handle().clone(),
                app.state(),
                ArtifactGrant {
                    profile: "default".into(),
                    slug: "demo".into(),
                    version,
                },
            )
        };
        assert!(matches!(grant(1).await, Err(AppError::OriginViolation(_))));
        let payload = serde_json::to_value(grant(3).await.unwrap()).unwrap();
        assert_eq!(payload["profile"], "default");
        assert_eq!(payload["version"], 3);
        assert_eq!(payload["nonce"].as_str().unwrap().len(), 32);
        assert!(
            serde_json::to_value(artifact_sandbox_info(app.state()).unwrap())
                .unwrap()
                .get("nonce")
                .is_none()
        );
    }

    #[test]
    fn open_artifact_in_browser_allows_only_https() {
        let valid_sandbox_url =
            "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/index.html";
        assert!(validate_artifact_browser_url(valid_sandbox_url).is_err());
        let valid_https = "https://hermesagent.org.cn/docs/artifacts?tab=1";
        assert_eq!(
            validate_artifact_browser_url(valid_https).unwrap(),
            valid_https
        );
    }

    #[test]
    fn open_artifact_in_browser_rejects_forbidden_protocols_and_tampered_sandbox_urls() {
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
                validate_artifact_browser_url(bad).is_err(),
                "expected rejection for {bad:?}"
            );
        }
        // Without an active sandbox, even a local http URL is rejected.
        assert!(validate_artifact_browser_url(
            "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/index.html",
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
