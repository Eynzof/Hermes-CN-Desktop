//! Parse large frames before taking the state lock. Decide ownership, profile
//! isolation and queue admission together under the lock.

use super::{current, stale, AppError, AppResult, AppStateInner, LinkClose};
use crate::{commands::api_proxy::check_ws_frame, turn_notify};

// 50 MiB from the picker expands to ~67 MiB plus the JSON-RPC envelope.
const MAX_OUTBOUND_FRAME_BYTES: usize = 72 * 1024 * 1024;

fn check_frame_size(bytes: usize) -> AppResult<()> {
    if bytes > MAX_OUTBOUND_FRAME_BYTES {
        return Err(AppError::InvalidRequest(
            "单条消息或附件过大（超过 72 MB 传输上限），请压缩或拆分后重试。".into(),
        ));
    }
    Ok(())
}

// Borrow the flat, string-valued request emitted by gateway-rpc.ts. Only
// omit the binary field from the guard's input, never a routing selector.
// Other shapes (including escaped values) go through the original parser.
fn attachment_envelope(data: &str) -> Option<String> {
    #[derive(serde::Deserialize, serde::Serialize)]
    #[serde(deny_unknown_fields)]
    struct Attachment<'a> {
        jsonrpc: &'a str,
        id: &'a str,
        method: &'a str,
        #[serde(borrow)]
        params: std::collections::BTreeMap<&'a str, Option<&'a str>>,
    }
    // Serde also accepts positional arrays for structs. The guard requires an object.
    if !data.trim_start().starts_with('{') {
        return None;
    }
    let mut frame: Attachment<'_> = serde_json::from_str(data).ok()?;
    let field = match frame.method {
        "image.attach_bytes" => "content_base64",
        "file.attach" => "data_url",
        _ => return None,
    };
    frame.params.remove(field).flatten()?;
    serde_json::to_string(&frame).ok()
}

pub(super) struct PreparedFrame {
    data: String,
    profile_check: Option<AppResult<()>>,
}

pub(super) fn prepare(data: String) -> AppResult<(PreparedFrame, Option<turn_notify::Outbound>)> {
    check_frame_size(data.len())?;
    let large = data.len() > 1024 * 1024;
    let envelope = if large {
        attachment_envelope(&data)
    } else {
        None
    };
    let profile_check = large.then(|| check_ws_frame(envelope.as_deref().unwrap_or(&data)));
    let observed = if envelope.is_some() {
        None
    } else {
        turn_notify::parse_outbound(&data)
    };
    Ok((
        PreparedFrame {
            data,
            profile_check,
        },
        observed,
    ))
}

pub(super) fn enqueue(
    inner: &mut AppStateInner,
    link_id: u64,
    frame: PreparedFrame,
) -> AppResult<Option<LinkClose>> {
    let isolated = inner.connection_mode == crate::connection::ConnectionMode::Managed
        && !crate::commands::profiles::allows_named_profiles(inner);
    let link = current(inner, link_id)?;
    if link.spool.closed.is_some() {
        return Ok(link.spool.closed.clone());
    }
    if isolated {
        frame
            .profile_check
            .unwrap_or_else(|| check_ws_frame(&frame.data))?;
    }
    link.tx
        .as_ref()
        .ok_or_else(stale)?
        .try_send(frame.data)
        .map_err(|_| AppError::GatewayWs("消息发送队列暂不可用，请重新连接".into()))?;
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
    use pretty_assertions::assert_eq;
    use serde_json::json;
    use tokio::sync::mpsc;

    #[test]
    fn message_size_limit_is_inclusive_and_uses_mb_in_the_error() {
        check_frame_size(72 * 1024 * 1024).unwrap();
        let error = check_frame_size(72 * 1024 * 1024 + 1).unwrap_err();
        assert_eq!(error.code(), "invalid_request");
        assert_eq!(
            error.to_string(),
            "请求参数无效：单条消息或附件过大（超过 72 MB 传输上限），请压缩或拆分后重试。"
        );
    }

    #[test]
    fn base64_attachments_fit_outbound_without_raising_the_inbound_limit() {
        use base64::Engine;

        assert_eq!(crate::gateway_link::MAX_FRAME_BYTES, 16 * 1024 * 1024);
        for (mib, method, key, prefix) in [
            (20, "image.attach_bytes", "content_base64", ""),
            (
                50,
                "file.attach",
                "data_url",
                "data:application/octet-stream;base64,",
            ),
        ] {
            let mut frame = format!(
                r#"{{"jsonrpc":"2.0","id":"w1","method":"{method}","params":{{"session_id":"s","{key}":"{prefix}"#
            );
            base64::engine::general_purpose::STANDARD
                .encode_string(vec![0; mib * 1024 * 1024], &mut frame);
            frame.push_str(r#"","profile":"default"}}"#);
            let len = frame.len();
            assert!(attachment_envelope(&frame).unwrap().len() < 256);
            let (prepared, observed) = prepare(frame).unwrap();
            assert!(observed.is_none());
            assert!(matches!(prepared.profile_check, Some(Ok(()))));
            assert_eq!(prepared.data.len(), len);
        }
    }

    #[test]
    fn attachment_guard_preserves_selectors_and_falls_back_on_other_shapes() {
        for (method, field) in [
            ("image.attach_bytes", "content_base64"),
            ("file.attach", "data_url"),
        ] {
            let data = "A".repeat(1024 * 1024);
            for selector in [
                r#""profile":"work""#,
                r#""recents_profile":"work""#,
                r#""pro\u0066ile":"work""#,
                r#""profile":true"#,
            ] {
                let frame = format!(
                    r#"{{"jsonrpc":"2.0","id":"w1","method":"{method}","params":{{"{field}":"{data}",{selector}}}}}"#
                );
                let (prepared, _) = prepare(frame).unwrap();
                assert!(matches!(
                    prepared.profile_check,
                    Some(Err(AppError::InvalidRequest(_)))
                ));
            }
        }
        for other in [
            r#"["2.0","w1","image.attach_bytes",{"content_base64":"AA=="}]"#,
            r#"{"jsonrpc":"2.0","id":"w1","method":"image.attach_bytes","params":{"content_base64":"AA=="},"method":"profiles.create"}"#,
            r#"{"jsonrpc":"2.0","id":"w1","method":"file.attach","params":{"data_url":"malformed"}"#,
        ] {
            assert!(attachment_envelope(other).is_none());
            assert!(check_ws_frame(other).is_err());
        }
    }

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
        // Exercise the precomputed guard at queue admission in both isolated
        // and unrestricted modes. Selectors can follow the binary field.
        frames.push(
            json!({
                "jsonrpc": "2.0", "id": "w1", "method": "image.attach_bytes",
                "params": {"content_base64": "A".repeat(1024 * 1024), "profile": "work"}
            })
            .to_string(),
        );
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
            let result = enqueue(&mut inner, opening.id, prepare(frame.clone()).unwrap().0);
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
            assert!(
                enqueue(&mut inner, opening.id, prepare(frame.into()).unwrap().0)
                    .unwrap()
                    .is_none()
            );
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
                assert!(
                    enqueue(&mut inner, opening.id, prepare(frame.clone()).unwrap().0)
                        .unwrap()
                        .is_none()
                );
                assert_eq!(rx.try_recv().unwrap(), frame);
            }
            close_link(&mut inner, opening.id).unwrap();
        }
    }
}
