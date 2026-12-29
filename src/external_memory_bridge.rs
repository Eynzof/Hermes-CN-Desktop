//! Desktop-owned, per-profile read-only memory mirrors. Only the Rust session
//! knows how a capability maps to an allowlisted file. The ledger never contains
//! source content, preview text or Git summaries.
mod git;
mod mirror;
mod paths;
mod scan;
mod sources;

use crate::{
    environment::now_ms,
    profile_name::is_valid_profile_name,
    store_atomic::{JsonStore, Load},
};
pub use git::inspect_workspace_git_handoff;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
pub(crate) use sources::Sources;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    path::PathBuf,
    time::{Duration, Instant, SystemTime},
};

pub(crate) type Result<T> = std::result::Result<T, &'static str>;
const MAX_FILES: usize = 256;
const FILE_LIMIT: usize = 64 * 1024;
const AGENT_LIMIT: usize = 256 * 1024;
const EXPIRED: &str = "选择已失效，请重新展开工具并预览";
const CHANGED: &str = "文件或授权已变化，请重新预览";
const MIRROR_CHANGED: &str = "镜像已变化，请先立即刷新";
const STORE_ERROR: &str = "无法安全读写授权记录，请检查桌面端数据目录";
const UNAVAILABLE: &str = "来源不可用或路径已变化，已跳过";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Agent {
    Claude,
    Codex,
    Gemini,
    Workbuddy,
    Pi,
    Hermes,
    Dsh,
    CodexSqlite,
    Doubao,
}

impl Agent {
    fn slug(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Gemini => "gemini",
            Self::Workbuddy => "workbuddy",
            Self::Pi => "pi",
            Self::Hermes => "hermes",
            _ => "unsupported",
        }
    }
}

fn random_id() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成安全标识")?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Source {
    agent: Agent,
    relative: String,
    root_hash: String,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
struct Stamp {
    modified: SystemTime,
    size: u64,
}

#[derive(Clone, Serialize, Deserialize)]
struct Grant {
    source: Source,
    id: String,
    stamp: Option<Stamp>,
    reason: Option<String>,
    truncated: bool,
    bytes: usize,
    limit: usize,
}

impl Grant {
    fn file(&self) -> FileInfo {
        let name = if self.source.agent == Agent::Workbuddy
            && self.source.relative.starts_with("memory/")
        {
            format!("memory/记忆-{}.md", &self.id[..8])
        } else {
            self.source.relative.clone()
        };
        FileInfo {
            file_id: self.id.clone(),
            agent: self.source.agent,
            name,
            size: self.stamp.map_or(0, |s| s.size),
            mtime: self
                .stamp
                .and_then(|s| s.modified.duration_since(SystemTime::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64),
            reason: self.reason.clone(),
            truncated: self.truncated,
        }
    }
    fn reference(&self) -> String {
        format!("references/{}--{}.md", self.source.agent.slug(), self.id)
    }
}

#[derive(Serialize, Deserialize, Default)]
struct Profile {
    files: Vec<Grant>,
    digest: String,
    synced_at: u64,
}

#[derive(Serialize, Deserialize)]
struct Ledger {
    version: u8,
    profiles: BTreeMap<String, Profile>,
}

impl Ledger {
    fn valid(&self) -> bool {
        self.version == 1
            && self.profiles.iter().all(|(name, p)| {
                let mut ids = HashSet::new();
                is_valid_profile_name(name)
                    && !p.files.is_empty()
                    && p.files.iter().all(|g| {
                        g.source.agent.allows(&g.source.relative)
                            && g.id.len() == 32
                            && g.id.bytes().all(|ch| ch.is_ascii_hexdigit())
                            && ids.insert(&g.id)
                            && g.bytes <= FILE_LIMIT
                    })
            })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    file_id: String,
    agent: Agent,
    name: String,
    size: u64,
    mtime: u64,
    reason: Option<String>,
    truncated: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    files: Vec<FileInfo>,
    orphaned_clone: bool,
    synced_at: Option<u64>,
}

impl Status {
    fn from_profile(profile: Option<&Profile>, orphaned_clone: bool) -> Self {
        Self {
            files: profile
                .map(|p| p.files.iter().map(Grant::file).collect())
                .unwrap_or_default(),
            synced_at: profile.map(|p| p.synced_at),
            orphaned_clone,
        }
    }
}

#[derive(Serialize)]
pub struct PreviewFile {
    #[serde(flatten)]
    info: FileInfo,
    content: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    preview_id: Option<String>,
    files: Vec<PreviewFile>,
}

struct Pending {
    id: String,
    profile: PathBuf,
    created: Instant,
    digest: String,
    files: Vec<(Grant, String)>,
}

#[derive(Default)]
pub(crate) struct Session {
    handles: HashMap<String, (PathBuf, Source)>,
    pending: Option<Pending>,
}

pub(crate) struct Bridge {
    profile: String,
    base: PathBuf,
    home: PathBuf,
    ledger: PathBuf,
    sources: Sources,
}

impl Bridge {
    pub(crate) fn new(base: PathBuf, name: &str, sources: Sources) -> Result<Self> {
        if !is_valid_profile_name(name) || !paths::local(&base) {
            return Err("无效的目标档案");
        }
        let home = if name == "default" {
            base.clone()
        } else {
            base.join("profiles").join(name)
        };
        // The managed base is <runtime_root>/hermes-home, including portable mode.
        let ledger = base
            .parent()
            .ok_or(STORE_ERROR)?
            .join("external-memory-grants.json");
        Ok(Self {
            profile: name.to_owned(),
            base,
            home,
            ledger,
            sources,
        })
    }

