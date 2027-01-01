use super::*;
use crate::state::{AppState, BackendOwnership};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::{fs::PermissionsExt, net::UnixListener};

// Run a real second process to exercise peer credentials, setsid,
// descriptor detachment, the exit reaper and control protocol together.
#[test]
#[serial]
fn mock_core() {
    let Ok(home) = std::env::var("HERMES_TEST_CORE_HOME") else {
        return;
    };
    let home = PathBuf::from(home);
    let pid = std::process::id();
    let peer = Peer::read(pid).unwrap();
    if home.join("delay-bind").exists() {
        fs::write(home.join("pending-pid"), pid.to_string()).unwrap();
        std::thread::sleep(Duration::from_secs(15));
    }
    if !home.join("race").exists() {
        assert_eq!(unsafe { libc::getsid(0) }, pid as i32);
    }
    assert!(std::env::var_os("HERMES_YOLO_MODE").is_none());
    if home.join("record-winner").exists() {
        let proof = Provenance::current("owner-1".into(), peer.clone()).unwrap();
        let path = runtime::managed_host_state_dir().join("managed-gateway-owner.json");
        lifecycle::write_record(&path, &proof).unwrap();
    }
    let reservation = fs::File::create(home.join("gateway.lock")).unwrap();
    fs2::FileExt::lock_exclusive(&reservation).unwrap();
    let socket = home.join("gateway.sock");
    let listener = UnixListener::bind(&socket).unwrap();
    // Match Core's cleanup: an old listener must not unlink a replacement.
    use std::os::unix::fs::MetadataExt;
    let file_id = |m: fs::Metadata| (m.dev(), m.ino());
    let bound = file_id(socket.symlink_metadata().unwrap());
    fs::set_permissions(&socket, fs::Permissions::from_mode(0o600)).unwrap();
    let mut url = fs::read_to_string(home.join("origin")).unwrap();
    // Exercise a real OS listener in the child, not a parent-owned mock.
    let _port = (url == "http://127.0.0.1:0").then(|| {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        url = format!("http://{}", listener.local_addr().unwrap());
        listener
    });
    let watch = home.clone();
    std::thread::spawn(move || {
        for _ in 0..300 {
            std::thread::sleep(Duration::from_millis(100));
            if !watch.exists() {
                std::process::exit(1);
            }
        }
        std::process::exit(2);
    });
    let mut calls = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(home.join("calls"))
        .unwrap();
    let mut n = 0;
    let mut draining = false;
    for stream in listener.incoming() {
        let mut stream = stream.unwrap();
        let mut line = String::new();
        if BufReader::new(&stream).read_line(&mut line).unwrap_or(0) == 0 {
            continue;
        }
        let req: Value = serde_json::from_str(&line).unwrap();
        let verb = req["verb"].as_str().unwrap();
        let force = req["params"]["force"] == true;
        writeln!(calls, "{verb} {force}").unwrap();
        n += 1;
        if verb == "session-ticket"
            && req["params"]["profile_id"]
                .as_str()
                .is_some_and(|p| Path::new(p).join("gateway.parked").exists())
        {
            writeln!(
                stream,
                "{}",
                json!({"protocol":1,"id":1,"ok":false,"error":"profile_not_served"})
            )
            .unwrap();
            continue;
        }
        if verb == "reconcile-platforms" && home.join("reject-control").exists() {
            writeln!(
                stream,
                "{}",
                json!({"protocol":1,"id":1,"ok":false,"error":"profile_not_served"})
            )
            .unwrap();
            continue;
        }
        if draining && verb == "session-ticket" {
            // Core revokes tickets before its control listener closes.
            writeln!(
                stream,
                "{}",
                json!({"protocol":1,"ok":false,"id":1,"error":"runtime_draining"})
            )
            .unwrap();
            continue;
        }
        let busy = home.join("busy").exists();
        let work = if busy {
            json!([{"kind":"approval"}])
        } else {
            json!([])
        };
        let result = match verb {
            "identify" if home.join("eof-once").exists() => {
                fs::remove_file(home.join("eof-once")).unwrap();
                continue;
            }
            "identify" if std::env::var_os("HERMES_TEST_UNUSABLE").is_some() => {
                let mut reply = json!({"kind":"hermes-gateway","hermes_home":home,
                    "pid":pid, "start_time":peer.start_time});
                if std::env::var("HERMES_TEST_UNUSABLE").unwrap() == "failed" {
                    reply["state"] = json!("failed");
                    reply["instance_id"] = json!("owner-1");
                    reply["runtime_protocol"] = json!(1);
                }
                reply
            }
            "identify" => json!({
                "pid":pid, "start_time":peer.start_time, "hermes_home":home,
                "instance_id":"owner-1","runtime_protocol":1,"authority_epoch":1,
                "api_origin":url,"state":if n == 1 || home.join("starting").exists() {"starting"} else if draining {"draining"} else {"ready"},
                "capabilities":if draining {json!([])} else {json!(["session-authority-v1"])}, "code_sha":null
            }),
            "pause-for-update" if home.join("lost-ack").exists() => continue,
            "pause-for-update" if home.join("hang-after-ack").exists() => {
                use crate::win_console::HideConsoleWindow;
                draining = true;
                let mut worker = Command::new("sleep")
                    .hide_console_window()
                    .arg("15")
                    .spawn()
                    .unwrap();
                fs::write(home.join("worker-pid"), worker.id().to_string()).unwrap();
                std::thread::spawn(move || worker.wait());
                json!({"pid":pid, "pausing":true, "waiting_on":[]})
            }
            "pause-for-update" => {
                if !force && !busy && home.join("new-work").exists() {
                    // Admission is still open between the ACK and Core's
                    // final idle barrier. A new turn wins the race.
                    fs::write(home.join("busy"), "").unwrap();
                } else if !draining && (force || !busy) {
                    draining = true;
                    let socket = socket.clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_millis(100));
                        if socket.symlink_metadata().map(file_id).ok() == Some(bound) {
                            let _ = fs::remove_file(socket);
                        }
                        std::thread::sleep(Duration::from_millis(180));
                        std::process::exit(75);
                    });
                }
                json!({"pid":pid, "pausing":true, "drain_timeout":0,"waiting_on":work})
            }
            "cancel-update-pause" => json!({"pid":pid, "cancelled":true}),
            "session-ticket" => {
                json!({"instance_id":"owner-1","profile_id":req["params"]["profile_id"],"ticket":format!("ticket-{n}")})
            }
            "serve-profile" => json!({"served":req["params"]["name"]}),
            "rescan-profiles" => {
                json!({"multiplex":true,"served_profiles":["default","restored-work"]})
            }
            "reload-plugins" => {
                let target = req["params"]["home"].as_str().unwrap();
                if fs::remove_file(Path::new(target).join("refuse-reload-once")).is_ok() {
                    json!({"reloaded":false,"home":target})
                } else {
                    let mut log = fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(home.join("plugin-reloads"))
                        .unwrap();
                    writeln!(log, "{target}").unwrap();
                    json!({"reloaded":true,"home":target})
                }
            }
            "reconcile-platforms" if home.join("refuse-reconcile").exists() => {
                json!({"applied":false})
            }
            "reconcile-platforms" => {
                fs::write(
                    home.join("reconciled"),
                    req["params"]["home"].as_str().unwrap(),
                )
                .unwrap();
                let target = Path::new(req["params"]["home"].as_str().unwrap());
                let profile = if target == home {
                    "default"
                } else {
                    target.file_name().unwrap().to_str().unwrap()
                };
                json!({"applied":true, "profile":profile})
            }
            "active-work" => {
                json!({"pid":pid,"active_work":work,"active_agents":u8::from(busy)})
            }
            other => panic!("unexpected verb {other}"),
        };
        writeln!(
            stream,
            "{}",
            json!({"protocol":1,"ok":true,"id":1,"result":result})
        )
        .unwrap();
    }
}

