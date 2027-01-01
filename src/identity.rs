//! Build-time identity shared by the shell, installer and update clients.
//! See `src/identity/defaults.json` and `scripts/app-identity.mjs`. Nothing here reads
//! process environment variables at launch.
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AppIdentity {
    /// The Tauri identifier is also the macOS bundle ID.
    pub app_identifier: &'static str,
    pub product_name: &'static str,
    pub window_title: &'static str,
    pub runtime_dir_name: &'static str,
    pub runtime_root_env: &'static str,
    pub install_data_dir: &'static str,
    pub windows_mutex_prefix: &'static str,
    pub autostart_label: &'static str,
    pub windows_run_value: &'static str,
    pub linux_autostart_file: &'static str,
    pub ui_scheme: &'static str,
    pub toolbar_id: &'static str,
    pub keyring_service_prefix: &'static str,
    pub release_manifest_url: &'static str,
    pub site_base_url: &'static str,
    pub download_url: &'static str,
    pub runtime_base_url: &'static str,
    pub ui_base_url: &'static str,
    pub shell_update_endpoint: &'static str,
    pub control_hosts: &'static str,
    pub download_hosts: &'static str,
    pub update_repository: &'static str,
    pub updater_pubkey: &'static str,
    pub runtime_public_key_pem: &'static str,
    pub runtime_legacy_public_key_pem: &'static str,
    pub ui_public_key_pem: &'static str,
    pub model_catalog_url: &'static str,
    pub skills_registry_url: &'static str,
    pub skills_registry_root_key: &'static str,
    pub remote_config_public_key_pem: &'static str,
}

pub const APP_IDENTITY: AppIdentity = include!(concat!(env!("OUT_DIR"), "/app_identity.rs"));

/// Community default values used to detect non-default build overrides.
pub const COMMUNITY_APP_IDENTIFIER: &str = "cn.org.hermesagent.desktop";
pub const COMMUNITY_RUNTIME_ROOT_ENV: &str = "HERMES_DESKTOP_RUNTIME_ROOT";

/// Build-time identity env vars consulted by `scripts/app-identity.mjs`.
pub const IDENTITY_ENV_KEYS: &[&str] = &[
    "HERMES_DESKTOP_APP_IDENTIFIER",
    "HERMES_DESKTOP_PRODUCT_NAME",
    "HERMES_DESKTOP_WINDOW_TITLE",
    "HERMES_DESKTOP_RUNTIME_DIR_NAME",
    "HERMES_DESKTOP_RUNTIME_ROOT_ENV",
    "HERMES_DESKTOP_INSTALL_DATA_DIR",
    "HERMES_DESKTOP_WINDOWS_MUTEX_PREFIX",
    "HERMES_DESKTOP_AUTOSTART_LABEL",
    "HERMES_DESKTOP_WINDOWS_RUN_VALUE",
    "HERMES_DESKTOP_LINUX_AUTOSTART_FILE",
    "HERMES_DESKTOP_UI_SCHEME",
    "HERMES_DESKTOP_TOOLBAR_ID",
    "HERMES_DESKTOP_KEYRING_SERVICE_PREFIX",
    "HERMES_DESKTOP_RELEASE_MANIFEST_URL",
    "HERMES_DESKTOP_SITE_BASE_URL",
    "HERMES_DESKTOP_DOWNLOAD_URL",
    "HERMES_DESKTOP_RUNTIME_BASE_URL",
    "HERMES_DESKTOP_UI_BASE_URL",
    "HERMES_DESKTOP_SHELL_UPDATE_ENDPOINT",
    "HERMES_DESKTOP_CONTROL_HOSTS",
    "HERMES_DESKTOP_DOWNLOAD_HOSTS",
    "HERMES_DESKTOP_UPDATE_REPOSITORY",
    "HERMES_DESKTOP_UPDATER_PUBKEY",
    "HERMES_DESKTOP_RUNTIME_PUBLIC_KEY_PEM",
    "HERMES_DESKTOP_RUNTIME_LEGACY_PUBLIC_KEY_PEM",
    "HERMES_DESKTOP_UI_PUBLIC_KEY_PEM",
    "HERMES_DESKTOP_MODEL_CATALOG_URL",
    "HERMES_DESKTOP_SKILLS_REGISTRY_URL",
    "HERMES_DESKTOP_SKILLS_REGISTRY_ROOT_KEY",
    "HERMES_DESKTOP_REMOTE_CONFIG_PUBLIC_KEY_PEM",
    "HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS",
    "HERMES_BAKED_SHELL_UPDATE_ENDPOINT",
    "HERMES_RUNTIME_UPDATE_BASE_URL_DEFAULT",
    "HERMES_UI_UPDATE_BASE_URL_DEFAULT",
    "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT",
    "HERMES_UI_UPDATE_PUBLIC_KEY_PEM_DEFAULT",
];

