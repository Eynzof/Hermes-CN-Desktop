//! Desktop network preferences are per managed root, never per selected profile.
//! An in-flight request owns its client. Publish all new clients together only
//! after validation, construction and the atomic preferences write succeed.
mod config;
pub(crate) mod gateway;
pub(crate) mod probe;
mod route;
mod system;
#[cfg(test)]
mod tests;

use crate::{
    process::{managed_env, runtime},
    store_atomic,
};
pub(crate) use config::{Config, Mode};
use reqwest::Client;
use route::Routes;
pub(crate) use route::{loopback, GatewayClients};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, RwLock},
    time::Duration,
};
pub(crate) use system::Summary;
use system::System;

pub(crate) struct Clients {
    pub external: Client,
    pub im: Client,
    pub runtime: Client,
    pub ui: Client,
    pub desktop: Client,
    pub feedback: Client,
}

impl Clients {
    fn new(routes: &Routes) -> Result<Self, &'static str> {
        let build = |builder| {
            routes
                .builder(builder)
                .build()
                .map_err(|_| "proxy_client_unavailable")
        };
        Ok(Self {
            external: build(crate::commands::api_proxy::external_builder())?,
            im: build(Client::builder().timeout(Duration::from_secs(15)))?,
            runtime: build(runtime::update_builder())?,
            ui: build(crate::process::ui_update::update_builder())?,
            desktop: build(crate::commands::desktop_update::update_builder())?,
            feedback: build(crate::commands::feedback::client_builder().https_only(true))?,
        })
    }
}

#[derive(Serialize)]
struct Saved<'a> {
    version: u64,
    #[serde(flatten)]
    config: &'a Config,
}

pub(crate) struct Snapshot {
    path: PathBuf,
    pub config: Config,
    pub version: u64,
    system: System,
    pub clients: Clients,
}

impl Snapshot {
    fn new(path: PathBuf, config: Config, version: u64) -> Result<Self, &'static str> {
        let system = System::read();
        let clients = Clients::new(&Routes::new(&config, &system)?)?;
        Ok(Self {
            path,
            config,
            version,
            system,
            clients,
        })
    }

    pub fn summary(&self) -> Summary {
        self.system.summary()
    }

    // Explicitly saving System (including Reset) is how the user applies
    // changed OS settings. A true no-op must not prompt a gateway restart.
    pub fn can_reuse(&self, config: &Config) -> bool {
        self.config == *config && (config.mode != Mode::System || self.system == System::read())
    }

    fn load(path: PathBuf) -> Result<Self, &'static str> {
        let Some(bytes) = store_atomic::read_regular(&path).map_err(|_| "proxy_read_failed")?
        else {
            return Self::new(path, Config::default(), 1);
        };
        let mut doc: serde_json::Value =
            serde_json::from_slice(&bytes).map_err(|_| "proxy_invalid_config")?;
        let version = doc
            .as_object_mut()
            .ok_or("proxy_invalid_config")?
            .remove("version")
            .map_or(Some(1), |v| v.as_u64())
            .filter(|&n| n > 0 && n < 1 << 53)
            .ok_or("proxy_invalid_config")?;
        Self::new(path, Config::parse(doc)?, version)
    }
}

/// Tauri serializes save/reset/restart, but ordinary HTTP clients never wait
/// on a gateway drain. Background tasks and IPC read the same generation.
#[derive(Default)]
pub(crate) struct NetworkProxyState {
    pub changes: tokio::sync::Mutex<()>,
}

#[derive(Default)]
pub(crate) struct Store(RwLock<Option<Arc<Snapshot>>>);
pub(crate) static STORE: Store = Store(RwLock::new(None));

pub(crate) fn settings_path(home: &Path) -> PathBuf {
    let root = runtime::runtime_root();
    if home == runtime::hermes_home_dir() {
        return root.join("network-proxy.json");
    }
    let id = Sha256::digest(home.as_os_str().as_encoded_bytes());
    root.join(format!("network-proxy-{id:x}.json"))
}

impl Store {
    pub fn read(&self, path: PathBuf) -> Result<Arc<Snapshot>, &'static str> {
        if let Some(snapshot) = self
            .0
            .read()
            .map_err(|_| "proxy_busy")?
            .as_ref()
            .filter(|s| s.path == path)
        {
            return Ok(snapshot.clone());
        }
        let mut active = self.0.write().map_err(|_| "proxy_busy")?;
        if let Some(s) = active.as_ref().filter(|s| s.path == path) {
            return Ok(s.clone());
        }
        let snapshot = Arc::new(Snapshot::load(path)?);
        *active = Some(snapshot.clone());
        Ok(snapshot)
    }

    pub fn publish(
        &self,
        path: PathBuf,
        config: Config,
        version: u64,
    ) -> Result<Arc<Snapshot>, &'static str> {
        if version >= 1 << 53 {
            return Err("proxy_version_overflow");
        }
        let next = Arc::new(Snapshot::new(path, config, version)?);
        let bytes = serde_json::to_vec_pretty(&Saved {
            config: &next.config,
            version,
        })
        .map_err(|_| "proxy_write_failed")?;
        let mut active = self.0.write().map_err(|_| "proxy_busy")?;
        store_atomic::write_atomic(&next.path, &bytes).map_err(|_| "proxy_write_failed")?;
        *active = Some(next.clone());
        Ok(next)
    }
}

pub(crate) fn current() -> Result<Arc<Snapshot>, &'static str> {
    let home = match managed_env::current_managed_gateway_scope() {
        managed_env::ManagedGatewayScope::Shared => runtime::hermes_home_dir(),
        managed_env::ManagedGatewayScope::Isolated(path) => path,
    };
    STORE.read(settings_path(&home))
}
