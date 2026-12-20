//! 把网页里下载下来的内容存成本机文件（弹「保存」对话框）。群聊消息里的附件用它保存：
//! 网页模式用 Blob 下载，桌面端的 webview 不一定接得住下载，所以走原生保存。

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

use crate::error::{AppError, AppResult};

/// 一次最多存这么大（群聊单个附件上限 15 MB，留足余量）。
const MAX_SAVE_BYTES: usize = 64 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDownloadInput {
    pub file_name: String,
    pub content_base64: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDownloadResult {
    pub ok: bool,
    pub canceled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[tauri::command]
pub async fn save_download_file(
    app: tauri::AppHandle,
    input: SaveDownloadInput,
) -> AppResult<SaveDownloadResult> {
    let data = base64::engine::general_purpose::STANDARD
        .decode(input.content_base64.trim())
        .map_err(|e| AppError::InvalidRequest(format!("invalid base64 content: {e}")))?;
    if data.len() > MAX_SAVE_BYTES {
        return Err(AppError::InvalidRequest(format!(
            "file is too large ({} bytes; limit {} bytes)",
            data.len(),
            MAX_SAVE_BYTES
        )));
    }

    let Some(path) = choose_save_path(app, safe_download_name(&input.file_name)).await? else {
        return Ok(SaveDownloadResult {
            ok: false,
            canceled: true,
            path: None,
            bytes: 0,
            error: None,
        });
    };

    let bytes = data.len() as u64;
    let write_path = path.clone();
    let write_result = tauri::async_runtime::spawn_blocking(move || fs::write(&write_path, data))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;

    match write_result {
        Ok(()) => Ok(SaveDownloadResult {
            ok: true,
            canceled: false,
            path: Some(path.to_string_lossy().to_string()),
            bytes,
            error: None,
        }),
        Err(err) => Ok(SaveDownloadResult {
            ok: false,
            canceled: false,
            path: Some(path.to_string_lossy().to_string()),
            bytes: 0,
            error: Some(err.to_string()),
        }),
    }
}

async fn choose_save_path(app: tauri::AppHandle, file_name: String) -> AppResult<Option<PathBuf>> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("保存附件")
        .set_file_name(file_name)
        .save_file(move |path| {
            let result = path.and_then(|p| p.as_path().map(|path| path.to_path_buf()));
            let _ = tx.send(result);
        });
    rx.await.map_err(|e| AppError::Internal(e.to_string()))
}

/// 保存对话框里默认的文件名：去掉路径分隔符和系统不允许的字符。
pub fn safe_download_name(file_name: &str) -> String {
    let cleaned = file_name
        .trim()
        .chars()
        .map(|ch| match ch {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            ch if ch.is_control() => '_',
            ch => ch,
        })
        .collect::<String>();
    let cleaned = cleaned
        .trim_matches(|ch: char| ch == '.' || ch.is_whitespace())
        .to_string();
    if cleaned.is_empty() {
        "attachment".to_string()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::safe_download_name;

    #[test]
    fn keeps_ordinary_names() {
        assert_eq!(safe_download_name("剧情大纲.txt"), "剧情大纲.txt");
        assert_eq!(safe_download_name("  photo 1.png "), "photo 1.png");
    }

    #[test]
    fn strips_path_separators_and_reserved_characters() {
        assert_eq!(safe_download_name("../etc/passwd"), "_etc_passwd");
        assert_eq!(safe_download_name("a:b*c?.txt"), "a_b_c_.txt");
        assert_eq!(safe_download_name("C:\\temp\\x.pdf"), "C__temp_x.pdf");
    }

    #[test]
    fn falls_back_when_nothing_is_left() {
        assert_eq!(safe_download_name(""), "attachment");
        assert_eq!(safe_download_name(".."), "attachment");
        assert_eq!(safe_download_name("   "), "attachment");
    }
}
