//! Interactive login for gated remote gateways (OAuth window + password form).
//!
//! Mirrors the official desktop's `openOauthLoginWindow` / password flow
//! (Hermes-CN-Core apps/desktop/electron/main.ts): open `{base}/login` in a
//! dedicated webview, let the user complete the IDP round-trip, then read the
//! resulting HttpOnly `hermes_session_at`/`rt` cookies out of the webview and
//! hand them to the Rust `OauthSession` cookie jar. Password providers skip
//! the webview entirely — a Rust `POST /auth/password-login` lands the same
//! Set-Cookie into the jar.
//!
//! The cookie session is verified (mint a ws-ticket + fetch identity) before
//! we report success, and persisted into connection.json so a saved login
//! survives restarts.

use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use crate::connection;
use crate::error::{AppError, AppResult};
use crate::oauth_session::{
    self, AuthIdentity, PersistedCookie, AT_COOKIE_VARIANTS, RT_COOKIE_VARIANTS,
};
use crate::state::AppState;

const LOGIN_WINDOW_LABEL: &str = "hermes-oauth-login";
const LOGIN_POLL_INTERVAL: Duration = Duration::from_millis(750);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OauthLoginInput {
    pub remote_url: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordLoginInput {
    pub remote_url: String,
    pub provider: String,
    pub username: String,
    pub password: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OauthLoginResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity: Option<AuthIdentity>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// In-progress logins, keyed by normalized base URL — single-flight so a
/// second click focuses the existing window instead of stacking a new one.
fn in_flight() -> &'static Mutex<std::collections::HashSet<String>> {
    static SET: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();
    SET.get_or_init(|| Mutex::new(std::collections::HashSet::new()))
}

/// Persist the current session cookies into connection.json when it is the
/// configured oauth remote for this URL (so a fresh login is remembered).
fn persist_login(base_url: &str, cookies: Vec<PersistedCookie>) {
    let mut config = connection::read_config();
    if config.matches_remote(base_url) {
        config.remote_session = Some(cookies);
        if config.remote_auth_mode == connection::RemoteAuthMode::Token {
            config.remote_auth_mode = connection::RemoteAuthMode::Oauth;
        }
        let _ = connection::write_config(&config);
    }
}

/// Verify a freshly-populated session (mint ticket + identity) and persist it.
async fn finish_login(
    base_url: &str,
    state: &AppState,
    previous: &Arc<oauth_session::OauthSession>,
    session: &Arc<oauth_session::OauthSession>,
) -> Result<AuthIdentity, AppError> {
    // A live ticket already proves the session; identity is best-effort.
    session.mint_ws_ticket().await?; // 401 → AuthSessionExpired
    let identity = session.fetch_me().await.unwrap_or(AuthIdentity {
        user_id: None,
        email: None,
        display_name: None,
        org_id: None,
        provider: None,
        expires_at: None,
    });
    let _update = connection::config_update();
    let mut inner = state.inner.lock()?;
    if !oauth_session::replace_current(previous, Some(session.clone())) {
        return Err(AppError::InvalidRequest("登录会话已更换".into()));
    }
    if inner
        .oauth_session
        .as_ref()
        .is_some_and(|active| Arc::ptr_eq(active, previous))
    {
        inner.invalidate_backend();
        inner.oauth_session = Some(session.clone());
        crate::commands::kanban_events::shutdown();
        crate::commands::voice_live::shutdown();
    }
    let cookies = session.export_cookies();
    drop(inner);
    persist_login(base_url, cookies);
    Ok(identity)
}

/// Open the OAuth login window and wait for the session cookie to appear.
#[tauri::command]
pub async fn connection_oauth_login(
    input: OauthLoginInput,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
) -> Result<OauthLoginResult, AppError> {
    let base_url = connection::normalize_remote_base_url(&input.remote_url)?;

    // Single-flight: focus the existing window if a login is already open.
    {
        let mut guard = in_flight().lock().unwrap();
        if guard.contains(&base_url) {
            if let Some(win) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
                let _ = win.set_focus();
            }
            return Err(AppError::InvalidRequest(
                "登录窗口已打开，请在窗口内完成登录".to_string(),
            ));
        }
        guard.insert(base_url.clone());
    }
    // Ensure we always clear the in-flight marker.
    let _guard = InFlightGuard(base_url.clone());

    let login_url = format!("{}/login", base_url);
    let url = url::Url::parse(&login_url)
        .map_err(|e| AppError::InvalidRequest("登录地址无效".into()).with_raw(e))?;

    // A prior window may linger if a previous attempt was force-closed.
    if let Some(existing) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        let _ = existing.destroy();
    }
    let window = WebviewWindowBuilder::new(&app, LOGIN_WINDOW_LABEL, WebviewUrl::External(url))
        // Browser cookies are not port-scoped. Do not seed a different
        // gateway's login from a previous webview's persistent store.
        .incognito(true)
        .title("登录远程 Hermes Agent")
        .inner_size(520.0, 720.0)
        .build()
        .map_err(|e| AppError::Internal("无法打开登录窗口".into()).with_raw(e))?;

    let previous = oauth_session::session_for(&base_url)?;
    let session = Arc::new(oauth_session::OauthSession::new(&base_url)?);
    let probe_url = url::Url::parse(&base_url)
        .map_err(|e| AppError::InvalidRequest("远程服务地址无效".into()).with_raw(e))?;

    let start = std::time::Instant::now();
    loop {
        // Window closed by the user before completing.
        if app.get_webview_window(LOGIN_WINDOW_LABEL).is_none() {
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some("登录窗口已关闭".to_string()),
            });
        }
        if start.elapsed() > LOGIN_TIMEOUT {
            let _ = window.destroy();
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some("登录超时（5 分钟）".to_string()),
            });
        }

        // Read cookies out of the webview (includes HttpOnly). Windows/WebView2
        // deadlocks if this is called from a sync command — we are inside an
        // async task, which is the documented-safe context.
        let mut extracted = window
            .cookies_for_url(probe_url.clone())
            .map(|cookies| extract_session_cookies(&cookies))
            .unwrap_or_default();
        // Wry's WKWebView URL filter compares Cookie.domain() with
        // Url::domain(). The latter is None for IP literals, so an otherwise
        // valid http://127.0.0.1 gateway returns an empty list. Fall back to
        // the full webview jar and apply our own exact-origin filter. Session
        // cookie names are still allowlisted before anything reaches reqwest.
        if extracted.is_empty() {
            if let Ok(cookies) = window.cookies() {
                extracted = extract_session_cookies_for_origin(&cookies, &probe_url);
            }
        }
        if extracted.iter().any(|c| is_at_variant(&c.name)) {
            session.import_cookies(&extracted);
            match finish_login(&base_url, &state, &previous, &session).await {
                Ok(identity) => {
                    let _ = window.destroy();
                    return Ok(OauthLoginResult {
                        ok: true,
                        identity: Some(identity),
                        error: None,
                    });
                }
                // Cookie present but not yet usable (mid-redirect); keep waiting.
                Err(AppError::AuthSessionExpired(_)) => {}
                Err(other) => {
                    let _ = window.destroy();
                    return Err(other);
                }
            }
        }
        tokio::time::sleep(LOGIN_POLL_INTERVAL).await;
    }
}

