use hermes_agent_cn::commands::api_proxy::{
    api_request_impl_with_mode, ApiRequestInput, ApiRequestResult,
};
use hermes_agent_cn::connection::ConnectionMode;
use hermes_agent_cn::ui_store;
use serde_json::{json, Value};
use std::path::Path;
use wiremock::matchers::{method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn request(
    server: &MockServer,
    root: &Path,
    mode: ConnectionMode,
    verb: &str,
    route: &str,
) -> ApiRequestResult {
    api_request_impl_with_mode(
        ApiRequestInput {
            path: route.into(),
            method: Some(verb.into()),
            headers: None,
            body: None,
        },
        &server.uri(),
        None,
        root.join("profiles/A").to_str().unwrap(),
        root.to_str().unwrap(),
        mode,
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn archive_and_filter_only_the_selected_profiles_copy_of_the_same_id() {
    let server = MockServer::start().await;
    let root = tempfile::tempdir().unwrap();
    let a = root.path().join("profiles/A");
    let b = root.path().join("profiles/B");
    for (name, home) in [("A", &a), ("B", &b)] {
        std::fs::create_dir_all(home).unwrap();
        ui_store::set_session_archived(home.to_str().unwrap(), "S", false).unwrap();
        Mock::given(method("GET"))
            .and(path("/api/sessions"))
            .and(query_param("profile", name))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "sessions": [{"id": "S", "profile": name}], "total": 1
            })))
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/api/sessions/search"))
            .and(query_param("profile", name))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!({
                "results": [{"session_id": "S", "profile": name}]
            })))
            .mount(&server)
            .await;
    }
    let call = |verb, route| request(&server, root.path(), ConnectionMode::Managed, verb, route);
    let archived =
        |home: &Path| ui_store::read_archived_session_ids(home.to_str().unwrap()).contains("S");
    let body = |res: ApiRequestResult| {
        assert_eq!(res.status, 200, "{}", res.body);
        serde_json::from_str::<Value>(&res.body).unwrap()
    };
    let route = "/api/sessions/S/archive?profile=%42";
    assert_eq!(body(call("POST", route).await)["archived"], true);
    assert_eq!((archived(&a), archived(&b)), (false, true));
    assert_eq!(
        body(call("GET", "/api/sessions?profile=A").await)["total"],
        1
    );
    assert_eq!(
        body(call("GET", "/api/sessions?profile=B").await)["total"],
        0
    );
    let list = body(call("GET", "/api/sessions?include_archived=true&profile=B").await);
    assert_eq!(list["sessions"][0]["archived"], true);
    let search = body(call("GET", "/api/sessions/search?q=S&profile=B").await);
    assert_eq!(search["results"], json!([]));
    let search = body(call("GET", "/api/sessions/search?q=S&profile=A").await);
    assert_eq!(search["results"][0]["session_id"], "S");
    assert_eq!(body(call("DELETE", route).await)["archived"], false);
    assert_eq!((archived(&a), archived(&b)), (false, false));
    assert_eq!(
        body(call("GET", "/api/sessions?profile=B").await)["total"],
        1
    );

    // A legacy unscoped write still targets A. Undoing B must leave A archived.
    body(call("PUT", "/api/sessions/S/archive").await);
    body(call("POST", route).await);
    body(call("DELETE", route).await);
    assert_eq!((archived(&a), archived(&b)), (true, false));
}

#[tokio::test]
async fn invalid_archive_profiles_fail_before_forwarding_or_opening_a_local_store() {
    let server = MockServer::start().await;
    let root = tempfile::tempdir().unwrap();
    let absolute = format!("{}/api/profiles/%2e%2e/sessions/S/archive", server.uri());
    for (verb, route) in [
        ("POST", "/api/sessions/S/archive?profile=../escape"),
        ("DELETE", "/api/sessions/S/archive?profile=%2E%2E%2Fescape"),
        ("GET", "/api/sessions?profile=%2e%2e%5cescape"),
        ("GET", "/api/sessions/search?q=S&profile=A&profile=B"),
        ("PUT", "/api/sessions/S/archive?profile="),
        ("POST", absolute.as_str()),
        ("GET", "/api/profiles/../escape/sessions/search?q=S"),
    ] {
        let res = request(&server, root.path(), ConnectionMode::Managed, verb, route).await;
        assert_eq!(res.status, 400, "{route}");
    }
    assert!(root.path().read_dir().unwrap().next().is_none());
    assert!(server.received_requests().await.unwrap().is_empty());
}

#[tokio::test]
async fn remote_archive_and_list_never_require_or_create_local_profile_dirs() {
    let server = MockServer::start().await;
    let root = tempfile::tempdir().unwrap();
    Mock::given(query_param("profile", "B"))
        .respond_with(ResponseTemplate::new(200).set_body_string("remote"))
        .expect(3)
        .mount(&server)
        .await;
    for (verb, route) in [
        ("POST", "/api/sessions/S/archive?profile=B"),
        ("GET", "/api/sessions?profile=B"),
        ("DELETE", "/api/sessions/S/archive?profile=B"),
    ] {
        let res = request(&server, root.path(), ConnectionMode::Remote, verb, route).await;
        assert_eq!(res.body, "remote");
    }
    assert!(root.path().read_dir().unwrap().next().is_none());
}
