//! Keep link ownership, frame validation and queue admission under one state lock.

use super::{current, stale, AppError, AppResult, AppStateInner, LinkClose};

pub(super) fn enqueue(
    inner: &mut AppStateInner,
    link_id: u64,
    data: String,
) -> AppResult<Option<LinkClose>> {
    let isolated = inner.connection_mode == crate::connection::ConnectionMode::Managed
        && !crate::commands::profiles::allows_named_profiles(inner);
    let link = current(inner, link_id)?;
    if link.spool.closed.is_some() {
        return Ok(link.spool.closed.clone());
    }
    if isolated {
        crate::commands::api_proxy::check_ws_frame(&data)?;
    }
    link.tx
        .as_ref()
        .ok_or_else(stale)?
        .try_send(data)
        .map_err(|_| AppError::GatewayWs("gateway send queue unavailable".into()))?;
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::connection::ConnectionMode;
    use crate::gateway_link::{close_link, install, reserve};
    use crate::process::managed_env::{
        replace_managed_gateway_scope, ManagedGatewayScope, TestReset,
    };
    use crate::state::AppState;
    use serde_json::json;
    use tokio::sync::mpsc;

    fn restricted_frames() -> Vec<String> {
        let mut frames = [
            "{",
            "null",
            "1",
            "true",
            r#""text""#,
            "[]",
            r#"[{"method":"profiles.create"}]"#,
            r#"[{"method":"session.list"}]"#,
            r#"{"method":null}"#,
            r#"{"method":3}"#,
            r#"{"method":[]}"#,
            r#"{"method":""}"#,
            r#"{"method":" "}"#,
            r#"{"method":" profiles.list"}"#,
            r#"{"method":"session.list\t"}"#,
            r#"{"method":"profiles.create","params":{"name":"default"}}"#,
            r#"{"method":"Profiles.Create","params":{"name":"default"}}"#,
        ]
        .map(str::to_owned)
        .to_vec();
        for method in [
            "profiles.configure",
            "profiles.describe",
            "profiles.set_asset",
            "profiles.get_asset",
            "PrOfIlEs.Future",
        ] {
            frames.push(json!({"method":method}).to_string());
            for params in [
                json!(null),
                json!([]),
                json!("default"),
                json!({}),
                json!({"name":1}),
                json!({"name":"work"}),
                json!({"name":"DEFAULT"}),
            ] {
                frames.push(json!({"method":method,"params":params}).to_string());
            }
        }
        for method in ["profiles.list", "profiles.configure", "session.list"] {
            for selector in ["profile", "recents_profile"] {
                for value in [
                    json!("work"),
                    json!(" default "),
                    json!(false),
                    json!(1),
                    json!([]),
                    json!({}),
                ] {
                    frames.push(
                        json!({"method":method,"params":{"name":"default",(selector):value}})
                            .to_string(),
                    );
                }
            }
        }
        frames
    }

    #[test]
    #[serial_test::serial]
    fn isolated_ws_blocks_invalid_frames_before_the_sender() {
        let home = tempfile::tempdir().unwrap();
        let _reset = TestReset;
        replace_managed_gateway_scope(
            ManagedGatewayScope::Isolated(home.path().canonicalize().unwrap()),
            None,
        )
        .unwrap();
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        let opening = reserve(&mut inner);
        let (tx, mut rx) = mpsc::channel(1);
        install(&mut inner, &opening, tx).unwrap();
        let mut leaks = Vec::new();
        for frame in restricted_frames() {
            let result = enqueue(&mut inner, opening.id, frame.clone());
            let received = rx.try_recv();
            if !matches!(result, Err(AppError::InvalidRequest(_)))
                || !matches!(received, Err(mpsc::error::TryRecvError::Empty))
            {
                leaks.push(frame);
            }
        }
        for frame in [
            r#"{"method":"profiles.list"}"#,
            r#"{"method":"profiles.configure","params":{"name":"default","profile":null}}"#,
            r#"{"method":"session.list","params":{"profile":"","recents_profile":"default"}}"#,
            r#"{"method":"session.resume","params":{"profile":"default","recents_profile":null}}"#,
            r#"{"jsonrpc":"2.0","id":"srq-1","result":{"profile":"work"}}"#,
            r#"{"id":2,"error":{"code":1},"params":{"profile":"work"}}"#,
        ] {
            assert!(enqueue(&mut inner, opening.id, frame.into())
                .unwrap()
                .is_none());
            assert_eq!(rx.try_recv().unwrap(), frame);
        }
        close_link(&mut inner, opening.id).unwrap();
        assert!(
            leaks.is_empty(),
            "{} frames passed the guard: {leaks:?}",
            leaks.len()
        );
    }

    #[test]
    #[serial_test::serial]
    fn shared_and_external_links_keep_the_original_frames() {
        let home = tempfile::tempdir().unwrap();
        let _reset = TestReset;
        let state = AppState::new();
        for mode in [
            ConnectionMode::Managed,
            ConnectionMode::Local,
            ConnectionMode::Remote,
        ] {
            if mode == ConnectionMode::Local {
                replace_managed_gateway_scope(
                    ManagedGatewayScope::Isolated(home.path().canonicalize().unwrap()),
                    None,
                )
                .unwrap();
            }
            let mut inner = state.inner.lock().unwrap();
            inner.connection_mode = mode;
            let opening = reserve(&mut inner);
            let (tx, mut rx) = mpsc::channel(1);
            install(&mut inner, &opening, tx).unwrap();
            for frame in restricted_frames() {
                assert!(enqueue(&mut inner, opening.id, frame.clone())
                    .unwrap()
                    .is_none());
                assert_eq!(rx.try_recv().unwrap(), frame);
            }
            close_link(&mut inner, opening.id).unwrap();
        }
    }
}
