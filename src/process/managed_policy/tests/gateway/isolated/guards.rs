use super::*;
use crate::commands::{api_proxy, gateway, soul_store};
use tauri::Manager;

fn locator() -> PathBuf {
    runtime::managed_host_state_dir().join("isolated-gateway-home.json")
}

#[tokio::test]
#[serial]
async fn deleted_home_after_crash_does_not_block_cold_start_or_recovery() {
    for action in ["ensure", "stop", "shared", "other"] {
        let f = Fixture::new();
        install(&f, URL);
        let a = root("a", URL);
        switch(&f, Isolated(a.clone()), "default", &f.first).await;
        let peer = check_state(&f, &a, "default", (1, 2));
        assert!(peer.verify());
        // SAFETY: exact live child of this fixture.
        assert_eq!(unsafe { libc::kill(peer.pid as i32, libc::SIGKILL) }, 0);
        assert!(peer.wait(std::time::Duration::from_secs(3)));
        restart::detach_dashboard(&f.state).unwrap();
        drop(managed_env::TestReset);
        fs::remove_dir_all(&a).unwrap();
        assert!(locator().exists());
        let cold = AppState::new();
        match action {
            "ensure" => {
                managed_gateway::ensure_managed_backend().await.unwrap();
            }
            "stop" => stop_managed_gateway_for_recovery(&cold, None, true)
                .await
                .unwrap(),
            _ => {
                let target = if action == "shared" {
                    Shared
                } else {
                    Isolated(root("b", URL))
                };
                relaunch_managed_gateway_with_scope(
                    &cold,
                    None,
                    target,
                    "default",
                    Some(f.second.clone()),
                )
                .await
                .unwrap();
            }
        }
        if action == "other" {
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&fs::read(locator()).unwrap()).unwrap()
                    ["resolved"],
                json!(runtime::runtime_root().join("b"))
            );
        } else {
            assert!(!locator().exists());
        }
        assert!(!a.exists());
        stop_managed_gateway_for_recovery(&cold, None, true)
            .await
            .unwrap();
        assert!(!locator().exists());
    }
}

#[tokio::test]
#[serial]
async fn replaced_live_home_recovers_without_using_the_replacement() {
    for action in ["stop", "shared", "detached"] {
        let f = Fixture::new();
        let _reset = managed_env::TestReset;
        install(&f, URL);
        let a = root("a", URL);
        switch(&f, Isolated(a.clone()), "default", &f.first).await;
        let peer = check_state(&f, &a, "default", (1, 2));
        if action == "detached" {
            restart::detach_dashboard(&f.state).unwrap();
            drop(managed_env::TestReset);
        }
        let old = a.with_extension("moved");
        fs::rename(&a, &old).unwrap();
        fs::create_dir(&a).unwrap();
        let trap = std::os::unix::net::UnixListener::bind(a.join("gateway.sock")).unwrap();
        trap.set_nonblocking(true).unwrap();
        assert!(peer.verify());
        if action == "shared" {
            switch(&f, Shared, "default", &f.second).await;
        } else {
            f.stop(true).await.unwrap();
        }
        assert!(peer.exited());
        assert!(!locator().exists());
        assert_eq!(
            trap.accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
        assert_eq!(fs::read_dir(&a).unwrap().count(), 1);
        if action == "shared" {
            f.stop(true).await.unwrap();
        }
    }
}

#[test]
#[serial]
fn clear_policy_keeps_missing_scope_fail_closed() {
    let f = Fixture::new();
    let _reset = managed_env::TestReset;
    let a = root("a", URL);
    replace_managed_gateway_scope(Isolated(a.clone()), Some(f.first.clone())).unwrap();
    fs::remove_dir_all(&a).unwrap();
    assert_eq!(
        replace_managed_policy_dir(None).unwrap(),
        Some(f.first.clone())
    );
    assert_eq!(current_managed_gateway_scope(), Isolated(a));
    assert!(PolicySnapshot::capture().is_err());
}

#[tokio::test]
#[serial]
async fn invalid_locator_is_only_a_hint() {
    let f = Fixture::new();
    fs::create_dir_all(runtime::managed_host_state_dir()).unwrap();
    fs::write(locator(), "{").unwrap();
    f.stop(true).await.unwrap();
    assert!(!locator().exists());
}

#[test]
#[serial]
fn offline_boot_binds_and_seeds_only_the_isolated_default() {
    let f = Fixture::new();
    let a = root("a", URL);
    fs::write(a.join("active_profile"), "unused").unwrap();
    replace_managed_gateway_scope(Isolated(a.clone()), Some(f.first.clone())).unwrap();
    fs::remove_dir_all(&f.base).unwrap();
    let cold = AppState::new();
    let boot = crate::app::initialize_boot_home(&cold).unwrap();
    assert!(!f.base.exists());
    assert_eq!(boot.hermes_home_base, a);
    let inner = cold.inner.lock().unwrap();
    assert_eq!(Path::new(&inner.hermes_home), a);
    assert_eq!(Path::new(&inner.hermes_home_base), a);
    assert_eq!(inner.current_profile, "default");
    drop(inner);
    fs::create_dir(&f.base).unwrap();
    fs::write(f.base.join("active_profile"), "missing").unwrap();
    crate::app::initialize_boot_home(&cold).unwrap();
    assert_eq!(
        fs::read_to_string(f.base.join("active_profile")).unwrap(),
        "missing"
    );
    assert!(a.join("active_profile").exists());
}

#[tokio::test]
#[serial]
async fn group_start_reconciles_the_recovered_home() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    replace_managed_gateway_scope(Isolated(a.clone()), Some(f.first.clone())).unwrap();
    restart::detach_dashboard(&f.state).unwrap();
    fs::remove_dir_all(&f.base).unwrap();
    let result = gateway::start_group_gateway(&f.state).await;
    f.stop(true).await.unwrap();
    assert!(result.unwrap().handled);
    assert_eq!(
        fs::read_to_string(a.join("reconciled")).unwrap(),
        a.to_string_lossy()
    );
    assert!(!f.base.exists());
}

