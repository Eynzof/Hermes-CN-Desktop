//! Integration and cross-language hash parity tests for `src/bundled_skills_ledger.rs`.
//!
//! Includes the standalone module directly via `#[path]` so it compiles and executes in CI
//! without touching `src/lib.rs` or `src/main.rs`.

#[path = "../src/bundled_skills_ledger.rs"]
mod bundled_skills_ledger;

use std::path::{Path, PathBuf};

use bundled_skills_ledger::{
    content_hash, ensure_seeded_from_dir, hash_dir, load_bundle_from_dir, read_ledger, seed_at,
    valid_rel_path, valid_skill_name, BundledSkill, ALLOWED_LICENSES, LEDGER_FILE, META_FILE,
    TRASH_DIR,
};
use pretty_assertions::assert_eq;
use tempfile::TempDir;

struct Sandbox {
    _tmp: TempDir,
    root: PathBuf,
}

impl Sandbox {
    fn new() -> Self {
        let tmp = TempDir::new().expect("create tempdir");
        let root = tmp.path().to_path_buf();
        Self { _tmp: tmp, root }
    }

    fn skills_root(&self) -> PathBuf {
        self.root.join("skills")
    }

    fn state_dir(&self) -> &Path {
        &self.root
    }

    fn seed(&self, bundle: &[BundledSkill], now_ms: u64) -> bundled_skills_ledger::SeedReport {
        seed_at(&self.skills_root(), self.state_dir(), bundle, now_ms)
    }

    fn read_skill_file(&self, rel: &str) -> Option<String> {
        std::fs::read_to_string(self.skills_root().join(rel)).ok()
    }
}

fn make_skill(name: &str, files: &[(&str, &str)]) -> BundledSkill {
    let owned_files: Vec<(String, Vec<u8>)> = files
        .iter()
        .map(|(p, body)| ((*p).to_string(), body.as_bytes().to_vec()))
        .collect();
    let hash = content_hash(owned_files.iter().map(|(p, b)| (p.as_str(), b.as_slice())));
    BundledSkill {
        name: name.to_string(),
        repo: "hermes-cn".to_string(),
        commit: "local".to_string(),
        dir: name.to_string(),
        category: "productivity".to_string(),
        url: String::new(),
        license: "MIT".to_string(),
        license_file: "LICENSE".to_string(),
        hint: format!("{name} hint"),
        hash,
        files: owned_files,
    }
}

#[test]
fn state_1_fresh_install_writes_files_metadata_and_ledger() {
    let sb = Sandbox::new();
    let v1 = make_skill(
        "evidence-gate",
        &[
            ("SKILL.md", "---\nname: evidence-gate\n---\n# v1\n"),
            ("references/checklist.md", "check"),
            ("LICENSE", "MIT License\n"),
        ],
    );

    let report = sb.seed(std::slice::from_ref(&v1), 1_700_000_000_000);
    assert_eq!(report.installed, vec!["evidence-gate".to_string()]);
    assert!(report.errors.is_empty());

    assert_eq!(
        sb.read_skill_file("evidence-gate/SKILL.md").as_deref(),
        Some("---\nname: evidence-gate\n---\n# v1\n")
    );
    assert_eq!(
        sb.read_skill_file("evidence-gate/references/checklist.md")
            .as_deref(),
        Some("check")
    );

    let meta_raw = sb
        .read_skill_file(&format!("evidence-gate/{META_FILE}"))
        .expect("meta file exists");
    let meta: serde_json::Value = serde_json::from_str(&meta_raw).expect("valid meta json");
    assert_eq!(meta["source"], "bundled");
    assert_eq!(meta["name"], "evidence-gate");
    assert_eq!(meta["bundledHash"], v1.hash);
    assert_eq!(meta["installedAt"], 1_700_000_000_000u64);

    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).expect("read ledger");
    let entry = ledger
        .skills
        .get("evidence-gate")
        .expect("ledger entry exists");
    assert_eq!(entry.state, "managed");
    assert_eq!(entry.hash, v1.hash);

    // Idempotent second run changes nothing.
    let second = sb.seed(&[v1], 1_700_000_001_000);
    assert!(second.installed.is_empty());
    assert!(second.updated.is_empty());
    assert!(second.errors.is_empty());
}

