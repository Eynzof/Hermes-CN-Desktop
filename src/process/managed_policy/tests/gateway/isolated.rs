mod guards;
use super::*;
use crate::bootstrap::{acquire_or_attach, publish_managed_boot, publish_managed_switch};
use crate::process::managed_env::{
    current_managed_gateway_scope, replace_managed_gateway_scope, ManagedGatewayScope::*,
};

fn root(name: &str, origin: &str) -> PathBuf {
    let home = runtime::runtime_root().join(name);
    fs::create_dir(&home).unwrap();
    fs::write(home.join("origin"), origin).unwrap();
    home
}

fn owner() -> serde_json::Value {
    let path = runtime::managed_host_state_dir().join("managed-gateway-owner.json");
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn check_env(home: &Path, policy: &Path, local: &str, launches: usize) {
    let shared = home == runtime::hermes_home_dir();
    let actual = fs::read_to_string(home.join("launch-env")).unwrap();
    let expected = format!(
        "{}|{}|{}|{}|{}|{}\n",
        home.display(),
        u8::from(shared),
        effective(Some(policy)).unwrap().display(),
        if shared { "marker" } else { "unset" },
        local,
        runtime::gateway_runtime_dir().display()
    );
    assert_eq!(actual, expected.repeat(launches));
    let record = owner();
    if shared {
        assert!(record.get("isolated_home").is_none());
    } else {
        assert_eq!(record["isolated_home"]["resolved"], json!(home));
        assert!(record["isolated_home"]["file"].is_array());
    }
}

fn check_state(f: &Fixture, home: &Path, profile: &str, generations: (u64, u64)) -> Peer {
    let inner = f.state.inner.lock().unwrap();
    assert_eq!(inner.current_profile, profile);
    assert_eq!(Path::new(&inner.hermes_home_base), home);
    assert_eq!(
        Path::new(&inner.hermes_home),
        profiles::profile_hermes_home(home.to_str().unwrap(), profile)
    );
    assert_eq!(
        (inner.profile_generation, inner.backend_generation),
        generations
    );
    let handle = inner.dashboard_handle.as_ref().unwrap();
    let meta = handle.managed_gateway.as_ref().unwrap();
    assert_eq!(meta.gateway_home, home);
    assert_eq!(meta.host_state_dir, runtime::managed_host_state_dir());
    assert_eq!(handle.attached_pid, Some(meta.peer.pid));
    assert!(meta.peer.verify());
    meta.peer.clone()
}

async fn switch(f: &Fixture, scope: ManagedGatewayScope, profile: &str, policy: &Path) {
    let result = relaunch_managed_gateway_with_scope(
        &f.state,
        None,
        scope.clone(),
        profile,
        Some(policy.to_owned()),
    )
    .await
    .unwrap();
    assert_eq!(current_managed_gateway_scope(), scope);
    assert_eq!(result.profile_name, profile);
    assert_eq!(
        result.hermes_home,
        f.state.inner.lock().unwrap().hermes_home
    );
}

async fn refuse_other_target(f: &Fixture, scope: ManagedGatewayScope, peer: &Peer) {
    replace_managed_gateway_scope(scope, Some(f.first.clone())).unwrap();
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert!(
        acquire_or_attach(None, false, || async { panic!("no install") })
            .await
            .is_err()
    );
    assert!(
        acquire_or_attach_for_switch(None, false, || async { panic!("no switch") })
            .await
            .is_err()
    );
    assert!(peer.verify());
    assert_eq!(owner()["peer"]["pid"], peer.pid);
}

#[tokio::test]
#[serial]
async fn shared_to_a_to_b_to_shared_never_adopts_or_overlaps_another_scope() {
    let f = Fixture::new();
    install(&f, URL);
    fs::write(f.base.join(".env"), "HERMES_TEST_SHARED_SECRET=marker\n").unwrap();
    let a = root("a", URL);
    let b = root("b", URL);
    fs::write(
        a.join(".env"),
        "HERMES_TEST_LOCAL_KEY=alpha\nGATEWAY_MULTIPLEX_PROFILES=1\n",
    )
    .unwrap();
    let shared = managed_gateway::ensure_managed_backend().await.unwrap();
    let shared = shared.handle.managed_gateway.unwrap().peer;
    check_env(&f.base, &f.first, "unset", 1);
    let hash = owner_hash();
    refuse_other_target(&f, Isolated(a.clone()), &shared).await;
    assert!(!a.join("launcher").exists());
    fs::write(a.join("previous"), shared.pid.to_string()).unwrap();
    switch(&f, Isolated(a.clone()), "default", &f.first).await;
    assert!(shared.exited());
    let first = check_state(&f, &a, "default", (1, 2));
    check_env(&a, &f.first, "alpha", 1);
    // Policy and bundled resources are identical. The scope alone separates
    // the launch records, including when the machine policy wins.
    assert_eq!(owner_hash(), hash);
    refuse_other_target(&f, Shared, &first).await;
    refuse_other_target(&f, Isolated(b.clone()), &first).await;
    assert!(!b.join("launcher").exists());
    fs::write(b.join("previous"), first.pid.to_string()).unwrap();
    switch(&f, Isolated(b.clone()), "default", &f.second).await;
    assert!(first.exited());
    let second = check_state(&f, &b, "default", (2, 4));
    check_env(&b, &f.second, "unset", 1);
    assert!(profiles::switch_active_profile(&f.state, "work")
        .await
        .is_err());
    assert!(profiles::require_named_profiles(&f.state.inner.lock().unwrap()).is_err());
    assert!(
        relaunch_managed_gateway_with_policy(&f.state, None, "work", None)
            .await
            .is_err()
    );
    fs::write(f.base.join("previous"), second.pid.to_string()).unwrap();
    switch(&f, Shared, "work", &f.first).await;
    assert!(second.exited());
    let last = check_state(&f, &f.base, "work", (3, 6));
    check_env(&f.base, &f.first, "unset", 2);
    assert_eq!(owner_hash(), hash);
    f.stop(true).await.unwrap();
    assert!(last.exited());
}

#[tokio::test]
#[serial]
async fn boot_switch_restart_update_and_rollback_stay_on_the_registered_root() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let previous = runtime::runtime_root().join("versions/1.0.3-cn.16/hermes-agent-cn-runtime");
    fs::create_dir_all(previous.parent().unwrap()).unwrap();
    fs::copy(&cli, &previous).unwrap();
    runtime::write_test_current_record(&previous);
    let (update, _key) = round3::signed_update(&fs::read_to_string(cli).unwrap());
    let a = root("a", URL);
    fs::write(f.base.join(".env"), "HERMES_TEST_SHARED_SECRET=marker\n").unwrap();
    fs::write(f.base.join("active_profile"), "work").unwrap();
    fs::write(a.join("active_profile"), "ignored").unwrap();
    replace_managed_gateway_scope(Isolated(a.clone()), Some(f.first.clone())).unwrap();
    let backend = acquire_or_attach(None, false, || async { Ok(()) })
        .await
        .unwrap();
    publish_managed_boot(&f.state, backend).await.unwrap();
    let original = check_state(&f, &a, "default", (1, 1));
    check_env(&a, &f.first, "unset", 1);
    let attached = acquire_or_attach_for_switch(None, false, || async { panic!("must attach") })
        .await
        .unwrap();
    publish_managed_switch(&f.state, attached).await.unwrap();
    assert_eq!(original, check_state(&f, &a, "default", (1, 3)));
    runtime_manager::restart_dashboard(&f.state).await.unwrap();
    assert!(original.exited());
    let mut previous = check_state(&f, &a, "default", (1, 5));
    for (i, manifest) in [Some(update), None].into_iter().enumerate() {
        let lock = LifecycleLock::acquire().await.unwrap();
        let env = managed_env::LaunchEnv::acquire().unwrap();
        let replacement = match manifest {
            Some(manifest) => runtime_manager::Replacement::Install(
                env.stage(runtime::stage_update(Some(manifest), false))
                    .await
                    .unwrap(),
            ),
            None => runtime_manager::Replacement::Rollback(
                env.stage(runtime::stage_rollback()).await.unwrap(),
            ),
        };
        let result =
            runtime_manager::replace_runtime_with(&f.state, &lock, replacement, true, &env)
                .await
                .unwrap();
        assert!(result.ok, "{:?}", result.error);
        assert_eq!(
            owner()["runtime_version"],
            ["1.0.3-cn.17", "1.0.3-cn.16"][i]
        );
        assert!(previous.exited());
        previous = check_state(&f, &a, "default", (1, 7 + 2 * i as u64));
        check_env(&a, &f.first, "unset", i + 3);
    }
    relaunch_managed_gateway_with_policy(&f.state, None, "default", Some(f.first.clone()))
        .await
        .unwrap();
    check_state(&f, &a, "default", (2, 11));
    check_env(&a, &f.first, "unset", 5);
    assert!(!f.base.join("launcher").exists());
    assert_eq!(
        fs::read_to_string(f.base.join("active_profile")).unwrap(),
        "work"
    );
    f.stop(true).await.unwrap();
}