    pub(crate) fn discover(&self) -> Vec<Agent> {
        self.sources
            .discover(&self.base, |p| fs::symlink_metadata(p))
    }

    pub(crate) fn target(&self) -> Result<()> {
        paths::directory(&self.home)?;
        if self.home != self.base {
            paths::contained(&self.base, &self.home)?;
            // Do not let a case alias create a second ledger for the same directory.
            if !fs::read_dir(self.home.parent().ok_or("档案不存在")?)
                .map_err(|_| "无法核对目标档案")?
                .flatten()
                .any(|entry| entry.file_name() == self.profile.as_str())
            {
                return Err("目标档案不存在");
            }
        }
        Ok(())
    }

    fn load(&self) -> Result<(JsonStore<Ledger>, Ledger)> {
        self.target()?;
        let mut store = JsonStore::new(&self.ledger).with_validator(Ledger::valid);
        let ledger = match store.heal_json_file().map_err(|_| STORE_ERROR)? {
            Load::Healthy(ledger) | Load::Restored(ledger) => ledger,
            Load::Missing => Ledger {
                version: 1,
                profiles: BTreeMap::new(),
            },
        };
        Ok((store, ledger))
    }

    fn location(&self, source: &Source) -> Result<PathBuf> {
        if !source.agent.allows(&source.relative) {
            return Err(UNAVAILABLE);
        }
        let root = self.sources.root(source.agent, &self.base)?;
        if hash(root.as_os_str().as_encoded_bytes()) != source.root_hash {
            return Err(UNAVAILABLE);
        }
        Ok(root.join(&source.relative))
    }

    /// Fast path: component lstat only. Canonical containment is checked when listing and opening.
    fn stamp(&self, source: &Source) -> Result<Stamp> {
        let path = self.location(source)?;
        let meta = paths::check(&path)?
            .filter(|m| m.is_file())
            .ok_or(UNAVAILABLE)?;
        Ok(Stamp {
            modified: meta.modified().map_err(|_| UNAVAILABLE)?,
            size: meta.len(),
        })
    }

    pub(crate) fn files(&self, session: &mut Session, agent: Agent) -> Result<Vec<FileInfo>> {
        let (_, ledger) = self.load()?;
        let grants = ledger.profiles.get(&self.profile);
        let names = self.sources.names(agent, &self.base)?;
        let root = self.sources.readable(agent, &self.base)?;
        let root_hash = hash(root.as_os_str().as_encoded_bytes());
        let mut files = Vec::new();
        session
            .handles
            .retain(|_, (home, source)| home == &self.home && source.agent != agent);
        for relative in names {
            let source = Source {
                agent,
                relative,
                root_hash: root_hash.clone(),
            };
            if grants.is_some_and(|p| {
                p.files
                    .iter()
                    .any(|g| g.source.agent == agent && g.source.relative == source.relative)
            }) {
                continue;
            }
            if let Ok(stamp) = self.stamp(&source) {
                if paths::contained(root, &root.join(&source.relative)).is_err() {
                    continue;
                }
                let id = random_id()?;
                session
                    .handles
                    .insert(id.clone(), (self.home.clone(), source.clone()));
                files.push(
                    Grant {
                        source,
                        id,
                        stamp: Some(stamp),
                        reason: None,
                        truncated: false,
                        bytes: 0,
                        limit: 0,
                    }
                    .file(),
                );
            }
        }
        Ok(files)
    }