#[test]
fn state_2_untouched_managed_skill_upgrades_atomically_ignoring_os_and_runtime_junk() {
    let sb = Sandbox::new();
    let v1 = make_skill(
        "webapp-testing",
        &[
            ("SKILL.md", "v1"),
            ("scripts/run.py", "print(1)"),
            ("references/old.md", "obsolete"),
            ("LICENSE", "Apache-2.0"),
        ],
    );
    sb.seed(&[v1], 100);

    // Populate every ignored junk file and runtime cache directory.
    let base = sb.skills_root().join("webapp-testing");
    std::fs::write(base.join(".DS_Store"), b"mac-junk").unwrap();
    std::fs::write(base.join("Thumbs.db"), b"win-junk").unwrap();
    std::fs::write(base.join("desktop.ini"), b"win-ini").unwrap();
    for junk_dir in [
        "scripts/__pycache__",
        "scripts/node_modules/pkg",
        ".venv/lib",
        ".pytest_cache/v",
        ".mypy_cache/3.12",
        ".ruff_cache/0.8",
    ] {
        let p = base.join(junk_dir);
        std::fs::create_dir_all(&p).unwrap();
        std::fs::write(p.join("artifact.tmp"), b"generated").unwrap();
    }

    let v2 = make_skill(
        "webapp-testing",
        &[
            ("SKILL.md", "v2"),
            ("scripts/run.py", "print(2)"),
            ("references/new.md", "fresh"),
            ("LICENSE", "Apache-2.0"),
        ],
    );
    let report = sb.seed(std::slice::from_ref(&v2), 200);
    assert_eq!(report.updated, vec!["webapp-testing".to_string()]);
    assert!(report.kept_user_copy.is_empty());
    assert!(report.errors.is_empty());

    assert_eq!(
        sb.read_skill_file("webapp-testing/SKILL.md").as_deref(),
        Some("v2")
    );
    assert_eq!(
        sb.read_skill_file("webapp-testing/references/new.md")
            .as_deref(),
        Some("fresh")
    );
    assert!(sb
        .read_skill_file("webapp-testing/references/old.md")
        .is_none());

    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["webapp-testing"].hash, v2.hash);
}

#[test]
fn state_3_user_deleted_skill_writes_one_way_deleted_tombstone_and_never_reinstalls() {
    let sb = Sandbox::new();
    let v1 = make_skill("code-map", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 10);

    std::fs::remove_dir_all(sb.skills_root().join("code-map")).unwrap();

    let r1 = sb.seed(&[v1], 20);
    assert_eq!(r1.kept_deleted, vec!["code-map".to_string()]);
    assert!(!sb.skills_root().join("code-map").exists());

    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["code-map"].state, "deleted");

    // Newer bundle version still never resurrects it.
    let v2 = make_skill("code-map", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let r2 = sb.seed(std::slice::from_ref(&v2), 30);
    assert_eq!(r2.kept_deleted, vec!["code-map".to_string()]);
    assert!(!sb.skills_root().join("code-map").exists());

    // Even if retired for a release and later re-introduced, tombstone persists.
    sb.seed(&[], 40);
    let r3 = sb.seed(&[v2], 50);
    assert_eq!(r3.kept_deleted, vec!["code-map".to_string()]);
    assert!(!sb.skills_root().join("code-map").exists());
}

#[test]
fn state_4_user_modified_skill_is_permanently_released_and_never_overwritten_or_trashed() {
    let sb = Sandbox::new();
    let v1 = make_skill("lesson-capture", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 10);

    // User edits SKILL.md.
    std::fs::write(
        sb.skills_root().join("lesson-capture/SKILL.md"),
        "my custom rules",
    )
    .unwrap();

    let v2 = make_skill("lesson-capture", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let r1 = sb.seed(&[v2], 20);
    assert_eq!(r1.kept_user_copy, vec!["lesson-capture".to_string()]);
    assert_eq!(
        sb.read_skill_file("lesson-capture/SKILL.md").as_deref(),
        Some("my custom rules")
    );

    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["lesson-capture"].state, "released");

    // Release is permanent: even if user changes content to match v2, v3 still won't overwrite.
    std::fs::write(sb.skills_root().join("lesson-capture/SKILL.md"), "v2").unwrap();
    let v3 = make_skill("lesson-capture", &[("SKILL.md", "v3"), ("LICENSE", "MIT")]);
    let r2 = sb.seed(&[v3], 30);
    assert_eq!(r2.kept_user_copy, vec!["lesson-capture".to_string()]);
    assert_eq!(
        sb.read_skill_file("lesson-capture/SKILL.md").as_deref(),
        Some("v2")
    );

    // Even when retired from the bundle, released copy is neither deleted nor trashed.
    let r3 = sb.seed(&[], 40);
    assert!(r3.trashed.is_empty());
    assert_eq!(
        sb.read_skill_file("lesson-capture/SKILL.md").as_deref(),
        Some("v2")
    );
    assert!(!sb.state_dir().join(TRASH_DIR).exists());
}

