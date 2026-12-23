//! User-facing text for a child process that could not be started.

use std::ffi::OsStr;
use std::process::Command;

fn has_nul(value: &OsStr) -> bool {
    value.to_string_lossy().contains('\0')
}

/// What in `cmd` contains a NUL character. Names only: environment values can
/// be secrets.
fn nul_inputs(cmd: &Command) -> Vec<String> {
    let mut out = Vec::new();
    if has_nul(cmd.get_program()) {
        out.push("程序路径".to_string());
    }
    if cmd.get_args().any(has_nul) {
        out.push("命令行参数".to_string());
    }
    if cmd
        .get_current_dir()
        .is_some_and(|dir| has_nul(dir.as_os_str()))
    {
        out.push("工作目录".to_string());
    }
    for (key, value) in cmd.get_envs() {
        if has_nul(key) || value.is_some_and(has_nul) {
            let name = key.to_string_lossy().replace('\0', "");
            out.push(format!("环境变量 {name}"));
        }
    }
    out
}

/// Describe a failed `cmd.spawn()`. The standard library's "nul byte found in
/// provided data" does not say which input is broken; this does.
pub fn describe(cmd: &Command, err: &std::io::Error) -> String {
    let inputs = nul_inputs(cmd);
    if err.kind() != std::io::ErrorKind::InvalidInput || inputs.is_empty() {
        return err.to_string();
    }
    format!(
        "启动参数里混有空字符（\\0）：{}。请检查对应的系统设置或配置文件（修改前先备份），或导出诊断信息反馈给我们。（{err}）",
        inputs.join("、")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_broken_variable_without_its_value() {
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        cmd.arg("--list")
            .env("GOOD", "fine")
            .env("BROKEN_API_KEY", "sec\0ret");
        let err = cmd.spawn().unwrap_err();
        let text = describe(&cmd, &err);
        assert!(text.contains("环境变量 BROKEN_API_KEY"), "{text}");
        assert!(!text.contains("GOOD") && !text.contains("sec"), "{text}");
    }

    #[test]
    fn other_errors_keep_their_own_text() {
        let mut cmd = Command::new("hermes-no-such-program");
        let err = cmd.spawn().unwrap_err();
        assert_eq!(describe(&cmd, &err), err.to_string());
    }
}
