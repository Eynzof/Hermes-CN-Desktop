//! The snapshot goes only to a newly spawned managed child. A reattached
//! owner must prove which generation it actually started with.
use super::{
    route::local_host,
    settings_path,
    system::{self, System},
    Config, Mode, Snapshot, STORE,
};
use crate::process::{lifecycle, managed_gateway::ManagedGatewayMeta};
use serde::{Deserialize, Serialize};
use std::{path::Path, process::Command};

const KEYS: &[&str] = &[
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "DDGS_PROXY",
    "PRIMP_PROXY",
    "WS_PROXY",
    "WSS_PROXY",
    "SOCKS_PROXY",
];
const FIXED: &[&str] = &[
    "localhost",
    "127.0.0.1",
    "::1",
    ".localhost",
    "0.0.0.0",
    "::",
    "127.0.0.0/8",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
    "100.64.0.0/10",
    "fc00::/7",
    "fe80::/10",
    ".local",
    ".docker.internal",
    ".containers.internal",
    ".lima.internal",
];

#[derive(Serialize)]
pub(crate) struct Conflict {
    key: String,
    source: &'static str,
}

pub(crate) fn conflicts(home: &Path) -> Vec<Conflict> {
    let mut output = Vec::new();
    let mut add = |key: String, source: &'static str| {
        if (KEYS.iter().any(|name| key.eq_ignore_ascii_case(name))
            || key.eq_ignore_ascii_case("NO_PROXY")
            || key
                .to_ascii_uppercase()
                .starts_with("HERMES_MANAGED_PROXY_"))
            && !output
                .iter()
                .any(|c: &Conflict| c.key == key && c.source == source)
        {
            output.push(Conflict { key, source });
        }
    };
    for (key, value) in std::env::vars_os() {
        if !value.is_empty() {
            if let Ok(key) = key.into_string() {
                add(key, "environment");
            }
        }
    }
    if let Some(dir) = home.to_str() {
        for (key, value) in crate::env_file::read_env_file(dir).vars {
            if !value.trim().is_empty() {
                add(key, "dotenv");
            }
        }
    }
    output.sort_by(|a, b| (a.source, &a.key).cmp(&(b.source, &b.key)));
    output
}

fn model_hosts(home: &Path, cmd: &Command) -> Vec<String> {
    fn add(hosts: &mut Vec<String>, raw: &str) {
        if let Ok(url) = url::Url::parse(raw) {
            if matches!(url.scheme(), "http" | "https") && local_host(&url) {
                if let Some(host) = url.host_str() {
                    hosts.push(host.to_owned());
                }
            }
        }
    }
    fn visit(hosts: &mut Vec<String>, value: &serde_yaml::Value) {
        match value {
            serde_yaml::Value::Mapping(map) => {
                for (key, val) in map {
                    if matches!(
                        key.as_str(),
                        Some("base_url" | "api_base" | "endpoint" | "url")
                    ) {
                        if let Some(raw) = val.as_str() {
                            add(hosts, raw);
                        }
                    } else {
                        visit(hosts, val);
                    }
                }
            }
            serde_yaml::Value::Sequence(seq) => {
                for item in seq {
                    visit(hosts, item);
                }
            }
            _ => {}
        }
    }
    let mut hosts = Vec::new();
    for key in [
        "OPENAI_BASE_URL",
        "ANTHROPIC_BASE_URL",
        "OLLAMA_HOST",
        "OLLAMA_BASE_URL",
        "LM_STUDIO_BASE_URL",
    ] {
        if let Ok(raw) = std::env::var(key) {
            add(&mut hosts, &raw);
        }
        if let Some(raw) = cmd
            .get_envs()
            .find(|(k, _)| k == &key)
            .and_then(|(_, v)| v)
            .and_then(|v| v.to_str())
        {
            add(&mut hosts, raw);
        }
    }
    if let Ok(Some(bytes)) = crate::store_atomic::read_regular(&home.join("config.yaml")) {
        if let Ok(config) = serde_yaml::from_slice::<serde_yaml::Value>(&bytes) {
            for key in [
                "model",
                "providers",
                "custom_providers",
                "fallback_providers",
                "auxiliary",
            ] {
                if let Some(value) = config.get(key) {
                    visit(&mut hosts, value);
                }
            }
        }
    }
    hosts
}

