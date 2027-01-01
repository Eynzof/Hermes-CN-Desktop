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

    /// Use this generation's proxy settings for a request with pinned DNS.
    pub(crate) fn external_builder(&self) -> Result<reqwest::ClientBuilder, &'static str> {
        Ok(Routes::new(&self.config, &self.system)?
            .builder(crate::commands::api_proxy::external_builder()))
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

/// Settings return stable codes to their own UI. Other screens need standalone text.
pub(crate) fn describe_error(code: &str) -> &'static str {
    match code {
        "proxy_auth_unsupported" => "代理地址不支持用户名或密码",
        "proxy_busy" | "proxy_gateway_busy" => "正在更新代理设置，请稍后重试",
        "proxy_client_unavailable" => "无法初始化网络连接，请检查代理设置",
        "proxy_invalid_bypass" => "代理例外地址格式不正确",
        "proxy_invalid_config" => "代理设置无效，请重新设置网络代理",
        "proxy_invalid_host" => "代理服务器地址无效",
        "proxy_invalid_port" => "代理端口无效，请输入 1 到 65535 之间的整数",
        "proxy_invalid_target" => "代理测试地址无效",
        "proxy_read_failed" => "无法读取代理设置，请检查数据目录的访问权限",
        "proxy_write_failed" => "无法保存代理设置，请检查数据目录的写入权限",
        "proxy_scope_unavailable" => "无法确定当前档案的代理设置",
        "proxy_version_overflow" => "代理设置已达到修改次数上限",
        "proxy_gateway_drain_failed" => "本地服务仍在处理请求，请稍后重试",
        "proxy_gateway_preflight_failed" => "无法确认本地服务是否可以重启",
        "proxy_gateway_recovery_failed" => "无法恢复本地服务，请手动重启内核",
        "proxy_gateway_restart_failed" => "本地服务重启失败，请检查代理设置",
        "proxy_gateway_rolled_back" => "无法应用代理设置，已恢复原设置",
        "proxy_gateway_unverified" => "无法确认本地服务是否已应用代理设置",
        _ => "网络代理异常，请检查代理设置",
    }
}

pub(crate) fn current() -> Result<Arc<Snapshot>, &'static str> {
    let home = match managed_env::current_managed_gateway_scope() {
        managed_env::ManagedGatewayScope::Shared => runtime::hermes_home_dir(),
        managed_env::ManagedGatewayScope::Isolated(path) => path,
    };
    STORE.read(settings_path(&home))
}
