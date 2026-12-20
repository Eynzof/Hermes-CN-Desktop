//! Keep helper console programs from flashing a CMD window on Windows.
//!
//! The desktop shell is a GUI-subsystem process with no console of its own.
//! When it spawns a console-subsystem program (`tasklist`, `taskkill`,
//! `powershell`, `git`, `wsl.exe`, `node --version`, the runtime's
//! `dashboard --help` smoke …) without `CREATE_NO_WINDOW`, Windows allocates
//! a fresh, *visible* console for the child — users see a black window flash
//! up and disappear. Every such spawn must go through `hide_console_window()`.
//!
//! Never combine `CREATE_NO_WINDOW` with `DETACHED_PROCESS`: MSDN states the
//! no-window bit is ignored together with `DETACHED_PROCESS`, and a detached
//! child has no console at all, so every console program *it* spawns pops a
//! window of its own.

/// `CREATE_NO_WINDOW` process-creation flag.
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// `CREATE_NEW_PROCESS_GROUP` process-creation flag.
pub const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
/// `DETACHED_PROCESS` — listed only so tests can assert it is never used.
pub const DETACHED_PROCESS: u32 = 0x0000_0008;

/// Run the child with a hidden console instead of a visible one.
/// No-op outside Windows.
pub trait HideConsoleWindow {
    fn hide_console_window(&mut self) -> &mut Self;
}

impl HideConsoleWindow for std::process::Command {
    fn hide_console_window(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            self.creation_flags(CREATE_NO_WINDOW);
        }
        self
    }
}

impl HideConsoleWindow for tokio::process::Command {
    fn hide_console_window(&mut self) -> &mut Self {
        #[cfg(windows)]
        {
            self.creation_flags(CREATE_NO_WINDOW);
        }
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_window_flag_value_matches_win32() {
        assert_eq!(CREATE_NO_WINDOW, 0x0800_0000);
        assert_eq!(CREATE_NO_WINDOW & DETACHED_PROCESS, 0);
    }

    #[test]
    fn hide_console_window_is_chainable() {
        let mut std_cmd = std::process::Command::new("hermes-nonexistent");
        std_cmd.hide_console_window().arg("--version");
        let mut tokio_cmd = tokio::process::Command::new("hermes-nonexistent");
        tokio_cmd.hide_console_window().arg("--version");
    }

    /// Guard: every `Command::new` in the desktop shell that can run on
    /// Windows must hide its console (or be on the explicit allow-list of
    /// GUI programs / intentionally visible terminals / non-Windows code).
    #[test]
    fn every_windows_spawn_hides_its_console() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        // file suffix, needle on the `Command::new` line — reason
        let allowed: &[(&str, &str)] = &[
            ("commands/terminal.rs", "\"powershell.exe\""), // user-visible external terminal, on purpose
            ("commands/terminal.rs", "\"osascript\""),      // macOS only
            ("commands/app_update.rs", "(&helper)"),        // GUI desktop exe
            ("commands/app_update.rs", "(&installer)"),     // NSIS GUI installer
            ("commands/app_update.rs", "(&app_exe)"),       // GUI desktop exe
            ("coding_agents.rs", "\"security\""),           // macOS only
            ("process/gateway.rs", "\"ps\""),               // unix only
            ("gateway_watchdog.rs", "\"/bin/launchctl\""),  // macOS only
            ("path_resolver.rs", "(program)"),              // unix login-shell probe
            ("process/dashboard.rs", "(&program)"), // flags set further down (CREATE_NO_WINDOW)
            ("commands/im_onboarding.rs", "(&record.executable_path)"), // flags set further down
            ("commands/kanban_attachments.rs", "(\"open\")"), // macOS only (Finder reveal)
            ("commands/kanban_attachments.rs", "(\"explorer.exe\")"), // GUI program
        ];
        let mut offenders = Vec::new();
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().and_then(|e| e.to_str()) != Some("rs") {
                    continue;
                }
                let rel = path
                    .strip_prefix(&root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if rel == "win_console.rs" {
                    continue;
                }
                let text = std::fs::read_to_string(&path).unwrap();
                // Only production code: stop at the first unit-test module.
                let prod = text.split("#[cfg(test)]\nmod ").next().unwrap_or(&text);
                let lines: Vec<&str> = prod.lines().collect();
                for (i, line) in lines.iter().enumerate() {
                    if !line.contains("Command::new(") {
                        continue;
                    }
                    if allowed
                        .iter()
                        .any(|(f, n)| rel.ends_with(f) && line.contains(n))
                    {
                        continue;
                    }
                    let window = lines[i..lines.len().min(i + 40)].join("\n");
                    if window.contains("hide_console_window()")
                        || window.contains("CREATE_NO_WINDOW")
                    {
                        continue;
                    }
                    offenders.push(format!("{rel}:{}: {}", i + 1, line.trim()));
                }
                for (i, line) in lines.iter().enumerate() {
                    if line.contains("DETACHED_PROCESS") && line.contains("creation_flags") {
                        offenders.push(format!(
                            "{rel}:{}: DETACHED_PROCESS disables CREATE_NO_WINDOW",
                            i + 1
                        ));
                    }
                }
            }
        }
        assert!(
            offenders.is_empty(),
            "Windows spawns that would flash a console window:\n{}",
            offenders.join("\n")
        );
    }
}
