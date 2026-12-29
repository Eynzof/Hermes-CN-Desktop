// Per-spawn injection of the user's `$HERMES_HOME/.env` into managed child
// processes (dashboard, IM gateway).
//
// The desktop process never loads `.env` into its own environment: mutating
// process env via `std::env::set_var` is unsound once threads are running
// (Tauri spawns several before `setup`), and a process-global load would
// leak one profile's secrets into the next — profile switches respawn the
// dashboard but the desktop process itself survives. Instead, each spawn
// site reads the `.env` that belongs to the child's HERMES_HOME and passes
// the pairs through `Command::envs`, so values are re-read on every respawn
// (profile switch, YOLO toggle, runtime update) and stay scoped to the
// right profile. See issue #197.
//
// The backend re-loads the same file with override semantics at every
// entrypoint (`load_hermes_dotenv` in cli.py / run_agent.py /
// tui_gateway/server.py), so for current runtimes this injection is
// belt-and-braces; it guarantees user-configured variables reach children
// even on runtime builds whose entrypoints skip that load.

use std::path::Path;
use std::process::Command;

const MANAGED_DIR: &str = "HERMES_MANAGED_DIR";
const CONFIG_BACKEND: &str = "HERMES_CONFIG_BACKEND";

/// Keys the desktop wires explicitly on child spawns. `.env` contents must
/// never rewire them, no matter where the injection call sits relative to
/// the explicit `.env(...)` calls. `HERMES_YOLO_MODE` in particular is a
/// security gate driven only by the persisted desktop preference, and
/// `PATH` decides which executables the child resolves.
const RESERVED_KEYS: &[&str] = &[
    "HERMES_HOME",
    "GATEWAY_MULTIPLEX_PROFILES",
    "HERMES_PROFILE",
    "HERMES_PROFILE_NAME",
    MANAGED_DIR,
    CONFIG_BACKEND,
    crate::process::runtime::RUNTIME_ROOT_ENV,
    "HERMES_YOLO_MODE",
    "HERMES_DASHBOARD_SESSION_TOKEN",
    "HERMES_DASHBOARD_TUI",
    "HERMES_DASHBOARD_PREWARM_AGENT",
    "HERMES_DISABLE_LAZY_INSTALLS",
    "HERMES_WEB_DIST",
    "HERMES_WEBAPP_DIST",
    "HERMES_BUNDLED_SKILLS",
    "HERMES_BUNDLED_PLUGINS",
    "HERMES_GATEWAY_LOCK_DIR",
    "HERMES_GATEWAY_RUNTIME_DIR",
    "HERMES_GATEWAY_DETACHED",
    "HERMES_NONINTERACTIVE",
    "PYTHONUNBUFFERED",
    "PATH",
];

/// `HERMES_DESKTOP_*` configures the desktop shell itself (API host/port,
/// bootstrap mode). Children ignore these, and letting a runtime `.env`
/// masquerade as desktop configuration would only confuse diagnostics.
const RESERVED_PREFIX: &str = "HERMES_DESKTOP_";

fn is_reserved(key: &str) -> bool {
    // Windows folds environment names. Reserve the policy keys in every
    // casing on all platforms, keeping other Unix variables case-sensitive.
    let matches = |name: &str| {
        if cfg!(windows) || matches!(name, MANAGED_DIR | CONFIG_BACKEND) {
            key.eq_ignore_ascii_case(name)
        } else {
            key == name
        }
    };
    RESERVED_KEYS.iter().copied().any(matches)
        || matches(crate::identity::APP_IDENTITY.runtime_root_env)
        || key.starts_with(RESERVED_PREFIX)
        || (cfg!(windows) && key.to_ascii_uppercase().starts_with(RESERVED_PREFIX))
}

