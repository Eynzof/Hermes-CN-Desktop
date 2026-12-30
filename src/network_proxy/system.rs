//! Read only static settings. Never evaluate PAC, resolve an auto-config URL,
//! copy system credentials into saved preferences or serialize raw settings.
use serde::Serialize;
#[cfg(target_os = "macos")]
use system_configuration::core_foundation::{
    array::CFArray,
    base::{CFType, TCFType},
    dictionary::CFDictionary,
    number::CFNumber,
    string::CFString,
};
use url::Url;

#[derive(Default, Clone, PartialEq, Eq)]
pub(super) struct System {
    pub http: Option<Url>,
    pub https: Option<Url>,
    pub bypass: Vec<String>,
    complex: bool,
    os_configured: bool,
    environment: bool,
    pub invalid: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Summary {
    source: &'static str,
    configured: bool,
    scheme: Option<String>,
    pac_or_complex: bool,
}

impl Summary {
    pub fn read() -> Self {
        System::read().summary()
    }
}

impl System {
    pub fn read() -> Self {
        Self::read_with(platform(), |key| std::env::var_os(key))
    }

    fn read_with(mut settings: Self, var: impl Fn(&str) -> Option<std::ffi::OsString>) -> Self {
        settings.os_configured = settings.has_platform_proxy();
        for key in ["NO_PROXY", "no_proxy"] {
            if let Some(list) = var(key).and_then(|v| v.into_string().ok()) {
                settings.add_bypass(&list);
            }
        }
        if var("REQUEST_METHOD").is_none() {
            let get = |key: &str| {
                [key.to_string(), key.to_ascii_lowercase()]
                    .iter()
                    .filter_map(|name| var(name).and_then(|v| v.into_string().ok()))
                    .find(|value| !value.trim().is_empty())
            };
            let all = get("ALL_PROXY");
            for (key, endpoint) in [
                ("HTTP_PROXY", &mut settings.http),
                ("HTTPS_PROXY", &mut settings.https),
            ] {
                if let Some(raw) = get(key).or_else(|| all.clone()) {
                    settings.environment = true;
                    *endpoint = server(&raw);
                    settings.invalid |= endpoint.is_none();
                }
            }
        }
        settings
    }

    fn has_platform_proxy(&self) -> bool {
        self.http.is_some() || self.https.is_some() || self.complex
    }

    pub fn summary(&self) -> Summary {
        // One environment variable applies only to its own protocol. Platform
        // readers flag partial OS configurations separately.
        let complex = self.complex
            || self.invalid
            || matches!((&self.http, &self.https), (Some(a), Some(b)) if a != b);
        let source = match (self.environment, self.os_configured) {
            (true, true) => "mixed",
            (true, false) => "environment",
            (false, true) => {
                if cfg!(windows) {
                    "windows"
                } else {
                    "macos"
                }
            }
            (false, false) => "none",
        };
        Summary {
            source,
            configured: self.os_configured || self.environment,
            scheme: self
                .http
                .as_ref()
                .or(self.https.as_ref())
                .filter(|_| !complex)
                .map(|u| u.scheme().to_owned()),
            pac_or_complex: complex,
        }
    }