#[test]
fn state_5_foreign_same_named_directory_is_never_touched() {
    let sb = Sandbox::new();
    let foreign_dir = sb.skills_root().join("fastapi");
    std::fs::create_dir_all(&foreign_dir).unwrap();
    std::fs::write(foreign_dir.join("SKILL.md"), "user installed from hub").unwrap();

    let bundled = make_skill(
        "fastapi",
        &[("SKILL.md", "bundled fastapi"), ("LICENSE", "MIT")],
    );
    let r1 = sb.seed(std::slice::from_ref(&bundled), 100);
    assert_eq!(r1.kept_user_copy, vec!["fastapi".to_string()]);
    assert!(r1.installed.is_empty());
    assert_eq!(
        sb.read_skill_file("fastapi/SKILL.md").as_deref(),
        Some("user installed from hub")
    );
    assert!(sb
        .read_skill_file(&format!("fastapi/{META_FILE}"))
        .is_none());

    // If the user later removes their own skill, we still do not hijack it.
    std::fs::remove_dir_all(&foreign_dir).unwrap();
    let r2 = sb.seed(&[bundled], 200);
    assert_eq!(r2.kept_user_copy, vec!["fastapi".to_string()]);
    assert!(!foreign_dir.exists());
}

#[test]
fn state_6_retired_untouched_skill_moves_to_trash_while_modified_copy_stays_put() {
    let sb = Sandbox::new();
    let untouched = make_skill("mysql", &[("SKILL.md", "mysql v1"), ("LICENSE", "MIT")]);
    let edited = make_skill(
        "redis-core",
        &[("SKILL.md", "redis v1"), ("LICENSE", "MIT")],
    );
    sb.seed(&[untouched, edited], 100);

    // User modifies redis-core but leaves mysql untouched.
    std::fs::write(sb.skills_root().join("redis-core/SKILL.md"), "custom redis").unwrap();

    // Both skills retire from the bundle.
    let report = sb.seed(&[], 9_999);
    assert_eq!(report.trashed, vec!["mysql".to_string()]);
    assert_eq!(report.kept_user_copy, vec!["redis-core".to_string()]);
    assert!(report.errors.is_empty());

    // Untouched mysql is gone from skills_root and preserved in .trash/mysql-9999.
    assert!(!sb.skills_root().join("mysql").exists());
    let trashed_dir = sb.state_dir().join(TRASH_DIR).join("mysql-9999");
    assert!(trashed_dir.is_dir());
    assert_eq!(
        std::fs::read_to_string(trashed_dir.join("SKILL.md")).unwrap(),
        "mysql v1"
    );

    // Modified redis-core stays intact in skills_root.
    assert_eq!(
        sb.read_skill_file("redis-core/SKILL.md").as_deref(),
        Some("custom redis")
    );
}

