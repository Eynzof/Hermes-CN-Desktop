// SOUL.md 编辑器的本地存储：版本历史、命名预设、草稿。
//
// 所有文件放在「当前档案目录/soul/」下（default 档案即 HERMES_HOME 根目录），
// 与 SOUL.md 同档案隔离，`/backup` 导出整个档案目录时会一并带上。
// 本模块只做受限的文件读写：路径只能是 soul/ 下的固定形状
//   index.json / draft.json / versions/<id>.md / presets/<id>.md
// 索引格式、去重、清理等业务逻辑都在前端（web/src/lib/soul-store.ts），
// 这样逻辑可以在 vitest 里完整测试，Rust 侧保持最小。
//
// SOUL.md 本身仍由内核 PUT /api/profiles/{name}/soul 写入，这里从不碰它。

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde::Deserialize;
use tauri::State;

use crate::connection::require_local_filesystem;
use crate::error::{AppError, AppResult};
use crate::profile_name::is_valid_profile_name;
use crate::state::AppState;

pub const SOUL_STORE_DIR: &str = "soul";
/// 单个文件上限。SOUL.md 软上限 20,000 字符，索引最多几百条元数据，2 MiB 足够。
const MAX_FILE_BYTES: usize = 2 * 1024 * 1024;

static ENTRY_NAME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?:(?:versions|presets)/[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.md|index\.json|draft\.json)$",
    )
    .expect("valid soul entry regex")
});

pub(crate) fn is_valid_entry_name(name: &str) -> bool {
    ENTRY_NAME_RE.is_match(name)
}

/// 解析某个档案的目录。当前激活档案直接用运行中的 hermes_home（兼容便携版、
/// 本地 CLI 连接等 home 不在默认位置的情况），其他档案按 Core 的布局推导。
pub(crate) fn resolve_profile_home(
    hermes_home: &str,
    hermes_home_base: &str,
    current_profile: &str,
    profile: &str,
) -> AppResult<PathBuf> {
    if profile != "default"
        && crate::process::managed_env::is_isolated_base(Path::new(hermes_home_base))
    {
        return Err(AppError::InvalidRequest("隔离网关仅支持默认档案".into()));
    }
    if !is_valid_profile_name(profile) {
        return Err(AppError::InvalidRequest(format!("无效的档案名：{profile}")));
    }
    if profile == current_profile && !hermes_home.is_empty() {
        return Ok(PathBuf::from(hermes_home));
    }
    let base = if hermes_home_base.is_empty() {
        hermes_home
    } else {
        hermes_home_base
    };
    if base.is_empty() {
        return Err(AppError::Internal("HERMES_HOME 尚未就绪".into()));
    }
    Ok(if profile == "default" {
        PathBuf::from(base)
    } else {
        Path::new(base).join("profiles").join(profile)
    })
}

fn entry_path(profile_home: &Path, name: &str) -> AppResult<PathBuf> {
    if !is_valid_entry_name(name) {
        return Err(AppError::InvalidRequest(format!(
            "无效的人格存储路径：{name}"
        )));
    }
    Ok(profile_home.join(SOUL_STORE_DIR).join(name))
}