/// Password-provider login (no webview): POST credentials, land Set-Cookie.
#[tauri::command]
pub async fn connection_password_login(
    input: PasswordLoginInput,
    state: tauri::State<'_, AppState>,
) -> Result<OauthLoginResult, AppError> {
    let base_url = connection::normalize_remote_base_url(&input.remote_url)?;
    let previous = oauth_session::session_for(&base_url)?;
    let session = Arc::new(oauth_session::OauthSession::new(&base_url)?);
    let url = format!("{}/auth/password-login", base_url);

    let resp = session
        .client()
        .post(&url)
        .json(&serde_json::json!({
            "provider": input.provider,
            "username": input.username,
            "password": input.password,
        }))
        .send()
        .await
        .map_err(|e| {
            AppError::DashboardProbe("密码登录请求失败，请检查网络连接".into())
                .with_raw(e.without_url())
        })?;

    let status = resp.status().as_u16();
    match status {
        s if (200..300).contains(&s) => {}
        401 => {
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some("用户名或密码错误".to_string()),
            })
        }
        404 => {
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some("此服务未启用密码登录".to_string()),
            })
        }
        429 => {
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some("尝试过于频繁，请稍后再试".to_string()),
            })
        }
        503 => {
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some("此服务尚未设置登录方式".to_string()),
            })
        }
        other => {
            return Ok(OauthLoginResult {
                ok: false,
                identity: None,
                error: Some(format!("登录失败（HTTP {other}）")),
            })
        }
    }

    match finish_login(&base_url, &state, &previous, &session).await {
        Ok(identity) => Ok(OauthLoginResult {
            ok: true,
            identity: Some(identity),
            error: None,
        }),
        Err(AppError::AuthSessionExpired(_)) => Ok(OauthLoginResult {
            ok: false,
            identity: None,
            error: Some("登录未生效，请重试".to_string()),
        }),
        Err(other) => Err(other),
    }
}

/// Return the logged-in identity for a URL, or `ok:false` if not authenticated.
#[tauri::command]
pub async fn connection_auth_me(input: OauthLoginInput) -> Result<OauthLoginResult, AppError> {
    let base_url = connection::normalize_remote_base_url(&input.remote_url)?;
    let session = oauth_session::session_for(&base_url)?;
    if let Some(cookies) = connection::read_config().cookies_for(&base_url) {
        session.import_cookies(cookies);
    }
    match session.fetch_me().await {
        Ok(identity) => Ok(OauthLoginResult {
            ok: true,
            identity: Some(identity),
            error: None,
        }),
        Err(_) => Ok(OauthLoginResult {
            ok: false,
            identity: None,
            error: None,
        }),
    }
}

