// Session archive state management.
//
// Replaces the archive logic in hermes-cn-ui-v1/apps/desktop/src/main/main.ts
// lines 289-411. Manages local UI state that tracks which sessions are
// "archived" (hidden from the session list but not deleted from the backend).

use std::collections::HashSet;
use std::path::Path;
use std::sync::LazyLock;

use crate::profile_name::is_valid_profile_name;
use crate::ui_store;

static ARCHIVE_ROUTE_RE: LazyLock<regex::Regex> = LazyLock::new(|| {
    // Capture even a malformed multi-segment selector so validation rejects
    // it before the HTTP client can resolve traversal segments.
    regex::Regex::new(r"^/?api(?:/profiles/(?P<profile>.*?))?/sessions(?:/(?P<id>[^/]+)/archive|(?P<search>/search))?/?$")
        .expect("valid archive route regex")
});

#[cfg(test)]
fn normalize_ids(ids: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && seen.insert(s.clone()))
        .collect()
}

pub fn read_archive_state(hermes_home: &str) -> HashSet<String> {
    ui_store::read_archived_session_ids(hermes_home)
}

pub fn write_archive_state(hermes_home: &str, ids: &HashSet<String>) -> Result<(), String> {
    let current = ui_store::read_archived_session_ids(hermes_home);
    for id in current.difference(ids) {
        ui_store::set_session_archived(hermes_home, id, false).map_err(|e| e.to_string())?;
    }
    for id in ids {
        ui_store::set_session_archived(hermes_home, id, true).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn decode_session_id(raw: &str) -> Option<String> {
    let decoded = urlencoding::decode(raw).ok()?;
    let id = decoded.trim();
    (!id.is_empty()).then(|| id.to_owned())
}

pub(crate) enum ArchiveRoute {
    Pass,
    Reply(u16, serde_json::Value),
    Filter(ArchiveFilter),
}

/// Captured before the HTTP request, so a soft switch during the fetch cannot
/// change the profile used to filter its response.
pub(crate) struct ArchiveFilter {
    home: String,
    search: bool,
    include_archived: bool,
}

fn archive_home(
    active_home: &str,
    home_base: &str,
    profile: Option<&str>,
) -> Result<String, &'static str> {
    // A local `hermes -p work` attachment reports .../profiles/work for
    // both homes. Use its actual parent for siblings and the default store.
    let active = Path::new(active_home);
    let (own_name, root) =
        if let Some(dir) = active.parent().filter(|dir| dir.ends_with("profiles")) {
            let name = active
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("无效的会话档案名")?;
            if !is_valid_profile_name(name)
                || dir.is_symlink()
                || active.is_symlink()
                || !active.is_dir()
            {
                return Err("无效的当前会话档案目录");
            }
            let root = dir
                .parent()
                .and_then(Path::to_str)
                .ok_or("无效的会话档案根目录")?;
            (name, root)
        } else {
            ("default", home_base)
        };
    if profile.unwrap_or(own_name) != "default"
        && crate::process::managed_env::is_isolated_base(Path::new(root))
    {
        return Err("隔离网关仅支持默认档案");
    }
    let home = match profile {
        None => active_home.to_owned(),
        Some(name) if name == own_name => active_home.to_owned(),
        Some("default") => root.to_owned(),
        Some(name) => {
            if !is_valid_profile_name(name) || root.trim().is_empty() {
                return Err("无效的会话档案名或根目录");
            }
            let profiles = Path::new(root).join("profiles");
            let target = profiles.join(name);
            if profiles.is_symlink() || target.is_symlink() || !target.is_dir() {
                return Err("会话档案目录不存在或是符号链接");
            }
            target.to_str().ok_or("无效的会话档案目录")?.to_owned()
        }
    };
    if home.trim().is_empty() || ui_store::db_path(&home).is_symlink() {
        return Err("无效的会话归档库路径");
    }
    Ok(home)
}

/// Resolve the selector once for both the local write and GET list/search
/// paths. Do not normalize dot segments before validating a path selector.
pub(crate) fn archive_route(
    path: &str,
    method: &str,
    active_home: &str,
    home_base: &str,
) -> ArchiveRoute {
    let path = path.split('#').next().unwrap_or_default();
    let (route, query) = path.split_once('?').unwrap_or((path, ""));
    let Some(caps) = ARCHIVE_ROUTE_RE.captures(route) else {
        return ArchiveRoute::Pass;
    };
    let id = caps.name("id");
    if id.is_none() && !method.eq_ignore_ascii_case("GET") {
        return ArchiveRoute::Pass;
    }

    let bad_request = |error: &str| ArchiveRoute::Reply(400, serde_json::json!({"error": error}));
    let mut profile = match caps.name("profile") {
        Some(raw) => match urlencoding::decode(raw.as_str()) {
            Ok(name) => Some(name),
            Err(_) => return bad_request("无效的会话档案名"),
        },
        None => None,
    };
    let mut include_archived = false;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "profile" if profile.is_some() => return bad_request("重复的会话档案参数"),
            "profile" => profile = Some(value),
            "include_archived" => include_archived = value == "true",
            _ => {}
        }
    }
    let home = match archive_home(active_home, home_base, profile.as_deref()) {
        Ok(home) => home,
        Err(error) => return bad_request(error),
    };
    let Some(raw_id) = id else {
        return ArchiveRoute::Filter(ArchiveFilter {
            home,
            search: caps.name("search").is_some(),
            include_archived,
        });
    };
    let Some(session_id) = decode_session_id(raw_id.as_str()) else {
        return bad_request("无效的会话 ID");
    };
    let archived = match method.to_ascii_uppercase().as_str() {
        "POST" | "PUT" => true,
        "DELETE" => false,
        _ => return ArchiveRoute::Reply(405, serde_json::json!({"message": "method not allowed"})),
    };
    // A single upsert cannot overwrite concurrent changes to other sessions.
    if let Err(error) = ui_store::set_session_archived(&home, &session_id, archived) {
        return ArchiveRoute::Reply(500, serde_json::json!({"error": error.to_string()}));
    }
    ArchiveRoute::Reply(
        200,
        serde_json::json!({
            "ok": true, "session_id": session_id, "archived": archived,
        }),
    )
}