#[test]
fn metadata_refresh_and_lost_ledger_reclaim_work_safely() {
    let sb = Sandbox::new();
    let mut v1 = make_skill("handoff", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 111);

    // Hint-only update refreshes metadata while preserving installedAt.
    v1.hint = "updated hint".to_string();
    let r_meta = sb.seed(std::slice::from_ref(&v1), 222);
    assert_eq!(r_meta.meta_refreshed, vec!["handoff".to_string()]);
    assert!(r_meta.updated.is_empty());
    let meta: serde_json::Value =
        serde_json::from_str(&sb.read_skill_file(&format!("handoff/{META_FILE}")).unwrap())
            .unwrap();
    assert_eq!(meta["catalogHint"], "updated hint");
    assert_eq!(meta["installedAt"], 111);

    // Delete ledger; untouched bundled copy (proven via .hermes-bundled-skill.json) is reclaimed and upgraded.
    std::fs::remove_file(sb.state_dir().join(LEDGER_FILE)).unwrap();
    let v2 = make_skill("handoff", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let r_reclaim = sb.seed(&[v2], 333);
    assert_eq!(r_reclaim.reclaimed, vec!["handoff".to_string()]);
    assert_eq!(r_reclaim.updated, vec!["handoff".to_string()]);
    assert_eq!(
        sb.read_skill_file("handoff/SKILL.md").as_deref(),
        Some("v2")
    );
}

#[test]
fn unreadable_ledger_skips_reconciliation_without_resurrecting_deleted_skills() {
    let sb = Sandbox::new();
    let v1 = make_skill("wizard", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 10);
    std::fs::remove_dir_all(sb.skills_root().join("wizard")).unwrap();
    sb.seed(std::slice::from_ref(&v1), 20);

    // Replace ledger file with a directory to force an I/O read failure.
    let ledger_path = sb.state_dir().join(LEDGER_FILE);
    std::fs::remove_file(&ledger_path).unwrap();
    std::fs::create_dir_all(&ledger_path).unwrap();

    let report = sb.seed(&[v1], 30);
    assert!(!report.errors.is_empty());
    assert!(!sb.skills_root().join("wizard").exists());
}

#[test]
fn path_and_name_validators_reject_traversal_and_non_ascii() {
    assert!(valid_skill_name("evidence-gate"));
    assert!(valid_skill_name("redis-core"));
    assert!(!valid_skill_name(""));
    assert!(!valid_skill_name("../escape"));
    assert!(!valid_skill_name("UpperCase"));

    assert!(valid_rel_path("SKILL.md"));
    assert!(valid_rel_path("references/sub/doc.md"));
    assert!(!valid_rel_path(""));
    assert!(!valid_rel_path("/abs.md"));
    assert!(!valid_rel_path("../up.md"));
    assert!(!valid_rel_path("a/../b.md"));
    assert!(!valid_rel_path("a\\b.md"));
    assert!(!valid_rel_path("bad:file.md"));
    assert!(!valid_rel_path("中文.md"));
}

#[test]
fn load_bundle_from_dir_rejects_proprietary_license_and_tampered_files() {
    let tmp = TempDir::new().unwrap();
    let vendor_dir = tmp.path().join("vendor");
    let manifest_path = tmp.path().join("manifest.json");

    // Skill 1: forbidden proprietary license
    let prop_dir = vendor_dir.join("pdf");
    std::fs::create_dir_all(&prop_dir).unwrap();
    std::fs::write(prop_dir.join("SKILL.md"), "# pdf").unwrap();
    std::fs::write(prop_dir.join("LICENSE.txt"), "proprietary").unwrap();

    // Skill 2: MIT license but tampered file hash
    let bad_dir = vendor_dir.join("tampered");
    std::fs::create_dir_all(&bad_dir).unwrap();
    std::fs::write(bad_dir.join("SKILL.md"), "actual content").unwrap();
    std::fs::write(bad_dir.join("LICENSE"), "MIT").unwrap();

    let manifest = serde_json::json!({
        "version": 1,
        "skills": [
            {
                "name": "pdf",
                "repo": "anthropics/skills",
                "commit": "0".repeat(40),
                "dir": "skills/pdf",
                "category": "productivity",
                "url": "",
                "license": "LicenseRef-Anthropic-Proprietary",
                "licenseFile": "LICENSE.txt",
                "hint": "blocked",
                "hash": "0".repeat(64),
                "files": [
                    { "path": "SKILL.md", "bytes": 5, "sha256": "0".repeat(64) },
                    { "path": "LICENSE.txt", "bytes": 11, "sha256": "0".repeat(64) }
                ]
            },
            {
                "name": "tampered",
                "repo": "example/repo",
                "commit": "1".repeat(40),
                "dir": "skills/tampered",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "hint": "tampered",
                "hash": "0".repeat(64),
                "files": [
                    { "path": "SKILL.md", "bytes": 14, "sha256": "deadbeef" },
                    { "path": "LICENSE", "bytes": 3, "sha256": "deadbeef" }
                ]
            }
        ]
    });
    std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let (loaded, errors) = load_bundle_from_dir(&vendor_dir, &manifest_path);
    assert!(loaded.is_empty(), "neither invalid skill should load");
    assert_eq!(errors.len(), 2, "expected 2 load errors: {errors:?}");
    assert!(errors[0].contains("disallowed license"));
    assert!(errors[1].contains("sha256 mismatch"));
}

#[cfg(unix)]
#[test]
fn symlink_inside_skill_marks_released_without_following_target() {
    use std::os::unix::fs::symlink;

    let sb = Sandbox::new();
    let v1 = make_skill("git-commit", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 10);

    // User places a dangling symlink inside the skill directory; hash_dir must not error or escape.
    symlink(
        sb.state_dir().join("nonexistent-secret"),
        sb.skills_root().join("git-commit/user-link"),
    )
    .unwrap();

    let v2 = make_skill("git-commit", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let report = sb.seed(&[v2], 20);
    assert_eq!(report.kept_user_copy, vec!["git-commit".to_string()]);
    assert!(report.errors.is_empty());
    assert_eq!(
        sb.read_skill_file("git-commit/SKILL.md").as_deref(),
        Some("v1")
    );
}

#[cfg(unix)]
#[test]
fn unreadable_file_inside_managed_skill_skips_instead_of_freezing() {
    use std::os::unix::fs::PermissionsExt;

    let sb = Sandbox::new();
    let v1 = make_skill(
        "gh-fix-ci",
        &[
            ("SKILL.md", "v1"),
            ("scripts/check.py", "x = 1"),
            ("LICENSE", "Apache-2.0"),
        ],
    );
    sb.seed(&[v1], 10);

    let locked = sb.skills_root().join("gh-fix-ci/scripts/check.py");
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&locked).is_ok() {
        // Running as root bypasses 0o000; restore permissions and skip assertion.
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();
        return;
    }

    let v2 = make_skill(
        "gh-fix-ci",
        &[
            ("SKILL.md", "v2"),
            ("scripts/check.py", "x = 2"),
            ("LICENSE", "Apache-2.0"),
        ],
    );
    let blocked = sb.seed(std::slice::from_ref(&v2), 20);
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        blocked.kept_user_copy.is_empty(),
        "unreadable file must not freeze skill: {blocked:?}"
    );
    assert_eq!(blocked.errors.len(), 1);

    let upgraded = sb.seed(&[v2], 30);
    assert_eq!(upgraded.updated, vec!["gh-fix-ci".to_string()]);
    assert_eq!(
        sb.read_skill_file("gh-fix-ci/SKILL.md").as_deref(),
        Some("v2")
    );
}

