//! Hand off an environment and one optional, fixed Hermes invocation. No IPC
//! field is interpreted as user-provided shell source.
use std::collections::BTreeMap;
use std::path::Path;
use std::process::Command;

use crate::win_console::HideConsoleWindow;

use super::{
    build_terminal_env, default_shell_program, hermes_shim_path, prepare_managed_runtime_shim,
    TerminalContext, TerminalOpenExternalInput, TerminalOpenExternalResult,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HermesCommand<'a> {
    shim: &'a Path,
    args: &'static [&'static str],
}

fn invocation<'a>(
    purpose: Option<&str>,
    shim: Option<&'a Path>,
) -> Result<Option<HermesCommand<'a>>, String> {
    let args: &[&str] = match purpose {
        Some("shell") => return Ok(None),
        Some("gatewaySetup" | "gateway_setup") => &["gateway", "setup"],
        Some("gatewayStatus" | "gateway_status") => &["gateway", "status"],
        _ => &[], // Older callers omit purpose to enter the Hermes REPL.
    };
    let shim = shim.ok_or("桌面端 Hermes 运行时尚未就绪，请稍后重试或先完成运行时安装。")?;
    Ok(Some(HermesCommand { shim, args }))
}

pub(super) fn open(
    context: TerminalContext,
    input: TerminalOpenExternalInput,
) -> Result<TerminalOpenExternalResult, String> {
    let (context, cwd) = context.resolve_paths(input.cwd.as_deref())?;
    let runtime = prepare_managed_runtime_shim()?;
    let shim = runtime.as_ref().map(hermes_shim_path);
    let action = invocation(input.purpose.as_deref(), shim.as_deref())?;
    let shell = default_shell_program();
    let env = build_terminal_env(&context, runtime.as_ref(), &shell)?;
    #[cfg(windows)]
    let command = action
        .map(powershell_invocation)
        .unwrap_or_else(|| shell.clone());
    #[cfg(not(windows))]
    let command = action
        .map(shell_invocation)
        .unwrap_or_else(|| shell.clone());
    let terminal = spawn(&cwd, &env, &shell, action)?;
    Ok(TerminalOpenExternalResult {
        ok: true,
        terminal,
        cwd: cwd.to_string_lossy().into_owned(),
        command,
    })
}

#[cfg(any(not(windows), test))]
fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

#[cfg(any(not(windows), test))]
fn shell_invocation(action: HermesCommand<'_>) -> String {
    std::iter::once(shell_quote(&action.shim.to_string_lossy()))
        .chain(action.args.iter().map(|arg| shell_quote(arg)))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(any(not(windows), test))]
fn unix_script(
    cwd: &Path,
    env: &BTreeMap<String, String>,
    shell: &str,
    action: Option<HermesCommand<'_>>,
) -> String {
    let mut lines = vec![
        "#!/bin/sh".into(),
        "/bin/rm -f -- \"$0\"".into(),
        format!("cd -- {} || exit 1", shell_quote(&cwd.to_string_lossy())),
    ];
    for (key, value) in env {
        let mut chars = key.chars();
        if matches!(chars.next(), Some(c) if c == '_' || c.is_ascii_alphabetic())
            && chars.all(|c| c == '_' || c.is_ascii_alphanumeric())
        {
            lines.push(format!("export {key}={}", shell_quote(value)));
        }
    }
    if let Some(action) = action {
        lines.push(shell_invocation(action));
    }
    lines.push(format!("exec {} -i\n", shell_quote(shell)));
    lines.join("\n")
}

#[cfg(unix)]
fn write_script(script: &str) -> std::io::Result<tempfile::TempPath> {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    // Create exclusively, initially owner-only, and close before launch.
    let mut file = tempfile::Builder::new()
        .prefix("hermes-")
        .suffix(".command")
        .tempfile()?;
    file.write_all(script.as_bytes())?;
    file.as_file()
        .set_permissions(std::fs::Permissions::from_mode(0o700))?;
    Ok(file.into_temp_path())
}