fn write_mock_cli(path: &Path, managed: bool) {
    let mut probe = json!({
        "protocol": 1, "purposes": crate::process::gateway_control::REQUIRED_TICKET_PURPOSES
    });
    if managed {
        probe["managed_lifecycle_revision"] = json!(1);
        probe["managed_capabilities"] =
            json!(["host_state_isolation_v1", "kanban_dispatch_freeze_v1"]);
    }
    fs::write(
        path,
        format!(
            r#"#!/bin/sh
[ "$*" = "gateway --help" ] && exit 0
if [ "$1" = "gateway" ] && [ "$2" = "tickets" ] && [ "$3" = "--probe" ]; then
  if [ -f "$0.gate" ]; then
    touch "$0.probing"
    while [ -f "$0.gate" ]; do sleep 0.02; done
  fi
  echo '{probe}'
  exit 0
fi
[ "$*" = "--profile default gateway run" ] || exit 9
export HERMES_TEST_CORE_HOME="$HERMES_HOME"
echo run >> "$HERMES_HOME/spawns"
if [ -f "$HERMES_HOME/race" ]; then
  echo $$ > "$HERMES_HOME/loser"
  '{0}' --exact process::managed_gateway::tests::persistent::mock_core --nocapture &
  exit 1
fi
exec '{0}' --exact process::managed_gateway::tests::persistent::mock_core --nocapture
"#,
            std::env::current_exe().unwrap().display()
        ),
    )
    .unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

struct Fixture {
    _root: tempfile::TempDir,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        std::env::remove_var("HERMES_YOLO_MODE");
    }
}
impl Fixture {
    fn new(origin: &str) -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, &root);
        std::env::set_var("HERMES_YOLO_MODE", "1");
        process_util::reset_app_exiting_for_tests();
        let home = runtime::hermes_home_dir();
        fs::create_dir_all(&home).unwrap();
        fs::write(home.join("origin"), origin).unwrap();
        let cli = root.join("versions/test/hermes");
        fs::create_dir_all(cli.parent().unwrap()).unwrap();
        write_mock_cli(&cli, true);
        runtime::write_test_current_record(&cli);
        Self { _root: tmp }
    }
}

#[tokio::test]
#[serial_test::serial]
async fn staged_user_plugins_cover_cold_attach_and_new_profile_switches() {
    use pretty_assertions::assert_eq;
    use wiremock::{matchers::path, Mock, MockServer, ResponseTemplate};
    let server = MockServer::start().await;
    Mock::given(path("/api/config"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({})))
        .mount(&server)
        .await;
    let _fixture = Fixture::new(&server.uri());
    let home = runtime::hermes_home_dir();
    let root = runtime::runtime_root().join("versions/test/_internal/plugins");
    fs::create_dir_all(root.join("builtin")).unwrap();
    fs::write(root.join("builtin/plugin.yaml"), "name: builtin").unwrap();
    fs::write(root.join("builtin/__init__.py"), "").unwrap();
    runtime::stage_test_plugin(&root, "first");
    let named = home.join("profiles/work");
    fs::create_dir_all(&named).unwrap();
    fs::write(named.join("config.yaml"), "{}").unwrap();
    let plugin = Path::new("plugins/example/installer.py");
    let first = ensure_managed_backend().await.unwrap();
    let meta = first.handle.managed_gateway.unwrap();
    let cold = home.join(plugin).exists() && named.join(plugin).exists();

    runtime::stage_test_plugin(&root, "updated");
    let live = crate::bootstrap::acquire_or_attach(None, false, || async {
        panic!("attach must not stage a runtime")
    })
    .await
    .unwrap();
    assert_eq!(live.handle.attached_pid, Some(meta.peer.pid));
    let attached = fs::read_to_string(named.join(plugin)).ok();
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home = home.display().to_string();
        inner.hermes_home_base = inner.hermes_home.clone();
        inner.api_base_url = live.handle.api_base_url.clone();
        inner.native_gateway = Some(live.native_gateway);
        inner.dashboard_handle = Some(live.handle);
    }
    let new = home.join("profiles/new");
    fs::create_dir(&new).unwrap();
    fs::write(new.join("config.yaml"), "{}").unwrap();
    fs::write(new.join("refuse-reload-once"), "").unwrap();
    for profile in ["new", "work", "new", "work", "new"] {
        assert!(
            crate::commands::profiles::switch_active_profile(&state, profile)
                .await
                .unwrap()
                .ok
        );
    }
    let restore = crate::commands::backup::restore_for_plugin_test(&state).await;
    let restored = home.join("profiles/restored-work");
    let lock = LifecycleLock::acquire().await.unwrap();
    crate::commands::restart::stop_current_dashboard(&state, &lock)
        .await
        .unwrap();
    let switched = fs::read_to_string(new.join(plugin)).ok();
    let reloads = fs::read_to_string(home.join("plugin-reloads")).unwrap_or_default();
    eprintln!("cold={cold}, reattach={attached:?}, soft switch={switched:?}, reloads={reloads:?}");
    assert!(cold);
    assert_eq!(attached.as_deref(), Some("updated"));
    assert_eq!(switched.as_deref(), Some("updated"));
    assert!(
        restore.ok && restore.soft_switched == Some(true),
        "{:?}",
        restore.error
    );
    assert_eq!(
        fs::read_to_string(restored.join(plugin)).unwrap(),
        "updated"
    );
    assert_eq!(reloads.lines().count(), 4);
    for target in [&home, &named, &new, &restored] {
        assert!(reloads.lines().any(|line| Path::new(line) == target));
    }
    assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");
}

