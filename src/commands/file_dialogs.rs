use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use tauri::State;

fn require_local_filesystem(state: &State<'_, AppState>, capability: &str) -> AppResult<()> {
    let inner = state.inner.lock()?;
    crate::connection::require_local_filesystem(inner.connection_mode, capability)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePickerResult {
    pub canceled: bool,
    pub paths: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacePathInput {
    pub path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalUrlInput {
    pub url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimpleApiResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifiedDroppedPath {
    pub path: String,
    pub is_directory: bool,
}

const MAX_DROPPED_PATH_PROBES: usize = 256;

fn is_nt_device_prefix(path: &str) -> bool {
    path.starts_with(r"\\?\")
        || path.starts_with(r"\\.\")
        || path.starts_with(r"\??\")
        || path.starts_with("//?/")
        || path.starts_with("//./")
}

fn classify_dropped_paths_impl(paths: Vec<String>) -> Vec<ClassifiedDroppedPath> {
    paths
        .into_iter()
        .enumerate()
        .map(|(index, path)| {
            let trimmed = path.trim();
            let is_directory = index < MAX_DROPPED_PATH_PROBES
                && !trimmed.is_empty()
                && !is_nt_device_prefix(trimmed)
                && fs::metadata(trimmed)
                    .map(|meta| meta.is_dir())
                    .unwrap_or(false);
            ClassifiedDroppedPath { path, is_directory }
        })
        .collect()
}

/// Classify drag-dropped local filesystem paths with O(N) stat only (zero
/// recursion, zero file reads). Runs off the main UI thread via
/// `spawn_blocking` so slow network mounts / FUSE / OneDrive never freeze UI,
/// caps stat probes to `MAX_DROPPED_PATH_PROBES`, skips Windows NT device
/// namespace prefixes, and runs in all connection modes so remote mode can
/// still recognize local folders and surface a clear guidance message.
#[tauri::command]
pub async fn classify_dropped_paths(paths: Vec<String>) -> Vec<ClassifiedDroppedPath> {
    let fallback_paths = paths.clone();
    match tokio::task::spawn_blocking(move || classify_dropped_paths_impl(paths)).await {
        Ok(classified) => classified,
        Err(_) => fallback_paths
            .into_iter()
            .map(|path| ClassifiedDroppedPath {
                path,
                is_directory: false,
            })
            .collect(),
    }
}

#[tauri::command]
pub async fn pick_files(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<FilePickerResult> {
    let epoch = crate::capability_registry::context(&state)?.1;
    // Native selections may also be uploaded as bytes to an attached remote.
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();

    app.dialog()
        .file()
        .set_title("选择附件")
        .pick_files(move |paths| {
            let result = match paths {
                Some(file_paths) => FilePickerResult {
                    canceled: false,
                    paths: file_paths
                        .iter()
                        .filter_map(|p| p.as_path().map(|pp| pp.to_string_lossy().to_string()))
                        .collect(),
                },
                None => FilePickerResult {
                    canceled: true,
                    paths: vec![],
                },
            };
            let _ = tx.send(result);
        });

    let result = rx
        .await
        .map_err(|e| AppError::Internal("无法获取所选路径，请重试".into()).with_raw(e))?;
    crate::capability_registry::grant_attachments(&state, Some(epoch), &result.paths)?;
    Ok(result)
}

#[tauri::command]
pub async fn pick_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> AppResult<FilePickerResult> {
    require_local_filesystem(&state, "本机目录选择")?;
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();

    app.dialog()
        .file()
        .set_title("选择工作区")
        .pick_folders(move |paths| {
            let result = match paths {
                Some(dir_paths) => FilePickerResult {
                    canceled: false,
                    paths: dir_paths
                        .iter()
                        .filter_map(|p| p.as_path().map(|pp| pp.to_string_lossy().to_string()))
                        .collect(),
                },
                None => FilePickerResult {
                    canceled: true,
                    paths: vec![],
                },
            };
            let _ = tx.send(result);
        });

    rx.await
        .map_err(|e| AppError::Internal("无法获取所选路径，请重试".into()).with_raw(e))
}

#[tauri::command]
pub fn create_workspace_project(state: State<'_, AppState>) -> AppResult<FilePickerResult> {
    require_local_filesystem(&state, "本机工作区创建")?;
    let documents = dirs::document_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));

    let base_name = "NewProject";
    let mut path = documents.join(base_name);

    for i in 0..100 {
        if i > 0 {
            path = documents.join(format!("{} {}", base_name, i + 1));
        }
        if !path.exists() {
            break;
        }
    }

    if path.exists() {
        path = documents.join(format!(
            "{} {}",
            base_name,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ));
    }

    fs::create_dir_all(&path)?;

    Ok(FilePickerResult {
        canceled: false,
        paths: vec![path.to_string_lossy().to_string()],
    })
}

/// Returns true when `s` looks like a `scheme://...` URL. A Windows drive path
/// such as `C:\Users\x` is intentionally NOT a URL (it has `:\`, not `://`).
fn looks_like_url(s: &str) -> bool {
    match s.find("://") {
        Some(idx) if idx > 0 => {
            let scheme = &s[..idx];
            scheme
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic())
                && scheme
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
        }
        _ => false,
    }
}

/// Validate a user-supplied workspace path before handing it to the OS opener.
/// Rejects empty input and URL-like targets (so `open::that` can't be steered
/// into opening a browser / arbitrary shell target), and requires the path to
/// resolve to an accessible local filesystem entry.
fn validate_open_target(raw: &str) -> AppResult<PathBuf> {
    let path = raw.trim();
    if path.is_empty() {
        return Err(AppError::InvalidRequest("路径不能为空".to_string()));
    }
    if looks_like_url(path) {
        return Err(AppError::InvalidRequest(format!(
            "不支持直接打开 URL 路径：{path}"
        )));
    }
    let candidate = PathBuf::from(path);
    fs::metadata(&candidate).map_err(|e| {
        AppError::InvalidRequest("路径不可访问，请检查文件是否存在和访问权限".into()).with_raw(e)
    })?;
    Ok(candidate)
}

fn validate_external_url(raw: &str) -> AppResult<String> {
    let target = raw.trim();
    if target.is_empty() {
        return Err(AppError::InvalidRequest("链接不能为空".to_string()));
    }

    let parsed = url::Url::parse(target)
        .map_err(|e| AppError::InvalidRequest("链接格式无效".into()).with_raw(e))?;

    match parsed.scheme() {
        "http" | "https" => {
            if parsed.host().is_none() {
                return Err(AppError::InvalidRequest("链接缺少主机名".to_string()));
            }
        }
        "mailto" => {
            if parsed.path().trim().is_empty() {
                return Err(AppError::InvalidRequest("邮件链接缺少邮箱地址".to_string()));
            }
        }
        "obsidian" => {
            if parsed.host_str().is_none() {
                return Err(AppError::InvalidRequest(
                    "Obsidian 链接缺少操作目标".to_string(),
                ));
            }
        }
        "x-apple.systempreferences" => {
            let allowed = parsed.path() == "com.apple.settings.PrivacySecurity.extension"
                && parsed.query() == Some("Privacy_LocalNetwork");
            if !allowed {
                return Err(AppError::InvalidRequest(
                    "不支持打开此系统设置链接".to_string(),
                ));
            }
        }
        scheme => {
            return Err(AppError::InvalidRequest(format!(
                "不支持打开此链接协议：{scheme}"
            )));
        }
    }

    Ok(parsed.to_string())
}

#[tauri::command]
pub async fn open_workspace_path(
    input: WorkspacePathInput,
    state: State<'_, AppState>,
) -> AppResult<SimpleApiResult> {
    require_local_filesystem(&state, "本机 Finder / 资源管理器")?;
    let target = validate_open_target(&input.path)?;

    open::that(&target)
        .map_err(|e| AppError::FileError("无法打开所选文件或目录".into()).with_raw(e))?;

    Ok(SimpleApiResult {
        ok: true,
        message: None,
    })
}

#[tauri::command]
pub async fn open_external_url(
    input: ExternalUrlInput,
    state: State<'_, AppState>,
) -> AppResult<SimpleApiResult> {
    let target = validate_external_url(&input.url)?;
    if let Some(handle) = state.inner.lock()?.preview_sandbox.as_ref() {
        if url::Url::parse(&target)
            .is_ok_and(|url| url.origin().ascii_serialization() == handle.base_url())
        {
            return Err(AppError::InvalidRequest(
                "本地预览链接无法在外部打开".into(),
            ));
        }
    }

    open::that(&target).map_err(|e| AppError::FileError("无法打开链接".into()).with_raw(e))?;

    Ok(SimpleApiResult {
        ok: true,
        message: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_url_targets() {
        for url in [
            "http://example.com",
            "https://example.com/path",
            "file:///etc/passwd",
            "ftp://host/file",
        ] {
            assert!(looks_like_url(url), "{url} should look like a URL");
            assert!(
                matches!(validate_open_target(url), Err(AppError::InvalidRequest(_))),
                "{url} should be rejected"
            );
        }
    }

    #[test]
    fn does_not_treat_filesystem_paths_as_urls() {
        assert!(!looks_like_url("/Users/enzo/project"));
        assert!(!looks_like_url("C:\\Users\\enzo\\project"));
        assert!(!looks_like_url("relative/dir"));
        assert!(!looks_like_url(""));
    }

    #[test]
    fn rejects_empty_and_missing_paths() {
        assert!(matches!(
            validate_open_target("   "),
            Err(AppError::InvalidRequest(_))
        ));
        assert!(matches!(
            validate_open_target("/no/such/path/hermes-xyz-404"),
            Err(error) if error.code() == "invalid_request"
        ));
    }

    #[test]
    fn accepts_existing_directory() {
        let dir = tempfile::tempdir().expect("tempdir");
        let path = dir.path().to_string_lossy().to_string();
        let resolved = validate_open_target(&path).expect("existing dir accepted");
        assert_eq!(resolved.as_path(), dir.path());
    }

    #[test]
    fn accepts_safe_external_urls() {
        assert_eq!(
            validate_external_url(" https://hermesagent.org.cn/path?q=1 ").unwrap(),
            "https://hermesagent.org.cn/path?q=1"
        );
        assert_eq!(
            validate_external_url("http://example.com").unwrap(),
            "http://example.com/"
        );
        assert_eq!(
            validate_external_url("mailto:hello@example.com").unwrap(),
            "mailto:hello@example.com"
        );
        assert_eq!(
            validate_external_url(
                "obsidian://open?vault=Hermes&file=Twitter%20%E6%97%B6%E9%97%B4%E7%BA%BF"
            )
            .unwrap(),
            "obsidian://open?vault=Hermes&file=Twitter%20%E6%97%B6%E9%97%B4%E7%BA%BF"
        );
        assert_eq!(
            validate_external_url(
                "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork"
            )
            .unwrap(),
            "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork"
        );
    }

    #[test]
    fn rejects_unsafe_external_urls() {
        for raw in [
            "",
            "   ",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "tauri://localhost",
            "ftp://example.com/file",
            "mailto:",
            "obsidian:open",
            "x-apple.systempreferences:com.apple.preference.security",
            "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles",
        ] {
            assert!(
                matches!(validate_external_url(raw), Err(AppError::InvalidRequest(_))),
                "{raw:?} should be rejected"
            );
        }
    }

    #[test]
    fn classifies_dropped_paths_as_directories_or_files() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sub_dir = dir.path().join("logs");
        fs::create_dir(&sub_dir).expect("create subdir");
        let file_path = dir.path().join("app.log");
        fs::write(&file_path, "hello").expect("write file");
        let missing_path = dir.path().join("does-not-exist");

        let sub_dir_str = sub_dir.to_string_lossy().to_string();
        let file_str = file_path.to_string_lossy().to_string();
        let missing_str = missing_path.to_string_lossy().to_string();

        let classified = classify_dropped_paths_impl(vec![
            sub_dir_str.clone(),
            file_str.clone(),
            missing_str.clone(),
            "   ".to_string(),
        ]);

        assert_eq!(
            classified,
            vec![
                ClassifiedDroppedPath {
                    path: sub_dir_str,
                    is_directory: true,
                },
                ClassifiedDroppedPath {
                    path: file_str,
                    is_directory: false,
                },
                ClassifiedDroppedPath {
                    path: missing_str,
                    is_directory: false,
                },
                ClassifiedDroppedPath {
                    path: "   ".to_string(),
                    is_directory: false,
                },
            ]
        );
    }

    #[cfg(unix)]
    #[test]
    fn classifies_symlinked_directory_and_broken_symlink() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().expect("tempdir");
        let real_dir = dir.path().join("real-logs");
        fs::create_dir(&real_dir).expect("create real dir");
        let dir_link = dir.path().join("logs-link");
        symlink(&real_dir, &dir_link).expect("symlink dir");
        let broken_link = dir.path().join("broken-link");
        symlink(dir.path().join("missing-target"), &broken_link).expect("broken symlink");

        let dir_link_str = dir_link.to_string_lossy().to_string();
        let broken_link_str = broken_link.to_string_lossy().to_string();

        let classified =
            classify_dropped_paths_impl(vec![dir_link_str.clone(), broken_link_str.clone()]);

        assert_eq!(
            classified,
            vec![
                ClassifiedDroppedPath {
                    path: dir_link_str,
                    is_directory: true,
                },
                ClassifiedDroppedPath {
                    path: broken_link_str,
                    is_directory: false,
                },
            ]
        );
    }

    #[test]
    fn skips_windows_nt_device_prefixes() {
        let dir = tempfile::tempdir().expect("tempdir");
        let real_dir = dir.path().join("logs");
        fs::create_dir(&real_dir).expect("create real dir");
        let real_dir_str = real_dir.to_string_lossy().to_string();
        let prefixed_real = format!(r"\\?\{}", real_dir_str);
        let nt_paths = vec![
            r"\\?\C:\logs".to_string(),
            r"\\.\PhysicalDrive0".to_string(),
            r"\??\C:\logs".to_string(),
            "//?/C:/logs".to_string(),
            "//./COM1".to_string(),
            prefixed_real,
        ];

        let classified = classify_dropped_paths_impl(nt_paths.clone());

        assert_eq!(classified.len(), nt_paths.len());
        assert!(classified.iter().all(|entry| !entry.is_directory));
    }

    #[test]
    fn caps_directory_probes_at_max_batch_bound() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sub_dir = dir.path().join("batch-dir");
        fs::create_dir(&sub_dir).expect("create sub dir");
        let sub_dir_str = sub_dir.to_string_lossy().to_string();

        let total = MAX_DROPPED_PATH_PROBES + 3;
        let paths = vec![sub_dir_str; total];
        let classified = classify_dropped_paths_impl(paths);

        assert_eq!(classified.len(), total);
        assert!(classified[..MAX_DROPPED_PATH_PROBES]
            .iter()
            .all(|entry| entry.is_directory));
        assert!(classified[MAX_DROPPED_PATH_PROBES..]
            .iter()
            .all(|entry| !entry.is_directory));
    }

    #[tokio::test]
    async fn async_classify_dropped_paths_runs_off_main_thread() {
        let dir = tempfile::tempdir().expect("tempdir");
        let sub_dir = dir.path().join("async-logs");
        fs::create_dir(&sub_dir).expect("create sub dir");
        let sub_dir_str = sub_dir.to_string_lossy().to_string();

        let classified =
            classify_dropped_paths(vec![sub_dir_str.clone(), r"\\.\pipe\hermes".to_string()]).await;

        assert_eq!(
            classified,
            vec![
                ClassifiedDroppedPath {
                    path: sub_dir_str,
                    is_directory: true,
                },
                ClassifiedDroppedPath {
                    path: r"\\.\pipe\hermes".to_string(),
                    is_directory: false,
                },
            ]
        );
    }
}
