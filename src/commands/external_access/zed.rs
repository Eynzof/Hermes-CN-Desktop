use super::{absolute, AppError, AppResult};
use crate::process::process_util::utc_timestamp;
use crate::store_atomic::{read_regular, write_atomic};
use serde::Serialize;
use serde_json::{json, Value};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AcpStatus {
    command_path: PathBuf,
    zed_config_path: PathBuf,
    zed_installed: bool,
    zed_configured: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZedWriteResult {
    ok: bool,
    config_path: PathBuf,
    backup_path: Option<PathBuf>,
    detail: Option<&'static str>,
    error: Option<String>,
}

pub(super) fn config_path() -> AppResult<PathBuf> {
    #[cfg(windows)]
    let path = dirs::config_dir()
        .ok_or(AppError::NotReady)?
        .join("Zed")
        .join("settings.json");
    #[cfg(unix)]
    let path = super::user_home()?.join(".config/zed/settings.json");
    absolute(path)
}

pub(super) fn status(path: PathBuf, command: PathBuf, home: &Path) -> AcpStatus {
    let configured = read_regular(&path)
        .ok()
        .flatten()
        .and_then(|bytes| parse(&bytes).ok())
        .is_some_and(|settings| {
            let server = &settings["agent_servers"]["Hermes"];
            server["type"] == "custom"
                && server["command"] == json!(command)
                && server["args"] == json!(["acp"])
                && server["env"]["HERMES_HOME"] == json!(home)
                && server["env"]["HERMES_DESKTOP_MANAGED"] == "1"
        });
    let installed = path.parent().is_some_and(Path::is_dir)
        || (cfg!(target_os = "macos") && Path::new("/Applications/Zed.app").is_dir());
    AcpStatus {
        command_path: command,
        zed_config_path: path,
        zed_installed: installed,
        zed_configured: configured,
    }
}

// Only strip // comments and trailing commas outside quoted strings. Leave
// malformed syntax to serde_json. The backup always contains the exact bytes.
fn parse(bytes: &[u8]) -> AppResult<Value> {
    let mut data = bytes
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(bytes)
        .to_vec();
    let mut string = false;
    let mut comma = None;
    let mut members = 0;
    let mut i = 0;
    while i < data.len() {
        match data[i] {
            b'\\' if string => i += 1,
            b'"' => {
                string = !string;
                comma = None;
            }
            _ if string => {}
            b'/' if data.get(i + 1) == Some(&b'/') => {
                while i < data.len() && !matches!(data[i], b'\n' | b'\r') {
                    data[i] = b' ';
                    i += 1;
                }
                continue;
            }
            b':' => {
                members += 1;
                comma = None;
            }
            b',' => {
                let before = data[..i].iter().rev().find(|b| !b.is_ascii_whitespace());
                if !matches!(before, Some(b'{' | b'[' | b',')) {
                    comma = Some(i);
                }
            }
            b'}' | b']' => {
                if let Some(at) = comma.take() {
                    data[at] = b' ';
                }
            }
            b' ' | b'\t' | b'\r' | b'\n' => {}
            _ => comma = None,
        }
        i += 1;
    }
    let value: Value = serde_json::from_slice(&data).map_err(|e| {
        AppError::InvalidRequest(format!(
            "无法解析 Zed 设置，第 {} 行第 {} 列。原文件未修改。",
            e.line(),
            e.column()
        ))
    })?;
    // Each colon outside a string introduces exactly one object member.
    // serde_json silently collapses duplicate keys; never publish that loss.
    if member_count(&value) != members {
        return Err(AppError::InvalidRequest(
            "Zed 设置存在重复键，原文件未修改。".into(),
        ));
    }
    Ok(value)
}

fn member_count(value: &Value) -> usize {
    match value {
        Value::Object(map) => map.len() + map.values().map(member_count).sum::<usize>(),
        Value::Array(items) => items.iter().map(member_count).sum(),
        _ => 0,
    }
}

fn backup(path: &Path, bytes: &[u8]) -> io::Result<PathBuf> {
    let stamp = utc_timestamp(SystemTime::now())
        .replace(['-', ':', 'Z'], "")
        .replace('T', "-");
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    for n in 0..100 {
        let suffix = if n == 0 {
            String::new()
        } else {
            format!("-{n}")
        };
        let dest = path.with_file_name(format!("settings.json.hermes-bak-{stamp}{suffix}"));
        match file.persist_noclobber(&dest) {
            Ok(_) => return Ok(dest),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => file = e.file,
            Err(e) => return Err(e.error),
        }
    }
    Err(io::ErrorKind::AlreadyExists.into())
}

fn merge(result: &mut ZedWriteResult, command: Option<&Path>, home: &Path) -> AppResult<()> {
    let command = command.ok_or_else(|| AppError::RuntimeUnavailable("请先安装内核。".into()))?;
    let path = &result.config_path;
    let original = read_regular(path)?;
    let mut settings = match &original {
        Some(bytes) => {
            result.backup_path = Some(backup(path, bytes)?);
            parse(bytes)?
        }
        None => json!({}),
    };
    let root = settings
        .as_object_mut()
        .ok_or_else(|| AppError::InvalidRequest("Zed 设置的根节点必须是对象。".into()))?;
    let servers = root
        .entry("agent_servers")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| AppError::InvalidRequest("Zed 的 agent_servers 必须是对象。".into()))?;
    servers.insert(
        "Hermes".into(),
        json!({
            "type": "custom",
            "command": command,
            "args": ["acp"],
            "env": {"HERMES_HOME": home, "HERMES_DESKTOP_MANAGED": "1"}
        }),
    );
    let mut data = serde_json::to_vec_pretty(&settings)
        .map_err(|_| AppError::FileError("无法生成 Zed 设置。".into()))?;
    data.push(b'\n');
    if read_regular(path)? != original {
        return Err(AppError::FileError("Zed 设置刚被修改，请重试。".into()));
    }
    write_atomic(path, &data)?;
    Ok(())
}

