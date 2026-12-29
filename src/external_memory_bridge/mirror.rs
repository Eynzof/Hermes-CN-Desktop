use super::*;
use crate::store_atomic::retry_rename;
use std::{io::Write, path::Path};

const SKILL: &str = include_str!("SKILL.md");
const INDEX: &str = "references/index.md";
const IO: &str = "镜像读写失败，请检查目录权限并重试";
type Image = BTreeMap<String, String>;

fn digest(image: &Image) -> String {
    // Include names, lengths and contents, in a deterministic order. An extra
    // file/directory is a shape mismatch, never an input to the new mirror.
    let mut hasher = Sha256::new();
    for (path, text) in image {
        for part in [path, text] {
            hasher.update((part.len() as u64).to_le_bytes());
            hasher.update(part.as_bytes());
        }
    }
    format!("{:x}", hasher.finalize())
}

fn index(profile: &Profile) -> String {
    let mut report =
        String::from("# 背景资料索引\n\n只读参考，按照当前用户的陈述核实以下资料。\n\n");
    for grant in &profile.files {
        if grant.reason.is_none() {
            report.push_str(&format!(
                "- {} · {}{}\n",
                grant.source.agent.slug(),
                grant.reference(),
                if grant.truncated {
                    "（已截断）"
                } else {
                    ""
                }
            ));
        }
    }
    report
}

impl Bridge {
    pub(super) fn mirror(&self) -> PathBuf {
        self.home.join("skills/local-agent-memory")
    }

    /// Inspect only the exact flat layout. Never follow an injected name from
    /// a modified index, traverse unexpected directories, or hash unbounded data.
    fn snapshot(&self, profile: &Profile) -> Result<Image> {
        let root = self.mirror();
        let refs = root.join("references");
        paths::directory(&root)?;
        paths::directory(&refs)?;
        let mut expected = vec!["SKILL.md".to_string(), INDEX.to_string()];
        expected.extend(
            profile
                .files
                .iter()
                .filter(|g| g.reason.is_none())
                .map(Grant::reference),
        );
        // Check the actual names, including case on case-insensitive disks.
        let mut pending: HashSet<_> = expected.iter().map(String::as_str).collect();
        pending.insert("references");
        for (dir, prefix) in [(&root, ""), (&refs, "references/")] {
            for entry in fs::read_dir(dir).map_err(|_| IO)? {
                let leaf = entry
                    .map_err(|_| IO)?
                    .file_name()
                    .into_string()
                    .map_err(|_| IO)?;
                if !pending.remove(format!("{prefix}{leaf}").as_str()) {
                    return Err(IO);
                }
            }
        }
        if !pending.is_empty() {
            return Err(IO);
        }
        let mut image = Image::new();
        for name in expected {
            let limit = if name == INDEX {
                AGENT_LIMIT
            } else {
                FILE_LIMIT
            };
            let bytes = paths::read(&root, &root.join(&name), limit + 1)?;
            if bytes.len() > limit {
                return Err(IO);
            }
            image.insert(name, String::from_utf8(bytes).map_err(|_| IO)?);
        }
        Ok(image)
    }

    pub(super) fn verified(&self, profile: &Profile) -> Result<Option<Image>> {
        paths::check(&self.mirror())?;
        if profile.files.is_empty() {
            return Ok(Some(Image::new()));
        }
        Ok(self.snapshot(profile).ok().filter(|image| {
            image.get("SKILL.md").is_some_and(|s| s == SKILL) && digest(image) == profile.digest
        }))
    }

    /// Read only pinned grants, never enumerate a source on startup or focus.
    pub(crate) fn refresh(&self) -> Result<Status> {
        let (mut store, mut ledger) = self.load()?;
        let Some(profile) = ledger.profiles.get_mut(&self.profile) else {
            return Ok(Status::from_profile(
                None,
                paths::check(&self.mirror())?.is_some(),
            ));
        };
        let verified = self.verified(profile)?;
        let drift = verified.is_none();
        let mut image = verified.unwrap_or_default();
        let mut remaining = HashMap::new();
        let mut changed = drift;
        for grant in &mut profile.files {
            let stamp = self.stamp(&grant.source).ok();
            let budget = remaining.entry(grant.source.agent).or_insert(AGENT_LIMIT);
            let limit = (*budget).min(FILE_LIMIT);
            if !drift
                && grant.stamp == stamp
                && grant.bytes <= limit
                && (grant.limit == limit || (!grant.truncated && grant.reason.is_none()))
            {
                *budget -= grant.bytes;
                continue;
            }
            changed = true;
            grant.stamp = stamp;
            grant.truncated = false;
            grant.bytes = 0;
            let name = grant.reference();
            match self.read(grant, *budget) {
                Ok(content) => {
                    grant.reason = None;
                    *budget -= grant.bytes;
                    image.insert(name, content);
                }
                Err(reason) => {
                    grant.reason = Some(reason.into());
                    image.remove(&name);
                }
            }
        }
        if !changed {
            return Ok(Status::from_profile(Some(profile), false));
        }
        self.publish(&mut store, &mut ledger, image)
    }