/// What was read from a `.env`, and what was not. Only `vars` holds values:
/// the rest is shown to the user, logged and exported in debug bundles.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct EnvFile {
    pub vars: Vec<(String, String)>,
    /// Names whose value contains a NUL character; not passed to children.
    pub nul_names: Vec<String>,
    /// Why (part of) the file could not be read, for the user.
    pub problems: Vec<String>,
}

/// The file as text. UTF-16 with a byte order mark (Notepad's "Unicode") is
/// converted; the kernel reads such a file the same way. Text that is not
/// valid UTF-8 is cut before its first bad line.
fn decode_env_file(bytes: &[u8]) -> (String, Option<String>) {
    // The UTF-32 LE mark starts with the UTF-16 LE one, so it goes first.
    if bytes.starts_with(&[0xFF, 0xFE, 0, 0]) || bytes.starts_with(&[0, 0, 0xFE, 0xFF]) {
        return (
            String::new(),
            Some("文件是 UTF-32 编码，无法读取；请另存为 UTF-8".to_string()),
        );
    }
    let to_u16: Option<fn([u8; 2]) -> u16> = match bytes {
        [0xFF, 0xFE, ..] => Some(u16::from_le_bytes),
        [0xFE, 0xFF, ..] => Some(u16::from_be_bytes),
        _ => None,
    };
    if let Some(to_u16) = to_u16 {
        let (pairs, rest) = bytes[2..].as_chunks::<2>();
        let units: Vec<u16> = pairs.iter().map(|pair| to_u16(*pair)).collect();
        return match String::from_utf16(&units) {
            Ok(text) if rest.is_empty() => (text, None),
            _ => (
                String::new(),
                Some("文件是 UTF-16 编码但内容已损坏，无法读取".to_string()),
            ),
        };
    }

    // ASCII in UTF-16 has a NUL in every other byte. Without the mark this is
    // a guess, good enough for the message but not for reading secrets.
    if let [a, b, c, d, ..] = *bytes {
        let nul = [a == 0, b == 0, c == 0, d == 0];
        if nul == [false, true, false, true] || nul == [true, false, true, false] {
            return (
                String::new(),
                Some("文件像是没有 BOM 标记的 UTF-16 编码，没有读取；请另存为 UTF-8".to_string()),
            );
        }
    }

    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    match std::str::from_utf8(bytes) {
        Ok(text) => (text.to_string(), None),
        Err(err) => {
            let valid = String::from_utf8_lossy(&bytes[..err.valid_up_to()]);
            let kept = valid.rfind('\n').map_or("", |end| &valid[..=end]);
            let line = kept.lines().count() + 1;
            (
                kept.to_string(),
                Some(format!(
                    "第 {line} 行不是 UTF-8 编码，从这一行起没有读取；请另存为 UTF-8"
                )),
            )
        }
    }
}

/// Read `$hermes_home/.env` without touching the desktop process
/// environment or the file. `vars` is in file order (later duplicates win
/// once applied to a `Command` env map, matching python-dotenv). A missing
/// file yields nothing; a parse error stops reading at the offending line
/// and everything before it is still returned.
pub fn read_env_file(hermes_home: &str) -> EnvFile {
    let mut out = EnvFile::default();
    let path = Path::new(hermes_home).join(".env");
    if hermes_home.is_empty() || !path.is_file() {
        return out;
    }
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) => {
            log::warn!("Failed to read {}: {}", path.display(), err);
            out.problems.push(format!("文件无法读取：{err}"));
            return out;
        }
    };
    let (text, problem) = decode_env_file(&bytes);
    out.problems.extend(problem);
    // A power loss can leave the end of a file filled with NULs.
    let content = text.trim_end_matches('\0');
    if content.len() < text.len() {
        out.problems
            .push("文件末尾有空字符（\\0），可能是写入时中断；请核对最后几项是否完整".to_string());
    }

    for item in dotenvy::from_read_iter(content.as_bytes()) {
        match item {
            Ok((key, value)) => {
                if is_reserved(&key) {
                    log::warn!(
                        "Ignoring desktop-reserved key {} in {}",
                        key,
                        path.display()
                    );
                    continue;
                }
                // Embedded NUL would fail the entire spawn with
                // InvalidInput; the backend sanitizes these on its own
                // load, so just skip the broken entry here.
                if key.contains('\0') || value.contains('\0') {
                    let key = key.replace('\0', "");
                    if !out.nul_names.contains(&key) {
                        out.nul_names.push(key);
                    }
                    continue;
                }
                out.vars.push((key, value));
            }
            Err(_) => {
                // The error text quotes the whole line, secrets included.
                out.problems.push(format!(
                    "读取 {} 项后遇到无法识别的一行，它和后面的内容没有读取",
                    out.vars.len() + out.nul_names.len()
                ));
                break;
            }
        }
    }
    for name in &out.nul_names {
        log::warn!(
            "Ignoring key {} in {}: embedded NUL in value",
            name,
            path.display()
        );
    }
    for problem in &out.problems {
        log::warn!("Problem in {}: {}", path.display(), problem);
    }
    out
}