impl AppIdentity {
    pub fn runtime_path(&self, base: &Path, subdir: &str) -> PathBuf {
        base.join(self.runtime_dir_name).join(subdir)
    }

    pub fn install_data_path(&self, anchor: &Path) -> PathBuf {
        anchor.join(self.install_data_dir)
    }

    pub fn windows_mutex_name(&self, root: &Path) -> String {
        let name = root.to_string_lossy().replace('\\', "_").replace(':', "");
        format!(r"Local\{}_{name}", self.windows_mutex_prefix)
    }

    pub fn update_token_service(&self) -> String {
        format!("{}.hot-update", self.keyring_service_prefix)
    }

    pub fn ui_url(&self) -> String {
        format!("{}://localhost/index.html", self.ui_scheme)
    }

    pub fn allows_control_host(&self, host: &str) -> bool {
        !host.is_empty() && self.control_hosts.split(',').any(|value| value == host)
    }

    pub fn allows_download_host(&self, host: &str) -> bool {
        !host.is_empty() && self.download_hosts.split(',').any(|value| value == host)
    }

    pub fn matches_repository(&self, owner: &str, name: &str) -> bool {
        self.update_repository.split_once('/') == Some((owner, name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::gateway_control_windows::windows_pipe_name;
    use pretty_assertions::assert_eq;

    #[test]
    fn community_identity_matches_installed_builds() {
        let app = APP_IDENTITY;
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(app.app_identifier, "cn.org.hermesagent.desktop");
        assert_eq!(config["identifier"], app.app_identifier);
        assert_eq!(app.product_name, "Hermes Agent CN Desktop");
        assert_eq!(config["productName"], app.product_name);
        assert_eq!(app.window_title, "Hermes Agent 中文社区桌面版");
        assert_eq!(app.runtime_dir_name, "cn.org.hermesagent.desktop");
        assert_eq!(app.install_data_dir, "data");
        assert_eq!(app.runtime_root_env, "HERMES_DESKTOP_RUNTIME_ROOT");
        assert_eq!(
            app.windows_mutex_name(Path::new(r"C:\Apps\data")),
            r"Local\HermesDesktop_C_Apps_data"
        );
        assert_eq!(app.autostart_label, "cn.org.hermesagent.desktop.autostart");
        assert_eq!(app.linux_autostart_file, "hermes-agent-cn-desktop.desktop");
        assert_eq!(app.windows_run_value, "HermesAgentCNDesktop");
        assert_eq!(app.ui_url(), "hermesui://localhost/index.html");
        assert_eq!(app.toolbar_id, "cn.org.hermesagent.desktop.titlebar");
        assert_eq!(
            app.update_token_service(),
            "cn.org.hermesagent.desktop.hot-update"
        );
        assert_eq!(
            app.release_manifest_url,
            "https://desktop.hermesagent.org.cn/latest.json"
        );
        assert_eq!(
            app.download_url,
            "https://desktop.hermesagent.org.cn/#download"
        );
        assert_eq!(
            app.runtime_base_url,
            "https://desktop.hermesagent.org.cn/runtime"
        );
        assert_eq!(app.site_base_url, "https://desktop.hermesagent.org.cn");
        assert_eq!(app.ui_base_url, "https://desktop.hermesagent.org.cn/ui");
        assert_eq!(
            app.model_catalog_url,
            "https://hermes-hub.wanderminds.cn/config/v1/model-catalog.json"
        );
        assert_eq!(app.skills_registry_url, "https://hermes-hub.wanderminds.cn");
        assert_eq!(
            app.skills_registry_root_key,
            "QesTTLLbNJwo/dyrhtS6d8m7gbRl7nBPIwIWyLn8aPU="
        );
        assert_eq!(app.shell_update_endpoint, "https://hot-update.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}");
        assert_eq!(
            app.control_hosts,
            "hot-update-staging.hermesagent.org.cn,hot-update.hermesagent.org.cn"
        );
        assert_eq!(app.download_hosts, "hot-update-download.hermesagent.org.cn,hot-update-download-staging.hermesagent.org.cn,dl-desktop.hermesagent.org.cn");
        assert_eq!(app.update_repository, "Eynzof/Hermes-CN-Desktop");
        assert_eq!(config["plugins"]["updater"]["pubkey"], app.updater_pubkey);
        assert_eq!(app.runtime_public_key_pem, "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAD/mGEQQRe/FI2t5TUVeIKHXZg2sqV7WiPxMW1I6aEAc=\n-----END PUBLIC KEY-----\n");
        assert_eq!(app.runtime_legacy_public_key_pem, "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAqPkLQ4o67G2GMTgkQQQZXWwDBZM/4hqq5thSZSNhoC0=\n-----END PUBLIC KEY-----\n");
        assert_eq!(app.ui_public_key_pem, "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAEUkmxnTu6AjZ9KtuxGYwK28Pn+/O0d8CQoeEiTQdCaY=\n-----END PUBLIC KEY-----\n");
        assert_eq!(app.remote_config_public_key_pem, "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEASwQjl5hVYVdpZQ2SimrlnFP4tZ1d9PX4F9e/GClHbX8=\n-----END PUBLIC KEY-----\n");
    }

    #[test]
    fn community_runtime_keys_are_distinct_ed25519_keys() {
        use ed25519_dalek::{pkcs8::DecodePublicKey, VerifyingKey};
        let app = APP_IDENTITY;
        let primary = VerifyingKey::from_public_key_pem(app.runtime_public_key_pem).unwrap();
        let legacy = VerifyingKey::from_public_key_pem(app.runtime_legacy_public_key_pem).unwrap();
        assert_ne!(primary, legacy);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn editions_lock_different_gateways_but_share_the_im_credential_directory() {
        use crate::process::{lifecycle::LifecycleLock, runtime};
        let first = APP_IDENTITY;
        let second = AppIdentity {
            runtime_dir_name: "org.example.second",
            install_data_dir: "data-org.example.second",
            windows_mutex_prefix: "ExampleTwo",
            ..first
        };
        let parent = tempfile::tempdir().unwrap();
        let base = parent.path();
        assert_ne!(
            first.windows_mutex_name(base),
            second.windows_mutex_name(base)
        );
        assert_ne!(
            first.install_data_path(base),
            second.install_data_path(base)
        );
        assert_ne!(
            first.runtime_path(base, "dev-runtime"),
            second.runtime_path(base, "dev-runtime")
        );

        let previous = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
        let roots = [first, second].map(|app| app.runtime_path(base, "runtime"));
        let mut locks = Vec::new();
        let mut bot_dirs = Vec::new();
        for root in &roots {
            std::env::set_var(runtime::RUNTIME_ROOT_ENV, root);
            bot_dirs.push(runtime::gateway_lock_dir());
            locks.push(
                tokio::time::timeout(std::time::Duration::from_secs(3), LifecycleLock::acquire())
                    .await,
            );
        }
        if let Some(value) = previous {
            std::env::set_var(runtime::RUNTIME_ROOT_ENV, value);
        } else {
            std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        }
        let mut pipes = Vec::new();
        for (lock, root) in locks.into_iter().zip(roots) {
            let lock = lock.unwrap().unwrap();
            assert_eq!(lock.home, root.join("hermes-home"));
            assert_eq!(lock.host, root.join("gateway-runtime/host-state"));
            assert!(lock.host.join("lifecycle.lock").is_file());
            pipes.push(windows_pipe_name(lock.home.to_str().unwrap()));
        }
        assert_ne!(pipes[0], pipes[1]);
        assert_eq!(bot_dirs[0], bot_dirs[1]);
    }

    #[test]
    #[serial_test::serial]
    fn compiled_update_clients_use_only_the_selected_defaults() {
        use crate::process::{runtime, ui_update};
        let dir = tempfile::tempdir().unwrap();
        let previous = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, dir.path());
        let config = crate::update_config::load().config;
        let runtime_url = runtime::configured_manifest_url();
        let ui_url = ui_update::ui_manifest_url();
        let runtime_key = runtime::configured_public_key();
        let ui_key = ui_update::configured_ui_public_key();
        if let Some(value) = previous {
            std::env::set_var(runtime::RUNTIME_ROOT_ENV, value);
        } else {
            std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        }
        let app = APP_IDENTITY;
        assert_eq!(config.release_manifest_url, app.release_manifest_url);
        assert_eq!(config.runtime_base_url, app.runtime_base_url);
        for (url, base) in [
            (runtime_url, app.runtime_base_url),
            (ui_url, app.ui_base_url),
        ] {
            if base.is_empty() {
                assert_eq!(url, None);
            } else {
                assert!(url.unwrap().starts_with(base.trim_end_matches('/')));
            }
        }
        assert_eq!(
            runtime_key.is_none(),
            app.runtime_public_key_pem.is_empty() && app.runtime_legacy_public_key_pem.is_empty()
        );
        assert_eq!(ui_key.is_none(), app.ui_public_key_pem.is_empty());
        if let Some(id) = option_env!("HERMES_DESKTOP_APP_IDENTIFIER").filter(|s| !s.is_empty()) {
            assert_eq!(app.app_identifier, id.trim());
            if id != "cn.org.hermesagent.desktop" {
                assert_ne!(
                    app.update_token_service(),
                    "cn.org.hermesagent.desktop.hot-update"
                );
                assert_ne!(app.ui_url(), "hermesui://localhost/index.html");
                assert_ne!(app.windows_run_value, "HermesAgentCNDesktop");
                assert_ne!(runtime::RUNTIME_ROOT_ENV, "HERMES_DESKTOP_RUNTIME_ROOT");
            }
        }
    }
}
