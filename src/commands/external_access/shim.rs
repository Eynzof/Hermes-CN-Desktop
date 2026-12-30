//! User-owned entry point, distinct from runtime/desktop-bin (used by the app).
use super::{absolute, checks, AppError, AppResult};
use crate::store_atomic::read_regular;
use serde::Serialize;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

const PRIMARY: &str = "hermes";
const ALTERNATE: &str = "hermes-desktop";
#[cfg(unix)]
const MARKER: &str = "# hermes-cn-desktop-managed-shim";
#[cfg(any(windows, test))]
const WINDOWS_MARKER: &str = ":: hermes-cn-desktop-managed-shim";
#[cfg(windows)]
const MARKER: &str = WINDOWS_MARKER;

pub(super) fn validate_name(name: Option<&str>) -> AppResult<&'static str> {
    match name {
        None | Some(PRIMARY) => Ok(PRIMARY),
        Some(ALTERNATE) => Ok(ALTERNATE),
        _ => Err(AppError::InvalidRequest(
            "命令名只能是 hermes 或 hermes-desktop".into(),
        )),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ShimStatus {
    state: &'static str,
    command_name: Option<&'static str>,
    shim_path: PathBuf,
    install_dir: PathBuf,
    in_path: bool,
    conflict_path: Option<PathBuf>,
    suggested_command_name: &'static str,
}

impl ShimStatus {
    pub(super) fn installed_path(&self) -> Option<&Path> {
        (self.state == "installed").then_some(&self.shim_path)
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ShimActionResult {
    ok: bool,
    command_name: Option<&'static str>,
    shim_path: PathBuf,
    in_path: bool,
    path_updated: bool,
    shell_profile_path: Option<PathBuf>,
    verify_output: Option<String>,
    error: Option<String>,
}

impl ShimActionResult {
    fn failed(mut self, message: &str) -> Self {
        self.error = Some(message.into());
        self
    }
}

#[derive(PartialEq, Eq)]
enum Ownership {
    Missing,
    Other,
    Managed,
}

fn ownership(path: &Path) -> Ownership {
    // Never read an arbitrary third-party binary into memory, follow links
    // (including dangling ones), or assume that an unreadable file is ours.
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ownership::Missing,
        Ok(meta) if meta.is_file() && meta.len() <= 64 * 1024 => {}
        _ => return Ownership::Other,
    }
    match read_regular(path) {
        Ok(Some(bytes))
            if std::str::from_utf8(&bytes).is_ok_and(|s| s.lines().any(|line| line == MARKER)) =>
        {
            Ownership::Managed
        }
        _ => Ownership::Other,
    }
}

fn executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o100 != 0)
    }
    #[cfg(windows)]
    path.is_file()
}

pub(super) struct ShimLocation {
    dir: PathBuf,
    in_path: bool,
    #[cfg(unix)]
    shell_profile: PathBuf,
}

impl ShimLocation {
    pub(super) fn system() -> AppResult<Self> {
        #[cfg(unix)]
        let dir = super::user_home()?.join(".local/bin");
        #[cfg(windows)]
        let dir = dirs::data_local_dir()
            .ok_or(AppError::NotReady)?
            .join("HermesCN")
            .join("bin");
        let dir = absolute(dir)?;
        let in_path = std::env::var_os("PATH")
            .is_some_and(|path| std::env::split_paths(&path).any(|p| same_path(&p, &dir)));
        #[cfg(unix)]
        let bash = std::env::var_os("SHELL").is_some_and(|s| Path::new(&s).ends_with("bash"));
        Ok(Self {
            dir,
            in_path,
            #[cfg(unix)]
            shell_profile: super::user_home()?.join(if bash { ".bashrc" } else { ".zshrc" }),
        })
    }

    fn path(&self, name: &str) -> PathBuf {
        if cfg!(windows) {
            self.dir.join(format!("{name}.cmd"))
        } else {
            self.dir.join(name)
        }
    }

