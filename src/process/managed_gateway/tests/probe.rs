use super::*;
use crate::process::gateway_control::{REQUIRED_MANAGED_CAPABILITIES, REQUIRED_TICKET_PURPOSES};
use serde_json::json;
use serial_test::serial;

#[test]
fn capability_probe_allows_cold_start_without_extending_the_total_budget() {
    assert_eq!(MANAGED_GATEWAY_PROBE_TIMEOUT, Duration::from_secs(10));
    assert_eq!(
        MANAGED_GATEWAY_PROBE_BUDGET,
        Duration::from_secs(if cfg!(windows) { 20 } else { 10 })
    );
}

#[cfg(windows)]
#[test]
fn access_denied_and_quarantine_are_not_timeouts_or_child_exit_codes() {
    for code in [5, 225, 226] {
        let error = std::io::Error::from_raw_os_error(code);
        assert!(blocked_spawn(&error));
        let hint =
            probe_failure(Path::new("hermes.exe"), GatewayControlError::Spawn(error)).to_string();
        assert!(hint.contains("隔离") && hint.contains("hermes.exe") && !hint.contains("超时"));
    }
    assert!(!blocked_spawn(&std::io::Error::from_raw_os_error(2)));
}

fn mock_probe(dir: &Path, failures: u8, managed: bool) -> PathBuf {
    let mut reply = json!({"protocol": 1, "purposes": REQUIRED_TICKET_PURPOSES});
    if managed {
        reply["managed_lifecycle_revision"] = json!(1);
        reply["managed_capabilities"] = json!(REQUIRED_MANAGED_CAPABILITIES);
    }
    #[cfg(windows)]
    let (name, script) = (
        "probe.cmd",
        format!(
            r#"@echo off
set count=0
if exist "%~dp0calls" set /p count=<"%~dp0calls"
set /a count+=1 >nul
>"%~dp0calls" echo %count%
if %count% LEQ {failures} exit /b 5
echo {reply}
exit /b 0
"#
        ),
    );
    #[cfg(unix)]
    let (name, script) = (
        "probe",
        format!(
            r#"#!/bin/sh
calls="${{0%/*}}/calls"
count=0
if [ -f "$calls" ]; then read -r count < "$calls"; fi
count=$((count+1))
echo "$count" > "$calls"
if [ "$count" -le {failures} ]; then exit 5; fi
echo '{reply}'
"#
        ),
    );
    let program = dir.join(name);
    fs::write(&program, script).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    }
    program
}

fn attempts(dir: &Path) -> u8 {
    fs::read_to_string(dir.join("calls"))
        .unwrap()
        .trim()
        .parse()
        .unwrap()
}

#[tokio::test]
#[serial]
async fn probe_retries_silent_exit_five_for_a_new_candidate() {
    let dir = tempfile::tempdir().unwrap();
    let program = mock_probe(dir.path(), 2, true);
    validate_candidate(&program).await.unwrap();
    assert_eq!(attempts(dir.path()), 3);
}

#[tokio::test]
#[serial]
async fn probe_stops_after_four_silent_failures_without_claiming_incompatibility() {
    let dir = tempfile::tempdir().unwrap();
    let program = mock_probe(dir.path(), 4, true);
    let error = probe_with(&program, &LaunchEnv::for_drain())
        .await
        .unwrap_err();
    assert_eq!(attempts(dir.path()), 4);
    assert!(matches!(error, AppError::DashboardStartup(_)), "{error}");
    let message = error.to_string();
    assert!(message.contains("占用") && message.contains("安全软件"));
    assert!(!message.contains("不兼容") && !message.contains("exited"));
}

#[tokio::test]
#[serial]
async fn probe_rejects_legacy_capabilities_on_the_first_attempt() {
    let dir = tempfile::tempdir().unwrap();
    let program = mock_probe(dir.path(), 0, false);
    let error = probe_with(&program, &LaunchEnv::for_drain())
        .await
        .unwrap_err();
    assert_eq!(attempts(dir.path()), 1);
    assert!(matches!(error, AppError::RuntimeSmokeFailed(_)), "{error}");
    assert!(error.to_string().contains("更新"));
}