#[tokio::test]
#[serial]
async fn local_to_shared_invalidates_the_previous_default() {
    let f = Fixture::new();
    install(&f, URL);
    let a = root("a", URL);
    switch(&f, Isolated(a), "default", &f.first).await;
    {
        let lock = LifecycleLock::acquire().await.unwrap();
        restart::stop_current_dashboard(&f.state, &lock)
            .await
            .unwrap();
    }
    f.state.inner.lock().unwrap().connection_mode = ConnectionMode::Local;
    replace_managed_gateway_scope(Shared, None).unwrap();
    let backend = acquire_or_attach_for_switch(None, false, || async { Ok(()) })
        .await
        .unwrap();
    publish_managed_switch(&f.state, backend).await.unwrap();
    let generation = f.state.inner.lock().unwrap().profile_generation;
    f.stop(true).await.unwrap();
    assert_eq!(generation, 2);
}

struct SavedEnv(&'static str, Option<std::ffi::OsString>);
impl SavedEnv {
    fn set(name: &'static str, value: impl AsRef<std::ffi::OsStr>) -> Self {
        let old = std::env::var_os(name);
        std::env::set_var(name, value);
        Self(name, old)
    }
}
impl Drop for SavedEnv {
    fn drop(&mut self) {
        if let Some(old) = &self.1 {
            std::env::set_var(self.0, old)
        } else {
            std::env::remove_var(self.0)
        }
    }
}

#[test]
#[serial]
fn portable_root_cannot_contain_the_native_cli_home() {
    let _f = Fixture::new();
    let home = root("user", URL);
    let _home = SavedEnv::set("HOME", &home);
    assert_eq!(dirs::home_dir().unwrap(), home);
    assert!(replace_managed_gateway_scope(Isolated(home), None).is_err());
}

#[tokio::test]
#[serial]
async fn gateway_ignores_inherited_and_dotenv_profile_selectors() {
    let f = Fixture::new();
    install(&f, URL);
    let _profile = SavedEnv::set("HERMES_PROFILE", "work");
    let _name = SavedEnv::set("HERMES_PROFILE_NAME", "work");
    let a = root("a", URL);
    fs::write(
        a.join(".env"),
        "HERMES_PROFILE=work\nHERMES_PROFILE_NAME=other\nGATEWAY_MULTIPLEX_PROFILES=1\n",
    )
    .unwrap();
    switch(&f, Isolated(a.clone()), "default", &f.first).await;
    f.stop(true).await.unwrap();
    assert_eq!(
        fs::read_to_string(a.join("selectors")).unwrap(),
        "unset|unset\n"
    );
    check_env(&a, &f.first, "unset", 1);
}

fn app_at(home: &Path) -> tauri::App<tauri::test::MockRuntime> {
    let app = tauri::test::mock_app();
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home = home.display().to_string();
        inner.hermes_home_base = inner.hermes_home.clone();
        inner.api_base_url = URL.into();
    }
    app.manage(state);
    app
}

