use super::*;
use crate::bootstrap::acquire_or_attach_for_switch;
use crate::desktop_control::GuideState;

#[tokio::test]
#[serial]
async fn explicit_switch_allows_preparation_only_for_ordinary_offline_intent() {
    let f = Fixture::new();
    let prepared = || async {
        acquire_or_attach_for_switch(None, false, || async { Err("prepared".into()) })
            .await
            .err()
            .as_deref()
            == Some("prepared")
    };
    for intent in [
        ManagedRuntimeDesiredState::Stopped,
        ManagedRuntimeDesiredState::Uninstalled,
    ] {
        desktop_control::set_managed_runtime_desired_state(intent).unwrap();
        assert!(prepared().await, "{intent:?}");
        assert_eq!(
            desktop_control::read().managed_runtime_desired_state,
            intent
        );
    }
    f.stop(false).await.unwrap();
    assert!(!prepared().await);
    desktop_control::begin_recovery().unwrap();
    assert!(!prepared().await);
    desktop_control::confirm_recovery_stop(true).unwrap();
    assert!(!prepared().await);
    desktop_control::commit_policy().unwrap();
    fs::remove_dir(&f.first).unwrap();
    assert!(!prepared().await);
}

#[tokio::test]
#[serial]
async fn explicit_switch_and_boot_reject_recovery_even_with_stale_running_intent() {
    let _f = Fixture::new();
    // Model an inconsistent control file with an old Running value.
    desktop_control::commit_policy().unwrap();
    desktop_control::confirm_recovery_stop(false).unwrap();
    let forbidden = || async { panic!("recovery marker must override Running") };
    assert!(crate::bootstrap::acquire_or_attach(None, false, forbidden)
        .await
        .is_err());
    assert!(acquire_or_attach_for_switch(None, false, forbidden)
        .await
        .is_err());
}

#[tokio::test]
#[serial]
async fn synchronous_listener_can_reenter_after_all_guards_drop() {
    let f = Fixture::new();
    let notified = std::sync::atomic::AtomicBool::new(false);
    let mut change = Change::begin(&f.state).await.unwrap();
    change.stop(None).await.unwrap();
    change.notify.0 = Some(Box::new(|| {
        let _guard = restart::RestartGuard::try_begin(&f.state).unwrap().unwrap();
        let _update = UpdateOperation::begin().unwrap();
        let _policy = PolicyUpdate::begin().unwrap();
        let file =
            fs::File::open(runtime::managed_host_state_dir().join("lifecycle.lock")).unwrap();
        fs2::FileExt::try_lock_exclusive(&file).unwrap();
        notified.store(true, std::sync::atomic::Ordering::SeqCst);
    }));
    drop(change);
    assert!(notified.load(std::sync::atomic::Ordering::SeqCst));
}

#[tokio::test]
#[serial]
async fn audit_recovery_during_guide() {
    let f = Fixture::new();
    desktop_control::set_guide_state(GuideState::Pending).unwrap();
    f.stop(true).await.unwrap();
    let state = desktop_control::initialize().unwrap();
    assert_eq!(state.guide_state, GuideState::Pending);
    assert!(!desktop_control::should_start_managed_runtime(&state));
    assert!(crate::bootstrap::acquire_or_attach(None, false, || async {
        panic!("offline bootstrap must not prepare a runtime")
    })
    .await
    .is_err());
    f.assert_stopped(1);
}

#[tokio::test]
#[serial]
async fn guide_writes_cannot_resurrect_pending_or_stopped_intent() {
    let f = Fixture::new();
    // A leftover fixed-name temp file must not interfere with atomic writes.
    fs::create_dir(desktop_control::control_path().with_extension("json.tmp")).unwrap();
    for _ in 0..8 {
        desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Running)
            .unwrap();
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            scope.spawn(|| {
                barrier.wait();
                desktop_control::set_guide_state(GuideState::Pending).unwrap();
            });
            barrier.wait();
            desktop_control::begin_recovery().unwrap();
            desktop_control::confirm_recovery_stop(false).unwrap();
        });
        let control = desktop_control::initialize().unwrap();
        assert_eq!(control.guide_state, GuideState::Pending);
        assert_eq!(
            control.managed_runtime_desired_state,
            ManagedRuntimeDesiredState::Stopped
        );
    }
    f.stop(false).await.unwrap();
    desktop_control::confirm_recovery_stop(true).unwrap();
    desktop_control::set_guide_state(GuideState::Completed).unwrap();
    assert!(desktop_control::require_committed_policy().is_err());
    assert!(desktop_control::set_managed_runtime_desired_state(
        ManagedRuntimeDesiredState::Running
    )
    .is_err());
    f.assert_stopped(1);
}

#[tokio::test]
#[serial]
async fn audit_race_pending_boot() {
    let f = Fixture::new();
    desktop_control::set_guide_state(GuideState::Completed).unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    let mut queued = Box::pin(crate::bootstrap::acquire_or_attach(None, false, || async {
        panic!("a queued boot bypassed recovery")
    }));
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), &mut queued)
            .await
            .is_err()
    );
    desktop_control::begin_recovery().unwrap();
    desktop_control::confirm_recovery_stop(false).unwrap();
    drop(lock);
    assert!(queued.await.is_err());
    assert_eq!(
        desktop_control::read().managed_runtime_desired_state,
        ManagedRuntimeDesiredState::Stopped
    );
    assert!(!f.base.join("gateway.lock").exists());
}

#[tokio::test]
#[serial]
async fn audit_missing_required_before_restart() {
    let f = Fixture::new();
    let program = runtime::runtime_root().join("versions/test/probe");
    fs::create_dir_all(program.parent().unwrap()).unwrap();
    fs::write(&program, "").unwrap();
    runtime::write_test_current_record(&program);
    fs::remove_dir(&f.first).unwrap();
    assert!(matches!(
        managed_gateway::validate_current().await,
        Err(AppError::InvalidRequest(_))
    ));
    assert!(matches!(
        managed_gateway::validate_candidate(&program).await,
        Err(AppError::InvalidRequest(_))
    ));
    assert!(matches!(
        crate::commands::runtime_manager::restart_dashboard(&f.state).await,
        Err(AppError::InvalidRequest(_))
    ));
    assert!(matches!(
        managed_gateway::ensure_managed_backend().await,
        Err(AppError::InvalidRequest(_))
    ));
    f.assert_untouched();
}

#[test]
#[serial]
fn unconfigured_and_explicit_clear_have_distinct_environment_and_hash() {
    let f = Fixture::new();
    drop(managed_env::TestReset);
    let original = managed_env::LaunchEnv::acquire().unwrap();
    let legacy = original.entries.clone();
    let hash = original.hash.clone();
    drop(original);
    replace_managed_policy_dir(None).unwrap();
    let cleared = managed_env::LaunchEnv::acquire().unwrap();
    if effective(None).is_none() {
        assert_eq!(legacy.len(), 6);
        assert!(!legacy.iter().any(|(key, _)| *key == "HERMES_MANAGED_DIR"));
        assert_eq!(
            cleared.entries.last().unwrap(),
            &("HERMES_MANAGED_DIR", None)
        );
        assert_ne!(hash, cleared.hash);
        assert!(cleared
            .cli(&f.base, &f.base, &f.base)
            .iter()
            .any(|(key, value)| key == "HERMES_MANAGED_DIR" && value.is_empty()));
    } else {
        assert_eq!(legacy, cleared.entries);
        assert_eq!(hash, cleared.hash);
    }
}