#[tokio::test]
#[serial]
async fn probe_rejects_unsupported_protocol_without_retrying() {
    let dir = tempfile::tempdir().unwrap();
    let program = mock_probe(dir.path(), 0, true);
    let script = fs::read_to_string(&program).unwrap();
    fs::write(
        &program,
        script.replace(r#""protocol":1"#, r#""protocol":2"#),
    )
    .unwrap();
    let error = probe_with(&program, &LaunchEnv::for_drain())
        .await
        .unwrap_err();
    assert_eq!(attempts(dir.path()), 1);
    assert!(matches!(error, AppError::RuntimeSmokeFailed(_)), "{error}");
    assert!(error.to_string().contains("更新"));
}

#[cfg(unix)]
#[tokio::test]
#[serial]
async fn probe_handles_access_denied_and_localized_stderr_as_startup_failures() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let program = mock_probe(dir.path(), 0, true);
    fs::set_permissions(&program, fs::Permissions::from_mode(0o600)).unwrap();
    let denied = probe_with(&program, &LaunchEnv::for_drain())
        .await
        .unwrap_err();
    assert!(matches!(denied, AppError::DashboardStartup(_)));
    assert!(denied.to_string().contains("隔离"), "{denied}");
    assert!(denied.to_string().contains(&*program.to_string_lossy()));
    assert!(!denied.to_string().contains("超时"));
    // A 4096-byte tail starts inside a multibyte character.
    fs::write(
        &program,
        format!(
            "#!/bin/sh\nprintf '%s' '{}' >&2\nexit 5\n",
            "错".repeat(1500)
        ),
    )
    .unwrap();
    fs::set_permissions(&program, fs::Permissions::from_mode(0o700)).unwrap();
    let error = probe_with(&program, &LaunchEnv::for_drain())
        .await
        .unwrap_err();
    assert!(matches!(error, AppError::DashboardStartup(_)));
    assert!(!error.to_string().contains("错错"));
}

#[cfg(unix)]
#[tokio::test]
#[serial]
async fn probe_timeout_is_a_startup_failure() {
    let dir = tempfile::tempdir().unwrap();
    let program = mock_probe(dir.path(), 0, true);
    fs::write(
        &program,
        "#!/bin/sh\necho 1 >> \"$0.calls\"\nexec sleep 20\n",
    )
    .unwrap();
    let error = probe_with(&program, &LaunchEnv::for_drain())
        .await
        .unwrap_err();
    assert!(matches!(error, AppError::DashboardStartup(_)), "{error}");
    let hint = error.to_string();
    for word in ["超时", "扫描", "重试"] {
        assert!(hint.contains(word), "{hint}");
    }
    assert!(!hint.contains("隔离"));
    assert_eq!(
        fs::read_to_string(program.with_extension("calls")).unwrap(),
        "1\n"
    );
}

#[test]
fn published_runtime_revision_is_numeric() {
    for old in [
        "1.0.2-cn.99",
        "runtime-v1.0.3-cn.14",
        "1.0.3-cn.9",
        "1.0.2",
        "1.0.3-cn",
        "1.0.3-cn.invalid",
        "runtime-vdev-local-1.0.3-worktree",
        "vdev-local-1.0.3-worktree",
        "runtime-vruntime-v1.0.3-cn.15",
        "runtime-vv1.0.3-cn.15",
        "vv1.0.3-cn.15",
    ] {
        assert!(check_release(old).is_err());
    }
    for new in [
        "1.0.3-cn.15",
        "1.0.3-cn.100",
        "v1.0.3-cn.15",
        "runtime-v1.0.3-cn.15",
        "1.0.4-cn.1",
        "dev-local-1.0.3-worktree",
    ] {
        check_release(new).unwrap();
    }
}