#[tokio::test]
#[serial]
async fn isolated_proxy_rejects_registry_and_selectors_before_auth() {
    let _f = Fixture::new();
    let a = root("a", URL);
    let app = app_at(&a);
    let state = app.state::<AppState>();
    let mut failures = vec![];
    for isolated in [false, true] {
        if isolated {
            replace_managed_gateway_scope(Isolated(a.clone()), None).unwrap();
        }
        for (method, path, blocked) in [
            ("POST", "/api/profiles", true),
            ("POST", "/api/profiles/import", true),
            ("PATCH", "/api/profiles/work", true),
            ("DELETE", "/api/profiles/default", true),
            ("POST", "/api/profiles/active", true),
            ("PUT", "/api/profiles/active", true),
            ("POST", "/api/%70rofiles/%69mport/", true),
            ("POST", "/api/profiles/work/sessions/x/archive", true),
            ("GET", "/api/sessions?profile=default&profile=work", true),
            (
                "GET",
                "/api/profiles/sessions/sidebar?recents_profile=work",
                true,
            ),
            ("GET", "/__hermes_cron_runs/work/job", true),
            ("GET", "/api/profiles/active", false),
            ("GET", "/api/profiles", false),
            ("GET", "/api/profiles/default/soul", false),
            ("PUT", "/api/profiles/default/soul", false),
            ("GET", "/api/sessions?profile=default", false),
            ("POST", "/api/body", true),
            ("GET", "/api/header", true),
        ] {
            let input = api_proxy::ApiRequestInput {
                allow_model_endpoint: false,
                method: Some(method.into()),
                path: path.into(),
                headers: path
                    .ends_with("/header")
                    .then(|| [("X-Hermes-Profile".into(), "work".into())].into()),
                body: path
                    .ends_with("/body")
                    .then(|| json!({"profile":"work"}).to_string()),
            };
            let out = api_proxy::api_request_from_state_for_caller(
                app.handle(),
                input,
                &state,
                api_proxy::ApiCaller::NativeDesktop,
            )
            .await;
            // This state deliberately has no authority. A permitted request
            // reaches auth, a forbidden one must stop before that point.
            if !matches!(
                (isolated && blocked, out),
                (true, Err(AppError::InvalidRequest(_))) | (false, Err(AppError::NotReady))
            ) {
                failures.push(format!("{isolated} {method} {path}"));
            }
        }
        for profile in ["work", "default"] {
            let input = api_proxy::UploadFileInput {
                session_id: "s".into(),
                name: "a.txt".into(),
                r#type: None,
                data: String::new(),
                profile: Some(profile.into()),
                kanban_task: None,
                kanban_board: None,
            };
            let out = api_proxy::upload_file(input, app.state()).await;
            if !matches!(
                (isolated && profile != "default", out),
                (true, Err(AppError::InvalidRequest(_))) | (false, Err(AppError::NotReady))
            ) {
                failures.push(format!("{isolated} upload {profile}"));
            }
        }
    }
    assert!(failures.is_empty(), "{failures:?}");
}