pub(super) fn apply(
    cmd: &mut Command,
    config: &Config,
    version: u64,
    system: &System,
    models: &[String],
) {
    let mut bypass: Vec<String> = FIXED.iter().map(|v| v.to_string()).collect();
    let mut add = |item: &str| {
        if let Some(entry) = system::exception(item.trim()) {
            if !bypass.contains(&entry) {
                bypass.push(entry);
            }
        }
    };
    for item in config.bypass.iter().chain(models) {
        add(item);
    }
    if config.mode == Mode::Manual {
        for item in &system.bypass {
            add(item);
        }
        // Also merge entries already supplied by .env, before replacing either spelling.
        for (key, value) in cmd.get_envs() {
            if key.eq_ignore_ascii_case("NO_PROXY") {
                if let Some(raw) = value.and_then(|v| v.to_str()) {
                    for entry in raw.split(',') {
                        add(entry);
                    }
                }
            }
        }
    }
    let bypass = if config.mode == Mode::Direct || bypass.iter().any(|s| s == "*") {
        "*".to_owned()
    } else {
        bypass.join(",")
    };
    cmd.env("HERMES_MANAGED_PROXY_MODE", config.mode.as_str())
        .env("HERMES_MANAGED_PROXY_VERSION", version.to_string())
        .env("HERMES_MANAGED_PROXY_BYPASS", &bypass)
        .env_remove("HERMES_MANAGED_PROXY_URL");
    match config.mode {
        Mode::System => return,
        Mode::Direct => {
            for key in KEYS {
                cmd.env_remove(key).env_remove(key.to_ascii_lowercase());
            }
        }
        Mode::Manual => {
            let proxy = config.manual.url();
            cmd.env("HERMES_MANAGED_PROXY_URL", &proxy)
                .env_remove("ALL_PROXY")
                .env_remove("all_proxy");
            for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
                cmd.env(key, &proxy);
            }
        }
    }
    cmd.env("NO_PROXY", &bypass).env("no_proxy", bypass);
}

pub(crate) fn prepare(
    cmd: &mut Command,
    home: &Path,
) -> Result<std::sync::Arc<Snapshot>, &'static str> {
    let snapshot = STORE.read(settings_path(home))?;
    let Snapshot {
        config,
        version,
        system,
        ..
    } = snapshot.as_ref();
    let models = if config.mode == Mode::Manual {
        model_hosts(home, cmd)
    } else {
        Vec::new()
    };
    apply(cmd, config, *version, system, &models);
    Ok(snapshot)
}

// This lives beside the preferences, outside the gateway runtime tree.
// It contains only the validated preference, never the resolved system URL,
// model hosts, inherited NO_PROXY list or any dotenv values.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Launch {
    pid: u32,
    start_time: u64,
    instance_id: String,
    version: u64,
    config: Config,
}

pub(crate) fn record(meta: &ManagedGatewayMeta, snapshot: &Snapshot) {
    let launch = Launch {
        pid: meta.peer.pid,
        start_time: meta.peer.start_time,
        instance_id: meta.instance_id.clone(),
        version: snapshot.version,
        config: snapshot.config.clone(),
    };
    let path = snapshot.path.with_extension("launch.json");
    if !serde_json::to_vec(&launch)
        .is_ok_and(|bytes| crate::store_atomic::write_atomic(&path, &bytes).is_ok())
    {
        log::warn!("Managed proxy launch version could not be recorded");
    }
}

fn read_launch(identity: &lifecycle::Identified) -> Option<Launch> {
    let path = settings_path(&identity.home).with_extension("launch.json");
    let bytes = crate::store_atomic::read_regular(&path).ok()??;
    let mut launch = serde_json::from_slice::<Launch>(&bytes).ok()?;
    if launch.pid != identity.peer.pid
        || launch.start_time != identity.peer.start_time
        || launch.instance_id != identity.endpoint.instance_id
        || !(1..1 << 53).contains(&launch.version)
    {
        return None;
    }
    launch.config = launch.config.validate().ok()?;
    Some(launch)
}

pub(crate) struct Running {
    pub id: String,
    pub version: Option<u64>,
    pub config: Option<Config>,
}
pub(crate) async fn running(home: &Path) -> Result<Option<Running>, &'static str> {
    match lifecycle::probe(home)
        .await
        .map_err(|_| "proxy_gateway_unverified")?
    {
        lifecycle::Probe::Ready(identity) => {
            let launch = read_launch(&identity);
            Ok(Some(Running {
                version: launch.as_ref().map(|s| s.version),
                config: launch.map(|s| s.config),
                id: identity.endpoint.instance_id,
            }))
        }
        lifecycle::Probe::Absent => Ok(None),
        lifecycle::Probe::InTransition => Err("proxy_gateway_busy"),
    }
}

pub(crate) fn restart_required(
    managed: bool,
    running: bool,
    version: Option<u64>,
    saved: u64,
) -> bool {
    managed && running && version != Some(saved)
}