#[tokio::test]
#[serial]
async fn cold_recovery_discovers_a_detached_busy_isolated_owner() {
    let server = MockServer::start().await;
    let f = Fixture::new();
    install(&f, &server.uri());
    let a = root("a", &server.uri());
    switch(&f, Isolated(a.clone()), "default", &f.first).await;
    let peer = check_state(&f, &a, "default", (1, 2));
    fs::write(a.join("busy"), "").unwrap();
    restart::detach_dashboard(&f.state).unwrap();
    drop(managed_env::TestReset);
    let cold = AppState::new();
    assert!(desktop_control::observe_runtime(true, false).running);
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert!(!f.base.join("launcher").exists());
    Mock::given(path("/api/plugins/kanban/dispatch/freeze"))
        .respond_with(
            ResponseTemplate::new(200)
                .set_body_json(json!({"frozen":true,"drained":false,"in_flight":1})),
        )
        .mount(&server)
        .await;
    assert!(stop_managed_gateway_for_recovery(&cold, None, true)
        .await
        .is_err());
    assert!(peer.verify());
    assert!(desktop_control::observe_runtime(true, false).running);
    server.reset().await;
    stop_managed_gateway_for_recovery(&cold, None, true)
        .await
        .unwrap();
    assert!(peer.exited());
    assert!(fs::read_to_string(a.join("calls"))
        .unwrap()
        .contains("pause-for-update true"));
    assert!(!desktop_control::observe_runtime(true, false).running);
    assert!(!runtime::managed_host_state_dir()
        .join("isolated-gateway-home.json")
        .exists());
}

