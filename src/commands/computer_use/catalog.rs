use serde::Serialize;
use url::Url;

// Core 1f604c36, pm/lock.json. Sizes are the bytes of the verified release assets.
const VERSION: &str = "0.52.0";
const MIRROR: &str = "https://hermes-hub.wanderminds.cn/mirrors/cua-driver/v0.52.0";
const UPSTREAM: &str = "https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.52.0";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Package {
    pub platform: &'static str,
    pub arch: &'static str,
    pub version: &'static str,
    pub asset_name: String,
    pub expected_sha256: String,
    pub package_size_bytes: u64,
    pub mirror_url: Option<String>,
    pub upstream_url: String,
    #[serde(skip)]
    pub binary: &'static str,
}

pub(super) fn allowed_url(url: &Url, github: bool) -> bool {
    if !url.username().is_empty() || url.password().is_some() || url.host().is_none() {
        return false;
    }
    #[cfg(test)]
    if url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "[::1]")) {
        return true;
    }
    url.scheme() == "https"
        && (!github
            || url.host_str().is_some_and(|host| {
                host == "github.com" || host.ends_with(".githubusercontent.com")
            }))
}

fn mirror(community: bool, custom: Option<&str>, name: &str) -> Option<String> {
    if !community {
        return None;
    }
    let base = custom
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(MIRROR);
    if matches!(base.to_ascii_lowercase().as_str(), "off" | "0" | "none") {
        return None;
    }
    let mut url = Url::parse(base).ok()?;
    if !allowed_url(&url, false) || url.query().is_some() || url.fragment().is_some() {
        return None;
    }
    url.path_segments_mut().ok()?.pop_if_empty().push(name);
    Some(url.to_string())
}

pub(crate) fn package(
    platform: &'static str,
    arch: &'static str,
    community: bool,
    custom: Option<&str>,
) -> Result<Package, String> {
    let (suffix, hash, size) = match (platform, arch) {
        ("darwin", "arm64" | "x64") => (
            "darwin-universal.tar.gz",
            "19e5e652db83cc0324e7a3898ee875b87b265ad7e1c09fd862ef78869480f61d",
            69_444_196,
        ),
        ("win32", "x64") => (
            "windows-x86_64-binary.zip",
            "788178cbdcce4de0121f6d04ef6cb5e9d512503371e60a70563aa6f69cdd50af",
            32_339_205,
        ),
        ("win32", "arm64") => (
            "windows-arm64-binary.zip",
            "73e0a7daae34b81a15aa16d3827cb44b975254130906f99dfcd49ea4c518d40c",
            30_205_278,
        ),
        ("linux", "x64") => (
            "linux-x86_64-binary.tar.gz",
            "55c99ec4177170b1a440a5efd41e55bacae1e9fe257c96dcd9e5b81ef9085036",
            30_050_882,
        ),
        ("linux", "arm64") => (
            "linux-arm64-binary.tar.gz",
            "5c7d0a36c0e368fb2847f226ca1435c60bfb79ac3968d9b08a94d82c97da880a",
            27_947_119,
        ),
        _ => return Err("当前平台暂不支持电脑操控驱动".into()),
    };
    let asset_name = format!("cua-driver-rs-{VERSION}-{suffix}");
    Ok(Package {
        platform,
        arch,
        version: VERSION,
        expected_sha256: hash.into(),
        package_size_bytes: size,
        mirror_url: mirror(community, custom, &asset_name),
        upstream_url: format!("{UPSTREAM}/{asset_name}"),
        asset_name,
        binary: match platform {
            "darwin" => "CuaDriver.app/Contents/MacOS/cua-driver",
            "win32" => "cua-driver.exe",
            _ => "cua-driver",
        },
    })
}
