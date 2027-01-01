use super::*;
use crate::update_config::UpdateTestEnv;
use crate::win_console::HideConsoleWindow;

struct MockOwner(Child, Peer);

impl Drop for MockOwner {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

// Use a real, detached socket owner so the OS PID, birth and executable image
// checks run unmodified. A script would make the OS report its interpreter.
async fn start_owner(state: &str, filename: &str) -> MockOwner {
    let home = runtime::hermes_home_dir();
    let dir = runtime::runtime_root().join("versions/0.21.0-cn.27");
    fs::create_dir_all(&dir).unwrap();
    let exe = dir.join(filename);
    if !exe.exists() {
        fs::copy(std::env::current_exe().unwrap(), &exe).unwrap();
    }
    let mut cmd = Command::new(exe);
    cmd.hide_console_window()
        .args([
            "--exact",
            "process::managed_gateway::tests::persistent::mock_core",
        ])
        .env("HERMES_TEST_CORE_HOME", &home)
        .env("HERMES_TEST_UNUSABLE", state)
        .env_remove("HERMES_YOLO_MODE")
        .stdout(Stdio::null());
    let child = spawn_detached(&mut cmd).unwrap();
    let pid = child.id();
    tokio::time::timeout(Duration::from_secs(5), async {
        while !home.join("calls").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    MockOwner(child, Peer::read(pid).unwrap())
}

#[tokio::test]
#[serial]
async fn legacy_owner_is_replaced_only_after_bundle_validation_and_boot_prepares() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let mut old = runtime::read_current_record().unwrap();
    let program = fs::read(&old.executable_path).unwrap();
    let owner = start_owner("legacy", &runtime::runtime_binary_names()[0]).await;
    old.runtime_version = "0.21.0-cn.27".into();
    old.executable_path = owner.1.executable_path.display().to_string();
    old.path = owner
        .1
        .executable_path
        .parent()
        .unwrap()
        .display()
        .to_string();
    lifecycle::write_record(Path::new(&runtime::current_record_path_display()), &old).unwrap();
    let resources = runtime::runtime_root().join("resources");
    let key = "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM";
    {
        let lock = LifecycleLock::acquire().await.unwrap();
        assert!(lock.ready().await.is_err());
        assert!(attach_for_boot(&lock, None, false).await.is_err());
        // A successful smoke test alone is insufficient. This program
        // passes gateway --help but lacks the required ticket capabilities.
        let incompatible = resources.join("old-cli");
        fs::create_dir_all(&resources).unwrap();
        write_mock_cli(&incompatible, false);
        let (_, pem) = runtime::write_test_bundle(&resources, &fs::read(incompatible).unwrap());
        let _bad = UpdateTestEnv::set(key, pem);
        assert!(matches!(
            attach_for_boot(&lock, Some(&resources), true).await,
            Err(AppError::RuntimeSmokeFailed(_))
        ));
        assert!(owner.1.verify());
        assert!(!fs::read_to_string(lock.home.join("calls"))
            .unwrap()
            .contains("pause-for-update"));
    }
    let (target, pem) = runtime::write_test_bundle(&resources, &program);
    let _key = UpdateTestEnv::set(key, pem);
    let prepared = std::sync::atomic::AtomicBool::new(false);
    let backend = crate::bootstrap::acquire_or_attach(Some(&resources), true, || async {
        assert!(owner.1.exited());
        prepared.store(true, Ordering::SeqCst);
        let install = runtime::install_bundled_runtime_if_needed(Some(&resources)).await;
        assert!(install.ok, "{:?}", install.error);
        Ok(())
    })
    .await
    .unwrap();
    assert!(prepared.load(Ordering::SeqCst));
    assert_ne!(backend.handle.attached_pid, Some(owner.1.pid));
    assert_eq!(
        runtime::read_current_record().unwrap().runtime_version,
        target.runtime_version
    );
    assert_eq!(
        fs::read_to_string(runtime::hermes_home_dir().join("spawns")).unwrap(),
        "run\n"
    );
}

#[tokio::test]
#[serial]
async fn failed_owner_can_restart_from_a_valid_current_install() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let owner = start_owner("failed", &runtime::runtime_binary_names()[0]).await;
    let lock = LifecycleLock::acquire().await.unwrap();
    assert!(discover_for_drain(&lock).await.is_err());
    assert!(owner.1.verify());
    assert!(attach_for_boot(&lock, None, false).await.unwrap().is_none());
    assert!(owner.1.exited());
    lock.confirm_stopped().await.unwrap();
}

#[tokio::test]
#[serial]
async fn unrelated_image_inside_versions_is_never_stopped() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let owner = start_owner("legacy", "unrelated-helper").await;
    let lock = LifecycleLock::acquire().await.unwrap();
    assert!(attach_for_boot(&lock, None, true).await.is_err());
    assert!(owner.1.verify());
    assert!(!fs::read_to_string(lock.home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
}

#[tokio::test]
#[serial]
async fn external_watchdog_relaunch_reports_the_new_peer_and_stops_only_once() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let name = &runtime::runtime_binary_names()[0];
    let first = start_owner("legacy", name).await;
    let lock = LifecycleLock::acquire().await.unwrap();
    let watchdog = async {
        while !first.1.exited() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let _ = fs::remove_file(lock.home.join("gateway.sock"));
        fs::remove_file(lock.home.join("calls")).unwrap();
        start_owner("legacy", name).await
    };
    let (result, second) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(attach_for_boot(&lock, None, true), watchdog)
    })
    .await
    .unwrap();
    let err = result
        .err()
        .expect("a competing owner prevents publication");
    assert!(matches!(err, AppError::DashboardStartup(_)), "{err}");
    let hint = err.to_string();
    assert!(hint.contains("守护") && hint.contains("计划任务"), "{hint}");
    assert!(hint.contains(&second.1.pid.to_string()), "{hint}");
    assert!(
        hint.contains(&*second.1.executable_path.to_string_lossy()),
        "{hint}"
    );
    assert!(second.1.verify());
}