#[tokio::test]
#[serial]
async fn cancelled_isolated_launch_reaps_before_unlock_and_blocks_ordinary_start() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    fs::write(a.join("before-bind"), "").unwrap();
    let mut change = Box::pin(relaunch_managed_gateway_with_scope(
        &f.state,
        None,
        Isolated(a.clone()),
        "default",
        Some(f.second.clone()),
    ));
    at_barrier(&mut change, &a.join("policies")).await;
    let pid = fs::read_to_string(a.join("launcher"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    let peer = Peer::read(pid).unwrap();
    let file = fs::File::open(runtime::managed_host_state_dir().join("lifecycle.lock")).unwrap();
    assert!(fs2::FileExt::try_lock_exclusive(&file).is_err());
    assert!(replace_managed_gateway_scope(Shared, None).is_err());
    drop(change);
    fs2::FileExt::try_lock_exclusive(&file).unwrap();
    assert!(peer.exited());
    drop(file);
    fs::remove_file(a.join("before-bind")).unwrap();
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert!(runtime_manager::restart_dashboard(&f.state).await.is_err());
    assert!(
        acquire_or_attach_for_switch(None, false, || async { panic!("pending switch") })
            .await
            .is_err()
    );
    f.stop(false).await.unwrap();
    assert!(desktop_control::require_committed_policy().is_err());
    assert!(!f.base.join("launcher").exists());
    assert_eq!(
        fs::read_to_string(a.join("policies"))
            .unwrap()
            .lines()
            .count(),
        1
    );
    switch(&f, Isolated(a.clone()), "default", &f.second).await;
    check_state(&f, &a, "default", (1, 4));
    f.stop(true).await.unwrap();
}

#[tokio::test]
#[serial]
async fn replaced_or_missing_root_and_policy_prevent_probe_and_drain() {
    let f = Fixture::new();
    let cli = install(&f, URL);
    let a = root("a", URL);
    switch(&f, Isolated(a.clone()), "default", &f.first).await;
    let peer = check_state(&f, &a, "default", (1, 2));
    let before = fs::read(cli.with_extension("probes")).unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    for original in [&f.first, &a] {
        let old = original.with_extension("old");
        fs::rename(original, &old).unwrap();
        assert!(managed_gateway::ensure_locked(&lock).await.is_err());
        assert!(!original.exists());
        fs::create_dir(original).unwrap();
        for candidate in [
            runtime_manager::Replacement::Rollback(runtime::read_current_record().unwrap()),
            runtime_manager::Replacement::LocalSource(runtime::read_current_record().unwrap()),
        ] {
            assert!(
                runtime_manager::replace_runtime(&f.state, &lock, candidate, true)
                    .await
                    .is_err()
            );
        }
        assert!(restart::drain_detached(&f.state, &lock).await.is_err());
        fs::remove_dir(original).unwrap();
        fs::rename(old, original).unwrap();
    }
    drop(lock);
    assert!(peer.verify());
    assert_eq!(before, fs::read(cli.with_extension("probes")).unwrap());
    assert!(!fs::read_to_string(a.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    fs::write(desktop_control::control_path(), "{").unwrap();
    assert!(runtime_manager::restart_dashboard(&f.state).await.is_err());
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert_eq!(peer, check_state(&f, &a, "default", (1, 2)));
    f.stop(true).await.unwrap();
    assert!(peer.exited());
}

#[tokio::test]
#[serial]
async fn boot_publication_checks_same_directory_identity_and_reaps_a_rejected_child() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    replace_managed_gateway_scope(Isolated(a.clone()), Some(f.first.clone())).unwrap();
    let backend = acquire_or_attach(None, false, || async { Ok(()) })
        .await
        .unwrap();
    let peer = backend
        .handle
        .managed_gateway
        .as_ref()
        .unwrap()
        .peer
        .clone();
    let old = a.with_extension("old");
    fs::rename(&a, &old).unwrap();
    fs::create_dir(&a).unwrap();
    assert!(publish_managed_boot(&f.state, backend).await.is_err());
    assert!(peer.exited());
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    fs::remove_dir(&a).unwrap();
    fs::rename(old, &a).unwrap();
    f.stop(true).await.unwrap();
    assert!(!f.base.join("launcher").exists());
}

#[tokio::test]
#[serial]
async fn missing_or_changed_isolated_proof_never_allows_adoption() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    switch(&f, Isolated(a.clone()), "default", &f.first).await;
    let peer = check_state(&f, &a, "default", (1, 2));
    let proof = owner();
    let path = runtime::managed_host_state_dir().join("managed-gateway-owner.json");
    let attached = managed_gateway::ensure_managed_backend().await.unwrap();
    fs::remove_file(&path).unwrap();
    assert!(publish_managed_boot(&f.state, attached).await.is_err());
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    // A fresh desktop has neither a registration nor an in-memory handle.
    // The pre-spawn locator still prevents a second launch in the shared home.
    drop(managed_env::TestReset);
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    assert!(!f.base.join("launcher").exists());
    replace_managed_gateway_scope(Isolated(a.clone()), Some(f.first.clone())).unwrap();
    let mut wrong = proof.clone();
    wrong.as_object_mut().unwrap().remove("isolated_home");
    lifecycle::write_record(&path, &wrong).unwrap();
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    wrong = proof.clone();
    wrong["isolated_home"]["file"] = json!([0, 0]);
    lifecycle::write_record(&path, &wrong).unwrap();
    assert!(managed_gateway::ensure_managed_backend().await.is_err());
    lifecycle::write_record(&path, &proof).unwrap();
    assert_eq!(peer, check_state(&f, &a, "default", (1, 2)));
    f.stop(true).await.unwrap();
}

#[tokio::test]
#[serial]
async fn replaced_target_while_finding_a_detached_owner_never_sends_pause() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    let backend = managed_gateway::ensure_managed_backend().await.unwrap();
    let peer = backend.handle.managed_gateway.unwrap().peer;
    // Keep the old owner alive and locked while discovery awaits its socket.
    let socket = f.base.join("gateway.sock");
    let delayed = f.base.join("delayed");
    fs::rename(&socket, &delayed).unwrap();
    let mut change = Box::pin(relaunch_managed_gateway_with_scope(
        &f.state,
        None,
        Isolated(a.clone()),
        "default",
        Some(f.second.clone()),
    ));
    at_barrier(&mut change, &desktop_control::control_path()).await;
    fs::rename(&a, a.with_extension("old")).unwrap();
    fs::create_dir(&a).unwrap();
    fs::rename(delayed, socket).unwrap();
    assert!(change.await.is_err());
    assert!(peer.verify());
    assert!(!fs::read_to_string(f.base.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    assert_eq!(current_managed_gateway_scope(), Shared);
    assert!(!a.join("launcher").exists());
    f.stop(true).await.unwrap();
}

#[tokio::test]
#[serial]
async fn isolated_restart_keeps_the_effective_machine_policy_pinned() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    let machine = runtime::runtime_root().join("machine");
    fs::create_dir(&machine).unwrap();
    managed_env::TEST_MACHINE_DIR
        .scope(machine.clone(), async {
            switch(&f, Isolated(a.clone()), "default", &f.first).await;
            let peer = check_state(&f, &a, "default", (1, 2));
            let old = machine.with_extension("previous");
            fs::rename(&machine, &old).unwrap();
            assert!(runtime_manager::restart_dashboard(&f.state).await.is_err());
            fs::create_dir(&machine).unwrap();
            assert!(runtime_manager::restart_dashboard(&f.state).await.is_err());
            assert!(peer.verify());
            assert!(!fs::read_to_string(a.join("calls"))
                .unwrap()
                .contains("pause-for-update"));
            fs::remove_dir(&machine).unwrap();
            fs::rename(old, &machine).unwrap();
            f.stop(true).await.unwrap();
        })
        .await;
}
