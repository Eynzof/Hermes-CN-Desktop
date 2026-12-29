use super::{paths, scan, Agent, Result};
use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub(crate) struct Sources {
    roots: BTreeMap<Agent, PathBuf>,
    doubao: Vec<PathBuf>,
}

impl Sources {
    pub(crate) fn from_home(home: &Path, env: impl Fn(&str) -> Option<PathBuf>) -> Self {
        let configured = |name, default: &str| {
            env(name)
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or_else(|| home.join(default))
        };
        let roots = BTreeMap::from([
            (Agent::Claude, configured("CLAUDE_CONFIG_DIR", ".claude")),
            (Agent::Codex, configured("CODEX_HOME", ".codex")),
            (Agent::Gemini, configured("GEMINI_CLI_HOME", ".gemini")),
            (Agent::Workbuddy, home.join(".workbuddy")),
            (Agent::Pi, home.join(".pi/agent")),
            (Agent::Hermes, configured("HERMES_HOME", ".hermes")),
            (Agent::Dsh, configured("DSH_HOME", ".dsh")),
        ]);
        let mut doubao = vec![
            home.join(".doubao"),
            home.join("DoubaoWork"),
            home.join("Library/Application Support/DoubaoWork"),
        ];
        for dir in ["APPDATA", "LOCALAPPDATA"].into_iter().filter_map(env) {
            doubao.push(dir.join("DoubaoWork"));
        }
        Self { roots, doubao }
    }

    pub(super) fn root(&self, agent: Agent, base: &Path) -> Result<&Path> {
        let root = self.roots.get(&agent).ok_or("此工具不支持文本连接")?;
        // Treat aliases on case-insensitive filesystems conservatively even in
        // discovery (where canonicalization is not permitted).
        let lower = root.to_string_lossy().to_lowercase();
        let desktop = base.to_string_lossy().to_lowercase();
        if !paths::local(root)
            || Path::new(&lower).starts_with(&desktop)
            || Path::new(&desktop).starts_with(&lower)
        {
            return Err("不可使用桌面端自身的托管目录");
        }
        Ok(root)
    }

    pub(crate) fn discover(
        &self,
        base: &Path,
        mut stat: impl FnMut(&Path) -> io::Result<fs::Metadata>,
    ) -> Vec<Agent> {
        let mut agents = Vec::new();
        for &agent in self.roots.keys() {
            let Ok(root) = self.root(agent, base) else {
                continue;
            };
            if !matches!(paths::inspect(root, &mut stat), Ok(Some(meta)) if meta.is_dir()) {
                continue;
            }
            agents.push(agent);
            // Fixed known Codex database markers only. Never glob the home.
            let sqlite_markers = [
                "memories.sqlite",
                "memories_1.sqlite",
                "memories_2.sqlite",
                "memories_3.sqlite",
            ];
            if agent == Agent::Codex && sqlite_markers.iter().any(|name| {
                matches!(paths::inspect(&root.join(name), &mut stat), Ok(Some(meta)) if meta.is_file())
            }) {
                agents.push(Agent::CodexSqlite);
            }
        }
        if self
            .doubao
            .iter()
            .any(|dir| matches!(paths::inspect(dir, &mut stat), Ok(Some(m)) if m.is_dir()))
        {
            agents.push(Agent::Doubao);
        }
        agents
    }

    pub(super) fn readable(&self, agent: Agent, base: &Path) -> Result<&Path> {
        if agent.fixed().is_empty() {
            return Err("此工具不支持文本连接");
        }
        let root = self.root(agent, base)?;
        paths::directory(root)?;
        let canonical = root.canonicalize().map_err(|_| "找不到工具目录")?;
        let managed = base.canonicalize().map_err(|_| "找不到档案目录")?;
        if canonical.starts_with(&managed) || managed.starts_with(&canonical) {
            return Err("不可连接托管目录");
        }
        Ok(root)
    }

    pub(super) fn names(&self, agent: Agent, base: &Path) -> Result<Vec<String>> {
        let root = self.readable(agent, base)?;
        let mut names: Vec<_> = agent.fixed().iter().map(|s| s.to_string()).collect();
        if let Some(dir) = agent.folder() {
            let path = root.join(dir);
            if paths::directory(&path).is_ok() {
                paths::contained(root, &path)?;
                for entry in fs::read_dir(&path).map_err(|_| "无法列出记忆文件")? {
                    let Ok(name) = entry
                        .map_err(|_| "无法读取文件名")?
                        .file_name()
                        .into_string()
                    else {
                        continue;
                    };
                    let relative = format!("{dir}/{name}");
                    if agent.allows(&relative) {
                        names.push(relative);
                        if names.len() > super::MAX_FILES {
                            return Err("此工具的候选文件过多，请先整理至 256 个以内");
                        }
                    }
                }
            }
        }
        names.sort();
        Ok(names)
    }
}

impl Agent {
    fn fixed(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["CLAUDE.md"],
            Self::Codex => &[
                "AGENTS.md",
                "memories/MEMORY.md",
                "memories/memory_summary.md",
                "memories_v2/memory_summary.md",
            ],
            Self::Gemini => &["GEMINI.md"],
            Self::Workbuddy => &["USER.md"],
            Self::Pi => &["AGENTS.md"],
            Self::Hermes => &["memories/USER.md", "memories/MEMORY.md"],
            _ => &[],
        }
    }

    fn folder(self) -> Option<&'static str> {
        match self {
            Self::Codex => Some("rules"),
            Self::Workbuddy => Some("memory"),
            _ => None,
        }
    }

    // Used for both the stage-1 list and each persisted grant on every access.
    pub(super) fn allows(self, name: &str) -> bool {
        if self.fixed().contains(&name) {
            return true;
        }
        let Some((dir, leaf)) = name.split_once('/') else {
            return false;
        };
        #[cfg(windows)]
        if leaf.contains(':') {
            return false;
        }
        if Some(dir) != self.folder()
            || leaf.contains(['/', '\\'])
            || leaf.starts_with('.')
            || leaf.chars().any(char::is_control)
            || scan::clean(leaf).as_deref() != Ok(leaf)
        {
            return false;
        }
        match self {
            Self::Codex => {
                leaf.ends_with(".md")
                    && !["raw_memories.md", "soul.md", "identity.md"]
                        .contains(&leaf.to_ascii_lowercase().as_str())
            }
            Self::Workbuddy => leaf
                .strip_suffix("_memory.md")
                .is_some_and(|uid| !uid.is_empty()),
            _ => false,
        }
    }
}
