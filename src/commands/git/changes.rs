use super::*;
use std::collections::BTreeMap;

pub(super) struct Entry {
    pub x: char,
    pub y: char,
    pub path: String,
    pub original: Option<String>,
}

impl Entry {
    pub fn untracked(&self) -> bool {
        self.x == '?' || self.y == '?'
    }
}

/// Porcelain and numstat paths are root-relative, even for a project opened
/// inside a larger worktree. Always use this same root for pathspecs.
pub(super) fn review_root(repo_path: &str) -> AppResult<PathBuf> {
    let cwd = resolve_repo_dir(repo_path)?;
    let root = run_git(&cwd, &["rev-parse", "--show-toplevel"])?;
    Ok(PathBuf::from(root.trim_end_matches(['\r', '\n'])))
}

// Keep both sides of renames. In -z status the new name comes first, whereas
// -z diff puts it last. Never parse a literal arrow, tab or newline as syntax.
pub(super) fn status_entries(cwd: &Path) -> AppResult<Vec<Entry>> {
    status_for(cwd, None)
}

pub(super) fn status_for(cwd: &Path, path: Option<&str>) -> AppResult<Vec<Entry>> {
    let mut args = vec!["status", "--porcelain=v1", "-z", "-uall", "--"];
    args.extend(path);
    let raw = run_git(cwd, &args)?;
    let mut fields = raw.split_terminator('\0');
    let mut entries = Vec::new();
    let invalid = || AppError::Git("无法解析 Git 文件状态".into());
    while let Some(field) = fields.next() {
        let path = field
            .get(3..)
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid)?;
        let x = field.as_bytes()[0] as char;
        let y = field.as_bytes()[1] as char;
        let original = if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            Some(fields.next().ok_or_else(invalid)?.to_owned())
        } else {
            None
        };
        entries.push(Entry {
            x,
            y,
            path: path.to_owned(),
            original,
        });
    }
    Ok(entries)
}

pub(super) fn numstat_map(cwd: &Path, args: &[&str]) -> HashMap<String, (u64, u64)> {
    let mut full = vec!["diff", "--numstat", "-z", "-M"];
    full.extend_from_slice(args);
    full.push("--");
    let raw = run_git_ok(cwd, &full);
    let mut fields = raw.split_terminator('\0');
    let mut counts = HashMap::new();
    while let Some(field) = fields.next() {
        let mut parts = field.splitn(3, '\t');
        let added = parts.next().and_then(|n| n.parse().ok()).unwrap_or(0);
        let removed = parts.next().and_then(|n| n.parse().ok()).unwrap_or(0);
        let Some(mut path) = parts.next() else {
            break;
        };
        if path.is_empty() {
            let Some(new) = fields.nth(1) else {
                break;
            };
            path = new;
        }
        counts.insert(path.to_owned(), (added, removed));
    }
    counts
}

pub(super) fn sensitive(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    match name.as_str() {
        ".env.example" | ".env.sample" | ".env.template" => false,
        ".env" | "id_rsa" | "id_ed25519" | "id_ecdsa" | "id_dsa" | "auth.json" => true,
        _ => {
            name.starts_with(".env.")
                || name.contains("secret")
                || (name.contains("credentials") && name.ends_with(".json"))
                || [".pem", ".key", ".p12", ".pfx"]
                    .iter()
                    .any(|ext| name.ends_with(ext))
        }
    }
}

impl ReviewFile {
    fn new(path: String, status: String, (added, removed): (u64, u64)) -> Self {
        Self {
            sensitive: sensitive(&path),
            path,
            added,
            removed,
            status,
            staged: false,
            has_staged: false,
            has_unstaged: false,
            has_both_zones: false,
        }
    }

    fn include_zones(&mut self, entry: &Entry) {
        self.has_staged |= is_staged(entry.x);
        self.has_unstaged |= entry.y != ' ';
        self.has_both_zones = self.has_staged && self.has_unstaged;
        self.staged = self.has_staged;
    }
}

fn range_files(cwd: &Path, range: &str) -> BTreeMap<String, ReviewFile> {
    let mut counts = numstat_map(cwd, &["--end-of-options", range]);
    let raw = run_git_ok(
        cwd,
        &[
            "diff",
            "--name-status",
            "-z",
            "-M",
            "--end-of-options",
            range,
            "--",
        ],
    );
    let mut fields = raw.split_terminator('\0');
    let mut files = BTreeMap::new();
    while let Some(code) = fields.next().and_then(|code| code.chars().next()) {
        let rename = matches!(code, 'R' | 'C');
        let Some(path) = fields.nth(usize::from(rename)) else {
            break;
        };
        files.insert(
            path.to_owned(),
            ReviewFile::new(
                path.to_owned(),
                code.to_string(),
                counts.remove(path).unwrap_or_default(),
            ),
        );
    }
    files
}

pub(super) fn review_list_impl(repo_path: &str, scope: &str, base_ref: Option<&str>) -> ReviewList {
    let Ok(cwd) = review_root(repo_path) else {
        return ReviewList::default();
    };
    let base = match scope {
        "branch" => branch_base(&cwd),
        "lastTurn" => base_ref.map(str::to_owned),
        _ => None,
    };
    let mut files = match (scope, base.as_deref()) {
        ("branch", Some(base)) => range_files(&cwd, &format!("{base}...HEAD")),
        ("lastTurn", Some(base)) => range_files(&cwd, base),
        ("branch" | "lastTurn", None) => {
            return ReviewList {
                is_repo: true,
                ..Default::default()
            }
        }
        _ => BTreeMap::new(),
    };
    if scope != "branch" {
        let counts = if scope == "lastTurn" {
            None
        } else {
            Some((numstat_map(&cwd, &["--cached"]), numstat_map(&cwd, &[])))
        };
        for entry in status_entries(&cwd).unwrap_or_default() {
            let path = &entry.path;
            if let Some((staged, unstaged)) = &counts {
                let sc = staged.get(path).copied().unwrap_or_default();
                let uc = unstaged.get(path).copied().unwrap_or_default();
                files.entry(path.clone()).or_insert_with(|| {
                    ReviewFile::new(
                        path.clone(),
                        status_letter(entry.x, entry.y),
                        (sc.0 + uc.0, sc.1 + uc.1),
                    )
                });
            } else if entry.untracked() {
                files
                    .entry(path.clone())
                    .or_insert_with(|| ReviewFile::new(path.clone(), "?".into(), (0, 0)));
            }
            if let Some(file) = files.get_mut(path) {
                file.include_zones(&entry);
            }
        }
    }
    let mut files: Vec<_> = files.into_values().collect();
    fill_untracked_counts(&cwd, &mut files);
    let sensitive_files = files
        .iter()
        .filter(|f| f.sensitive)
        .map(|f| f.path.clone())
        .collect();
    ReviewList {
        files,
        base,
        is_repo: true,
        sensitive_files,
    }
}
