//! 看板附件“在文件夹中显示”。
//!
//! 附件可以由智能体上传，直接用系统程序打开等于让它决定运行什么（Windows 上的
//! `.exe/.cmd/.bat/.js/.vbs/.hta/.lnk`、mac 上的 `.command` 都会执行），所以桌面端只在
//! Finder / 资源管理器里选中它，打不打开由人决定。路径来自内核返回的 `stored_path`，
//! 这里再校验一遍它确实在看板附件目录里（同内核下载接口的纵深防御）：
//!   - 默认看板：`<根>/kanban/attachments/<任务>/<文件>`
//!   - 其他看板：`<根>/kanban/boards/<slug>/attachments/<任务>/<文件>`
//!
//! `<根>` 是内核的 Hermes 根目录（桌面端的 `hermes_home_base`，也接受当前档案目录）。

use std::path::{Component, Path, PathBuf};

use serde::Deserialize;
use tauri::State;

use crate::commands::kanban_events::valid_board_slug;
use crate::error::{AppError, AppResult};
use crate::state::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanAttachmentInput {
    pub path: String,
}

fn normal_parts(path: &Path) -> Option<Vec<String>> {
    path.components()
        .map(|component| match component {
            Component::Normal(part) => part.to_str().map(str::to_string),
            _ => None,
        })
        .collect()
}

/// `relative`（相对于 Hermes 根目录）是不是一个看板附件文件的位置。
pub fn is_attachment_location(relative: &Path) -> bool {
    let Some(parts) = normal_parts(relative) else {
        return false;
    };
    let parts: Vec<&str> = parts.iter().map(String::as_str).collect();
    match parts.as_slice() {
        ["kanban", "attachments", task, _file] => !task.is_empty(),
        ["kanban", "boards", slug, "attachments", task, _file] => {
            valid_board_slug(slug) && !task.is_empty()
        }
        _ => false,
    }
}

/// 规范化后的附件路径，必须落在某个根目录的看板附件位置下、并且是文件。
pub fn resolve_attachment(raw: &str, roots: &[PathBuf]) -> AppResult<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(AppError::InvalidRequest("Empty path".to_string()));
    }
    let target = std::fs::canonicalize(raw)
        .map_err(|e| AppError::InvalidRequest(format!("附件不存在或无法访问: {e}")))?;
    if !target.is_file() {
        return Err(AppError::InvalidRequest("附件不是文件".to_string()));
    }
    let inside = roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| target.strip_prefix(&root).is_ok_and(is_attachment_location));
    if !inside {
        return Err(AppError::InvalidRequest(
            "只能显示看板附件目录里的文件".to_string(),
        ));
    }
    Ok(target)
}

/// Windows 的规范路径带 `\\?\`，资源管理器不认。
pub(crate) fn display_path(path: &Path) -> String {
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
}

/// Cross-platform helper to reveal a validated local file or directory in the
/// OS file manager (Finder on macOS, Explorer `/select` on Windows, folder open
/// on Linux). Never executes the target file.
pub(crate) fn reveal_in_os_file_manager(path: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(display_path(path))
            .spawn()
            .map(|_| ())
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let shown = display_path(path);
        if shown.contains('"')
            || shown.contains('\0')
            || shown.contains('\r')
            || shown.contains('\n')
        {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "Path contains characters unsafe for explorer.exe /select",
            ));
        }
        // explorer 自己解析 /select,"路径"；整体加引号它反而不认，所以用 raw_arg。
        std::process::Command::new("explorer.exe")
            .raw_arg(format!("/select,\"{shown}\""))
            .spawn()
            .map(|_| ())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let folder = if path.is_dir() {
            path
        } else {
            path.parent().unwrap_or(path)
        };
        open::that(display_path(folder))
    }
}

#[tauri::command]
pub async fn kanban_reveal_attachment(
    input: KanbanAttachmentInput,
    state: State<'_, AppState>,
) -> AppResult<()> {
    let roots = {
        let inner = state.inner.lock()?;
        crate::connection::require_local_filesystem(inner.connection_mode, "在文件夹中显示附件")?;
        [inner.hermes_home_base.clone(), inner.hermes_home.clone()]
            .into_iter()
            .filter(|root| !root.trim().is_empty())
            .map(PathBuf::from)
            .collect::<Vec<_>>()
    };
    let target = resolve_attachment(&input.path, &roots)?;
    reveal_in_os_file_manager(&target)
        .map_err(|e| AppError::FileError(format!("无法在文件夹中显示: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_locations_follow_the_kernel_layout() {
        assert!(is_attachment_location(Path::new(
            "kanban/attachments/t_1/notes.txt"
        )));
        assert!(is_attachment_location(Path::new(
            "kanban/boards/team-2/attachments/t_1/run.exe"
        )));
        assert!(!is_attachment_location(Path::new("kanban/attachments/t_1")));
        assert!(!is_attachment_location(Path::new(
            "kanban/attachments/t_1/sub/notes.txt"
        )));
        assert!(!is_attachment_location(Path::new(
            "kanban/boards/Bad/attachments/t_1/a.txt"
        )));
        assert!(!is_attachment_location(Path::new(
            "kanban/workspaces/t_1/a.txt"
        )));
        assert!(!is_attachment_location(Path::new(".env")));
    }

    #[test]
    fn only_files_under_an_attachment_root_resolve() {
        let home = tempfile::tempdir().unwrap();
        let task_dir = home.path().join("kanban/attachments/t_1");
        std::fs::create_dir_all(&task_dir).unwrap();
        let file = task_dir.join("brief.txt");
        std::fs::write(&file, b"x").unwrap();
        let outside = home.path().join("secret.txt");
        std::fs::write(&outside, b"x").unwrap();
        let roots = vec![home.path().to_path_buf()];

        assert_eq!(
            resolve_attachment(file.to_str().unwrap(), &roots).unwrap(),
            std::fs::canonicalize(&file).unwrap()
        );
        // 根目录外、附件目录本身、穿越回根目录、不存在的路径都不行。
        assert!(resolve_attachment(outside.to_str().unwrap(), &roots).is_err());
        assert!(resolve_attachment(task_dir.to_str().unwrap(), &roots).is_err());
        let traversal = task_dir.join("../../../secret.txt");
        assert!(resolve_attachment(traversal.to_str().unwrap(), &roots).is_err());
        assert!(resolve_attachment("", &roots).is_err());
        assert!(resolve_attachment(
            home.path()
                .join("kanban/attachments/t_1/missing.txt")
                .to_str()
                .unwrap(),
            &roots
        )
        .is_err());
        // 另一个根目录下的附件不算。
        let other = tempfile::tempdir().unwrap();
        assert!(resolve_attachment(file.to_str().unwrap(), &[other.path().to_path_buf()]).is_err());
    }

    #[test]
    fn windows_verbatim_prefix_is_dropped_for_explorer() {
        assert_eq!(
            display_path(Path::new(r"\\?\C:\Users\a\kanban\attachments\t_1\a.txt")),
            r"C:\Users\a\kanban\attachments\t_1\a.txt"
        );
    }
}
