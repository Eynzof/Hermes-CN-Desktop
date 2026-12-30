//! A draft must never publish a configuration or consult a saved credential.
use super::{Config, Mode, Routes, System};
use serde::Serialize;
use std::{
    error::Error,
    time::{Duration, Instant},
};

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Status {
    Ok,
    TargetRespondedAuthOrLimit,
    ProxyUnreachable,
    ProtocolMismatch,
    ProxyAuthRequired,
    TlsError,
    Timeout,
    BypassedDirect,
    ConflictBlocked,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    target: String,
    status: Status,
    elapsed_ms: u64,
    route: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    http_status: Option<u16>,
}

fn classify(err: &reqwest::Error) -> Status {
    if err.is_timeout() {
        return Status::Timeout;
    }
    // Connectors can wrap a TLS or SOCKS failure in a generic connection
    // error. Prefer the innermost recognized cause and expose only its code.
    let mut status = Status::ProxyUnreachable;
    let mut source = err.source();
    while let Some(cause) = source {
        let message = cause.to_string().to_ascii_lowercase();
        if message.contains("proxy authorization required")
            || message.contains("proxy authentication required")
            || message.contains("does not support user/pass authentication")
            || message.contains("implements authentication incorrectly")
            || message.contains("credentials not accepted")
        {
            status = Status::ProxyAuthRequired;
        } else if message.contains("corrupt message")
            || message.contains("invalidcontenttype")
            || message.contains("failed parsing server response")
            || message.contains("tunnel error: unsuccessful")
            || message.contains("invalid version")
        {
            status = Status::ProtocolMismatch;
        } else if message.contains("certificate")
            || message.contains("tls")
            || message.contains("ssl")
            || message.contains("fatal alert")
            || message.contains("handshakefailure")
        {
            status = Status::TlsError;
        } else if message.contains("failed to create underlying connection") {
            status = Status::ProxyUnreachable;
        }
        source = cause.source();
    }
    status
}

pub(crate) async fn run(config: Config, target: String) -> Result<Probe, &'static str> {
    let url = url::Url::parse(match target.as_str() {
        "duckduckgo" => "https://duckduckgo.com/",
        "xai" => "https://api.x.ai/",
        _ => return Err("proxy_invalid_target"),
    })
    .map_err(|_| "proxy_invalid_target")?;
    let start = Instant::now();
    let system = System::read();
    let routes = Routes::new(&config, &system)?;
    let selected = routes.select(&url);
    let proxied = selected.is_some();
    let mut result = Probe {
        target,
        status: Status::ConflictBlocked,
        route: "none",
        elapsed_ms: 0,
        http_status: None,
    };
    if (config.mode == Mode::Manual && system.bypass.iter().any(|entry| entry == "*"))
        || (config.mode == Mode::System && system.invalid)
        || selected
            .as_ref()
            .is_some_and(|proxy| !proxy.username().is_empty() || proxy.password().is_some())
    {
        return Ok(result);
    }
    result.route = if proxied { "proxy" } else { "direct" };
    // A manual test must never make an unproxied request to the public
    // target. Report the exception before opening any socket.
    if config.mode == Mode::Manual && !proxied {
        result.status = Status::BypassedDirect;
        return Ok(result);
    }
    let client = routes
        .builder(reqwest::Client::builder())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(8))
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "proxy_client_unavailable")?;
    // Drop the response immediately after headers. No body, cookies or caller
    // headers are read, retried or forwarded to a redirect destination.
    result.status = match client.get(url).send().await {
        Ok(response) => {
            let code = response.status().as_u16();
            result.http_status = Some(code);
            match code {
                407 => Status::ProxyAuthRequired,
                401 | 403 | 429 => Status::TargetRespondedAuthOrLimit,
                _ => Status::Ok,
            }
        }
        Err(err) => classify(&err),
    };
    result.elapsed_ms = start.elapsed().as_millis() as u64;
    Ok(result)
}