    pub(super) fn status(&self, ready: bool) -> ShimStatus {
        let primary = self.path(PRIMARY);
        let first = ownership(&primary);
        let conflict = first == Ownership::Other;
        let name = if first == Ownership::Managed {
            Some(PRIMARY)
        } else if ownership(&self.path(ALTERNATE)) == Ownership::Managed {
            Some(ALTERNATE)
        } else {
            None
        };
        let path = self.path(name.unwrap_or(PRIMARY));
        let state = match name {
            Some(_) if ready && executable(&path) => "installed",
            Some(_) => "broken",
            None if conflict => "conflict",
            None => "not_installed",
        };
        ShimStatus {
            state,
            command_name: name,
            shim_path: path,
            install_dir: self.dir.clone(),
            in_path: self.in_path,
            conflict_path: conflict.then_some(primary),
            suggested_command_name: if conflict {
                ALTERNATE
            } else {
                name.unwrap_or(PRIMARY)
            },
        }
    }

    fn action(&self, name: &'static str) -> ShimActionResult {
        ShimActionResult {
            command_name: Some(name),
            shim_path: self.path(name),
            in_path: self.in_path,
            ..Default::default()
        }
    }

    pub(super) async fn install(
        &self,
        name: &'static str,
        add_path: bool,
        root: &Path,
        home: &Path,
        binary: Option<&Path>,
    ) -> AppResult<ShimActionResult> {
        let mut result = self.action(name);
        let target = &result.shim_path;
        let before = ownership(target);
        if before == Ownership::Other {
            return Ok(result.failed("此位置已有其他程序，未覆盖。请使用其他命令名。"));
        }
        let Some(binary) = binary else {
            return Ok(result.failed("内置内核尚未就绪，请先安装内核。"));
        };
        fs::create_dir_all(&self.dir)?;
        if !super::real_directory(&self.dir) {
            return Ok(result.failed("命令目录不能是链接。"));
        }
        let mut tmp = tempfile::NamedTempFile::new_in(&self.dir)?;
        tmp.write_all(script(root, home, binary).as_bytes())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            tmp.as_file()
                .set_permissions(fs::Permissions::from_mode(0o755))?;
        }
        tmp.as_file().sync_all()?;
        // New installs must never replace a file created after the first check.
        if before == Ownership::Missing {
            if let Err(e) = tmp.persist_noclobber(target) {
                if e.error.kind() == io::ErrorKind::AlreadyExists {
                    return Ok(result.failed("命令文件已被其他程序创建，未覆盖。"));
                }
                return Err(e.error.into());
            }
        } else if ownership(target) == Ownership::Managed {
            tmp.persist(target).map_err(|e| e.error)?;
        } else {
            return Ok(result.failed("命令文件已变更，未覆盖。"));
        }
        match checks::verify(target, home).await {
            Ok(version) => result.verify_output = Some(version),
            Err(error) => return Ok(result.failed(error)),
        }
        if add_path && !self.in_path {
            #[cfg(unix)]
            {
                result.shell_profile_path = Some(self.shell_profile.clone());
            }
            match self.append_path() {
                Ok(changed) => result.path_updated = changed,
                Err(_) => return Ok(result.failed("命令已安装，但无法安全更新用户 PATH。")),
            }
            #[cfg(windows)]
            if result.path_updated {
                // A hung receiver must not block the async executor.
                let _ = tokio::task::spawn_blocking(notify_environment_change).await;
            }
        }
        result.ok = true;
        Ok(result)
    }

    pub(super) fn uninstall(&self, name: &'static str) -> AppResult<ShimActionResult> {
        let mut result = self.action(name);
        if !super::real_directory(&self.dir) || ownership(&result.shim_path) != Ownership::Managed {
            return Ok(result.failed("找不到桌面端托管的命令，未删除任何文件。"));
        }
        fs::remove_file(&result.shim_path)?;
        result.ok = true;
        Ok(result)
    }

    #[cfg(unix)]
    fn append_path(&self) -> io::Result<bool> {
        use std::os::unix::fs::OpenOptionsExt;
        const BEGIN: &str = "# >>> hermes-cn-desktop PATH >>>";
        const END: &str = "# <<< hermes-cn-desktop PATH <<<";
        let existing = read_regular(&self.shell_profile)?.unwrap_or_default();
        let text = String::from_utf8_lossy(&existing);
        if text.lines().any(|l| l.trim() == BEGIN) {
            return Ok(false);
        }
        let mut file = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&self.shell_profile)?;
        let block = format!(
            "\n{BEGIN}\nexport PATH=\"$PATH\":{}\n{END}\n",
            quote(&self.dir)
        );
        file.write_all(block.as_bytes())?;
        Ok(true)
    }

    #[cfg(windows)]
    fn append_path(&self) -> io::Result<bool> {
        use winreg::enums::{
            HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SZ,
        };
        use winreg::types::{FromRegValue, ToRegValue};
        use winreg::RegKey;
        let env = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags("Environment", KEY_QUERY_VALUE | KEY_SET_VALUE)?;
        let (mut value, kind) = match env.get_raw_value("Path") {
            Ok(raw) if matches!(raw.vtype, REG_SZ | REG_EXPAND_SZ) && raw.bytes.len() % 2 == 0 => {
                let s = std::ffi::OsString::from_reg_value(&raw)?
                    .into_string()
                    .map_err(|_| io::ErrorKind::InvalidData)?;
                if s.contains('\0') {
                    return Err(io::ErrorKind::InvalidData.into());
                }
                (s, raw.vtype)
            }
            Ok(_) => return Err(io::ErrorKind::InvalidData.into()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (String::new(), REG_EXPAND_SZ),
            Err(e) => return Err(e),
        };
        if std::env::split_paths(&value).any(|p| same_path(&p, &self.dir)) {
            return Ok(false);
        }
        if !value.is_empty() && !value.ends_with(';') {
            value.push(';');
        }
        let dir = self.dir.to_string_lossy();
        if dir.contains(';') {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        value.push_str(&dir);
        let mut raw = value.to_reg_value();
        raw.vtype = kind;
        env.set_raw_value("Path", &raw)?;
        Ok(true)
    }
}

#[cfg(windows)]
fn notify_environment_change() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    };
    // SAFETY: windows-sys supplies user32.dll's extern "system" binding.
    // The wide, NUL-terminated literal is static. No result buffer is needed.
    // A notification timeout does not undo the completed HKCU write.
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            windows_sys::w!("Environment") as isize,
            SMTO_ABORTIFHUNG,
            5000,
            std::ptr::null_mut(),
        );
    }
}

