//! Validate selectors before ticket issuance, local disk access or WS delivery.
//! The ticket resolver prioritizes one selector. A handler can also read a
//! later query parameter, the JSON body, or a different header.

use super::{normalized_path, ApiRequestInput, AppError};
use crate::process::gateway_control::{
    native_grant_purpose, profile_collection_route, GatewayTicketPurpose,
};

fn denied() -> AppError {
    AppError::InvalidRequest("隔离网关仅支持默认档案".into())
}

fn named(value: &str) -> bool {
    !matches!(value.trim(), "" | "default")
}

/// Validate one outbound JSON-RPC frame for a single-profile link.
pub(crate) fn check_ws_frame(data: &str) -> Result<(), AppError> {
    use serde_json::Value;

    let Ok(Value::Object(frame)) = serde_json::from_str(data) else {
        return Err(AppError::InvalidRequest(
            "隔离网关需要单条 JSON-RPC 消息".into(),
        ));
    };
    let Some(method) = frame.get("method") else {
        // Responses to server requests carry no routing method.
        return Ok(());
    };
    let method = method
        .as_str()
        .filter(|name| !name.is_empty() && name.trim() == *name)
        .ok_or_else(|| AppError::InvalidRequest("无效的 JSON-RPC 方法名".into()))?
        .to_ascii_lowercase();
    let params = frame.get("params").and_then(Value::as_object);
    if method == "profiles.create" {
        return Err(denied());
    }
    // Future profile operations must explicitly target the default profile.
    if method.starts_with("profiles.")
        && method != "profiles.list"
        && params.and_then(|p| p.get("name")).and_then(Value::as_str) != Some("default")
    {
        return Err(denied());
    }
    if let Some(params) = params {
        for key in ["profile", "recents_profile"] {
            if params.get(key).is_some_and(|value| {
                !value.is_null() && !matches!(value.as_str(), Some("" | "default"))
            }) {
                return Err(denied());
            }
        }
    }
    Ok(())
}

pub(super) fn check(input: &ApiRequestInput) -> Result<(), AppError> {
    let method = input
        .method
        .as_deref()
        .unwrap_or("GET")
        .to_ascii_uppercase();
    let path = normalized_path(&input.path).ok_or_else(denied)?;
    let route = path.to_ascii_lowercase();
    if matches!(
        native_grant_purpose(&input.path, &method),
        GatewayTicketPurpose::NativeProfileCreate | GatewayTicketPurpose::NativeProfileRegistry
    ) {
        return Err(denied());
    }
    if route == "/api/profiles" {
        if !matches!(method.as_str(), "GET" | "HEAD") {
            return Err(denied());
        }
    } else if route.starts_with("/api/profiles/") {
        if profile_collection_route(&route, Some(&method)).is_some() {
            if matches!(
                route.as_str(),
                "/api/profiles/import" | "/api/profiles/active"
            ) && method != "GET"
            {
                return Err(denied());
            }
        } else {
            let suffix = &path["/api/profiles/".len()..];
            if suffix.split('/').next() != Some("default")
                || (suffix == "default" && !matches!(method.as_str(), "GET" | "HEAD"))
            {
                return Err(denied());
            }
        }
    } else if route.starts_with("/dashboard-plugins/@") {
        let selector = &path["/dashboard-plugins/@".len()..];
        if selector.split('/').next() != Some("default") {
            return Err(denied());
        }
    } else if let Some(rest) = path.strip_prefix("/__hermes_cron_runs/") {
        if rest.split('/').next() != Some("default") {
            return Err(denied());
        }
    }

    let query = input
        .path
        .split('#')
        .next()
        .and_then(|s| s.split_once('?'))
        .map_or("", |(_, q)| q);
    if url::form_urlencoded::parse(query.as_bytes())
        .any(|(key, value)| matches!(key.as_ref(), "profile" | "recents_profile") && named(&value))
        || input
            .headers
            .iter()
            .flatten()
            .any(|(key, value)| key.eq_ignore_ascii_case("X-Hermes-Profile") && named(value))
    {
        return Err(denied());
    }
    if let Some(body) = input
        .body
        .as_deref()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
    {
        if let Some(profile) = body.get("profile").filter(|v| !v.is_null()) {
            if profile.as_str().is_none_or(named) {
                return Err(denied());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_assets_use_only_the_exact_default_selector() {
        let request = |path: &str| {
            check(&ApiRequestInput {
                allow_model_endpoint: false,
                path: path.into(),
                method: None,
                headers: None,
                body: None,
            })
        };
        for path in [
            "/dashboard-plugins/@default/main.js",
            "/dashboard-plugins/%40%64efault/main.js?rev=1",
            "/dashboard-plugins/common/style.css",
        ] {
            assert!(request(path).is_ok(), "{path}");
        }
        let denied = [
            "/dashboard-plugins/@work/main.js",
            "/dashboard-plugins/@DEFAULT/main.js",
            "/dashboard-plugins/@%77ork/main.js",
            "/dashboard-plugins/%40work/main.js",
            "/dashboard-plugins/@default/../@work/main.js",
            "/dashboard-plugins/@default/%2e%2e/%40work/main.js",
            "/dashboard-plugins/@",
            "/DASHBOARD-PLUGINS/@work/",
            "http://127.0.0.1:9120/dashboard-plugins/@work/main.js",
        ];
        let leaks: Vec<_> = denied
            .into_iter()
            .filter(|path| !matches!(request(path), Err(AppError::InvalidRequest(_))))
            .collect();
        assert!(leaks.is_empty(), "{leaks:?}");
    }
}