    pub(crate) fn remove(&self, session: &mut Session, id: &str) -> Result<Status> {
        let (mut store, mut ledger) = self.load()?;
        let profile = ledger.profiles.get_mut(&self.profile).ok_or(EXPIRED)?;
        let pos = profile
            .files
            .iter()
            .position(|g| g.id == id)
            .ok_or(EXPIRED)?;
        if profile.files.len() == 1 {
            return self.disconnect(session);
        }
        let mut image = self.verified(profile)?.ok_or(MIRROR_CHANGED)?;
        session.pending = None;
        image.remove(&profile.files.remove(pos).reference());
        self.publish(&mut store, &mut ledger, image)
    }

    pub(crate) fn disconnect(&self, session: &mut Session) -> Result<Status> {
        let (mut store, mut ledger) = self.load()?;
        let root = self.mirror();
        let exists = paths::check(&root)?.is_some();
        session.pending = None;
        session.handles.retain(|_, (home, _)| home != &self.home);
        // Revoke first. An interrupted deletion can only leave an orphan,
        // never a live grant that repopulates a directory on the next focus.
        if ledger.profiles.remove(&self.profile).is_some() {
            store
                .save_json_atomic_with_good(&ledger)
                .map_err(|_| STORE_ERROR)?;
        }
        if exists {
            paths::directory(&root)?;
            paths::contained(&self.home, &root)?;
            fs::remove_dir_all(root).map_err(|_| "已停止同步，镜像尚未完全清除，请重试")?;
        }
        Ok(Status::from_profile(None, false))
    }

    pub(super) fn publish(
        &self,
        store: &mut JsonStore<Ledger>,
        ledger: &mut Ledger,
        mut image: Image,
    ) -> Result<Status> {
        let root = self.mirror();
        let parent = root.parent().ok_or(IO)?;
        let exists = paths::check(&root)?.is_some();
        if !exists {
            fs::create_dir_all(parent).map_err(|_| IO)?;
        }
        paths::directory(parent)?;
        paths::contained(&self.home, parent)?;
        let profile = ledger.profiles.get_mut(&self.profile).ok_or(STORE_ERROR)?;
        image.insert("SKILL.md".into(), SKILL.into());
        image.insert(INDEX.into(), index(profile));
        profile.digest = digest(&image);
        profile.synced_at = now_ms();
        // Stage outside skills/ so an interrupted operation never registers a
        // second skill, even when the runtime is scanning concurrently.
        let staging = tempfile::Builder::new()
            .prefix(".agent-memory-")
            .tempdir_in(&self.home)
            .map_err(|_| IO)?;
        let stage = staging.path().join("next");
        fs::create_dir_all(stage.join("references")).map_err(|_| IO)?;
        for (name, text) in &image {
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(stage.join(name)).map_err(|_| IO)?;
            file.write_all(text.as_bytes())
                .and_then(|_| file.sync_all())
                .map_err(|_| IO)?;
        }
        // From this point a failed rename is recoverable on the next refresh.
        store
            .save_json_atomic_with_good(ledger)
            .map_err(|_| STORE_ERROR)?;
        if !exists {
            retry_rename(|| fs::rename(&stage, &root)).map_err(|_| IO)?;
        } else {
            self.install(&stage, &image)?;
        }
        Ok(Status::from_profile(
            ledger.profiles.get(&self.profile),
            false,
        ))
    }

    fn install(&self, stage: &Path, image: &Image) -> Result<()> {
        let root = self.mirror();
        paths::directory(&root)?;
        paths::contained(&self.home, &root)?;
        let refs = root.join("references");
        for entry in fs::read_dir(&root).map_err(|_| IO)? {
            let entry = entry.map_err(|_| IO)?;
            let ty = entry.file_type().map_err(|_| IO)?;
            if !ty.is_symlink()
                && ((entry.file_name() == "references" && ty.is_dir())
                    || (entry.file_name() == "SKILL.md" && ty.is_file()))
            {
                continue;
            }
            remove_unexpected(&entry)?;
        }
        if paths::check(&refs)?.is_none() {
            fs::create_dir(&refs).map_err(|_| IO)?;
        }
        paths::directory(&refs)?;
        paths::contained(&root, &refs)?;
        for entry in fs::read_dir(&refs).map_err(|_| IO)? {
            let entry = entry.map_err(|_| IO)?;
            let ty = entry.file_type().map_err(|_| IO)?;
            if !ty.is_file()
                || ty.is_symlink()
                || !entry
                    .file_name()
                    .to_str()
                    .is_some_and(|leaf| image.contains_key(&format!("references/{leaf}")))
            {
                remove_unexpected(&entry)?;
            }
        }
        // Publish the index last. Keep the static skill and unchanged references
        // at their original mtimes to protect the Core prefix cache.
        for name in image
            .keys()
            .map(String::as_str)
            .filter(|n| *n != INDEX)
            .chain([INDEX])
        {
            let dest = root.join(name);
            let content = image[name].as_bytes();
            if !paths::read(&root, &dest, content.len() + 1).is_ok_and(|b| b == content) {
                retry_rename(|| fs::rename(stage.join(name), &dest)).map_err(|_| IO)?;
            }
        }
        Ok(())
    }
}

fn remove_unexpected(entry: &fs::DirEntry) -> Result<()> {
    let ty = entry.file_type().map_err(|_| IO)?;
    if ty.is_dir() && !ty.is_symlink() {
        fs::remove_dir_all(entry.path())
    } else {
        fs::remove_file(entry.path())
    }
    .map_err(|_| IO)
}