fn same_path(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        a.to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .eq_ignore_ascii_case(&b.to_string_lossy())
    }
    #[cfg(unix)]
    {
        a == b
    }
}

#[cfg(unix)]
fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

#[cfg(unix)]
fn script(root: &Path, home: &Path, binary: &Path) -> String {
    // macOS ships plutil. Linux can use isolated Python or, on minimal
    // systems, read simple unescaped strings from the desktop's pretty JSON.
    format!(
        r#"#!/bin/sh
{MARKER}
record={record}
default_home={home}
export HERMES_HOME="${{HERMES_HOME:-$default_home}}"
read_field() {{
    if [ -x /usr/bin/plutil ]; then
        /usr/bin/plutil -extract "$1" raw -o - -- "$record"
    elif [ -x /usr/bin/python3 ]; then
        /usr/bin/python3 -ISc 'import json,sys;print(json.load(open(sys.argv[1],encoding="utf-8"))[sys.argv[2]])' "$record" "$1"
    else
        /usr/bin/sed -n 's/.*"'"$1"'"[[:space:]]*:[[:space:]]*"\([^"\\]*\)".*/\1/p' "$record"
    fi
}}
run() {{
    bin=$1
    shift
    case "$bin" in
        /*) if [ -f "$bin" ] && [ -x "$bin" ]; then exec "$bin" "$@"; fi ;;
    esac
}}
if [ -f "$record" ]; then
    run "$(read_field executablePath 2>/dev/null)" "$@"
    dir=$(read_field path 2>/dev/null)
    case "$dir" in
        /*) for candidate in "$dir/hermes" "$dir/bin/hermes" "$dir/hermes-agent-cn-runtime"; do
                run "$candidate" "$@"
            done ;;
    esac
fi
exec {binary} "$@"
"#,
        record = quote(&root.join("current.json")),
        home = quote(home),
        binary = quote(binary)
    )
}

#[cfg(windows)]
use windows_script as script;

#[cfg(any(windows, test))]
fn windows_script(root: &Path, home: &Path, binary: &Path) -> String {
    // Only the fixed JSON reader is parsed by PowerShell. Values travel in
    // environment variables. Forward the original argument tail once, outside
    // FOR/IF blocks and without CALL, delayed expansion or an extra cmd /c.
    let quote = |p: &Path| p.to_string_lossy().replace('%', "%%");
    let resolve = r#"
        $ErrorActionPreference='Stop';
        [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
        $r=Get-Content -Raw -Encoding UTF8 -LiteralPath $env:HC_RECORD | ConvertFrom-Json;
        foreach ($p in @($r.executablePath,($r.path+'\hermes.exe'),
            ($r.path+'\bin\hermes.exe'),($r.path+'\hermes-agent-cn-runtime.exe'))) {
            if ($p -is [string] -and $p -match '^[A-Za-z]:\\'
                -and $p -notmatch '[\x00-\x1f\x22]' -and $p.EndsWith('.exe')
                -and [IO.File]::Exists($p)) {
                [Console]::WriteLine($p); break
            }
        }
    "#
    .split_whitespace()
    .collect::<Vec<_>>()
    .join(" ");
    format!(r#"@echo off
{WINDOWS_MARKER}
setlocal DisableDelayedExpansion
set "HC_OLD_CP="
for /f "tokens=2 delims=:" %%C in ('chcp 2^>nul') do for /f "tokens=1" %%P in ("%%C") do set "HC_OLD_CP=%%P"
chcp 65001 >nul 2>nul
if not defined HERMES_HOME set "HERMES_HOME={home}"
set "HC_RECORD={record}"
set "HC_BIN={binary}"
for /f "delims=" %%F in ('%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -Command "{resolve}" 2^>nul') do set "HC_BIN=%%F"
if defined HC_OLD_CP if not "%HC_OLD_CP%"=="0" chcp %HC_OLD_CP% >nul 2>nul
"%HC_BIN%" %*
exit /b %errorlevel%
"#, home=quote(home), record=quote(&root.join("current.json")), binary=quote(binary)).replace('\n', "\r\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_launcher_keeps_code_page_errors_out_of_stdio() {
        let root = Path::new(r"C:\Hermes CN");
        let cmd = windows_script(root, root, &root.join("hermes.exe"));
        assert!(cmd.contains("'chcp 2^>nul'"));
        assert!(cmd.contains("chcp 65001 >nul 2>nul"));
        assert!(cmd.contains(
            r#"if defined HC_OLD_CP if not "%HC_OLD_CP%"=="0" chcp %HC_OLD_CP% >nul 2>nul"#
        ));
        assert_eq!(cmd.matches("%*").count(), 1);
    }

    #[test]
    fn command_names_are_an_exact_allowlist() {
        assert_eq!(validate_name(None).unwrap(), PRIMARY);
        assert_eq!(validate_name(Some(ALTERNATE)).unwrap(), ALTERNATE);
        for name in [
            "",
            "../hermes",
            "hermes.cmd",
            "hermes ",
            "Hermes",
            "hermes; x",
        ] {
            assert!(validate_name(Some(name)).is_err());
        }
    }

    fn location(base: &Path) -> ShimLocation {
        ShimLocation {
            dir: base.join("bin"),
            in_path: false,
            #[cfg(unix)]
            shell_profile: base.join(".zshrc"),
        }
    }

    #[tokio::test]
    async fn never_overwrite_or_uninstall_foreign_files() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        let loc = location(base);
        fs::create_dir(&loc.dir).unwrap();
        let original = format!("echo {MARKER}\n");
        fs::write(loc.path(PRIMARY), &original).unwrap();
        let conflict = loc.status(true);
        assert_eq!(conflict.state, "conflict");
        assert_eq!(conflict.suggested_command_name, ALTERNATE);
        assert!(
            !loc.install(PRIMARY, false, base, base, None)
                .await
                .unwrap()
                .ok
        );
        assert!(!loc.uninstall(PRIMARY).unwrap().ok);
        assert_eq!(fs::read_to_string(loc.path(PRIMARY)).unwrap(), original);
        #[cfg(unix)]
        {
            let target = base.join("other");
            fs::write(&target, MARKER).unwrap();
            std::os::unix::fs::symlink(&target, loc.path(ALTERNATE)).unwrap();
            assert!(!loc.uninstall(ALTERNATE).unwrap().ok);
            assert!(loc.path(ALTERNATE).is_symlink());
            assert_eq!(fs::read_to_string(target).unwrap(), MARKER);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn executable_tracks_current_and_preserves_argv_home_and_user_command() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;

        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("runtime $data '中文' \"test\"");
        let home = root.join("home 'a b'");
        let loc = location(&root);
        fs::create_dir_all(&loc.dir).unwrap();
        assert_eq!(loc.status(true).state, "not_installed");
        fs::write(loc.path(PRIMARY), "user command").unwrap();
        fs::write(&loc.shell_profile, "# my shell").unwrap();
        let record = root.join("current.json");
        let make = |version: &str, name: &str| {
            let dir = root.join(version);
            fs::create_dir(&dir).unwrap();
            let bin = dir.join(name);
            fs::write(
                &bin,
                format!("#!/bin/sh\nprintf '%s\\n' '{version}' \"$HERMES_HOME\" \"$@\"\n"),
            )
            .unwrap();
            fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
            bin
        };
        let v1 = make("old version", "hermes");
        fs::write(&record, serde_json::json!({"path":v1.parent()}).to_string()).unwrap();
        let result = loc
            .install(ALTERNATE, true, &root, &home, Some(&v1))
            .await
            .unwrap();
        assert!(result.ok && result.path_updated, "{:?}", result.error);
        assert!(!loc.append_path().unwrap());
        assert_eq!(
            fs::read_to_string(&loc.shell_profile)
                .unwrap()
                .matches("export PATH=")
                .count(),
            1
        );
        let state = loc.status(true);
        assert_eq!(state.state, "installed");
        assert_eq!(state.command_name, Some(ALTERNATE));
        assert_eq!(state.conflict_path, Some(loc.path(PRIMARY)));
        assert_eq!(loc.status(false).state, "broken");
        let shim = state.shim_path;
        assert_eq!(
            fs::metadata(&shim).unwrap().permissions().mode() & 0o777,
            0o755
        );
        let args = [
            "two words",
            "",
            "a'b\"c",
            "$HOME",
            "$(echo nope)",
            "*",
            "x;y",
            "a\nb",
        ];
        let run = |version: &str, override_home: Option<&Path>| {
            let mut cmd = Command::new(&shim);
            cmd.env_remove("HERMES_HOME").args(args);
            if let Some(dir) = override_home {
                cmd.env("HERMES_HOME", dir);
            }
            let output = cmd.output().unwrap();
            assert!(output.status.success());
            assert_eq!(
                String::from_utf8(output.stdout).unwrap(),
                format!(
                    "{version}\n{}\n{}\n",
                    override_home.unwrap_or(&home).display(),
                    args.join("\n")
                )
            );
        };
        run("old version", None);
        let v2 = make("new version", "hermes");
        fs::write(
            &record,
            serde_json::json!({"path": v2.parent()}).to_string(),
        )
        .unwrap();
        run("new version", Some(&root));
        let v3 = make("third", "hermes-agent-cn-runtime-darwin-arm64");
        fs::write(
            &record,
            serde_json::json!({"executablePath":v3,"path":v3.parent()}).to_string(),
        )
        .unwrap();
        run("third", None);
        fs::write(&record, "{").unwrap();
        run("old version", None);
        assert!(loc.uninstall(ALTERNATE).unwrap().ok);
        assert_eq!(
            fs::read_to_string(loc.path(PRIMARY)).unwrap(),
            "user command"
        );
        assert_eq!(loc.status(true).state, "conflict");
    }
}
