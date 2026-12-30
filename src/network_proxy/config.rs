//! Only canonical, credential-free settings cross the persistence/IPC boundary.
use serde::{Deserialize, Serialize};
use std::net::{Ipv4Addr, Ipv6Addr};
use url::Host;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    System,
    Manual,
    Direct,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Manual => "manual",
            Self::Direct => "direct",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scheme {
    Http,
    Https,
    #[serde(alias = "socks5h")]
    Socks5,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Manual {
    scheme: Scheme,
    host: String,
    port: u16,
    credential_ref: Option<()>,
}

impl Manual {
    pub fn scheme(&self) -> &'static str {
        match self.scheme {
            Scheme::Http => "http",
            Scheme::Https => "https",
            Scheme::Socks5 => "socks5",
        }
    }

    pub fn url(&self) -> String {
        let scheme = if self.scheme == Scheme::Socks5 {
            "socks5h"
        } else {
            self.scheme()
        };
        format!("{scheme}://{}:{}", self.host, self.port)
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Config {
    schema_version: u8,
    pub mode: Mode,
    pub manual: Manual,
    pub bypass: Vec<String>,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            schema_version: 1,
            mode: Mode::System,
            manual: Manual {
                scheme: Scheme::Http,
                host: "127.0.0.1".into(),
                port: 7890,
                credential_ref: None,
            },
            bypass: Vec::new(),
        }
    }
}

impl Config {
    // Accept untrusted IPC as Value. Serde's default enum/type errors can echo
    // the entire pasted value into an IPC rejection, including userinfo.
    pub fn parse(value: serde_json::Value) -> Result<Self, &'static str> {
        let manual = &value["manual"];
        if !manual["credentialRef"].is_null()
            || ["host", "scheme"]
                .iter()
                .any(|k| manual[k].as_str().is_some_and(|v| v.contains('@')))
        {
            return Err("proxy_auth_unsupported");
        }
        if !manual["port"]
            .as_u64()
            .is_some_and(|port| (1..=65535).contains(&port))
        {
            return Err("proxy_invalid_port");
        }
        let config: Self = serde_json::from_value(value).map_err(|_| "proxy_invalid_config")?;
        config.validate()
    }

    pub(super) fn validate(mut self) -> Result<Self, &'static str> {
        if self.schema_version != 1 || self.manual.port == 0 || self.bypass.len() > 128 {
            return Err("proxy_invalid_config");
        }
        self.manual.host = normalize_host(&self.manual.host).ok_or("proxy_invalid_host")?;
        let mut bypass = Vec::new();
        for item in self.bypass {
            let entry = normalize_bypass(&item).ok_or("proxy_invalid_bypass")?;
            if !bypass.contains(&entry) {
                bypass.push(entry);
            }
        }
        self.bypass = bypass;
        Ok(self)
    }
}

// Reject non-canonical numeric forms that URL parsers and proxy stacks
// interpret differently (octal, hex, abbreviated IPv4 and integer literals).
fn normalize_host(raw: &str) -> Option<String> {
    if raw.is_empty()
        || raw.len() > 1024
        || raw.contains(['%', '@', '/', '\\', '?', '#'])
        || raw.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return None;
    }
    if let Some(ip) = raw.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        return Some(format!("[{}]", ip.parse::<Ipv6Addr>().ok()?));
    }
    let host = raw.strip_suffix('.').unwrap_or(raw);
    match Host::parse(host).ok()? {
        Host::Ipv4(ip) if host.parse::<Ipv4Addr>().ok() == Some(ip) => Some(ip.to_string()),
        Host::Domain(name)
            if name.len() <= 253
                && name.split('.').all(|part| {
                    (1..=63).contains(&part.len())
                        && !part.starts_with('-')
                        && !part.ends_with('-')
                        && part.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                }) =>
        {
            Some(name)
        }
        _ => None,
    }
}

pub(super) fn normalize_bypass(raw: &str) -> Option<String> {
    if let Ok(ip) = raw.parse::<Ipv6Addr>() {
        return Some(ip.to_string());
    }
    let suffix = raw.strip_prefix("*.").or_else(|| raw.strip_prefix('.'));
    let host = normalize_host(suffix.unwrap_or(raw))?;
    if suffix.is_some() {
        return (!host.starts_with('[') && host.parse::<Ipv4Addr>().is_err())
            .then(|| format!(".{host}"));
    }
    Some(host.trim_matches(['[', ']']).to_owned())
}