    fn add_bypass(&mut self, list: &str) {
        for item in list
            .split([',', ';'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            // <local> is Windows' wildcard for single-label hosts.
            if item.eq_ignore_ascii_case("<local>") {
                continue;
            }
            if let Some(entry) = exception(item) {
                if !self.bypass.contains(&entry) {
                    self.bypass.push(entry);
                }
            } else {
                self.complex = true;
            }
        }
    }
}

pub(super) fn exception(item: &str) -> Option<String> {
    if item == "*" {
        return Some("*".to_owned());
    }
    if let Some((ip, prefix)) = item.split_once('/') {
        // macOS abbreviates IPv4 networks (e.g. 169.254/16). Keep the
        // strict IP parser for all octets and never pad an IPv6 literal.
        let ip = if ip.contains(':') {
            std::net::IpAddr::V6(ip.parse().ok()?)
        } else {
            let missing = 4usize.checked_sub(ip.split('.').count())?;
            let full = format!("{ip}{}", ".0".repeat(missing));
            std::net::IpAddr::V4(full.parse().ok()?)
        };
        let prefix = prefix.parse::<u8>().ok()?;
        return (prefix <= if ip.is_ipv4() { 32 } else { 128 }).then(|| format!("{ip}/{prefix}"));
    }
    super::config::normalize_bypass(item)
}

// System and administrator settings may already contain credentials. They
// stay inside reqwest; the settings summary exposes only the protocol.
fn server(raw: &str) -> Option<Url> {
    let raw = raw.trim();
    let url = if raw.contains("://") {
        Url::parse(raw)
    } else {
        Url::parse(&format!("http://{raw}"))
    }
    .ok()?;
    (url.has_host()
        && matches!(url.scheme(), "http" | "https" | "socks5" | "socks5h")
        && matches!(url.path(), "" | "/")
        && url.query().is_none()
        && url.fragment().is_none()
        && url.port() != Some(0))
    .then_some(url)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform() -> System {
    System::default()
}

#[cfg(windows)]
fn platform() -> System {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let Ok(settings) = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
    else {
        return System::default();
    };
    let automatic = settings
        .open_subkey("Connections")
        .ok()
        .and_then(|k| k.get_raw_value("DefaultConnectionSettings").ok())
        .and_then(|v| v.bytes.get(8).copied())
        .is_some_and(|flags| flags & 0x0c != 0)
        || settings.get_value::<u32, _>("AutoDetect").unwrap_or(0) != 0
        || settings
            .get_value::<String, _>("AutoConfigURL")
            .is_ok_and(|s| !s.trim().is_empty());
    let mut result = System {
        complex: automatic,
        ..Default::default()
    };
    if settings.get_value::<u32, _>("ProxyEnable").unwrap_or(0) != 0 {
        let servers: String = settings.get_value("ProxyServer").unwrap_or_default();
        result.http = windows_server(&servers, "http").and_then(server);
        result.https = https_server(&servers).and_then(server);
        result.complex |= result.http != result.https || result.http.is_none();
        let exceptions: String = settings.get_value("ProxyOverride").unwrap_or_default();
        result.add_bypass(&exceptions);
    }
    result
}

#[cfg(any(windows, test))]
fn https_server(servers: &str) -> Option<&str> {
    windows_server(servers, "https")
}

#[cfg(any(windows, test))]
fn windows_server<'a>(servers: &'a str, protocol: &str) -> Option<&'a str> {
    if !servers.contains('=') {
        return Some(servers.trim());
    }
    servers.split(';').find_map(|pair| {
        let (scheme, server) = pair.split_once('=')?;
        scheme
            .trim()
            .eq_ignore_ascii_case(protocol)
            .then(|| server.trim())
    })
}

#[cfg(target_os = "macos")]
type Settings = CFDictionary<CFString, CFType>;

#[cfg(target_os = "macos")]
fn number(settings: &Settings, key: &str) -> Option<i32> {
    settings
        .find(CFString::new(key))?
        .downcast::<CFNumber>()?
        .to_i32()
}

#[cfg(target_os = "macos")]
fn mac_endpoint(settings: &Settings, kind: &str) -> Option<String> {
    if number(settings, &format!("{kind}Enable"))? != 1 {
        return None;
    }
    let host = settings
        .find(CFString::new(&format!("{kind}Proxy")))?
        .downcast::<CFString>()?
        .to_string();
    let host = if host.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("[{host}]")
    } else {
        host
    };
    let port = u16::try_from(number(settings, &format!("{kind}Port"))?).ok()?;
    Some(format!("{host}:{port}"))
}

#[cfg(target_os = "macos")]
fn mac_exceptions(settings: &Settings) -> String {
    let mut exceptions = Vec::new();
    if let Some(list) = settings
        .find(CFString::new("ExceptionsList"))
        .and_then(|v| v.downcast::<CFArray>())
    {
        for item in &list {
            // SAFETY: SystemConfiguration returns a property list array of CF objects.
            let value = unsafe { CFType::wrap_under_get_rule(*item) };
            if let Some(name) = value.downcast::<CFString>() {
                exceptions.push(name.to_string());
            }
        }
    }
    exceptions.join(",")
}

#[cfg(all(test, target_os = "macos"))]
fn mac_https_proxy(settings: &Settings) -> Option<(String, String)> {
    Some((mac_endpoint(settings, "HTTPS")?, mac_exceptions(settings)))
}

#[cfg(target_os = "macos")]
fn platform() -> System {
    use system_configuration::dynamic_store::SCDynamicStoreBuilder;
    let Some(settings) = SCDynamicStoreBuilder::new("hermes-network-proxy")
        .build()
        .and_then(|store| store.get_proxies())
    else {
        return System::default();
    };
    mac_system(&settings)
}

