use super::*;

#[test]
fn unusable_owners_still_require_a_verified_local_identity() {
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path();
    let pid = std::process::id();
    let peer = Peer::read(pid).unwrap();
    let legacy = json!({"hermes_home":home,"pid":pid,"start_time":peer.start_time,
        "kind":"hermes-gateway","code_version":"0.21.0"});
    let mut failed = legacy.clone();
    failed["state"] = json!("failed");
    for (reply, expected) in [
        (legacy, UnusableReason::Legacy),
        (failed, UnusableReason::Failed),
    ] {
        let Probe::UnusableOwner(owner) = decode_probe(home, reply.clone(), pid).unwrap() else {
            panic!("unusable owner must never be admitted");
        };
        assert_eq!(owner.reason, expected);
        assert_eq!(owner.peer, peer);
        assert_eq!(owner.home, home);
        for (key, bad) in [
            ("pid", json!(pid + 1)),
            ("start_time", json!(peer.start_time + 2)),
            ("hermes_home", json!(home.parent())),
            ("sessions_only", json!(true)),
            ("state", Value::Null),
            ("state", json!(42)),
            ("state", json!("unknown")),
            ("kind", json!("other")),
        ] {
            let mut invalid = reply.clone();
            invalid[key] = bad;
            assert!(decode_probe(home, invalid, pid).is_err(), "{key}");
        }
    }
    for invalid in [json!({}), json!([]), json!("not JSON"), Value::Null] {
        assert!(decode_probe(home, invalid, pid).is_err());
    }
}

#[test]
fn refuses_session_only_wrong_home_and_invalid_endpoint_before_adoption() {
    let dir = tempfile::tempdir().unwrap();
    let pid = std::process::id();
    let peer = Peer::read(pid).unwrap();
    let mut reply = json!({"hermes_home":dir.path(),"pid":pid,"start_time":peer.start_time,
        "api_origin":"http://127.0.0.1:9120","state":"ready","runtime_protocol":1,"instance_id":"a",
        "capabilities":["session-authority-v1"]});
    assert!(matches!(
        decode_probe(dir.path(), reply.clone(), pid),
        Ok(Probe::Ready(_))
    ));
    for state in ["starting", "draining"] {
        reply["state"] = json!(state);
        assert!(matches!(
            decode_probe(dir.path(), reply.clone(), pid),
            Ok(Probe::InTransition)
        ));
    }
    reply["state"] = json!("ready");
    for (field, value) in [
        ("sessions_only", json!(true)),
        ("hermes_home", json!(dir.path().parent())),
        ("api_origin", json!("http://evil.example")),
        ("runtime_protocol", json!(2)),
        ("capabilities", json!([])),
        ("start_time", json!(peer.start_time + 2)),
        ("start_time", json!("bad")),
    ] {
        let mut invalid = reply.clone();
        invalid[field] = value;
        assert!(decode_probe(dir.path(), invalid, pid).is_err(), "{field}");
    }
    reply["start_time"] = json!(peer.start_time + 1);
    assert_eq!(decode_probe(dir.path(), reply, pid).is_ok(), cfg!(windows));
    for (owner, code) in [
        (
            super::super::gateway_control_windows::RefusedOwner::GatewayElevated,
            "gateway_elevated",
        ),
        (
            super::super::gateway_control_windows::RefusedOwner::GatewayOtherSession,
            "gateway_other_session",
        ),
    ] {
        assert_eq!(
            control_error(ControlError::RefusedOwner(owner)).code(),
            code
        );
    }
    managed_gateway::write_planned_stop_marker(dir.path(), &peer).unwrap();
    let marker: Value =
        serde_json::from_slice(&fs::read(dir.path().join(".gateway-planned-stop.json")).unwrap())
            .unwrap();
    assert_eq!(marker["target_pid"], pid);
    assert_eq!(marker["target_start_time"], peer.start_time);
    assert!(marker["written_at"].as_str().unwrap().ends_with('Z'));
}