/// Filter or annotate archived sessions in a /api/sessions or
/// /api/sessions/search response.
///
/// Default (no `include_archived=true`): archived sessions are removed from the
/// list (and `total` adjusted), hiding them from the active view.
///
/// With `include_archived=true`: archived sessions are kept and each is
/// annotated with `"archived": true` so the desktop UI can present a dedicated
/// "archived" scope. Non-archived items are left untouched (an absent field
/// means "not archived" on the frontend).
pub(crate) fn filter_archived_from_response(filter: ArchiveFilter, body: &str) -> String {
    let ArchiveFilter {
        home,
        search,
        include_archived,
    } = filter;
    // The profile may have been removed while the dashboard was responding.
    // Filtering must never recreate its directory or an empty database.
    let db = ui_store::db_path(&home);
    if db.is_symlink() || !db.is_file() {
        return body.to_owned();
    }
    let archived = read_archive_state(&home);
    if archived.is_empty() {
        // Nothing to strip or annotate, in either mode.
        return body.to_string();
    }

    let mut data: serde_json::Value = match serde_json::from_str(body) {
        Ok(d) => d,
        Err(_) => return body.to_string(),
    };

    if !search {
        if let Some(sessions) = data.get_mut("sessions").and_then(|s| s.as_array_mut()) {
            if include_archived {
                annotate_archived(sessions, "id", &archived);
            } else {
                let before = sessions.len();
                sessions.retain(|s| {
                    s.get("id")
                        .and_then(|id| id.as_str())
                        .map(|id| !archived.contains(id))
                        .unwrap_or(true)
                });
                let removed = before - sessions.len();
                if removed > 0 {
                    data["raw_count"] = serde_json::json!(before);
                    if let Some(total) = data["total"].as_i64() {
                        data["raw_total"] = serde_json::json!(total);
                        data["total"] = serde_json::json!(std::cmp::max(0, total - removed as i64));
                    }
                }
            }
        }
    } else if let Some(results) = data.get_mut("results").and_then(|r| r.as_array_mut()) {
        if include_archived {
            annotate_archived(results, "session_id", &archived);
        } else {
            results.retain(|r| {
                r.get("session_id")
                    .and_then(|id| id.as_str())
                    .map(|id| !archived.contains(id))
                    .unwrap_or(true)
            });
        }
    }

    serde_json::to_string(&data).unwrap_or_else(|_| body.to_string())
}