// Reproduce a running cn.14 owner without using today's launcher to
// start it. It speaks identify/active-work/pause, but not lifecycle v1.
async fn old_gateway(lock: &LifecycleLock) -> (Peer, runtime::RuntimeInstallRecord) {
    let mut old = runtime::read_current_record().unwrap();
    let old_dir = runtime::runtime_root().join("versions/1.0.3-cn.14");
    fs::create_dir_all(&old_dir).unwrap();
    let cli = old_dir.join("hermes");
    write_mock_cli(&cli, false);
    old.path = old_dir.display().to_string();
    old.executable_path = cli.display().to_string();
    old.runtime_version = "1.0.3-cn.14".into();
    old.runtime_revision = 14;
    use crate::win_console::HideConsoleWindow;
    let mut cmd = Command::new(cli);
    cmd.hide_console_window()
        .args(["--profile", "default", "gateway", "run"])
        .env("HERMES_HOME", &lock.home)
        .env_remove("HERMES_YOLO_MODE")
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = spawn_detached(&mut cmd).unwrap();
    let pid = child.id();
    std::thread::spawn(move || child.wait().unwrap());
    tokio::time::timeout(Duration::from_secs(5), async {
        while !lock.home.join("gateway.sock").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let ready = lock.ready().await.unwrap().unwrap();
    assert_eq!(ready.peer.pid, pid);
    (ready.peer, old)
}

#[tokio::test]
#[serial]
async fn split_brain_never_admits_an_old_live_owner_behind_a_new_pointer() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let lock = LifecycleLock::acquire().await.unwrap();
    let (peer, old) = old_gateway(&lock).await;
    let mut stored = Provenance::from_record(old, "owner-1".into(), peer.clone());
    lifecycle::write_record(&lock.owner_path(), &stored).unwrap();
    fs::write(lock.home.join("busy"), "").unwrap();
    for result in [
        ensure_locked(&lock).await.map(Some),
        attach_for_boot(&lock, None, false).await,
    ] {
        let error = result.err().expect("must not adopt the old owner");
        assert!(error.to_string().contains("1.0.3-cn.14"), "{error}");
    }
    // Even a record claiming a new release must probe the owner's
    // executable. The current pointer's executable would pass.
    stored.runtime_version = "1.0.3-cn.15".into();
    lifecycle::write_record(&lock.owner_path(), &stored).unwrap();
    assert!(ensure_locked(&lock).await.is_err());
    fs::remove_file(lock.owner_path()).unwrap();
    assert!(ensure_locked(&lock).await.is_err());
    assert!(attach_for_boot(&lock, None, false).await.is_err());
    assert!(peer.verify());
    assert!(!fs::read_to_string(lock.home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
}

#[tokio::test]
#[serial]
async fn competing_unknown_owner_during_the_probe_cannot_bypass_admission() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let lock = LifecycleLock::acquire().await.unwrap();
    let cli = PathBuf::from(runtime::read_current_record().unwrap().executable_path);
    let gate = cli.with_extension("gate");
    fs::write(&gate, "").unwrap();
    // The first discovery returns absent. A competing launcher wins while
    // Desktop is checking the candidate, before the second discovery.
    let contender = async {
        tokio::time::timeout(Duration::from_secs(3), async {
            while !cli.with_extension("probing").exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let (peer, _) = old_gateway(&lock).await;
        fs::remove_file(gate).unwrap();
        peer
    };
    let (backend, peer) = tokio::join!(ensure_locked(&lock), contender);
    assert!(backend
        .err()
        .unwrap()
        .to_string()
        .contains("无法核实正在运行的内核版本"));
    assert!(peer.verify());
    assert_eq!(
        fs::read_to_string(lock.home.join("spawns")).unwrap(),
        "run\n"
    );
    let meta = discover_for_drain(&lock).await.unwrap().unwrap();
    lifecycle::drain(&lock, &meta, None).await.unwrap();
}

#[tokio::test]
#[serial]
async fn unknown_idle_old_owner_upgrades_only_after_validating_the_bundle() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let lock = LifecycleLock::acquire().await.unwrap();
    let program = fs::read(runtime::read_current_record().unwrap().executable_path).unwrap();
    let (peer, old) = old_gateway(&lock).await;
    lifecycle::write_record(Path::new(&runtime::current_record_path_display()), &old).unwrap();
    assert!(!lock.owner_path().exists());
    let resources = runtime::runtime_root().join("resources");
    let (_, pem) = runtime::write_test_bundle(&resources, &program);
    let previous = std::env::var_os("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
    std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", pem);
    assert!(runtime::bundled_replacement_needed(Some(&resources)));
    fs::write(lock.home.join("busy"), "").unwrap();
    let busy = attach_for_boot(&lock, Some(&resources), true).await;
    assert!(busy.is_err());
    assert!(peer.verify());
    assert_eq!(
        runtime::read_current_record().unwrap().runtime_version,
        "1.0.3-cn.14"
    );
    assert!(!fs::read_to_string(lock.home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    fs::remove_file(lock.home.join("busy")).unwrap();
    let result = attach_for_boot(&lock, Some(&resources), true).await;
    if let Some(key) = previous {
        std::env::set_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM", key);
    } else {
        std::env::remove_var("HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM");
    }
    assert!(result.unwrap().is_none());
    assert!(peer.exited());
    assert_eq!(
        runtime::read_current_record().unwrap().runtime_version,
        "1.0.3-cn.15"
    );
    let new = ensure_locked(&lock).await.unwrap();
    assert_ne!(new.handle.attached_pid, Some(peer.pid));
    let calls = fs::read_to_string(lock.home.join("calls")).unwrap();
    assert!(calls.contains("pause-for-update false"));
    assert!(!calls.contains("pause-for-update true"));
    assert_eq!(
        fs::read_to_string(lock.home.join("spawns")).unwrap(),
        "run\nrun\n"
    );
    lifecycle::drain(&lock, new.handle.managed_gateway.as_ref().unwrap(), None)
        .await
        .unwrap();
}

#[tokio::test]
#[serial]
async fn tray_and_im_follow_a_profile_switch_on_one_live_gateway() {
    use crate::gateway_telemetry::{self, Phase};
    use wiremock::{
        matchers::{header_exists, method, path, query_param},
        Mock, MockServer, ResponseTemplate,
    };
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/status"))
        .and(|req: &wiremock::Request| req.url.query().is_none())
        .and(header_exists("X-Hermes-Gateway-Ticket"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "gateway_running":true, "active_agents":2,
            "gateway_platforms":{"feishu":{"state":"connected"},"team:weixin":{"state":"online"}}
        })))
        .expect(2)
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/status"))
        .and(query_param("profile", "work"))
        .and(header_exists("X-Hermes-Gateway-Ticket"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "gateway_running":true, "active_agents":1,
            "gateway_platforms":{"feishu":{"state":"connected"}}
        })))
        .expect(1)
        .mount(&server)
        .await;
    let _fixture = Fixture::new(&server.uri());
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.clone().unwrap();
    let home = &meta.gateway_home;
    let work = home.join("profiles/work");
    fs::create_dir_all(&work).unwrap();
    fs::write(work.join("gateway.parked"), "").unwrap();
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home = home.display().to_string();
        inner.hermes_home_base = inner.hermes_home.clone();
        inner.api_base_url = server.uri();
        inner.native_gateway = Some(live.native_gateway);
        inner.dashboard_handle = Some(live.handle);
    }
    assert!(
        crate::commands::profiles::switch_active_profile(&state, "work")
            .await
            .unwrap()
            .ok
    );
    // A parked profile cannot mint tickets. The tray must still see every
    // served platform and retain host activity throughout a soft switch.
    assert!(gateway_telemetry::fetch_status(&meta.native_client, "work")
        .await
        .is_err());
    assert_eq!(gateway_telemetry::poll(&state).await, Some(true));
    let snapshot = gateway_telemetry::live_telemetry();
    assert_eq!(gateway_telemetry::phase(), Phase::Running);
    assert_eq!(snapshot.active_agents, 2);
    assert_eq!(snapshot.connected_platform_ids(), ["feishu", "weixin"]);
    assert!(work.join("gateway.parked").exists());
    assert!(
        gateway_telemetry::restart_for_messaging(&state, home.to_str().unwrap())
            .await
            .is_err()
    );
    gateway_telemetry::restart_for_messaging(&state, work.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(
        fs::read_to_string(home.join("reconciled")).unwrap(),
        work.to_str().unwrap()
    );
    assert!(!work.join("gateway.parked").exists());
    let scoped = gateway_telemetry::fetch_status(&meta.native_client, "work")
        .await
        .unwrap();
    assert_eq!(scoped["active_agents"], 1);
    assert_eq!(gateway_telemetry::poll(&state).await, Some(true));
    assert_eq!(gateway_telemetry::phase(), Phase::Running);
    assert_eq!(
        gateway_telemetry::live_telemetry().connected_platform_ids(),
        ["feishu", "weixin"]
    );
    assert!(meta.peer.verify());
    assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");
    assert!(!fs::read_to_string(home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    let lock = LifecycleLock::acquire().await.unwrap();
    crate::commands::restart::stop_current_dashboard(&state, &lock)
        .await
        .unwrap();
    assert!(meta.peer.exited());
    assert_eq!(gateway_telemetry::phase(), Phase::Off);
}

#[tokio::test]
#[serial]
async fn group_start_recovers_a_missing_or_paused_gateway_then_reuses_the_owner() {
    use crate::commands::gateway::start_group_gateway;
    use crate::desktop_control::{self, ManagedRuntimeDesiredState};
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let home = runtime::hermes_home_dir();
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home = home.display().to_string();
        inner.hermes_home_base = inner.hermes_home.clone();
    }
    desktop_control::set_managed_runtime_desired_state(ManagedRuntimeDesiredState::Stopped)
        .unwrap();
    assert!(start_group_gateway(&state).await.unwrap().handled);
    assert_eq!(
        desktop_control::read().managed_runtime_desired_state,
        ManagedRuntimeDesiredState::Running
    );
    assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");
    let first = state
        .inner
        .lock()
        .unwrap()
        .dashboard_handle
        .as_ref()
        .unwrap()
        .managed_gateway
        .clone()
        .unwrap();
    // Crash-loop pause can retain a handle to a process that already exited.
    {
        let lock = LifecycleLock::acquire().await.unwrap();
        lifecycle::drain(&lock, &first, None).await.unwrap();
    }
    crate::supervisor::pause_for_test();
    let result = start_group_gateway(&state).await;
    let paused = crate::supervisor::is_paused();
    crate::supervisor::resume_after_manual_restart();
    assert!(result.unwrap().handled);
    assert!(!paused);
    assert!(start_group_gateway(&state).await.unwrap().handled);
    assert_eq!(
        fs::read_to_string(home.join("spawns")).unwrap(),
        "run\nrun\n"
    );
    let lock = LifecycleLock::acquire().await.unwrap();
    crate::commands::restart::stop_current_dashboard(&state, &lock)
        .await
        .unwrap();
}

#[tokio::test]
#[serial]
async fn group_failure_never_claims_that_messaging_credentials_were_saved() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let home = runtime::hermes_home_dir();
    let live = ensure_managed_backend().await.unwrap();
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.hermes_home = home.display().to_string();
        inner.hermes_home_base = inner.hermes_home.clone();
        inner.native_gateway = Some(live.native_gateway);
        inner.dashboard_handle = Some(live.handle);
    }
    for marker in ["refuse-reconcile", "reject-control"] {
        fs::write(home.join(marker), "").unwrap();
        let failure = crate::commands::gateway::start_group_gateway(&state)
            .await
            .err()
            .unwrap()
            .to_string();
        assert!(
            failure.contains("群聊") && !failure.contains("消息平台配置"),
            "{failure}"
        );
        let im_error =
            crate::gateway_telemetry::restart_for_messaging(&state, home.to_str().unwrap())
                .await
                .unwrap_err();
        assert!(im_error.to_string().contains("消息平台配置已保存"));
        fs::remove_file(home.join(marker)).unwrap();
    }
    assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");
    let lock = LifecycleLock::acquire().await.unwrap();
    crate::commands::restart::stop_current_dashboard(&state, &lock)
        .await
        .unwrap();
}

#[tokio::test]
#[serial]
async fn launcher_exit_refuses_a_winner_without_verifiable_provenance() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let home = runtime::hermes_home_dir();
    fs::write(home.join("race"), "").unwrap();
    let err = ensure_managed_backend().await.err().unwrap();
    assert!(err.to_string().contains("无法核实正在运行的内核版本"));
    let lock = LifecycleLock::acquire().await.unwrap();
    assert!(!lock.owner_path().exists());
    let meta = discover_for_drain(&lock).await.unwrap().unwrap();
    assert!(meta.peer.verify());
    lifecycle::drain(&lock, &meta, None).await.unwrap();
}