#[cfg(target_os = "macos")]
fn mac_system(settings: &Settings) -> System {
    let socks = mac_endpoint(settings, "SOCKS").and_then(|s| server(&format!("socks5h://{s}")));
    // HTTPSEnable identifies HTTPS destinations, not TLS to the proxy.
    let http = mac_endpoint(settings, "HTTP")
        .and_then(|s| server(&s))
        .or_else(|| socks.clone());
    let https = mac_endpoint(settings, "HTTPS")
        .and_then(|s| server(&s))
        .or(socks);
    let complex = http != https
        || ["ProxyAutoConfigEnable", "ProxyAutoDiscoveryEnable"]
            .iter()
            .any(|key| number(settings, key) == Some(1));
    let mut result = System {
        http,
        https,
        complex,
        ..Default::default()
    };
    // macOS supplies default exceptions even when all proxies are off.
    if result.has_platform_proxy() {
        result.add_bypass(&mac_exceptions(settings));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abbreviated_ipv4_cidrs_are_padded_only_in_network_exceptions() {
        for (raw, expected) in [
            ("169.254/16", "169.254.0.0/16"),
            ("127/8", "127.0.0.0/8"),
            ("10/8", "10.0.0.0/8"),
            ("192.168/16", "192.168.0.0/16"),
            ("192.168.12/24", "192.168.12.0/24"),
            ("192.168.12.1/32", "192.168.12.1/32"),
            ("fc00::/7", "fc00::/7"),
        ] {
            assert_eq!(exception(raw).as_deref(), Some(expected), "{raw}");
        }
        for raw in [
            "127/33",
            "169..254/16",
            "192.168./16",
            "001/8",
            "256/8",
            "10.2.3.4.5/8",
            "1e3/24",
            "::/129",
            "/0",
        ] {
            assert!(exception(raw).is_none(), "{raw}");
        }
    }

    #[cfg(target_os = "macos")]
    fn mac_defaults(enabled: bool) -> Settings {
        CFDictionary::from_CFType_pairs(&[
            (
                CFString::new("HTTPEnable"),
                CFNumber::from(i32::from(enabled)).as_CFType(),
            ),
            (
                CFString::new("HTTPProxy"),
                CFString::new("127.0.0.1").as_CFType(),
            ),
            (CFString::new("HTTPPort"), CFNumber::from(7890).as_CFType()),
            (
                CFString::new("HTTPSEnable"),
                CFNumber::from(i32::from(enabled)).as_CFType(),
            ),
            (
                CFString::new("HTTPSProxy"),
                CFString::new("127.0.0.1").as_CFType(),
            ),
            (CFString::new("HTTPSPort"), CFNumber::from(7890).as_CFType()),
            (
                CFString::new("ExceptionsList"),
                CFArray::from_CFTypes(&[CFString::new("*.local"), CFString::new("169.254/16")])
                    .as_CFType(),
            ),
        ])
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_default_exceptions_do_not_enable_a_proxy() {
        let settings = System::read_with(mac_system(&mac_defaults(false)), |_| None);
        let view = settings.summary();
        assert!(!view.configured);
        assert_eq!(view.source, "none");
        assert!(!view.pac_or_complex);
        assert!(settings.bypass.is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_default_exceptions_preserve_a_shared_http_proxy() {
        let settings = System::read_with(mac_system(&mac_defaults(true)), |_| None);
        let view = settings.summary();
        assert!(view.configured);
        assert_eq!(view.source, "macos");
        assert_eq!(view.scheme.as_deref(), Some("http"));
        assert!(!view.pac_or_complex);
        assert_eq!(settings.bypass, [".local", "169.254.0.0/16"]);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_default_exceptions_with_http_env_are_environment_only() {
        let settings = System::read_with(mac_system(&mac_defaults(false)), |name| {
            (name == "HTTP_PROXY").then(|| "http://127.0.0.1:7890".into())
        });
        let view = settings.summary();
        assert_eq!(view.source, "environment");
        assert!(view.configured);
        assert!(!view.pac_or_complex);
        assert_eq!(view.scheme.as_deref(), Some("http"));
        assert!(settings.https.is_none());
    }

    #[test]
    fn windows_server_list_selects_only_the_https_proxy() {
        assert_eq!(https_server("127.0.0.1:7890"), Some("127.0.0.1:7890"));
        assert_eq!(
            https_server("http=one:80; HTTPS=two:8080;socks=three:1080"),
            Some("two:8080")
        );
        assert_eq!(https_server("http=one:80;socks=three:1080"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_settings_respect_the_enable_flag_and_exception_list() {
        let settings = |enabled: i32| {
            CFDictionary::from_CFType_pairs(&[
                (
                    CFString::new("HTTPSEnable"),
                    CFNumber::from(enabled).as_CFType(),
                ),
                (
                    CFString::new("HTTPSProxy"),
                    CFString::new("::1").as_CFType(),
                ),
                (CFString::new("HTTPSPort"), CFNumber::from(8080).as_CFType()),
                (
                    CFString::new("ExceptionsList"),
                    CFArray::from_CFTypes(&[CFString::new("*.example.org")]).as_CFType(),
                ),
            ])
        };
        assert_eq!(mac_https_proxy(&settings(0)), None);
        assert_eq!(
            mac_https_proxy(&settings(1)),
            Some(("[::1]:8080".into(), "*.example.org".into()))
        );
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn pac_and_separate_system_proxies_are_never_reported_as_a_single_server() {
    let dict = CFDictionary::from_CFType_pairs(&[
        (
            CFString::new("ProxyAutoConfigEnable"),
            CFNumber::from(1).as_CFType(),
        ),
        (
            CFString::new("ProxyAutoConfigURLString"),
            CFString::new("http://secret.invalid/pac").as_CFType(),
        ),
    ]);
    let view = serde_json::to_value(mac_system(&dict).summary()).unwrap();
    assert_eq!(view["pacOrComplex"], true);
    assert!(view["scheme"].is_null());
    assert!(!view.to_string().contains("secret"));
}