/// Set `"archived": true` on each object whose `id_field` value is in the
/// archived set. Objects not in the set are left untouched.
fn annotate_archived(items: &mut [serde_json::Value], id_field: &str, archived: &HashSet<String>) {
    for item in items.iter_mut() {
        let is_archived = item
            .get(id_field)
            .and_then(|id| id.as_str())
            .map(|id| archived.contains(id))
            .unwrap_or(false);
        if is_archived {
            if let Some(obj) = item.as_object_mut() {
                obj.insert("archived".to_string(), serde_json::Value::Bool(true));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    fn home_str(dir: &TempDir) -> &str {
        dir.path().to_str().unwrap()
    }

    // -------- normalize_ids --------

    #[test]
    fn normalize_dedups_and_trims() {
        let input = vec![
            "  a  ".to_string(),
            "b".to_string(),
            "a".to_string(),
            "".to_string(),
            "   ".to_string(),
            "b".to_string(),
        ];
        assert_eq!(
            normalize_ids(&input),
            vec!["a".to_string(), "b".to_string()]
        );
    }

    #[test]
    fn normalize_preserves_first_occurrence_order() {
        let input = vec!["z".to_string(), "a".to_string(), "z".to_string()];
        assert_eq!(
            normalize_ids(&input),
            vec!["z".to_string(), "a".to_string()]
        );
    }

    fn extract_archive_session_id(path: &str) -> Option<String> {
        let home = TempDir::new().unwrap();
        let (status, body) = handle_archive_request(path, "POST", home_str(&home))?;
        assert_eq!(status, 200);
        Some(body["session_id"].as_str()?.to_owned())
    }

    fn handle_archive_request(
        path: &str,
        method: &str,
        home: &str,
    ) -> Option<(u16, serde_json::Value)> {
        match archive_route(path, method, home, home) {
            ArchiveRoute::Reply(status, body) => Some((status, body)),
            _ => None,
        }
    }

    fn filter_archived_from_response(path: &str, method: &str, home: &str, body: &str) -> String {
        match archive_route(path, method, home, home) {
            ArchiveRoute::Filter(filter) => super::filter_archived_from_response(filter, body),
            ArchiveRoute::Pass => body.to_owned(),
            ArchiveRoute::Reply(_, err) => panic!("unexpected response: {err}"),
        }
    }

    // -------- extract_archive_session_id --------

    #[test]
    fn extract_matches_canonical_path() {
        assert_eq!(
            extract_archive_session_id("/api/sessions/abc123/archive"),
            Some("abc123".to_string())
        );
    }

    #[test]
    fn extract_matches_with_query_string() {
        assert_eq!(
            extract_archive_session_id("/api/sessions/abc123/archive?force=true"),
            Some("abc123".to_string())
        );
    }

    #[test]
    fn extract_decodes_url_encoded_id() {
        assert_eq!(
            extract_archive_session_id("/api/sessions/abc%20def/archive"),
            Some("abc def".to_string())
        );
    }

    #[test]
    fn extract_rejects_non_archive_paths() {
        assert_eq!(extract_archive_session_id("/api/sessions"), None);
        assert_eq!(extract_archive_session_id("/api/sessions/abc"), None);
        assert_eq!(
            extract_archive_session_id("/api/sessions/abc/archive/extra"),
            None
        );
    }

    #[test]
    fn extract_rejects_empty_id() {
        // The regex requires a non-empty session segment; double slash matches
        // nothing because [^/]+ won't consume an empty path component.
        assert_eq!(extract_archive_session_id("/api/sessions//archive"), None);
    }

    // -------- read / write archive state --------

    #[test]
    fn read_archive_state_empty_when_no_ui_store_rows() {
        let dir = TempDir::new().unwrap();
        let state = read_archive_state(home_str(&dir));
        assert!(state.is_empty());
    }

    #[test]
    fn write_then_read_roundtrip() {
        let dir = TempDir::new().unwrap();
        let mut ids = HashSet::new();
        ids.insert("a".to_string());
        ids.insert("b".to_string());

        write_archive_state(home_str(&dir), &ids).unwrap();
        let restored = read_archive_state(home_str(&dir));
        assert_eq!(restored, ids);
    }

    #[test]
    fn read_archive_state_recovers_from_missing_ui_store() {
        let dir = TempDir::new().unwrap();
        let state = read_archive_state(home_str(&dir));
        assert!(state.is_empty());
    }

    #[test]
    fn write_creates_directory_if_missing() {
        let dir = TempDir::new().unwrap();
        let nested = dir.path().join("nested");
        let nested_str = nested.to_str().unwrap();
        let mut ids = HashSet::new();
        ids.insert("x".to_string());
        write_archive_state(nested_str, &ids).unwrap();
        assert_eq!(read_archive_state(nested_str), ids);
    }

    // -------- handle_archive_request --------

    #[test]
    fn archive_selectors_follow_the_profile_root_and_reject_ambiguous_paths() {
        let root = TempDir::new().unwrap();
        let base = home_str(&root);
        let a = root.path().join("profiles/A");
        let b = root.path().join("profiles/B");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let active = a.to_str().unwrap();
        let sibling = b.to_str().unwrap();
        assert_eq!(archive_home(base, base, Some("default")).unwrap(), base);
        assert_eq!(archive_home(active, base, None).unwrap(), active);
        assert_eq!(archive_home(active, base, Some("default")).unwrap(), base);
        let route = |path| archive_route(path, "POST", active, base);
        for path in [
            "/api/profiles/../sessions/S/archive",
            "/api/profiles/..%2Fescape/sessions/S/archive",
            "/api/profiles/B/sessions/S/archive?profile=A",
            "/api/sessions/S/archive?profile=missing",
        ] {
            assert!(matches!(route(path), ArchiveRoute::Reply(400, _)), "{path}");
        }
        assert!(!root.path().join("profiles/missing").exists());
        assert!(matches!(
            route("/api/profiles/%42/sessions/S/archive"),
            ArchiveRoute::Reply(200, _)
        ));
        assert!(read_archive_state(sibling).contains("S"));
        assert!(!ui_store::db_path(active).exists());
        assert!(!ui_store::db_path(base).exists());
    }

    #[cfg(unix)]
    #[test]
    fn archive_rejects_redirected_profile_or_database() {
        let root = TempDir::new().unwrap();
        let base = home_str(&root);
        let profiles = root.path().join("profiles");
        let a = profiles.join("A");
        std::fs::create_dir_all(&a).unwrap();
        std::os::unix::fs::symlink(&a, profiles.join("B")).unwrap();
        assert!(archive_home(base, base, Some("B")).is_err());
        let link = profiles.join("B");
        let linked_home = link.to_str().unwrap();
        assert!(archive_home(linked_home, linked_home, Some("B")).is_err());
        assert!(archive_home(linked_home, linked_home, None).is_err());
        std::os::unix::fs::symlink(
            ui_store::db_path(base),
            ui_store::db_path(a.to_str().unwrap()),
        )
        .unwrap();
        assert!(archive_home(base, base, Some("A")).is_err());
    }

    #[test]
    fn handle_post_adds_session_to_state() {
        let dir = TempDir::new().unwrap();
        let (status, body) =
            handle_archive_request("/api/sessions/s1/archive", "POST", home_str(&dir))
                .expect("matching path returns Some");
        assert_eq!(status, 200);
        assert_eq!(body["session_id"], "s1");
        assert_eq!(body["archived"], true);
        assert!(read_archive_state(home_str(&dir)).contains("s1"));
    }

    #[test]
    fn handle_put_adds_session_to_state() {
        let dir = TempDir::new().unwrap();
        let (status, body) =
            handle_archive_request("/api/sessions/s1/archive", "PUT", home_str(&dir))
                .expect("matching path returns Some");
        assert_eq!(status, 200);
        assert_eq!(body["archived"], true);
    }

    #[test]
    fn handle_delete_removes_session_from_state() {
        let dir = TempDir::new().unwrap();
        let mut existing = HashSet::new();
        existing.insert("s1".to_string());
        write_archive_state(home_str(&dir), &existing).unwrap();

        let (status, body) =
            handle_archive_request("/api/sessions/s1/archive", "DELETE", home_str(&dir))
                .expect("matching path returns Some");
        assert_eq!(status, 200);
        assert_eq!(body["archived"], false);
        assert!(!read_archive_state(home_str(&dir)).contains("s1"));
    }

    #[test]
    fn handle_get_returns_405_method_not_allowed() {
        let dir = TempDir::new().unwrap();
        let (status, _) = handle_archive_request("/api/sessions/s1/archive", "GET", home_str(&dir))
            .expect("matching path returns Some");
        assert_eq!(status, 405);
    }

    #[test]
    fn handle_non_matching_path_returns_none() {
        let dir = TempDir::new().unwrap();
        assert!(handle_archive_request("/api/sessions", "POST", home_str(&dir)).is_none());
        assert!(handle_archive_request("/api/other", "POST", home_str(&dir)).is_none());
    }

    // -------- filter_archived_from_response --------

    fn sessions_body() -> String {
        serde_json::json!({
            "sessions": [
                {"id": "s1", "name": "alpha"},
                {"id": "s2", "name": "beta"},
                {"id": "s3", "name": "gamma"},
            ],
            "total": 3,
        })
        .to_string()
    }

    fn search_body() -> String {
        serde_json::json!({
            "results": [
                {"session_id": "s1", "snippet": "a"},
                {"session_id": "s2", "snippet": "b"},
            ],
        })
        .to_string()
    }

    fn archive(home: &str, ids: &[&str]) {
        let set: HashSet<String> = ids.iter().map(|s| s.to_string()).collect();
        write_archive_state(home, &set).unwrap();
    }

    #[test]
    fn filter_removes_archived_from_sessions_response() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s2"]);
        let out =
            filter_archived_from_response("/api/sessions", "GET", home_str(&dir), &sessions_body());
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let ids: Vec<&str> = v["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["s1", "s3"]);
        assert_eq!(v["total"], 2);
        assert_eq!(v["raw_count"], 3);
        assert_eq!(v["raw_total"], 3);
    }

    #[test]
    fn filter_removes_archived_from_search_response() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s1"]);
        let out = filter_archived_from_response(
            "/api/sessions/search",
            "GET",
            home_str(&dir),
            &search_body(),
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let ids: Vec<&str> = v["results"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["session_id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["s2"]);
    }

    #[test]
    fn filter_passes_through_for_non_get() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s1"]);
        let body = sessions_body();
        let out = filter_archived_from_response("/api/sessions", "POST", home_str(&dir), &body);
        assert_eq!(out, body);
    }

    #[test]
    fn filter_annotates_archived_when_include_archived_set() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s2"]);
        let out = filter_archived_from_response(
            "/api/sessions?include_archived=true",
            "GET",
            home_str(&dir),
            &sessions_body(),
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let sessions = v["sessions"].as_array().unwrap();
        // Nothing is removed: all three sessions remain, total untouched.
        let ids: Vec<&str> = sessions.iter().map(|s| s["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["s1", "s2", "s3"]);
        assert_eq!(v["total"], 3);
        // The archived one carries archived:true; the others have no such field.
        assert_eq!(sessions[0].get("archived"), None);
        assert_eq!(sessions[1]["archived"], serde_json::json!(true));
        assert_eq!(sessions[2].get("archived"), None);
    }

    #[test]
    fn filter_annotates_archived_search_results_when_include_archived_set() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s1"]);
        let out = filter_archived_from_response(
            "/api/sessions/search?include_archived=true",
            "GET",
            home_str(&dir),
            &search_body(),
        );
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        let results = v["results"].as_array().unwrap();
        // Both results kept; only the archived one is annotated.
        let ids: Vec<&str> = results
            .iter()
            .map(|r| r["session_id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["s1", "s2"]);
        assert_eq!(results[0]["archived"], serde_json::json!(true));
        assert_eq!(results[1].get("archived"), None);
    }

    #[test]
    fn filter_include_archived_with_empty_set_is_unchanged() {
        let dir = TempDir::new().unwrap();
        let body = sessions_body();
        let out = filter_archived_from_response(
            "/api/sessions?include_archived=true",
            "GET",
            home_str(&dir),
            &body,
        );
        assert_eq!(out, body);
    }

    #[test]
    fn filter_passes_through_when_archive_set_empty() {
        let dir = TempDir::new().unwrap();
        let body = sessions_body();
        let out = filter_archived_from_response("/api/sessions", "GET", home_str(&dir), &body);
        assert_eq!(out, body);
    }

    #[test]
    fn filter_passes_through_malformed_body() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s1"]);
        let body = "{not valid json";
        let out = filter_archived_from_response("/api/sessions", "GET", home_str(&dir), body);
        assert_eq!(out, body);
    }

    #[test]
    fn filter_passes_through_unrelated_path() {
        let dir = TempDir::new().unwrap();
        archive(home_str(&dir), &["s1"]);
        let body = "{}";
        let out = filter_archived_from_response("/api/other", "GET", home_str(&dir), body);
        assert_eq!(out, body);
    }
}