#[tokio::test]
#[serial]
async fn missing_pause_ack_rechecks_the_managed_peer_before_sigterm() {
    use std::os::unix::process::ExitStatusExt;
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let mut owner = start_owner("legacy", &runtime::runtime_binary_names()[0]).await;
    let lock = LifecycleLock::acquire().await.unwrap();
    fs::write(lock.home.join("lost-ack"), "").unwrap();
    assert!(attach_for_boot(&lock, None, true).await.unwrap().is_none());
    assert_eq!(owner.0.wait().unwrap().signal(), Some(libc::SIGTERM));
    let calls = fs::read_to_string(lock.home.join("calls")).unwrap();
    assert!(
        calls.contains("pause-for-update false\nidentify false"),
        "{calls}"
    );
    lock.confirm_stopped().await.unwrap();
}

#[tokio::test]
#[serial]
async fn another_owner_winning_during_validation_is_never_stopped() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let lock = LifecycleLock::acquire().await.unwrap();
    let name = &runtime::runtime_binary_names()[0];
    let first = start_owner("legacy", name).await;
    let cli = PathBuf::from(runtime::read_current_record().unwrap().executable_path);
    fs::write(cli.with_extension("gate"), "").unwrap();
    let change_peer = async {
        while !cli.with_extension("probing").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        drop(first);
        fs::remove_file(lock.home.join("gateway.sock")).unwrap();
        fs::remove_file(lock.home.join("calls")).unwrap();
        let second = start_owner("legacy", name).await;
        fs::remove_file(cli.with_extension("gate")).unwrap();
        second
    };
    let (result, second) = tokio::time::timeout(Duration::from_secs(8), async {
        tokio::join!(attach_for_boot(&lock, None, true), change_peer)
    })
    .await
    .unwrap();
    assert!(result.is_err());
    assert!(second.1.verify());
    assert!(!fs::read_to_string(lock.home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
}