/// Cross-language parity check: Rust `content_hash` and `load_bundle_from_dir` MUST match
/// `scripts/vendor-curated-skills.mjs::contentHash` byte-for-byte on the real repository
/// `curated-skills/manifest.json` and `curated-skills/vendor/`.
#[test]
fn cross_language_hash_parity_matches_curated_skills_manifest_byte_for_byte() {
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let curated_root = repo_root.join("curated-skills");
    let manifest_path = curated_root.join("manifest.json");
    let vendor_dir = curated_root.join("vendor");

    let raw_manifest = std::fs::read_to_string(&manifest_path)
        .expect("curated-skills/manifest.json must exist in repository");
    let parsed: serde_json::Value =
        serde_json::from_str(&raw_manifest).expect("manifest.json must be valid JSON");
    let manifest_skills = parsed["skills"]
        .as_array()
        .expect("manifest.skills must be an array");
    assert_eq!(
        manifest_skills.len(),
        26,
        "expected 7 meta + 19 external skills"
    );

    let (loaded, errors) = load_bundle_from_dir(&vendor_dir, &manifest_path);
    assert!(
        errors.is_empty(),
        "load_bundle_from_dir reported errors: {errors:?}"
    );
    assert_eq!(loaded.len(), manifest_skills.len());

    for (skill, json_entry) in loaded.iter().zip(manifest_skills.iter()) {
        let js_hash = json_entry["hash"].as_str().expect("js hash string");
        let rust_hash = content_hash(skill.files.iter().map(|(p, b)| (p.as_str(), b.as_slice())));
        assert_eq!(
            rust_hash, js_hash,
            "JS/Rust content_hash mismatch for skill {}",
            skill.name
        );

        assert!(
            ALLOWED_LICENSES.contains(&skill.license.as_str()),
            "disallowed license {} on {}",
            skill.license,
            skill.name
        );
        assert!(
            !matches!(
                skill.name.as_str(),
                "pdf" | "docx" | "pptx" | "xlsx" | "remotion-best-practices"
            ),
            "forbidden proprietary skill {} found",
            skill.name
        );

        // Also check hash_dir on the vendored directory directly matches the JS manifest hash.
        let disk_hash = hash_dir(&vendor_dir.join(&skill.name)).expect("hash vendored dir");
        assert_eq!(disk_hash, js_hash, "hash_dir mismatch for {}", skill.name);
    }

    // End-to-end seed using ensure_seeded_from_dir into a fresh temporary sandbox.
    let sb = Sandbox::new();
    let first = ensure_seeded_from_dir(
        &sb.skills_root(),
        sb.state_dir(),
        &vendor_dir,
        &manifest_path,
    )
    .expect("first ensure_seeded_from_dir call runs");
    assert!(first.errors.is_empty(), "{:?}", first.errors);
    assert_eq!(first.installed.len(), 26);

    // Process-level once-per-root guard returns None on repeated call for the same root.
    let second = ensure_seeded_from_dir(
        &sb.skills_root(),
        sb.state_dir(),
        &vendor_dir,
        &manifest_path,
    );
    assert!(second.is_none());
}