pub(super) fn write(
    path: PathBuf,
    command: Option<&Path>,
    home: &Path,
) -> AppResult<ZedWriteResult> {
    static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITER.lock()?;
    let mut result = ZedWriteResult {
        config_path: path,
        ..Default::default()
    };
    match merge(&mut result, command, home) {
        Ok(()) => {
            result.ok = true;
            result.detail = Some("已写入 Zed 的 Hermes 配置。");
        }
        Err(err) => result.error = Some(err.to_string()),
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn backs_up_jsonc_preserves_other_servers_and_binds_the_selected_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let command = dir.path().join("a b/hermes");
        let home = dir.path().join("profiles/work");
        let original = r#"{
            // zed settings
            "url":"https://example.com/\",}","a":[1,2,],
            "agent_servers":{"other":{"args":[]},}, // keep
        }"#;
        fs::write(&path, original).unwrap();
        let result = write(path.clone(), Some(&command), &home).unwrap();
        assert!(result.ok, "{:?}", result.error);
        let backup = result.backup_path.unwrap();
        assert!(backup
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("settings.json.hermes-bak-"));
        assert_eq!(fs::read_to_string(&backup).unwrap(), original);
        let updated = fs::read(&path).unwrap();
        let config: Value = serde_json::from_slice(&updated).unwrap();
        assert_eq!(config["url"], "https://example.com/\",}");
        assert_eq!(config["agent_servers"]["other"], json!({"args":[]}));
        assert_eq!(
            config["agent_servers"]["Hermes"],
            json!({"type":"custom","command":command,"args":["acp"],"env":{"HERMES_HOME":home,"HERMES_DESKTOP_MANAGED":"1"}})
        );
        assert!(status(path.clone(), command.clone(), &home).zed_configured);
        assert!(!status(path.clone(), command.clone(), dir.path()).zed_configured);
        let next = write(path, Some(&command), &home)
            .unwrap()
            .backup_path
            .unwrap();
        assert_ne!(next, backup);
        assert_eq!(fs::read(&next).unwrap(), updated);
        assert_eq!(fs::read_to_string(&backup).unwrap(), original);
    }

    #[test]
    fn legacy_zed_entry_needs_both_custom_type_and_managed_home() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        fs::write(home.join("active_profile"), "work").unwrap();
        let path = home.join("settings.json");
        let command = home.join("hermes");
        let mut entry = json!({"command":command,"args":["acp"],"env":{"HERMES_HOME":home}});
        for (kind, managed, expected) in [
            ("custom", "0", false),
            ("builtin", "1", false),
            ("custom", "1", true),
        ] {
            entry["type"] = json!(kind);
            entry["env"]["HERMES_DESKTOP_MANAGED"] = json!(managed);
            fs::write(&path, json!({"agent_servers":{"Hermes":entry}}).to_string()).unwrap();
            assert_eq!(
                status(path.clone(), command.clone(), home).zed_configured,
                expected
            );
        }
    }

    #[test]
    fn invalid_config_is_backed_up_but_never_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("zed/settings.json");
        let save = || write(path.clone(), Some(dir.path()), dir.path()).unwrap();
        let initial = save();
        assert!(initial.ok && initial.backup_path.is_none());
        for original in [
            "{broken",
            "{,}",
            "null",
            "[]",
            r#"{"agent_servers":["existing"]}"#,
            r#"{"a":1,"a":2}"#,
        ] {
            fs::write(&path, original).unwrap();
            let result = save();
            assert!(!result.ok && result.error.is_some());
            assert_eq!(fs::read_to_string(&path).unwrap(), original);
            assert_eq!(
                fs::read_to_string(result.backup_path.unwrap()).unwrap(),
                original
            );
        }
    }
}