#[tokio::test]
#[serial]
async fn named_store_writes_cannot_poison_a_single_profile_snapshot() {
    let _f = Fixture::new();
    let _reset = managed_env::TestReset;
    let a = root("a", URL);
    replace_managed_gateway_scope(Isolated(a.clone()), None).unwrap();
    let app = app_at(&a);
    let write = |profile: &str| {
        soul_store::soul_store_write(
            app.state(),
            soul_store::SoulStoreWriteInput {
                profile: profile.into(),
                name: "draft.json".into(),
                content: "{}".into(),
            },
        )
    };
    write("default").unwrap();
    let named = write("work");
    let healthy = PolicySnapshot::capture().is_ok();
    assert!(
        named.is_err() && !a.join("profiles/work").exists() && healthy,
        "named={named:?}, healthy={healthy}"
    );
    replace_managed_gateway_scope(Shared, None).unwrap();
    write("work").unwrap();
    assert!(a.join("profiles/work/soul/draft.json").is_file());
}

#[tokio::test]
#[serial]
async fn ui_and_memory_reject_even_an_existing_named_target() {
    let _f = Fixture::new();
    let _reset = managed_env::TestReset;
    let a = root("a", URL);
    let _user = SavedEnv::set("HOME", root("user", URL));
    replace_managed_gateway_scope(Isolated(a.clone()), None).unwrap();
    let app = app_at(&a);
    fs::create_dir_all(a.join("profiles/work")).unwrap();
    let ui = crate::commands::ui_store::ui_store_set_kv(
        app.state(),
        crate::ui_store::UiStoreSetKvInput {
            key: "theme".into(),
            value: json!("light"),
            profile: Some("work".into()),
        },
    )
    .await;
    let memory =
        crate::commands::external_memory::external_memory_discover(app.state(), "work".into())
            .await;
    assert!(
        ui.is_err() && memory.is_err(),
        "ui={ui:?}, memory rejected={}",
        memory.is_err()
    );
    assert!(!a.join("profiles/work/desktop-ui.sqlite").exists());
}

#[tokio::test]
#[serial]
async fn migration_detects_scope_change_while_waiting_for_lifecycle_lock() {
    use crate::commands::config_migration::{config_migration_import, ConfigMigrationImportInput};
    let f = Fixture::new();
    let a = root("a", URL);
    let source = root("source", URL);
    fs::write(source.join("config.yaml"), "model: test\n").unwrap();
    let app = app_at(&f.base);
    let state = app.state::<AppState>();
    let lock = LifecycleLock::acquire().await.unwrap();
    let input = ConfigMigrationImportInput {
        source_path: source.display().to_string(),
        target_profile_name: Some("new".into()),
        recommended_target_profile: None,
    };
    let migration = config_migration_import(input, app.state());
    tokio::pin!(migration);
    tokio::select! {
        biased;
        early=&mut migration=>panic!("did not wait for lock: {early:?}"),
        _=tokio::task::yield_now()=>{}
    }
    assert!(state.inner.lock().unwrap().dashboard_restart_in_flight);
    replace_managed_gateway_scope(Isolated(a.clone()), None).unwrap();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home_base = a.display().to_string();
        inner.hermes_home = inner.hermes_home_base.clone();
        inner.invalidate_backend();
    }
    drop(lock);
    let outcome = migration.await;
    let inner = state.inner.lock().unwrap();
    assert!(
        outcome.is_err() && inner.backend_generation == 1,
        "result={outcome:?}, generation={}",
        inner.backend_generation
    );
    assert_eq!(inner.current_profile, "default");
    assert_eq!(Path::new(&inner.hermes_home), a);
    assert!(!f.base.join("profiles/new").exists());
    assert!(!a.join("profiles").exists());
    assert_eq!(
        fs::read_dir(f.base.join(".migration-staging"))
            .unwrap()
            .count(),
        0
    );
}

#[test]
#[serial]
fn missing_home_hints_never_use_the_shared_fallback() {
    let f = Fixture::new();
    let a = root("a", URL);
    replace_managed_gateway_scope(Isolated(a.clone()), None).unwrap();
    fs::remove_dir_all(&f.base).unwrap();
    assert_eq!(managed_env::fallback_home().unwrap(), a);
    assert!(!f.base.exists());
}