#[cfg(unix)]
fn spawn(
    cwd: &Path,
    env: &BTreeMap<String, String>,
    shell: &str,
    action: Option<HermesCommand<'_>>,
) -> Result<String, String> {
    let path = write_script(&unix_script(cwd, env, shell, action))
        .map_err(|e| format!("无法创建外部终端启动脚本：{e}"))?;
    let terminal = launch_script(&path)?;
    // The script removes itself before exporting values. Also expire files
    // when the selected application never executes them (e.g. a text editor).
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
        drop(path);
    });
    Ok(terminal)
}

// Suppress intermediary console flashes. The direct PowerShell fallback
// below replaces the launcher flags because it *is* the requested terminal.
fn launcher(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    cmd.hide_console_window();
    cmd
}

#[cfg(target_os = "macos")]
fn launch_script(path: &Path) -> Result<String, String> {
    let output = launcher("/usr/bin/open")
        .arg(path)
        .output()
        .map_err(|e| format!("无法打开系统终端：{e}"))?;
    if !output.status.success() {
        return Err(format!(
            "无法打开系统终端（{}）：{}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    Ok("系统默认终端".into())
}

#[cfg(any(all(unix, not(target_os = "macos")), test))]
const LINUX_TERMINALS: &[(&str, &str)] = &[
    ("x-terminal-emulator", "-e"),
    ("gnome-terminal", "--"),
    ("konsole", "-e"),
    ("xfce4-terminal", "-x"),
    ("xterm", "-e"),
];

#[cfg(all(unix, not(target_os = "macos")))]
fn launch_script(path: &Path) -> Result<String, String> {
    for &(name, flag) in LINUX_TERMINALS {
        let Some(program) = crate::environment::find_on_path(name) else {
            continue;
        };
        if let Ok(mut child) = launcher(program).args([flag, "/bin/sh"]).arg(path).spawn() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
            return Ok(name.into());
        }
    }
    Err("无法打开系统终端，请确认已安装终端模拟器。".into())
}

#[cfg(any(windows, test))]
fn powershell_invocation(action: HermesCommand<'_>) -> String {
    let quote = |value: &str| format!("'{}'", value.replace('\'', "''"));
    std::iter::once(format!("& {}", quote(&action.shim.to_string_lossy())))
        .chain(action.args.iter().map(|arg| quote(arg)))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(any(windows, test))]
fn powershell_bootstrap(action: Option<HermesCommand<'_>>) -> String {
    // No user-controlled path in PowerShell source or in wt's ';'-delimited
    // command line. The invocation string above is only for UI display.
    let mut script = format!(
        "{}\nSet-Location -LiteralPath $env:HERMES_TERMINAL_CWD -ErrorAction Stop",
        super::POWERSHELL_UTF8
    );
    if let Some(command) = action {
        script.push_str("\n& $env:HERMES_TERMINAL_SHIM");
        for arg in command.args {
            script.push(' ');
            script.push_str(arg);
        }
    }
    script
}

#[cfg(windows)]
fn spawn(
    cwd: &Path,
    env: &BTreeMap<String, String>,
    shell: &str,
    action: Option<HermesCommand<'_>>,
) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE;

    let mut powershells: Vec<_> = ["pwsh.exe", "powershell.exe"]
        .into_iter()
        .filter_map(crate::environment::find_on_path)
        .collect();
    if powershells.is_empty() {
        powershells.push("powershell.exe".into());
    }
    if let Some(wt) = crate::environment::find_on_path("wt.exe") {
        let mut cmd = launcher(wt);
        cmd.args(["-w", "new", "new-tab", "--inheritEnvironment", "-d", "."])
            .arg(&powershells[0]);
        configure_powershell(&mut cmd, cwd, env, action);
        if cmd.spawn().is_ok() {
            return Ok("Windows Terminal".into());
        }
    }
    for exe in powershells {
        let mut cmd = launcher(&exe);
        configure_powershell(&mut cmd, cwd, env, action);
        if cmd.creation_flags(CREATE_NEW_CONSOLE).spawn().is_ok() {
            return Ok(exe
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned());
        }
    }
    Err(format!(
        "无法打开 Windows Terminal 或 PowerShell（{shell}）。"
    ))
}

#[cfg(any(windows, test))]
fn configure_powershell(
    cmd: &mut Command,
    cwd: &Path,
    env: &BTreeMap<String, String>,
    action: Option<HermesCommand<'_>>,
) {
    cmd.current_dir(cwd)
        .env_clear()
        .envs(env)
        .env("HERMES_TERMINAL_CWD", cwd)
        .args([
            "-NoLogo",
            "-NoExit",
            "-Command",
            &powershell_bootstrap(action),
        ]);
    if let Some(command) = action {
        cmd.env("HERMES_TERMINAL_SHIM", command.shim);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;

    #[test]
    fn powershell_inherits_the_tab_environment_without_interpreting_paths() {
        let cwd = Path::new(r"C:\工作区\O'Brien [$x]; $(exit 7)");
        let home = r"C:\Users\A & B\hermes-home";
        let path = r"C:\A & B\desktop-bin;C:\Windows";
        let env = BTreeMap::from([
            ("HERMES_HOME".into(), home.into()),
            ("PATH".into(), path.into()),
        ]);
        let mut cmd = Command::new("pwsh.exe");
        cmd.env("UNLISTED_TEST_VALUE", "sentinel");
        configure_powershell(&mut cmd, cwd, &env, None);
        assert_eq!(cmd.get_current_dir(), Some(cwd));
        let vars: BTreeMap<_, _> = cmd
            .get_envs()
            .map(|(k, v)| (k.to_str().unwrap(), v.unwrap()))
            .collect();
        assert_eq!(vars["HERMES_TERMINAL_CWD"], cwd.as_os_str());
        assert_eq!(vars["HERMES_HOME"], home);
        assert_eq!(vars["PATH"], path);
        assert!(!vars.contains_key("UNLISTED_TEST_VALUE"));
        let script = cmd.get_args().last().unwrap().to_str().unwrap();
        assert!(!script.contains("O'Brien") && !script.contains("A & B"));
        assert!(script.contains("-LiteralPath $env:HERMES_TERMINAL_CWD -ErrorAction Stop"));
    }

    #[cfg(unix)]
    #[test]
    #[serial_test::serial]
    fn unix_external_shell_finds_the_managed_cli_from_an_explicit_tab_directory() {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("中文 ' $(exit 3) ");
        std::fs::create_dir(&cwd).unwrap();
        let home = dir.path().join("User's Hermes; $HOME");
        let context = TerminalContext {
            hermes_home: home.display().to_string(),
            hermes_home_base: home.display().to_string(),
            profile: "default".into(),
            api_base_url: String::new(),
        };
        let runtime = super::super::tests::test_cli(dir.path());
        let (context, resolved) = context.resolve_paths(cwd.to_str()).unwrap();
        let env = build_terminal_env(&context, Some(&runtime), "/bin/sh").unwrap();
        let script = write_script(&unix_script(&resolved, &env, "/bin/sh", None)).unwrap();
        let input = dir.path().join("input");
        std::fs::write(&input, "hermes\nexit\n").unwrap();
        let output = Command::new("/bin/sh")
            .arg(&script)
            .env_clear()
            .stdin(std::fs::File::open(input).unwrap())
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!("{}|{}", cwd.display(), home.display())
        );
    }

    #[test]
    fn only_explicit_shell_skips_hermes_and_gateway_purposes_stay_fixed() {
        let shim = Path::new("/opt/runtime/desktop-bin/hermes");
        assert_eq!(invocation(Some("shell"), Some(shim)).unwrap(), None);
        assert_eq!(invocation(Some("shell"), None).unwrap(), None);
        assert!(invocation(None, None).is_err());
        assert_eq!(
            invocation(None, Some(shim)).unwrap().unwrap().args,
            &[] as &[&str]
        );
        assert_eq!(
            invocation(Some("gatewaySetup"), Some(shim))
                .unwrap()
                .unwrap()
                .args,
            &["gateway", "setup"]
        );
        assert_eq!(
            invocation(Some("gateway_status"), Some(shim))
                .unwrap()
                .unwrap()
                .args,
            &["gateway", "status"]
        );
        assert_eq!(
            invocation(Some("$(exit 1)"), Some(shim))
                .unwrap()
                .unwrap()
                .args,
            &[] as &[&str]
        );
    }

    #[test]
    fn powershell_uses_literal_quoted_paths_and_fixed_arguments() {
        let action = HermesCommand {
            shim: Path::new("C:\\Users\\O'Hermes\\desktop-bin\\hermes.cmd"),
            args: &["gateway", "status"],
        };
        assert_eq!(
            powershell_invocation(action),
            "& 'C:\\Users\\O''Hermes\\desktop-bin\\hermes.cmd' 'gateway' 'status'"
        );
    }

    #[test]
    fn external_launch_keeps_paths_out_of_powershell_source_and_prefers_platform_defaults() {
        assert_eq!(LINUX_TERMINALS[0].0, "x-terminal-emulator");
        let shell = powershell_bootstrap(None);
        assert!(!shell.contains("TERMINAL_SHIM"));
        let action = invocation(Some("gatewayStatus"), Some(Path::new("a'; b $()"))).unwrap();
        let script = powershell_bootstrap(action);
        assert!(!script.contains("a';"));
        assert!(script.contains("& $env:HERMES_TERMINAL_SHIM gateway status"));
        assert!(script.contains("-LiteralPath"));
    }

    #[test]
    fn unix_script_quotes_cwd_shell_env_and_shim_as_literals() {
        let env_vars = BTreeMap::from([
            ("HERMES_HOME".into(), "/Users/alice/Hermes Home".into()),
            ("HERMES_PROFILE".into(), "default".into()),
            ("BAD-NAME".into(), "ignored".into()),
        ]);
        let action = HermesCommand {
            shim: Path::new("/opt/Hermes Runtime/desktop-bin/hermes"),
            args: &["gateway", "setup"],
        };
        let script = unix_script(
            Path::new("/Users/alice/Work Dir"),
            &env_vars,
            "/bin/zsh",
            Some(action),
        );
        assert!(script.starts_with("#!/bin/sh\n"));
        assert!(script.contains("cd -- '/Users/alice/Work Dir'"));
        assert!(script.contains("export HERMES_HOME='/Users/alice/Hermes Home'"));
        assert!(script.contains("export HERMES_PROFILE='default'"));
        assert!(!script.contains("BAD-NAME"));
        assert!(script.contains("'/opt/Hermes Runtime/desktop-bin/hermes' 'gateway' 'setup'"));
        assert!(script.contains("exec '/bin/zsh' -i"));
    }

    #[cfg(unix)]
    #[test]
    #[serial_test::serial]
    fn command_file_is_private_self_removing_and_preserves_literal_values() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().join("mix ' \" $(exit 4) 中文");
        std::fs::create_dir(&cwd).unwrap();
        let value = "'$(exit 5)\n$HOME; \"x\"";
        let vars = BTreeMap::from([("HERMES_PROFILE".into(), value.into())]);
        let script = unix_script(&cwd, &vars, "/bin/sh", None);
        assert!(!script.contains("desktop-bin/hermes"));
        let path = write_script(&script).unwrap();
        assert_eq!(path.extension().unwrap(), "command");
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o700
        );
        let mut child = std::process::Command::new("/bin/sh")
            .arg(&path)
            .env_clear()
            .env("HOME", dir.path())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        use std::io::Write;
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"printf '%s|%s' \"$PWD\" \"$HERMES_PROFILE\"\nexit\n")
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            format!("{}|{value}", cwd.display())
        );
        assert!(!path.exists());
    }
}