pub(crate) fn read_entry(profile_home: &Path, name: &str) -> AppResult<Option<String>> {
    let path = entry_path(profile_home, name)?;
    match fs::read_to_string(&path) {
        Ok(content) => Ok(Some(content)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// 原子写：同目录临时文件 + rename，中途崩溃不会留下半截文件。
pub(crate) fn write_entry(profile_home: &Path, name: &str, content: &str) -> AppResult<()> {
    if content.len() > MAX_FILE_BYTES {
        return Err(AppError::InvalidRequest("人格存储文件过大".into()));
    }
    let path = entry_path(profile_home, name)?;
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Internal("人格存储路径缺少父目录".into()))?;
    fs::create_dir_all(parent)?;
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("entry");
    // 以 .tmp 结尾：备份导出会跳过 *.tmp，残留的临时文件不会进备份。
    let tmp = parent.join(format!(".{file_name}.{}.tmp", std::process::id()));
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
    }
    if let Err(e) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}

pub(crate) fn remove_entry(profile_home: &Path, name: &str) -> AppResult<()> {
    let path = entry_path(profile_home, name)?;
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

fn profile_home_for(state: &State<'_, AppState>, profile: &str) -> AppResult<PathBuf> {
    let inner = state.inner.lock()?;
    require_local_filesystem(inner.connection_mode, "人格版本与预设")?;
    super::profiles::require_profile(&inner, profile)?;
    resolve_profile_home(
        &inner.hermes_home,
        &inner.hermes_home_base,
        &inner.current_profile,
        profile,
    )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoulStoreEntryInput {
    pub profile: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SoulStoreWriteInput {
    pub profile: String,
    pub name: String,
    pub content: String,
}

#[tauri::command]
pub fn soul_store_read(
    state: State<'_, AppState>,
    input: SoulStoreEntryInput,
) -> AppResult<Option<String>> {
    let home = profile_home_for(&state, &input.profile)?;
    read_entry(&home, &input.name)
}

#[tauri::command]
pub fn soul_store_write(state: State<'_, AppState>, input: SoulStoreWriteInput) -> AppResult<bool> {
    let home = profile_home_for(&state, &input.profile)?;
    write_entry(&home, &input.name, &input.content)?;
    Ok(true)
}

#[tauri::command]
pub fn soul_store_remove(
    state: State<'_, AppState>,
    input: SoulStoreEntryInput,
) -> AppResult<bool> {
    let home = profile_home_for(&state, &input.profile)?;
    remove_entry(&home, &input.name)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn entry_names_are_confined_to_the_soul_store_shape() {
        for ok in [
            "index.json",
            "draft.json",
            "versions/v-1733-abc.md",
            "presets/p_1.md",
        ] {
            assert!(is_valid_entry_name(ok), "rejected {ok:?}");
        }
        for bad in [
            "",
            "SOUL.md",
            "../SOUL.md",
            "versions/../../SOUL.md",
            "versions/a/b.md",
            "versions/.hidden.md",
            "presets/x.json",
            "other/x.md",
            "/etc/passwd",
            "versions\\x.md",
            "index.json/../SOUL.md",
        ] {
            assert!(!is_valid_entry_name(bad), "accepted {bad:?}");
        }
    }

    #[test]
    fn resolves_current_profile_to_running_home_and_others_under_base() {
        let p = resolve_profile_home("/h/profiles/work", "/h", "work", "work").unwrap();
        assert_eq!(p, PathBuf::from("/h/profiles/work"));
        let p = resolve_profile_home("/h/profiles/work", "/h", "work", "default").unwrap();
        assert_eq!(p, PathBuf::from("/h"));
        let p = resolve_profile_home("/h", "/h", "default", "alpha").unwrap();
        assert_eq!(p, Path::new("/h").join("profiles").join("alpha"));
        assert!(resolve_profile_home("/h", "/h", "default", "../x").is_err());
        assert!(resolve_profile_home("", "", "default", "alpha").is_err());
    }

    #[test]
    fn write_read_remove_roundtrip_never_touches_soul_md() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        fs::write(home.join("SOUL.md"), "original").unwrap();

        assert_eq!(read_entry(home, "versions/v1.md").unwrap(), None);
        write_entry(home, "versions/v1.md", "# 版本一").unwrap();
        write_entry(home, "index.json", "{\"schema\":1}").unwrap();
        assert_eq!(
            read_entry(home, "versions/v1.md").unwrap().as_deref(),
            Some("# 版本一")
        );
        write_entry(home, "versions/v1.md", "# 覆盖").unwrap();
        assert_eq!(
            read_entry(home, "versions/v1.md").unwrap().as_deref(),
            Some("# 覆盖")
        );
        remove_entry(home, "versions/v1.md").unwrap();
        remove_entry(home, "versions/v1.md").unwrap();
        assert_eq!(read_entry(home, "versions/v1.md").unwrap(), None);

        assert!(write_entry(home, "../SOUL.md", "x").is_err());
        assert_eq!(
            fs::read_to_string(home.join("SOUL.md")).unwrap(),
            "original"
        );
        let leftovers: Vec<_> = fs::read_dir(home.join("soul/versions"))
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert!(leftovers.is_empty(), "temp files left behind");
    }

    #[test]
    fn rejects_oversized_entries() {
        let dir = TempDir::new().unwrap();
        let big = "x".repeat(MAX_FILE_BYTES + 1);
        assert!(write_entry(dir.path(), "index.json", &big).is_err());
    }
}