    fn read(&self, grant: &mut Grant, remaining: usize) -> Result<String> {
        let limit = FILE_LIMIT.min(remaining);
        grant.limit = limit;
        let stamp = grant.stamp.ok_or(UNAVAILABLE)?;
        if limit < 64 && stamp.size > limit as u64 {
            return Err("此工具超过 256 KB，已截断并跳过该文件");
        }
        let path = self.location(&grant.source)?;
        let root = self.sources.readable(grant.source.agent, &self.base)?;
        let bytes = paths::read(root, &path, limit)?;
        if self.stamp(&grant.source)? != stamp {
            return Err(CHANGED);
        }
        let partial = stamp.size > limit as u64;
        let content = scan::bounded(&bytes, limit, partial)?;
        // Bound both source bytes inspected and bytes retained, even if
        // redaction collapses a large secret into a short placeholder.
        grant.bytes = bytes.len().max(content.len());
        grant.truncated = partial || content.ends_with("已截断】");
        Ok(content)
    }

    pub(crate) fn preview(&self, session: &mut Session, ids: Vec<String>) -> Result<Preview> {
        session.pending = None;
        if ids.is_empty() || ids.len() > MAX_FILES {
            return Err("请选择 1 至 256 个文件");
        }
        let (_, ledger) = self.load()?;
        let existing = ledger.profiles.get(&self.profile);
        let mut selected = Vec::new();
        let mut files = Vec::new();
        let mut used = HashMap::<Agent, usize>::new();
        let mut seen = HashSet::new();
        for grant in existing.into_iter().flat_map(|p| &p.files) {
            *used.entry(grant.source.agent).or_default() += grant.bytes;
            seen.insert((grant.source.agent, grant.source.relative.clone()));
        }
        for id in ids {
            let (home, source) = session.handles.get(&id).ok_or(EXPIRED)?;
            if home != &self.home || !seen.insert((source.agent, source.relative.clone())) {
                return Err(EXPIRED);
            }
            let mut grant = Grant {
                source: source.clone(),
                id,
                stamp: self.stamp(source).ok(),
                reason: None,
                truncated: false,
                bytes: 0,
                limit: 0,
            };
            let total = used.entry(source.agent).or_default();
            let content = match self.read(&mut grant, AGENT_LIMIT.saturating_sub(*total)) {
                Ok(text) => {
                    *total += grant.bytes;
                    selected.push((grant.clone(), text.clone()));
                    Some(text)
                }
                Err(reason) => {
                    grant.reason = Some(reason.to_owned());
                    None
                }
            };
            files.push(PreviewFile {
                info: grant.file(),
                content,
            });
        }
        let preview_id = if selected.is_empty() {
            None
        } else {
            let id = random_id()?;
            session.pending = Some(Pending {
                id: id.clone(),
                profile: self.home.clone(),
                created: Instant::now(),
                digest: existing.map(|p| p.digest.clone()).unwrap_or_default(),
                files: selected,
            });
            Some(id)
        };
        Ok(Preview { preview_id, files })
    }

    pub(crate) fn connect(&self, session: &mut Session, id: &str) -> Result<Status> {
        let pending = session
            .pending
            .as_ref()
            .filter(|p| {
                p.id == id
                    && p.profile == self.home
                    && p.created.elapsed() <= Duration::from_secs(300)
            })
            .ok_or(EXPIRED)?;
        let (mut store, mut ledger) = self.load()?;
        let profile = ledger.profiles.entry(self.profile.clone()).or_default();
        if profile.digest != pending.digest
            || pending
                .files
                .iter()
                .any(|(grant, _)| self.stamp(&grant.source).ok() != grant.stamp)
        {
            return Err(CHANGED);
        }
        let mut image = self.verified(profile)?.ok_or(MIRROR_CHANGED)?;
        for (grant, content) in &pending.files {
            // A connected file no longer has a live selection capability.
            // After revocation the user must expand the tool again.
            session.handles.remove(&grant.id);
            image.insert(grant.reference(), content.clone());
            profile.files.push(grant.clone());
        }
        session.pending = None;
        self.publish(&mut store, &mut ledger, image)
    }
}

#[cfg(test)]
mod tests;