/// Web Access Basic Auth keys that must remain sourced from `$HERMES_HOME/.env`
/// by Core's own `load_hermes_dotenv` rather than pre-injected into the child's
/// OS environment, so Core accurately distinguishes true OS-inherited secrets
/// from `.env`-managed credentials (#14).
pub const WEBAPP_AUTH_DOTENV_KEYS: &[&str] = &[
    "HERMES_DASHBOARD_BASIC_AUTH_USERNAME",
    "HERMES_DASHBOARD_BASIC_AUTH_PASSWORD",
    "HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH",
    "HERMES_DASHBOARD_BASIC_AUTH_SECRET",
];

/// Inject the child-HERMES_HOME's `.env` into `cmd`. Call before the
/// explicit `.env(...)` wiring so desktop-controlled keys win even if a
/// future key is missing from `RESERVED_KEYS`.
pub fn inject_env_file(cmd: &mut Command, hermes_home: &str, child: &str) {
    inject_env_file_excluding(cmd, hermes_home, child, &[]);
}

/// Inject the child-HERMES_HOME's `.env` into `cmd`, skipping any keys matched
/// case-insensitively in `exclude_keys` (so Core loads them directly from
/// `.env` with `.env` provenance rather than seeing them as OS-inherited).
pub fn inject_env_file_excluding(
    cmd: &mut Command,
    hermes_home: &str,
    child: &str,
    exclude_keys: &[&str],
) {
    let vars: Vec<(String, String)> = read_env_file(hermes_home)
        .vars
        .into_iter()
        .filter(|(key, _)| !exclude_keys.iter().any(|ex| key.eq_ignore_ascii_case(ex)))
        .collect();
    if vars.is_empty() {
        return;
    }
    log::info!(
        "Injecting {} env vars from {} into {} spawn",
        vars.len(),
        Path::new(hermes_home).join(".env").display(),
        child
    );
    cmd.envs(vars);
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use std::ffi::OsStr;
    use std::fs;
    use tempfile::TempDir;

    fn home_with_env(content: &str) -> TempDir {
        let dir = TempDir::new().unwrap();
        fs::write(dir.path().join(".env"), content).unwrap();
        dir
    }

    fn read(dir: &TempDir) -> Vec<(String, String)> {
        read_env_file(dir.path().to_str().unwrap()).vars
    }

    fn read_bytes(bytes: &[u8]) -> EnvFile {
        let dir = TempDir::new().unwrap();
        fs::write(dir.path().join(".env"), bytes).unwrap();
        let file = read_env_file(dir.path().to_str().unwrap());
        assert_eq!(
            fs::read(dir.path().join(".env")).unwrap(),
            bytes,
            "reading must not change the file"
        );
        file
    }

    fn pair(key: &str, value: &str) -> (String, String) {
        (key.to_string(), value.to_string())
    }

    #[test]
    fn reads_utf16_and_utf8_with_a_byte_order_mark() {
        let text = "\u{feff}# 注释\r\nTAVILY_API_KEY=ok\r\nOTHER=值\r\n";
        let le: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let be: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
        for bytes in [le.as_slice(), be.as_slice(), text.as_bytes()] {
            assert_eq!(
                read_bytes(bytes),
                EnvFile {
                    vars: vec![pair("TAVILY_API_KEY", "ok"), pair("OTHER", "值")],
                    ..EnvFile::default()
                }
            );
        }
    }

    #[test]
    fn unreadable_encodings_are_reported() {
        for bytes in [
            &b"\xFF\xFE\0\0A\0\0\0"[..],
            &b"\xFF\xFEA\0=\0b"[..],
            &b"\xFF\xFE\x00\xD8"[..],
        ] {
            let file = read_bytes(bytes);
            assert_eq!(file.vars, vec![]);
            assert_eq!(file.problems.len(), 1, "{bytes:?}");
        }
        // A GBK comment: the lines before it still count.
        let file = read_bytes(b"A=1\nB=2\n# \xD6\xD0\nC=3\n");
        assert_eq!(file.vars, vec![pair("A", "1"), pair("B", "2")]);
        assert!(file.problems[0].contains("第 3 行"));
    }

    #[test]
    fn utf16_without_a_byte_order_mark_is_named_as_such() {
        let text = "TAVILY_API_KEY=ok\n";
        let le: Vec<u8> = text.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let be: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
        for bytes in [le, be] {
            let file = read_bytes(&bytes);
            assert_eq!(file.vars, vec![]);
            assert_eq!(file.problems.len(), 1);
            assert!(file.problems[0].contains("UTF-16"), "{:?}", file.problems);
        }
    }

    #[test]
    fn a_nul_filled_tail_keeps_the_values_and_is_reported() {
        let file = read_bytes(b"A=1\nB=2\n\0\0\0\0");
        assert_eq!(file.vars, vec![pair("A", "1"), pair("B", "2")]);
        assert!(file.problems[0].contains("末尾"));
    }

    #[test]
    fn reports_name_keys_and_never_values() {
        let file = read_bytes(b"A=1\nBROKEN_API_KEY=sec\0ret\nB=2\nsecret line\nC=3\n");
        assert_eq!(file.vars, vec![pair("A", "1"), pair("B", "2")]);
        assert_eq!(file.nul_names, vec!["BROKEN_API_KEY".to_string()]);
        assert_eq!(file.problems.len(), 1);
        assert!(!file.problems[0].contains("secret"));
    }

    #[test]
    fn missing_env_file_yields_empty() {
        let dir = TempDir::new().unwrap();
        assert_eq!(read(&dir), Vec::new());
    }

    #[test]
    fn parses_comments_quotes_and_export_prefix() {
        let dir = home_with_env(
            "# providers\nTAVILY_API_KEY=tvly-abc\nOPENAI_API_KEY=\"sk-quoted\"\nexport BRAVE_SEARCH_API_KEY='single'\n",
        );
        assert_eq!(
            read(&dir),
            vec![
                ("TAVILY_API_KEY".into(), "tvly-abc".into()),
                ("OPENAI_API_KEY".into(), "sk-quoted".into()),
                ("BRAVE_SEARCH_API_KEY".into(), "single".into()),
            ]
        );
    }

    #[test]
    fn filters_desktop_reserved_keys() {
        let dir = home_with_env(
            "HERMES_YOLO_MODE=1\nHERMES_HOME=/elsewhere\nHERMES_DESKTOP_API_PORT=9119\nPATH=/evil\nTAVILY_API_KEY=ok\n",
        );
        assert_eq!(read(&dir), vec![("TAVILY_API_KEY".into(), "ok".into())]);
    }

    #[test]
    fn policy_keys_cannot_be_supplied_or_overridden_by_dotenv() {
        let dir = home_with_env(
            "HERMES_MANAGED_DIR=untrusted\nexport Hermes_Managed_Dir=other\n\
             HERMES_CONFIG_BACKEND=file\nhermes_Config_Backend=other\nKEEP=value\n",
        );
        assert_eq!(read(&dir), vec![pair("KEEP", "value")]);

        let mut cmd = Command::new("test");
        cmd.env("HERMES_MANAGED_DIR", "configured")
            .env("HERMES_CONFIG_BACKEND", "configured");
        inject_env_file(&mut cmd, dir.path().to_str().unwrap(), "test");
        let env: Vec<_> = cmd.get_envs().collect();
        assert_eq!(
            env,
            vec![
                (
                    OsStr::new("HERMES_CONFIG_BACKEND"),
                    Some(OsStr::new("configured"))
                ),
                (
                    OsStr::new("HERMES_MANAGED_DIR"),
                    Some(OsStr::new("configured"))
                ),
                (OsStr::new("KEEP"), Some(OsStr::new("value"))),
            ]
        );
    }

    #[test]
    fn gateway_profile_keys_are_reserved() {
        let dir = home_with_env(
            "HERMES_PROFILE=work\nHERMES_PROFILE_NAME=work\nGATEWAY_MULTIPLEX_PROFILES=1\n",
        );
        assert!(read(&dir).is_empty());
    }

    #[test]
    fn desktop_keys_follow_platform_case_rules() {
        assert!(is_reserved(crate::process::runtime::RUNTIME_ROOT_ENV));
        assert_eq!(is_reserved("Path"), cfg!(windows));
        assert_eq!(is_reserved("Hermes_Desktop_Test"), cfg!(windows));
    }

    #[test]
    fn parse_error_keeps_earlier_vars() {
        let dir = home_with_env("TAVILY_API_KEY=ok\n%%% not an env line\nLATER_KEY=lost\n");
        assert_eq!(read(&dir), vec![("TAVILY_API_KEY".into(), "ok".into())]);
    }

    #[test]
    fn skips_values_with_embedded_nul() {
        let dir = home_with_env("BROKEN_API_KEY=\"a\u{0}b\"\nTAVILY_API_KEY=ok\n");
        assert_eq!(read(&dir), vec![("TAVILY_API_KEY".into(), "ok".into())]);
    }

    #[test]
    fn explicit_desktop_env_wins_over_injection() {
        let dir = home_with_env("TAVILY_API_KEY=from-file\nFEISHU_APP_ID=cli_x\n");
        let mut cmd = Command::new("true");
        inject_env_file(&mut cmd, dir.path().to_str().unwrap(), "test");
        cmd.env("FEISHU_APP_ID", "cli_explicit");

        let envs: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        assert_eq!(
            envs,
            vec![
                (
                    OsStr::new("FEISHU_APP_ID"),
                    Some(OsStr::new("cli_explicit"))
                ),
                (OsStr::new("TAVILY_API_KEY"), Some(OsStr::new("from-file"))),
            ]
        );
    }

    #[test]
    fn inject_env_file_excluding_skips_webapp_auth_keys_case_insensitively() {
        let dir = home_with_env(
            "TAVILY_API_KEY=from-file\n\
             HERMES_DASHBOARD_BASIC_AUTH_USERNAME=admin\n\
             HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH=pbkdf2$1\n\
             hermes_dashboard_basic_auth_secret=signing-secret\n",
        );
        let mut cmd = Command::new("true");
        inject_env_file_excluding(
            &mut cmd,
            dir.path().to_str().unwrap(),
            "managed-gateway",
            WEBAPP_AUTH_DOTENV_KEYS,
        );

        let envs: Vec<(&OsStr, Option<&OsStr>)> = cmd.get_envs().collect();
        assert_eq!(
            envs,
            vec![(OsStr::new("TAVILY_API_KEY"), Some(OsStr::new("from-file")))]
        );
    }
}