#[tokio::test]
#[serial]
async fn launcher_exit_reprobes_and_adopts_the_other_winner() {
    let (origin, _) = crate::kanban_exit::tests::fake_dashboard(|_| (404, "{}".into()));
    let _fixture = Fixture::new(&origin);
    let home = runtime::hermes_home_dir();
    fs::write(home.join("race"), "").unwrap();
    fs::write(home.join("record-winner"), "").unwrap();
    let owner = ensure_managed_backend().await.unwrap();
    let loser: u32 = fs::read_to_string(home.join("loser"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert_ne!(owner.handle.attached_pid, Some(loser));
    assert_eq!(
        owner.handle.ownership_state.as_deref(),
        Some("managed-detached")
    );
    let lock = LifecycleLock::acquire().await.unwrap();
    assert!(lock.owner_path().exists());
    lifecycle::drain(&lock, owner.handle.managed_gateway.as_ref().unwrap(), None)
        .await
        .unwrap();
}

#[tokio::test]
#[serial]
async fn failed_shell_update_revives_only_the_detached_core_and_preserves_remote_ui() {
    use crate::commands::{app_update, restart};
    use crate::connection::ConnectionMode;
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let state = AppState::new();
    {
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = ConnectionMode::Remote;
        inner.api_base_url = "https://remote.example".into();
        inner.dashboard_handle = Some(DashboardHandle::remote_oauth(inner.api_base_url.clone()));
    }
    let lock = LifecycleLock::acquire().await.unwrap();
    let drained = restart::drain_detached(&state, &lock).await.unwrap();
    assert!(!drained);
    assert!(
        app_update::recover_after_failure(&state, &lock, false, drained)
            .await
            .is_none()
    );
    assert!(!lock.home.join("spawns").exists());

    let owner = ensure_locked(&lock).await.unwrap();
    let old = owner.handle.managed_gateway.as_ref().unwrap().peer.clone();
    drop(owner);
    let drained = restart::drain_detached(&state, &lock).await.unwrap();
    assert!(drained && old.exited());
    app_update::recover_after_failure(&state, &lock, false, drained)
        .await
        .unwrap()
        .unwrap();
    let live = lock.ready().await.unwrap().unwrap();
    assert_ne!(live.peer, old);
    assert_eq!(
        fs::read_to_string(lock.home.join("spawns")).unwrap(),
        "run\nrun\n"
    );
    {
        let inner = state.inner.lock().unwrap();
        assert_eq!(inner.connection_mode, ConnectionMode::Remote);
        assert_eq!(inner.api_base_url, "https://remote.example");
        assert!(!inner.dashboard_handle.as_ref().unwrap().is_managed());
    }
    assert!(restart::drain_detached(&state, &lock).await.unwrap());
}

#[tokio::test]
#[serial]
async fn incompatible_rollback_and_local_update_leave_the_live_owner_and_record_intact() {
    use crate::commands::runtime_manager::{replace_runtime, Replacement};
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let previous = runtime::runtime_root().join("versions/1.0.3-cn.15");
    fs::create_dir_all(&previous).unwrap();
    let legacy = previous.join("hermes-agent-cn-runtime");
    fs::write(&legacy, "#!/bin/sh\n[ \"$*\" = 'gateway --help' ]\n").unwrap();
    fs::set_permissions(&legacy, fs::Permissions::from_mode(0o755)).unwrap();
    let mut record = runtime::read_current_record().unwrap();
    record.previous_runtime_version = Some("1.0.3-cn.15".into());
    fs::write(
        runtime::current_record_path_display(),
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
    let owner = ensure_managed_backend().await.unwrap();
    let peer = owner.handle.managed_gateway.as_ref().unwrap().peer.clone();
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(owner.handle);
    let lock = LifecycleLock::acquire().await.unwrap();
    let target = runtime::stage_rollback().await.unwrap();
    let update = Replacement::LocalSource(target.clone());
    assert!(matches!(
        replace_runtime(&state, &lock, update, false).await,
        Err(AppError::DashboardStartup(_))
    ));
    assert!(peer.verify());
    // A running legacy CLI, unlike a failed invocation, proves incompatibility.
    write_mock_cli(&legacy, false);
    let err = replace_runtime(&state, &lock, Replacement::Rollback(target), false)
        .await
        .unwrap_err();
    assert!(err.to_string().contains("v1.0.3-cn.15"));
    assert!(peer.verify());
    assert_eq!(
        runtime::read_current_record().unwrap().runtime_version,
        record.runtime_version
    );
    assert!(!fs::read_to_string(lock.home.join("calls"))
        .unwrap()
        .contains("pause-for-update"));
    crate::commands::restart::drain_detached(&state, &lock)
        .await
        .unwrap();
}

#[tokio::test]
#[serial]
async fn old_release_never_launches_and_reattach_requires_the_managed_probe() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let mut record = runtime::read_current_record().unwrap();
    let original = record.clone();
    record.runtime_version = "1.0.3-cn.14".into();
    let pointer = runtime::current_record_path_display();
    fs::write(&pointer, serde_json::to_vec(&record).unwrap()).unwrap();
    let error = ensure_managed_backend().await.err().unwrap().to_string();
    assert!(error.contains("v1.0.3-cn.15") && error.contains("更新"));
    assert!(!runtime::hermes_home_dir().join("spawns").exists());

    fs::write(&pointer, serde_json::to_vec(&original).unwrap()).unwrap();
    let owner = ensure_managed_backend().await.unwrap();
    fs::write(&record.executable_path, "#!/bin/sh\nexit 5\n").unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    assert!(matches!(
        attach_for_boot(&lock, None, false).await,
        Err(AppError::DashboardStartup(_))
    ));
    assert!(matches!(
        ensure_locked(&lock).await,
        Err(AppError::DashboardStartup(_))
    ));

    write_mock_cli(Path::new(&record.executable_path), false);
    for result in [
        attach_for_boot(&lock, None, false).await,
        ensure_locked(&lock).await.map(Some),
    ] {
        let error = result.err().unwrap().to_string();
        assert!(error.contains("「高级 → 引擎与连接 → 内核管理」"));
        assert!(!error.contains("managed_lifecycle_revision"));
    }
    let meta = owner.handle.managed_gateway.unwrap();
    assert!(meta.peer.verify());
    assert_eq!(
        fs::read_to_string(lock.home.join("spawns")).unwrap(),
        "run\n"
    );
    lifecycle::drain(&lock, &meta, None).await.unwrap();
}

#[tokio::test]
#[serial]
async fn failed_execution_only_retries_the_probe_and_never_starts_a_gateway() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let cli = runtime::read_current_record().unwrap().executable_path;
    fs::write(&cli, "#!/bin/sh\necho \"$*\" >> \"$0.calls\"\nexit 2\n").unwrap();
    assert!(matches!(
        ensure_managed_backend().await,
        Err(AppError::DashboardStartup(_))
    ));
    assert_eq!(
        fs::read_to_string(format!("{cli}.calls")).unwrap(),
        "gateway tickets --probe\n".repeat(4)
    );
}

#[tokio::test]
#[serial]
async fn missing_revision_or_unsupported_protocol_only_runs_the_probe() {
    let _fixture = Fixture::new("http://127.0.0.1:9120");
    let cli = runtime::read_current_record().unwrap().executable_path;
    for probe in [
        r#"echo '{"protocol":1,"purposes":["interactive","native-http","native-profile-create","native-profile-registry"]}'"#,
        r#"echo '{"protocol":2,"purposes":[]}'"#,
    ] {
        fs::write(
            &cli,
            format!("#!/bin/sh\necho \"$*\" >> \"$0.calls\"\n{probe}\n"),
        )
        .unwrap();
        let error = ensure_managed_backend().await.err().unwrap().to_string();
        assert!(
            error.contains("v1.0.3-cn.15") && error.contains("更新"),
            "{error}"
        );
        assert_eq!(
            fs::read_to_string(format!("{cli}.calls")).unwrap(),
            "gateway tickets --probe\n"
        );
        fs::remove_file(format!("{cli}.calls")).unwrap();
    }
}

#[tokio::test]
#[serial]
async fn idle_cutover_allows_an_external_virtualenv_interpreter_to_exit_without_force() {
    let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|_| (503, "{}".into()));
    let _fixture = Fixture::new(&origin);
    let mut record = runtime::read_current_record().unwrap();
    let bin = PathBuf::from(&record.path).join("venv/bin");
    fs::create_dir_all(&bin).unwrap();
    let launcher = bin.join("hermes");
    let interpreter = bin.join("python");
    let exe = std::env::current_exe().unwrap();
    std::os::unix::fs::symlink(&exe, &interpreter).unwrap();
    let script = fs::read_to_string(&record.executable_path)
        .unwrap()
        .replace(exe.to_str().unwrap(), interpreter.to_str().unwrap());
    fs::write(&launcher, script).unwrap();
    fs::set_permissions(&launcher, fs::Permissions::from_mode(0o755)).unwrap();
    record.source = "local-source".into();
    record.executable_path = launcher.display().to_string();
    fs::write(
        runtime::current_record_path_display(),
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
    let owner = ensure_managed_backend().await.unwrap();
    let meta = owner.handle.managed_gateway.as_ref().unwrap();
    assert!(meta.peer.verify_inside(&runtime::runtime_root()).is_err());
    let lock = LifecycleLock::acquire().await.unwrap();
    lifecycle::drain(&lock, meta, None).await.unwrap();
    assert!(meta.peer.exited());
    tokio::time::timeout(Duration::from_secs(2), async {
        while !meta.planned_exit() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("cooperative exit must be reaped as 75");
    let calls = fs::read_to_string(lock.home.join("calls")).unwrap();
    assert!(calls.contains("pause-for-update false"));
    assert!(!calls.contains("pause-for-update true"));
    assert!(!calls.contains("session-ticket"));
    assert!(requests.lock().unwrap().is_empty());
    assert!(!lock.home.join(PLANNED_STOP_MARKER_FILENAME).exists());
}

#[tokio::test]
#[serial]
async fn new_work_after_idle_ack_keeps_the_pause_cancellable() {
    let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|_| (404, "{}".into()));
    let _fixture = Fixture::new(&origin);
    let owner = ensure_managed_backend().await.unwrap();
    let meta = owner.handle.managed_gateway.as_ref().unwrap();
    let lock = LifecycleLock::acquire().await.unwrap();
    fs::write(lock.home.join("new-work"), "").unwrap();
    assert!(lifecycle::drain(&lock, meta, None).await.is_err());
    let calls = fs::read_to_string(lock.home.join("calls")).unwrap();
    assert!(calls.contains("active-work"));
    assert!(calls.contains("cancel-update-pause"));
    assert!(!calls.contains("pause-for-update true"));
    assert!(requests.lock().unwrap().is_empty());
    assert!(meta.peer.verify());
}

#[tokio::test]
#[serial]
async fn lost_pause_ack_and_failed_freeze_never_authorize_a_kill() {
    let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|line| {
        if line.contains("/dispatch/freeze") {
            (
                200,
                json!({"frozen":true,"drained":false,"in_flight":1}).to_string(),
            )
        } else {
            (200, json!({"ok":true}).to_string())
        }
    });
    let _fixture = Fixture::new(&origin);
    let owner = ensure_managed_backend().await.unwrap();
    let meta = owner.handle.managed_gateway.as_ref().unwrap();
    let home = &meta.gateway_home;
    let lock = LifecycleLock::acquire().await.unwrap();
    fs::write(home.join("lost-ack"), "").unwrap();
    assert!(lifecycle::drain(&lock, meta, None).await.is_err());
    assert!(requests.lock().unwrap().is_empty());
    assert!(meta.peer.verify());
    assert!(!home.join(PLANNED_STOP_MARKER_FILENAME).exists());

    fs::remove_file(home.join("lost-ack")).unwrap();
    fs::write(home.join("busy"), "").unwrap();
    assert!(
        lifecycle::drain_with(&lock, meta, |_| async { lifecycle::Decision::Force })
            .await
            .is_err()
    );
    assert!(meta.peer.verify());
    let calls = fs::read_to_string(home.join("calls")).unwrap();
    assert!(!calls.contains("pause-for-update true"));
    assert!(calls.contains("cancel-update-pause"));
    assert!(!lock.host.join("managed-kanban-freeze.json").exists());
    let seen = requests.lock().unwrap();
    assert!(seen[0].contains("dispatch/freeze"));
    assert!(seen[1].contains("dispatch/unfreeze"));
    // The fixture exits on its own when its temporary home goes away.
}

#[tokio::test]
#[serial]
async fn detached_quit_switch_relaunch_cancel_and_verified_drain() {
    let (origin, requests) = crate::kanban_exit::tests::fake_dashboard(|line| {
        let body = if line.contains("/dispatch/freeze") {
            json!({"frozen":true,"drained":true,"in_flight":0})
        } else if line.contains("/boards") {
            json!({"boards":[{"slug":"default"}]})
        } else if line.contains("/workers/active") {
            json!({"workers":[{"task_id":"task1"}]})
        } else {
            json!({"ok":true})
        };
        (200, body.to_string())
    });
    let _fixture = Fixture::new(&origin);
    let live = ensure_managed_backend().await.unwrap();
    let meta = live.handle.managed_gateway.clone().unwrap();
    let home = &meta.gateway_home;
    assert_eq!(live.handle.ownership, BackendOwnership::ManagedDetached);
    let state = AppState::new();
    state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
    state.detach_for_exit();
    assert!(state.inner.lock().unwrap().dashboard_handle.is_none());
    assert!(meta.peer.verify());

    let syncs = std::sync::atomic::AtomicUsize::new(0);
    let live = crate::bootstrap::acquire_or_attach(None, true, || async {
        syncs.fetch_add(1, Ordering::SeqCst);
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(syncs.load(Ordering::SeqCst), 0);
    assert_eq!(live.handle.attached_pid, Some(meta.peer.pid));
    let lock = LifecycleLock::acquire().await.unwrap();
    let record: Value = serde_json::from_slice(&fs::read(lock.owner_path()).unwrap()).unwrap();
    for key in [
        "instance_id",
        "runtime_version",
        "kernel_version",
        "artifact_sha256",
        "source_commit",
        "local_dirty_hash",
        "executable_path",
        "bundled_env_hash",
    ] {
        assert!(record.get(key).is_some(), "{key}");
    }
    assert_eq!(
        live.handle.ownership_state.as_deref(),
        Some("managed-detached")
    );
    state.inner.lock().unwrap().dashboard_handle = Some(live.handle);
    crate::commands::connection::detach_current_backend(&state)
        .await
        .unwrap();
    assert!(meta.peer.verify());
    assert!(requests.lock().unwrap().is_empty());
    assert!(!home.join(PLANNED_STOP_MARKER_FILENAME).exists());
    // A mismatching generation is unknown. The same generation with
    // different build metadata is known drift.
    let mut changed = record.clone();
    changed["kernel_version"] = json!("different");
    lifecycle::write_record(&lock.owner_path(), &changed).unwrap();
    let stale = discover_existing(&lock)
        .await
        .unwrap()
        .unwrap()
        .admit(&lock)
        .await
        .unwrap();
    assert_eq!(
        stale.handle.ownership_state.as_deref(),
        Some("managed-stale")
    );
    drop(stale);
    fs::remove_file(lock.owner_path()).unwrap();
    // A script-launched peer cannot prove which script launched it after
    // losing its record. Keep the process alive but refuse silent adoption.
    assert!(attach_for_boot(&lock, None, true).await.is_err());
    assert!(meta.peer.verify());
    assert_eq!(fs::read_to_string(home.join("spawns")).unwrap(), "run\n");

    fs::write(home.join("busy"), "").unwrap();
    let calls = || fs::read_to_string(home.join("calls")).unwrap();
    let result = lifecycle::drain(&lock, &meta, None).await;
    assert!(result.unwrap_err().to_string().contains("取消"));
    assert!(calls().contains("cancel-update-pause"));
    assert!(!calls().contains("pause-for-update true"));
    assert!(
        requests.lock().unwrap().is_empty(),
        "idle wait must not freeze"
    );
    assert!(meta.peer.verify());

    // Recover a freeze left by a previous interrupted committed stop.
    let freeze = lock.host.join("managed-kanban-freeze.json");
    fs::write(
        &freeze,
        json!({"instance_id":meta.instance_id,"peer":meta.peer}).to_string(),
    )
    .unwrap();
    assert!(lifecycle::drain(&lock, &meta, None).await.is_err());
    assert!(!freeze.exists());
    assert!(requests.lock().unwrap()[0].contains("dispatch/unfreeze"));

    let mut wrong = meta.clone();
    wrong.instance_id = "replacement".into();
    let before = calls().matches("pause-for-update").count();
    assert!(lifecycle::drain(&lock, &wrong, None).await.is_err());
    assert_eq!(before, calls().matches("pause-for-update").count());
    assert!(meta.peer.verify());

    lifecycle::drain_with(&lock, &meta, |count| async move {
        assert_eq!(count, Some(1));
        lifecycle::Decision::Force
    })
    .await
    .unwrap();
    assert!(meta.peer.exited());
    assert!(calls().contains("pause-for-update false"));
    assert!(calls().contains("pause-for-update true"));
    for _ in 0..50 {
        if meta.planned_exit() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(meta.planned_exit());
    let seen = requests.lock().unwrap();
    assert!(seen[1].contains("dispatch/freeze"));
    assert!(seen.iter().any(|r| r.contains("/task1/reclaim")));
    for req in seen.iter() {
        let lower = req.to_lowercase();
        assert!(lower.contains("x-hermes-gateway-ticket: ticket-"));
        assert!(!lower.contains("authorization:") && !lower.contains("origin:"));
    }
}

#[test]
fn check_release_accepts_preview_suffix_at_or_above_floor_and_rejects_pre_floor_preview() {
    assert!(check_release("1.0.3-cn.15").is_ok());
    assert!(check_release("1.0.3-cn.18-preview").is_ok());
    assert!(check_release("runtime-v1.0.3-cn.18-preview").is_ok());
    assert!(check_release("1.0.4-cn.1-preview").is_ok());
    assert!(check_release("dev-local-20261229").is_ok());
    assert!(check_release("1.0.3-cn.14").is_err());
    assert!(check_release("1.0.3-cn.14-preview").is_err());
    assert!(check_release("runtime-v1.0.3-cn.14-preview").is_err());
    assert!(check_release("runtime-vdev-local-20261229").is_err());
    assert!(check_release("1.0.3-beta.1").is_err());
}

#[tokio::test]
#[serial]
async fn network_proxy_version_follows_the_admitted_child_across_reattach_and_restart() {
    use crate::network_proxy::{gateway, settings_path, Config, Mode, STORE};
    let (origin, _requests) = crate::kanban_exit::tests::fake_dashboard(|line| {
        let body = if line.contains("/dispatch/freeze") {
            json!({"frozen":true,"drained":true,"in_flight":0})
        } else {
            json!({"ok":true,"boards":[],"workers":[]})
        };
        (200, body.to_string())
    });
    let _fixture = Fixture::new(&origin);
    let home = runtime::hermes_home_dir();
    let path = settings_path(&home);
    let first = ensure_managed_backend().await.unwrap();
    let original = first.handle.managed_gateway.unwrap();
    assert_eq!(
        gateway::running(&home).await.unwrap().unwrap().version,
        Some(1)
    );
    let mut config = Config::default();
    config.mode = Mode::Direct;
    STORE.publish(path, config, 2).unwrap();
    let attached = ensure_managed_backend()
        .await
        .unwrap()
        .handle
        .managed_gateway
        .unwrap();
    assert_eq!(attached.peer, original.peer);
    assert_eq!(
        gateway::running(&home).await.unwrap().unwrap().version,
        Some(1)
    );
    let lock = LifecycleLock::acquire().await.unwrap();
    lifecycle::drain(&lock, &attached, None).await.unwrap();
    let next = ensure_locked(&lock)
        .await
        .unwrap()
        .handle
        .managed_gateway
        .unwrap();
    assert_ne!(next.peer, original.peer);
    assert_eq!(
        gateway::running(&home).await.unwrap().unwrap().version,
        Some(2)
    );
    // Save a different manual draft, then discard all in-memory history.
    // A new Desktop can recover the live Direct preference from disk alone.
    let fresh = crate::network_proxy::Store::default();
    let draft = Config::parse(
        json!({"schemaVersion":1,"mode":"manual","bypass":["private.invalid"],
        "manual":{"scheme":"http","host":"127.0.0.1","port":7890,"credentialRef":null}}),
    )
    .unwrap();
    fresh.publish(settings_path(&home), draft, 3).unwrap();
    drop(fresh);
    let reopened = crate::network_proxy::Store::default();
    let running = gateway::running(&home).await.unwrap().unwrap();
    let failed = reopened.read(settings_path(&home)).unwrap();
    assert_eq!(failed.version, 3);
    let restored = crate::commands::proxy::restore_preference(
        &reopened,
        &home,
        &running,
        None,
        failed.version,
    )
    .unwrap();
    assert_eq!(restored.config.mode.as_str(), "direct");
    assert_eq!(restored.version, 4);
    let file = settings_path(&home).with_extension("launch.json");
    let mut stamp: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert!(!stamp.to_string().contains("private.invalid"));
    assert_eq!(stamp["config"]["mode"], "direct");
    assert_eq!(stamp["pid"], next.peer.pid);
    assert_eq!(stamp["start_time"], next.peer.start_time);
    let mut poisoned = stamp.clone();
    poisoned["config"]["manual"]["host"] = json!("name:credential@localhost");
    lifecycle::write_record(&file, &poisoned).unwrap();
    assert!(gateway::running(&home)
        .await
        .unwrap()
        .unwrap()
        .config
        .is_none());
    stamp["start_time"] = json!(0);
    lifecycle::write_record(&file, &stamp).unwrap();
    assert_eq!(
        gateway::running(&home).await.unwrap().unwrap().version,
        None
    );
    lifecycle::drain(&lock, &next, None).await.unwrap();
}

mod handoff;
mod quit;
