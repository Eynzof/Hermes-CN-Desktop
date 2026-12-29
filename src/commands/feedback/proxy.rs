//! reqwest's default features are disabled here. Keep its environment proxy
//! handling and add OS settings only for the fixed feedback host. Enabling
//! system-proxy globally would change routing for unrelated loopback clients.
use reqwest::Proxy;
#[cfg(target_os = "macos")]
use system_configuration::core_foundation::{
    array::CFArray,
    base::{CFType, TCFType},
    dictionary::CFDictionary,
    number::CFNumber,
    string::CFString,
};

#[cfg(not(any(windows, target_os = "macos")))]
pub(super) fn system_proxy() -> Option<Proxy> {
    None
}

#[cfg(any(windows, target_os = "macos"))]
pub(super) fn system_proxy() -> Option<Proxy> {
    if ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|v| !v.is_empty()))
    {
        // Leave explicit proxy settings (including credentials) to reqwest.
        return None;
    }
    let (server, exceptions) = settings()?;
    let bypass = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    let exceptions = exceptions.replace("*.", ".");
    let bypass = reqwest::NoProxy::from_string(&format!("{bypass},{exceptions}"));
    Some(Proxy::https(server).ok()?.no_proxy(bypass))
}

#[cfg(windows)]
fn settings() -> Option<(String, String)> {
    use winreg::{enums::HKEY_CURRENT_USER, RegKey};
    let settings = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings")
        .ok()?;
    if settings.get_value::<u32, _>("ProxyEnable").ok()? == 0 {
        return None;
    }
    let servers: String = settings.get_value("ProxyServer").ok()?;
    let exceptions: String = settings.get_value("ProxyOverride").unwrap_or_default();
    Some((
        https_server(&servers)?.to_owned(),
        exceptions.replace(';', ","),
    ))
}

#[cfg(any(windows, test))]
fn https_server(servers: &str) -> Option<&str> {
    if !servers.contains('=') {
        return Some(servers.trim());
    }
    servers.split(';').find_map(|pair| {
        let (scheme, server) = pair.split_once('=')?;
        scheme
            .trim()
            .eq_ignore_ascii_case("https")
            .then(|| server.trim())
    })
}

#[cfg(target_os = "macos")]
fn settings() -> Option<(String, String)> {
    use system_configuration::dynamic_store::SCDynamicStoreBuilder;
    let settings = SCDynamicStoreBuilder::new("hermes-feedback")
        .build()?
        .get_proxies()?;
    mac_https_proxy(&settings)
}

#[cfg(target_os = "macos")]
fn mac_https_proxy(settings: &CFDictionary<CFString, CFType>) -> Option<(String, String)> {
    let number = |key| {
        settings
            .find(CFString::new(key))?
            .downcast::<CFNumber>()?
            .to_i32()
    };
    if number("HTTPSEnable")? != 1 {
        return None;
    }
    let host = settings
        .find(CFString::new("HTTPSProxy"))?
        .downcast::<CFString>()?
        .to_string();
    let host = if host.parse::<std::net::Ipv6Addr>().is_ok() {
        format!("[{host}]")
    } else {
        host
    };
    let port = u16::try_from(number("HTTPSPort")?).ok()?;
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
    Some((format!("{host}:{port}"), exceptions.join(",")))
}

#[cfg(test)]
mod tests {
    use super::*;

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
