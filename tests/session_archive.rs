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
    let active = root.join(if mode == ConnectionMode::Local {
        "profiles/work"
    } else {
        "profiles/A"
    });
    // Local CLI attachment reports the profile's home for both fields.
    let base = if mode == ConnectionMode::Local {
        active.as_path()
    } else {
        root
    };
    // Managed mode requires native ticket auth in production; exercise the same
    // local SQLite archive intercept with Local token-auth in this mock test.
    let wire_mode = if mode == ConnectionMode::Managed {
        ConnectionMode::Local
    } else {
        mode
    };
    api_request_impl_with_mode(
        ApiRequestInput {
            allow_model_endpoint: false,
            path: route.into(),
            method: Some(verb.into()),
            headers: None,
            body: None,
        },
        &server.uri(),
        None,
        active.to_str().unwrap(),
        base.to_str().unwrap(),
        wire_mode,
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn attached_named_cli_uses_its_own_home_and_the_real_profile_root() {
    let server = MockServer::start().await;
    let root = tempfile::tempdir().unwrap();
    let work = root.path().join("profiles/work");
    let sibling = root.path().join("profiles/team");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::create_dir_all(&sibling).unwrap();
    Mock::given(method("GET"))
        .and(path("/api/sessions"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "sessions": [{"id": "S", "profile": "work"}], "total": 1
        })))
        .mount(&server)
        .await;
    let call = |verb, route| request(&server, root.path(), ConnectionMode::Local, verb, route);
    let archived =
        |home: &Path| ui_store::read_archived_session_ids(home.to_str().unwrap()).contains("S");
    let route = "/api/sessions/S/archive?profile=work";
    assert_eq!(call("POST", route).await.status, 200);
    assert!(archived(&work));
    let list: Value = serde_json::from_str(&call("GET", "/api/sessions").await.body).unwrap();
    assert_eq!(list["total"], 0);
    let list: Value = serde_json::from_str(
        &call("GET", "/api/sessions?profile=work&include_archived=true")
            .await
            .body,
    )
    .unwrap();
    assert_eq!(list["sessions"][0]["archived"], true);
    assert_eq!(
        call("POST", "/api/sessions/S/archive?profile=team")
            .await
            .status,
        200
    );
    assert_eq!(
        call("POST", "/api/sessions/S/archive?profile=default")
            .await
            .status,
        200
    );
    assert_eq!(call("DELETE", route).await.status, 200);
    assert!(!archived(&work));
    assert!(archived(root.path()) && archived(&sibling));
    assert!(!work.join("profiles").exists());
}

#[tokio::test]
async fn backslashes_cannot_bypass_local_archive_filtering() {
    let server = MockServer::start().await;
    let root = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(root.path().join("profiles/A")).unwrap();
    let route = format!(r"{}\api\sessions", server.uri());
    let res = request(&server, root.path(), ConnectionMode::Managed, "GET", &route).await;
    assert_eq!(res.status, 400);
    assert!(server.received_requests().await.unwrap().is_empty());
    Mock::given(path("/api/sessions/search"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({"results": []})))
        .mount(&server)
        .await;
    let query = format!(r"{}/api/sessions/search?q=C:\work", server.uri());
    let res = request(&server, root.path(), ConnectionMode::Managed, "GET", &query).await;
    assert_eq!(res.status, 200);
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
    let active = root.path().join("profiles/A");
    std::fs::create_dir_all(&active).unwrap();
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
    assert!(active.read_dir().unwrap().next().is_none());
    assert!(!root.path().join("escape").exists());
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
