//! Validate all selectors before minting a ticket or running a disk intercept.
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
