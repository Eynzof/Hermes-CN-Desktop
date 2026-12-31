use super::{Config, Mode, System};
use reqwest::{Client, ClientBuilder, Proxy};
use std::net::IpAddr;
use url::{Host, Url};

pub(crate) fn loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(host)) => {
            let name = host.trim_end_matches('.');
            name == "localhost" || name.ends_with(".localhost")
        }
        Some(Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(Host::Ipv6(ip)) => {
            ip.is_loopback()
                || ip.is_unspecified()
                || ip
                    .to_ipv4_mapped()
                    .is_some_and(|ip| ip.is_loopback() || ip.is_unspecified())
        }
        None => false,
    }
}

const LOCAL_DOMAIN_SUFFIXES: &[&str] = &[
    ".local",
    ".docker.internal",
    ".containers.internal",
    ".lima.internal",
];

fn is_local_ipv4(ip: std::net::Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    let is_cgnat = a == 100 && (64..=127).contains(&b);
    ip.is_private() || ip.is_link_local() || is_cgnat
}

pub(crate) fn local_host(url: &Url) -> bool {
    if loopback(url) {
        return true;
    }
    match url.host() {
        Some(Host::Domain(host)) => {
            let host = host.trim_end_matches('.');
            !host.contains('.')
                || LOCAL_DOMAIN_SUFFIXES
                    .iter()
                    .any(|suffix| host.ends_with(suffix))
        }
        Some(Host::Ipv4(ip)) => is_local_ipv4(ip),
        Some(Host::Ipv6(ip)) => {
            ip.is_unique_local()
                || ip.is_unicast_link_local()
                || ip.to_ipv4_mapped().is_some_and(is_local_ipv4)
        }
        None => false,
    }
}

/// A pair for the existing gateway transports. Remote sessions retain their
/// original environment, cookies and timeout. A native ticket always uses the
/// direct client, even if a future control channel supplies a different origin.
pub(crate) struct GatewayClients {
    pub direct: Client,
    remote: Client,
}

impl GatewayClients {
    pub fn new(builder: impl Fn() -> ClientBuilder) -> Self {
        Self {
            direct: builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("local gateway client"),
            remote: builder().build().expect("remote gateway client"),
        }
    }

    pub fn for_url(&self, base: &str) -> &Client {
        if Url::parse(base).is_ok_and(|url| !loopback(&url)) {
            &self.remote
        } else {
            &self.direct
        }
    }
}

#[derive(Clone)]
pub(super) struct Routes {
    http: Option<Url>,
    https: Option<Url>,
    bypass: Vec<String>,
    inherited: usize,
}

impl Routes {
    pub(super) fn new(config: &Config, system: &System) -> Result<Self, &'static str> {
        let (http, https) = match config.mode {
            Mode::Manual => {
                let url = Url::parse(&config.manual.url()).map_err(|_| "proxy_invalid_host")?;
                // Proxy::custom treats an invalid returned URL as a direct
                // connection. Validate before publishing the routing table.
                Proxy::all(url.clone()).map_err(|_| "proxy_invalid_host")?;
                (Some(url.clone()), Some(url))
            }
            Mode::System => (system.http.clone(), system.https.clone()),
            Mode::Direct => (None, None),
        };
        let mut bypass = system.bypass.clone();
        bypass.extend(config.bypass.iter().cloned());
        Ok(Self {
            http,
            https,
            bypass,
            inherited: system.bypass.len(),
        })
    }

    pub(super) fn select(&self, url: &Url) -> Option<Url> {
        if local_host(url) {
            return None;
        }
        let host = url
            .host_str()?
            .trim_end_matches('.')
            .trim_matches(['[', ']']);
        if self.bypass.iter().enumerate().any(|(i, entry)| {
            // Conventional NO_PROXY bare domains include subdomains. The UI
            // accepts exact hosts as well as explicit .domain suffix rules.
            matches_bypass(host, entry)
                || (i < self.inherited
                    && host
                        .strip_suffix(entry)
                        .is_some_and(|prefix| prefix.ends_with('.')))
        }) {
            return None;
        }
        match url.scheme() {
            "http" => self.http.clone(),
            "https" => self.https.clone(),
            _ => None,
        }
    }

    pub(super) fn builder(&self, builder: ClientBuilder) -> ClientBuilder {
        let builder = builder.no_proxy();
        if self.http.is_none() && self.https.is_none() {
            return builder;
        }
        // reqwest invokes the selector for the destination of each connection,
        // including a new origin reached by a validated image redirect.
        let routes = self.clone();
        builder.proxy(Proxy::custom(move |url| routes.select(url)))
    }
}

fn matches_bypass(host: &str, entry: &str) -> bool {
    if entry == "*" || host == entry {
        return true;
    }
    if let Some(suffix) = entry.strip_prefix('.') {
        return host == suffix || host.ends_with(entry);
    }
    let Some((network, bits)) = entry.split_once('/') else {
        return false;
    };
    match (
        host.parse::<IpAddr>(),
        network.parse::<IpAddr>(),
        bits.parse::<u32>(),
    ) {
        (Ok(IpAddr::V4(a)), Ok(IpAddr::V4(b)), Ok(n)) => {
            (a.to_bits() ^ b.to_bits()).leading_zeros() >= n
        }
        (Ok(IpAddr::V6(a)), Ok(IpAddr::V6(b)), Ok(n)) => {
            (a.to_bits() ^ b.to_bits()).leading_zeros() >= n
        }
        _ => false,
    }
}
