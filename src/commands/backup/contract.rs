//! Core's portable-home rules. Persist only static policy, never discovery data
//! (profile names, provider paths or the current installation's bot settings).
use std::collections::BTreeSet;
use std::fs;
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::commands::api_proxy::{api_request_from_state, ApiRequestInput};
use crate::state::AppState;

const MAX_CONTRACT_BYTES: u64 = 512 * 1024;
const CACHE: &str = "backup-contract.cache.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(super) struct BackupDataContract {
    schema_version: u32,
    excluded_dirs: BTreeSet<String>,
    excluded_root_dirs: BTreeSet<String>,
    excluded_backup_root_dirs: BTreeSet<String>,
    cn_excluded_root_dirs: BTreeSet<String>,
    host_managed_root_dirs: BTreeSet<String>,
    kept_cache_subdirs: BTreeSet<String>,
    sqlite_sidecar_suffixes: BTreeSet<String>,
    excluded_suffixes: BTreeSet<String>,
    excluded_names: BTreeSet<String>,
    excluded_prefixes: BTreeSet<String>,
    secret_files: BTreeSet<String>,
    credential_store_dirs: BTreeSet<String>,
    installation_shared_files: BTreeSet<String>,
}

impl BackupDataContract {
    pub(super) fn embedded() -> Self {
        serde_json::from_str(include_str!("contract-v1.json")).expect("embedded backup contract")
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() as u64 > MAX_CONTRACT_BYTES {
            return None;
        }
        let policy: Self = serde_json::from_slice(bytes).ok()?;
        if policy.schema_version != 1
            || policy.kept_cache_subdirs != Self::embedded().kept_cache_subdirs
            || policy.excluded_prefixes.contains("")
            || policy.excluded_suffixes.contains("")
            || policy.sqlite_sidecar_suffixes.contains("")
        {
            return None;
        }
        Some(policy)
    }

    pub(super) async fn fetch(app: &tauri::AppHandle, state: &AppState) -> Option<Self> {
        // Rescue can export a home before a managed gateway has started.
        if state.inner.lock().ok()?.api_base_url.is_empty() {
            return None;
        }
        let input = ApiRequestInput {
            path: "/api/ops/backup-contract".into(),
            method: Some("GET".into()),
            headers: None,
            body: None,
            allow_model_endpoint: false,
        };
        let response = tokio::time::timeout(
            Duration::from_secs(2),
            api_request_from_state(app, input, state),
        )
        .await
        .ok()?
        .ok()?;
        if !response.ok {
            return None;
        }
        Self::parse(response.body.as_bytes())
    }

    pub(super) fn load(root: &Path, fresh: Option<Self>) -> Self {
        let path = root.join(CACHE);
        let policy = if let Some(policy) = fresh {
            let save = || -> std::io::Result<()> {
                let mut file = tempfile::NamedTempFile::new_in(root)?;
                file.write_all(&serde_json::to_vec(&policy)?)?;
                file.persist(&path)?;
                Ok(())
            };
            if let Err(err) = save() {
                log::warn!("Cannot cache backup contract: {err}");
            }
            Some(policy)
        } else {
            let mut bytes = Vec::new();
            fs::File::open(path)
                .and_then(|file| file.take(MAX_CONTRACT_BYTES + 1).read_to_end(&mut bytes))
                .ok()
                .and_then(|_| Self::parse(&bytes))
        };
        // Core may add rules. An older or incomplete cache cannot relax our
        // exclusions, leak secrets or drop the required media whitelist.
        let mut local = Self::embedded();
        if let Some(other) = policy {
            local.excluded_dirs.extend(other.excluded_dirs);
            local.excluded_root_dirs.extend(other.excluded_root_dirs);
            local
                .excluded_backup_root_dirs
                .extend(other.excluded_backup_root_dirs);
            local
                .cn_excluded_root_dirs
                .extend(other.cn_excluded_root_dirs);
            local
                .host_managed_root_dirs
                .extend(other.host_managed_root_dirs);
            local.excluded_suffixes.extend(other.excluded_suffixes);
            local.excluded_names.extend(other.excluded_names);
            local.excluded_prefixes.extend(other.excluded_prefixes);
            local
                .installation_shared_files
                .extend(other.installation_shared_files);
            local.secret_files.extend(other.secret_files);
            local
                .credential_store_dirs
                .extend(other.credential_store_dirs);
            local
                .sqlite_sidecar_suffixes
                .extend(other.sqlite_sidecar_suffixes);
        }
        local
    }