/// Log out: best-effort revoke on the server, clear the jar, persisted session,
/// and (if open) the login window's browsing data.
#[tauri::command]
pub async fn connection_oauth_logout(
    input: OauthLoginInput,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> AppResult<()> {
    let base_url = connection::normalize_remote_base_url(&input.remote_url)?;
    let session = oauth_session::session_for(&base_url)?;
    // Best-effort server-side revoke so the refresh token is invalidated.
    let _ = session
        .client()
        .post(format!("{}/auth/logout", base_url))
        .send()
        .await;
    {
        let _update = connection::config_update();
        let mut inner = state.inner.lock()?;
        // A logout request may finish after the user has signed in again.
        if !oauth_session::replace_current(&session, None) {
            return Ok(());
        }
        session.clear();
        if inner
            .oauth_session
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, &session))
        {
            inner.invalidate_backend();
            inner.oauth_session = None;
            crate::commands::kanban_events::shutdown();
            crate::commands::voice_live::shutdown();
        }
        drop(inner);
        let mut config = connection::read_config();
        if config.matches_remote(&base_url) {
            config.remote_session = None;
            let _ = connection::write_config(&config);
        }
    }

    // Best-effort: clear the login webview's cookies for a clean re-login.
    if let Some(win) = app.get_webview_window(LOGIN_WINDOW_LABEL) {
        let _ = win.clear_all_browsing_data();
        let _ = win.destroy();
    }
    Ok(())
}

fn is_at_variant(name: &str) -> bool {
    AT_COOKIE_VARIANTS.contains(&name)
}

fn is_session_cookie(name: &str) -> bool {
    AT_COOKIE_VARIANTS.contains(&name) || RT_COOKIE_VARIANTS.contains(&name)
}

/// Pull just the session AT/RT cookies out of the webview's cookie list.
fn extract_session_cookies(cookies: &[cookie::Cookie<'static>]) -> Vec<PersistedCookie> {
    cookies
        .iter()
        .filter(|c| is_session_cookie(c.name()))
        .map(|c| PersistedCookie {
            name: c.name().to_string(),
            value: c.value().to_string(),
            expires_at_ms: c
                .expires_datetime()
                .map(|t| (t.unix_timestamp().max(0) as u64) * 1000),
        })
        .collect()
}

/// WKWebView's URL-scoped cookie query drops IP-literal hosts on macOS because
/// `Url::domain()` is empty for an IP address. This fallback reads the webview
/// jar and keeps only Hermes session cookies belonging to the gateway host.
fn extract_session_cookies_for_origin(
    cookies: &[cookie::Cookie<'static>],
    origin: &url::Url,
) -> Vec<PersistedCookie> {
    let Some(origin_host) = origin.host_str() else {
        return Vec::new();
    };
    let scoped = cookies
        .iter()
        .filter(|cookie| {
            let Some(domain) = cookie.domain() else {
                return false;
            };
            domain
                .trim_start_matches('.')
                .eq_ignore_ascii_case(origin_host)
        })
        .cloned()
        .collect::<Vec<_>>();
    extract_session_cookies(&scoped)
}

/// RAII marker clearing the single-flight entry when a login attempt ends.
struct InFlightGuard(String);
impl Drop for InFlightGuard {
    fn drop(&mut self) {
        in_flight().lock().unwrap().remove(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cookie(name: &str, value: &str, domain: &str) -> cookie::Cookie<'static> {
        cookie::Cookie::build((name.to_string(), value.to_string()))
            .domain(domain.to_string())
            .path("/")
            .build()
    }

    #[test]
    fn origin_fallback_recovers_ip_literal_session_cookies() {
        let cookies = vec![
            cookie("hermes_session_at", "AT", "127.0.0.1"),
            cookie("hermes_session_rt", "RT", "127.0.0.1"),
        ];
        let origin = url::Url::parse("http://127.0.0.1:9131").unwrap();

        let extracted = extract_session_cookies_for_origin(&cookies, &origin);

        assert_eq!(extracted.len(), 2);
        assert!(extracted
            .iter()
            .any(|item| item.name == "hermes_session_at"));
        assert!(extracted
            .iter()
            .any(|item| item.name == "hermes_session_rt"));
    }

    #[test]
    fn origin_fallback_rejects_idp_and_unrelated_cookies() {
        let cookies = vec![
            cookie("hermes_session_at", "IDP", "login.example.com"),
            cookie("other", "VALUE", "gateway.example.com"),
            cookie("__Host-hermes_session_at", "GATEWAY", "gateway.example.com"),
        ];
        let origin = url::Url::parse("https://gateway.example.com").unwrap();

        let extracted = extract_session_cookies_for_origin(&cookies, &origin);

        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].name, "__Host-hermes_session_at");
        assert_eq!(extracted[0].value, "GATEWAY");
    }
}