    pub(super) fn shared(&self, rel: &str) -> bool {
        let name = rel.to_ascii_lowercase();
        self.installation_shared_files
            .contains(super::sidecar_base(&name).unwrap_or(&name))
    }

    pub(super) fn known_sidecar(&self, rel: &str) -> bool {
        self.sqlite_sidecar_suffixes
            .iter()
            .any(|suffix| rel.ends_with(suffix))
    }

    pub(super) fn excludes(&self, rel: &str, dir: bool) -> bool {
        let folded = rel.to_ascii_lowercase();
        let (root, name) = folded
            .rsplit_once('/')
            .map_or((true, folded.as_str()), |(_, name)| (false, name));
        if root
            && (self.excluded_root_dirs.contains(name)
                || self.excluded_backup_root_dirs.contains(name)
                || self.cn_excluded_root_dirs.contains(name)
                || self.host_managed_root_dirs.contains(name)
                || (name.starts_with(".proxy_token.") && name.ends_with(".tmp")))
        {
            return true;
        }
        // The whitelist names directories. A plain cache/images file is
        // not media stored inside cache/images/ (Core _excluded_cache_entry).
        if folded == "cache" && !dir {
            return true;
        }
        if let Some(child) = folded.strip_prefix("cache/") {
            if (!dir && !child.contains('/'))
                || !self
                    .kept_cache_subdirs
                    .contains(child.split('/').next().unwrap_or_default())
            {
                return true;
            }
        }
        if name.contains(".retired-wal-")
            || folded == "runtime/provider-plugins"
            || folded == "runtime/photon-sidecar.json"
        {
            return true;
        }
        if dir {
            return self.excluded_dirs.contains(name) && (name != "hermes-agent" || root);
        }
        (self.excluded_names.contains(name) && (name != "proxy_token" || root))
            || self.excluded_prefixes.iter().any(|p| name.starts_with(p))
            || self.excluded_suffixes.iter().any(|s| name.ends_with(s))
    }

    #[cfg(unix)]
    pub(super) fn has_private_descendants(&self, rel: &str) -> bool {
        let folded = rel.to_ascii_lowercase();
        self.credential_store_dirs
            .iter()
            .any(|store| Path::new(store).starts_with(&folded))
    }

    #[cfg(unix)]
    pub(super) fn private(&self, rel: &str) -> bool {
        let folded = rel.to_ascii_lowercase();
        self.secret_files.contains(&folded)
            || matches!(folded.as_str(), "state.db" | "desktop-ui.sqlite")
            || self
                .credential_store_dirs
                .iter()
                .any(|store| Path::new(&folded).starts_with(store))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_allowlist_requires_directories() {
        let policy = BackupDataContract::embedded();
        for name in ["cache", "cache/images", "cache/generated"] {
            assert!(policy.excludes(name, false));
            assert!(!policy.excludes(name, true));
        }
        assert!(!policy.excludes("cache/images/photo.jpg", false));
    }

    #[test]
    fn cache_is_static_versioned_and_optional() {
        let root = tempfile::tempdir().unwrap();
        let embedded = BackupDataContract::embedded();
        let mut json = serde_json::to_value(&embedded).unwrap();
        json["profiles"] = serde_json::json!([{"name":"private-profile"}]);
        json["excluded_root_dirs"] = serde_json::json!(["new-runtime"]);
        let fresh = BackupDataContract::parse(&serde_json::to_vec(&json).unwrap()).unwrap();
        let policy = BackupDataContract::load(root.path(), Some(fresh));
        assert!(policy.excludes("new-runtime", true) && policy.excludes("node", true));
        let path = root.path().join(CACHE);
        assert!(!fs::read_to_string(&path)
            .unwrap()
            .contains("private-profile"));
        assert_eq!(BackupDataContract::load(root.path(), None), policy);
        json["schema_version"] = 2.into();
        for invalid in [serde_json::to_vec(&json).unwrap(), b"{".to_vec()] {
            fs::write(&path, invalid).unwrap();
            assert_eq!(BackupDataContract::load(root.path(), None), embedded);
        }
    }
}
