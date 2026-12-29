//! Integration, regression, and cross-language hash parity tests for `src/bundled_skills_ledger.rs`.
//!
//! Includes the standalone module directly via `#[path]` so it compiles and executes in CI
//! without touching `src/lib.rs` or `src/main.rs`.

#[path = "../src/bundled_skills_ledger.rs"]
mod bundled_skills_ledger;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{Duration, Instant};

use bundled_skills_ledger::{
    content_hash, ensure_seeded_from_dir, hash_dir, load_bundle_from_dir, read_ledger, seed_at,
    valid_license_file, valid_rel_path, valid_skill_name, BundledSkill, ALLOWED_LICENSES,
    LEDGER_FILE, LOCK_FILE, MANIFEST_VERSION, MAX_MANIFEST_BYTES, MAX_TOTAL_BYTES, META_FILE,
    TRASH_DIR, TXN_ROOT_DIR,
};
use fs2::FileExt;
use pretty_assertions::assert_eq;
use sha2::{Digest, Sha256};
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
    assert_eq!(meta["repo"], "hermes-cn");
    assert_eq!(meta["bundledHash"], v1.hash);
    assert_eq!(meta["installedAt"], 1_700_000_000_000u64);

    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).expect("read ledger");
    let entry = ledger
        .skills
        .get("evidence-gate")
        .expect("ledger entry exists");
    assert_eq!(entry.state, "managed");
    assert_eq!(entry.hash, v1.hash);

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

    let v2 = make_skill("code-map", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let r2 = sb.seed(std::slice::from_ref(&v2), 30);
    assert_eq!(r2.kept_deleted, vec!["code-map".to_string()]);
    assert!(!sb.skills_root().join("code-map").exists());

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

    std::fs::write(sb.skills_root().join("lesson-capture/SKILL.md"), "v2").unwrap();
    let v3 = make_skill("lesson-capture", &[("SKILL.md", "v3"), ("LICENSE", "MIT")]);
    let r2 = sb.seed(std::slice::from_ref(&v3), 30);
    assert_eq!(r2.kept_user_copy, vec!["lesson-capture".to_string()]);
    assert_eq!(
        sb.read_skill_file("lesson-capture/SKILL.md").as_deref(),
        Some("v2")
    );

    // P1 #6 regression: retired released skill preserves its `released` entry so re-introduction never overwrites
    let r3 = sb.seed(&[], 40);
    assert!(r3.trashed.is_empty());
    let ledger_after_retire = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(
        ledger_after_retire.skills["lesson-capture"].state,
        "released"
    );

    let r4 = sb.seed(&[v3], 50);
    assert_eq!(r4.kept_user_copy, vec!["lesson-capture".to_string()]);
    assert_eq!(
        sb.read_skill_file("lesson-capture/SKILL.md").as_deref(),
        Some("v2")
    );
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

    std::fs::remove_dir_all(&foreign_dir).unwrap();
    let r2 = sb.seed(&[bundled], 200);
    assert_eq!(r2.kept_user_copy, vec!["fastapi".to_string()]);
    assert!(!foreign_dir.exists());
}

#[test]
fn state_6_retired_untouched_moves_to_trash_while_deleted_and_modified_keep_protection() {
    let sb = Sandbox::new();
    let untouched = make_skill("mysql", &[("SKILL.md", "mysql v1"), ("LICENSE", "MIT")]);
    let edited = make_skill(
        "redis-core",
        &[("SKILL.md", "redis v1"), ("LICENSE", "MIT")],
    );
    let deleted_before_retire =
        make_skill("git-commit", &[("SKILL.md", "git v1"), ("LICENSE", "MIT")]);
    sb.seed(
        &[untouched, edited.clone(), deleted_before_retire.clone()],
        100,
    );

    std::fs::write(sb.skills_root().join("redis-core/SKILL.md"), "custom redis").unwrap();
    std::fs::remove_dir_all(sb.skills_root().join("git-commit")).unwrap();

    // Retire all three in one pass
    let report = sb.seed(&[], 9_999);
    assert_eq!(report.trashed, vec!["mysql".to_string()]);
    assert_eq!(report.kept_user_copy, vec!["redis-core".to_string()]);
    assert_eq!(report.kept_deleted, vec!["git-commit".to_string()]);
    assert!(report.errors.is_empty());

    assert!(!sb.skills_root().join("mysql").exists());
    let trashed_dir = sb.state_dir().join(TRASH_DIR).join("mysql-9999");
    assert!(trashed_dir.is_dir());
    assert_eq!(
        std::fs::read_to_string(trashed_dir.join("SKILL.md")).unwrap(),
        "mysql v1"
    );

    // Ledger drops ONLY trashed mysql, keeping `released` for redis-core and `deleted` for git-commit
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert!(!ledger.skills.contains_key("mysql"));
    assert_eq!(ledger.skills["redis-core"].state, "released");
    assert_eq!(ledger.skills["git-commit"].state, "deleted");

    // If git-commit & redis-core return in a future release, neither resurrects or gets overwritten
    let r_return = sb.seed(&[edited, deleted_before_retire], 10_000);
    assert_eq!(r_return.kept_deleted, vec!["git-commit".to_string()]);
    assert_eq!(r_return.kept_user_copy, vec!["redis-core".to_string()]);
    assert!(!sb.skills_root().join("git-commit").exists());
    assert_eq!(
        sb.read_skill_file("redis-core/SKILL.md").as_deref(),
        Some("custom redis")
    );
}

#[test]
fn p1_3_corrupt_or_incomplete_manifest_fails_closed_without_trashing_managed_skills() {
    let sb = Sandbox::new();
    let v1 = make_skill("evidence-gate", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 100);

    // Prepare a broken curated vendor/manifest (1 bad skill -> must fail-closed as Err)
    let broken_vendor = sb.state_dir().join("broken-vendor");
    let broken_manifest = sb.state_dir().join("broken-manifest.json");
    std::fs::create_dir_all(broken_vendor.join("bad")).unwrap();
    std::fs::write(broken_vendor.join("bad/SKILL.md"), "tampered").unwrap();
    std::fs::write(broken_vendor.join("bad/LICENSE"), "MIT").unwrap();
    std::fs::write(
        &broken_manifest,
        serde_json::json!({
            "version": MANIFEST_VERSION,
            "skills": [{
                "name": "bad",
                "repo": "hermes-cn",
                "commit": "local",
                "dir": "bad",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "hint": "bad",
                "local": true,
                "files": [
                    { "path": "SKILL.md", "bytes": 8, "sha256": "0".repeat(64) },
                    { "path": "LICENSE", "bytes": 3, "sha256": "0".repeat(64) }
                ],
                "hash": "0".repeat(64)
            }]
        })
        .to_string(),
    )
    .unwrap();

    assert!(load_bundle_from_dir(&broken_vendor, &broken_manifest).is_err());

    let report = ensure_seeded_from_dir(
        &sb.skills_root(),
        sb.state_dir(),
        &broken_vendor,
        &broken_manifest,
    )
    .expect("broken manifest returns error report");
    assert!(!report.errors.is_empty());
    assert!(report.trashed.is_empty());
    assert!(
        sb.skills_root().join("evidence-gate/SKILL.md").is_file(),
        "broken manifest must never retire existing managed skills"
    );

    // P1 #9 regression: because the first call failed, a subsequent valid call MUST retry and succeed!
    let valid_empty_manifest = sb.state_dir().join("valid-empty-manifest.json");
    std::fs::write(
        &valid_empty_manifest,
        serde_json::json!({ "version": MANIFEST_VERSION, "skills": [] }).to_string(),
    )
    .unwrap();
    let loaded_empty = load_bundle_from_dir(&broken_vendor, &valid_empty_manifest)
        .expect("explicit valid empty manifest loads as Ok([])");
    assert!(loaded_empty.is_empty());

    let retry = ensure_seeded_from_dir(
        &sb.skills_root(),
        sb.state_dir(),
        &broken_vendor,
        &valid_empty_manifest,
    )
    .expect("subsequent call retries after prior error");
    assert!(retry.errors.is_empty());
    assert_eq!(retry.trashed, vec!["evidence-gate".to_string()]);
}

#[test]
fn p1_4_corrupt_or_invalid_ledger_aborts_without_silent_reset() {
    let sb = Sandbox::new();
    let v1 = make_skill("wizard", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 10);
    std::fs::remove_dir_all(sb.skills_root().join("wizard")).unwrap();
    sb.seed(std::slice::from_ref(&v1), 20);

    let ledger_path = sb.state_dir().join(LEDGER_FILE);
    let cases = [
        "{ not valid json",
        "{}",
        r#"{"skillz":{}}"#,
        r#"{"skills":{},"extra":1}"#,
        r#"{"skills":{"../escape":{"state":"managed","hash":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","repo":"hermes-cn"}}}"#,
        r#"{"skills":{"wizard":{"state":"unknown-state","hash":"","repo":"hermes-cn"}}}"#,
        r#"{"skills":{"wizard":{"state":"managed","hash":"not-a-sha256","repo":"hermes-cn"}}}"#,
        r#"{"skills":{"wizard":{"state":"deleted","hash":"","repo":"hermes-cn","unknownField":true}}}"#,
    ];

    for bad_body in cases {
        std::fs::write(&ledger_path, bad_body).unwrap();
        assert!(
            read_ledger(&ledger_path).is_err(),
            "expected Err for {bad_body}"
        );
        let report = sb.seed(std::slice::from_ref(&v1), 30);
        assert!(
            !report.errors.is_empty(),
            "expected error report for {bad_body}"
        );
        assert!(
            !sb.skills_root().join("wizard").exists(),
            "corrupt ledger must not reset tombstones and resurrect wizard"
        );
    }
}

#[test]
fn p1_5_interrupted_upgrade_backup_recovers_before_classification() {
    let sb = Sandbox::new();
    let v1 = make_skill("handoff", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 100);

    // Simulate a crash right after rename(dest -> backups/handoff.old.999) before new stage moved in
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    std::fs::create_dir_all(&backups_dir).unwrap();
    std::fs::rename(
        sb.skills_root().join("handoff"),
        backups_dir.join("handoff.old.999"),
    )
    .unwrap();
    assert!(!sb.skills_root().join("handoff").exists());

    let v2 = make_skill("handoff", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let report = sb.seed(&[v2], 200);
    assert_eq!(report.recovered, vec!["handoff".to_string()]);
    assert_eq!(report.updated, vec!["handoff".to_string()]);
    assert!(report.kept_deleted.is_empty());
    assert!(report.errors.is_empty());
    assert_eq!(
        sb.read_skill_file("handoff/SKILL.md").as_deref(),
        Some("v2")
    );
}

#[test]
fn r3_p1_4_backup_recovery_handles_dot_old_skill_names_and_preserves_uncommitted_backup() {
    let sb = Sandbox::new();
    let v1 = make_skill("demo.old", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 100);

    // Case 1: Legacy backup named `demo.old.old.123-456-1` must parse from the right as `demo.old`, NOT `demo`
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    std::fs::create_dir_all(&backups_dir).unwrap();
    std::fs::rename(
        sb.skills_root().join("demo.old"),
        backups_dir.join("demo.old.old.123-456-1"),
    )
    .unwrap();

    let v2 = make_skill("demo.old", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let report = sb.seed(std::slice::from_ref(&v2), 200);
    assert_eq!(report.recovered, vec!["demo.old".to_string()]);
    assert_eq!(report.updated, vec!["demo.old".to_string()]);
    assert!(report.errors.is_empty());
    assert_eq!(
        sb.read_skill_file("demo.old/SKILL.md").as_deref(),
        Some("v2")
    );

    // Case 2: If a backup sits beside a destination that does NOT match the committed ledger hash,
    // recovery must preserve the backup, record an error, and skip classifying that skill.
    let mismatch_backup = backups_dir.join("upgrade-test");
    std::fs::create_dir_all(mismatch_backup.join("payload")).unwrap();
    std::fs::write(mismatch_backup.join("payload/SKILL.md"), "unique backup").unwrap();
    std::fs::write(
        mismatch_backup.join("meta.json"),
        serde_json::json!({ "kind": "upgrade", "skill": "demo.old", "expectedHash": v2.hash })
            .to_string(),
    )
    .unwrap();
    // Corrupt destination so it does not match committed ledger hash
    std::fs::write(sb.skills_root().join("demo.old/SKILL.md"), "partial-dest").unwrap();

    let v3 = make_skill("demo.old", &[("SKILL.md", "v3"), ("LICENSE", "MIT")]);
    let r_mismatch = sb.seed(&[v3], 300);
    assert!(!r_mismatch.errors.is_empty());
    assert!(
        mismatch_backup.join("payload/SKILL.md").is_file(),
        "must not delete unique backup merely because destination is non-empty"
    );
    assert_eq!(
        sb.read_skill_file("demo.old/SKILL.md").as_deref(),
        Some("partial-dest")
    );

    // Case 3: Crash AFTER swap (dest already holds v3 + matching v3 meta) and BEFORE ledger commit (ledger still v2).
    // Payload matches `expectedHash` (complete v2 with SKILL.md + LICENSE) -> advances ledger and cleans backup.
    std::fs::remove_dir_all(&mismatch_backup).unwrap();
    let v3_ready = make_skill("demo.old", &[("SKILL.md", "v3"), ("LICENSE", "MIT")]);
    std::fs::write(sb.skills_root().join("demo.old/SKILL.md"), "v3").unwrap();
    std::fs::write(
        sb.skills_root().join("demo.old").join(META_FILE),
        serde_json::json!({
            "source": "bundled",
            "name": "demo.old",
            "repo": "hermes-cn",
            "bundledHash": v3_ready.hash
        })
        .to_string(),
    )
    .unwrap();
    let post_swap_backup = backups_dir.join("upgrade-post-swap");
    std::fs::create_dir_all(post_swap_backup.join("payload")).unwrap();
    std::fs::write(post_swap_backup.join("payload/SKILL.md"), "v2").unwrap();
    std::fs::write(post_swap_backup.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        post_swap_backup.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "demo.old",
            "expectedHash": v2.hash,
            "newHash": v3_ready.hash,
            "repo": "hermes-cn"
        })
        .to_string(),
    )
    .unwrap();

    let r_post_swap = sb.seed(std::slice::from_ref(&v3_ready), 400);
    assert!(r_post_swap.errors.is_empty(), "{:?}", r_post_swap.errors);
    assert!(!post_swap_backup.exists());
    let ledger_after = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger_after.skills["demo.old"].state, "managed");
    assert_eq!(ledger_after.skills["demo.old"].hash, v3_ready.hash);

    // Case 4 (R4 P1 #6): Destination already matches committed v3, BUT backup payload contains a
    // unique modification (e.g. external editor flushed open fd) so hash(payload) != expectedHash.
    // Recovery MUST NOT delete payload; it must preserve it under `.trash/demo.old-recovered-<ts>`.
    let unique_backup = backups_dir.join("upgrade-unique-edit");
    std::fs::create_dir_all(unique_backup.join("payload")).unwrap();
    std::fs::write(unique_backup.join("payload/SKILL.md"), "user unsaved edit").unwrap();
    std::fs::write(unique_backup.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        unique_backup.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "demo.old",
            "expectedHash": v2.hash,
            "newHash": v3_ready.hash
        })
        .to_string(),
    )
    .unwrap();

    let r_preserve = sb.seed(std::slice::from_ref(&v3_ready), 450);
    assert!(r_preserve.errors.is_empty(), "{:?}", r_preserve.errors);
    assert!(!unique_backup.exists());
    let recovered_trash = sb
        .state_dir()
        .join(TRASH_DIR)
        .join("demo.old-recovered-450");
    assert_eq!(
        std::fs::read_to_string(recovered_trash.join("SKILL.md")).unwrap(),
        "user unsaved edit"
    );
}

#[test]
fn r3_p1_5_interrupted_retirement_intent_finalizes_without_writing_deleted_tombstone() {
    let sb = Sandbox::new();
    let v1 = make_skill("mysql", &[("SKILL.md", "mysql v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 100);

    // Simulate crash AFTER move_to_trash succeeded and BEFORE ledger commit removed `mysql`
    let trash_dest = sb.state_dir().join(TRASH_DIR).join("mysql-500");
    std::fs::create_dir_all(sb.state_dir().join(TRASH_DIR)).unwrap();
    std::fs::rename(sb.skills_root().join("mysql"), &trash_dest).unwrap();

    let intents_dir = sb.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(&intents_dir).unwrap();
    let intent_path = intents_dir.join("retire-interrupted.json");
    std::fs::write(
        &intent_path,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": trash_dest.to_string_lossy(),
        })
        .to_string(),
    )
    .unwrap();

    // Next boot with empty bundle must complete retirement cleanly, NOT record permanent `deleted`!
    let r_recover = sb.seed(&[], 600);
    assert!(r_recover.errors.is_empty(), "{:?}", r_recover.errors);
    assert_eq!(r_recover.trashed, vec!["mysql".to_string()]);
    assert!(r_recover.kept_deleted.is_empty());
    assert!(!intent_path.exists());

    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert!(
        !ledger.skills.contains_key("mysql"),
        "interrupted retirement must remove ledger entry, not write a deleted tombstone"
    );

    // Therefore if `mysql` returns in a future bundle, it installs normally!
    let r_reintroduce = sb.seed(&[v1], 700);
    assert_eq!(r_reintroduce.installed, vec!["mysql".to_string()]);
}

#[test]
fn r3_p1_6_seed_at_serializes_with_cross_process_fs2_lock() {
    // R6 P2 #3: Deterministic real-OS child-process lock test with zero scheduler-guesswork sleeps:
    // the child acquires the kernel `fs2` exclusive lock FIRST, signals `child-locked.flag`, and
    // holds the lock until parent writes `release-lock.flag`.
    if let Ok(child_state) = std::env::var("HERMES_LEDGER_LOCK_CHILD_STATE_DIR") {
        let state_dir = PathBuf::from(child_state);
        let lock_path = state_dir.join(LOCK_FILE);
        let locked_flag = PathBuf::from(
            std::env::var("HERMES_LEDGER_LOCK_CHILD_LOCKED_FILE").expect("locked flag env"),
        );
        let release_flag = PathBuf::from(
            std::env::var("HERMES_LEDGER_LOCK_CHILD_RELEASE_FILE").expect("release flag env"),
        );
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
            .expect("child open lock");
        file.lock_exclusive().expect("child acquire exclusive lock");
        std::fs::write(&locked_flag, b"locked").expect("signal child holds lock");
        let deadline = Instant::now() + Duration::from_secs(10);
        while !release_flag.exists() {
            assert!(Instant::now() < deadline, "child timed out waiting release");
            thread::sleep(Duration::from_millis(10));
        }
        file.unlock().expect("child unlock");
        return;
    }

    let sb = Sandbox::new();
    let lock_path = sb.state_dir().join(LOCK_FILE);
    let locked_flag = sb.state_dir().join("child-locked.flag");
    let release_flag = sb.state_dir().join("release-lock.flag");

    let exe = std::env::current_exe().expect("test binary path");
    let mut child = Command::new(exe)
        .arg("--exact")
        .arg("r3_p1_6_seed_at_serializes_with_cross_process_fs2_lock")
        .arg("--nocapture")
        .env("HERMES_LEDGER_LOCK_CHILD_STATE_DIR", sb.state_dir())
        .env("HERMES_LEDGER_LOCK_CHILD_LOCKED_FILE", &locked_flag)
        .env("HERMES_LEDGER_LOCK_CHILD_RELEASE_FILE", &release_flag)
        .spawn()
        .expect("spawn child process");

    // Wait deterministically until the child OS process ACTUALLY holds the kernel exclusive lock.
    let deadline = Instant::now() + Duration::from_secs(10);
    while !locked_flag.exists() {
        assert!(
            Instant::now() < deadline,
            "child did not acquire lock before timeout"
        );
        thread::sleep(Duration::from_millis(10));
    }

    // Confirm parent process observes true OS-level cross-process contention immediately.
    let probe = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&lock_path)
        .unwrap();
    assert!(
        probe.try_lock_exclusive().is_err(),
        "parent must observe OS fs2 contention while child holds lock"
    );
    drop(probe);

    // Start `seed_at` in a parent thread while child holds the kernel lock.
    let v1 = make_skill("code-map", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    let skills_root = sb.skills_root();
    let state_dir = sb.state_dir().to_path_buf();
    let worker = thread::spawn(move || seed_at(&skills_root, &state_dir, &[v1], 100));

    // Confirm child is still running and skill is not installed while child holds the lock.
    assert!(child.try_wait().unwrap().is_none());
    assert!(!sb.skills_root().join("code-map/SKILL.md").exists());

    // Signal child to release its OS lock and wait with bounded timeout for clean exit.
    std::fs::write(&release_flag, b"go").unwrap();
    let exit_deadline = Instant::now() + Duration::from_secs(10);
    let status = loop {
        if let Some(st) = child.try_wait().expect("poll child") {
            break st;
        }
        assert!(Instant::now() < exit_deadline, "child did not exit in time");
        thread::sleep(Duration::from_millis(10));
    };
    assert!(status.success(), "child process failed: {status}");

    let report = worker.join().unwrap();
    assert!(report.errors.is_empty(), "{:?}", report.errors);
    assert_eq!(report.installed, vec!["code-map".to_string()]);
    assert!(sb.skills_root().join("code-map/SKILL.md").is_file());
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["code-map"].state, "managed");
}

#[test]
fn r3_p1_9_and_p2_reject_skill_md_as_license_file_junk_paths_and_oversized_files() {
    assert!(valid_license_file("LICENSE"));
    assert!(valid_license_file("LICENSE.txt"));
    assert!(valid_license_file("COPYING-MIT"));
    assert!(!valid_license_file("SKILL.md"));
    assert!(!valid_license_file("README.md"));
    assert!(!valid_license_file("sub/LICENSE"));

    let tmp = TempDir::new().unwrap();
    let vendor_dir = tmp.path().join("vendor");
    let manifest_path = tmp.path().join("manifest.json");

    // Decoupled Case 1: invalid standalone licenseFile (`SKILL.md`)
    let dir_a = vendor_dir.join("self-lic");
    std::fs::create_dir_all(&dir_a).unwrap();
    std::fs::write(dir_a.join("SKILL.md"), "# self").unwrap();

    // Decoupled Case 2 (R4 P2 #7): valid LICENSE and real sha256 on SKILL.md/LICENSE so junk path `__pycache__/x.py` is specifically hit
    let dir_junk = vendor_dir.join("junk-skill");
    std::fs::create_dir_all(dir_junk.join("__pycache__")).unwrap();
    let junk_skill_md = b"# junk";
    let junk_lic = b"MIT";
    std::fs::write(dir_junk.join("SKILL.md"), junk_skill_md).unwrap();
    std::fs::write(dir_junk.join("LICENSE"), junk_lic).unwrap();
    std::fs::write(dir_junk.join("__pycache__/x.py"), "x = 1").unwrap();
    let sha_junk_md = format!("{:x}", Sha256::digest(junk_skill_md));
    let sha_junk_lic = format!("{:x}", Sha256::digest(junk_lic));

    // Decoupled Case 3: file > 300 KB (tests bounded `take(MAX_FILE_BYTES + 1)` rejection)
    let dir_b = vendor_dir.join("too-big");
    std::fs::create_dir_all(&dir_b).unwrap();
    std::fs::write(dir_b.join("SKILL.md"), vec![b'a'; 300_500]).unwrap();
    std::fs::write(dir_b.join("LICENSE"), "MIT").unwrap();

    // Decoupled Case 4: local flag mismatch (`local: false` + `commit: "local"`) + overlapping notice
    let dir_c = vendor_dir.join("bad-local");
    std::fs::create_dir_all(&dir_c).unwrap();
    std::fs::write(dir_c.join("SKILL.md"), "# local").unwrap();
    std::fs::write(dir_c.join("LICENSE"), "MIT").unwrap();

    let manifest = serde_json::json!({
        "version": MANIFEST_VERSION,
        "skills": [
            {
                "name": "self-lic",
                "repo": "hermes-cn",
                "commit": "local",
                "dir": "self-lic",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "SKILL.md",
                "hint": "bad",
                "local": true,
                "files": [
                    { "path": "SKILL.md", "bytes": 6, "sha256": "0".repeat(64) }
                ],
                "hash": "0".repeat(64)
            },
            {
                "name": "junk-skill",
                "repo": "hermes-cn",
                "commit": "local",
                "dir": "junk-skill",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "hint": "junk path",
                "local": true,
                "files": [
                    { "path": "SKILL.md", "bytes": 6, "sha256": sha_junk_md },
                    { "path": "LICENSE", "bytes": 3, "sha256": sha_junk_lic },
                    { "path": "__pycache__/x.py", "bytes": 5, "sha256": "0".repeat(64) }
                ],
                "hash": "0".repeat(64)
            },
            {
                "name": "too-big",
                "repo": "hermes-cn",
                "commit": "local",
                "dir": "too-big",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "hint": "too big",
                "local": true,
                "files": [
                    { "path": "SKILL.md", "bytes": 10, "sha256": "0".repeat(64) },
                    { "path": "LICENSE", "bytes": 3, "sha256": "0".repeat(64) }
                ],
                "hash": "0".repeat(64)
            },
            {
                "name": "bad-local",
                "repo": "hermes-cn",
                "commit": "local",
                "dir": "bad-local",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "hint": "bad local flag",
                "local": false,
                "files": [
                    { "path": "SKILL.md", "bytes": 7, "sha256": "0".repeat(64) },
                    { "path": "LICENSE", "bytes": 3, "sha256": "0".repeat(64) }
                ],
                "hash": "0".repeat(64)
            },
            {
                "name": "overlap-notice",
                "repo": "hermes-cn",
                "commit": "local",
                "dir": "overlap-notice",
                "category": "productivity",
                "url": "",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "notice": ["SKILL.md"],
                "hint": "bad notice",
                "local": true,
                "files": [
                    { "path": "SKILL.md", "bytes": 7, "sha256": "0".repeat(64) },
                    { "path": "LICENSE", "bytes": 3, "sha256": "0".repeat(64) }
                ],
                "hash": "0".repeat(64)
            }
        ]
    });
    std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let errs = load_bundle_from_dir(&vendor_dir, &manifest_path).unwrap_err();
    assert!(
        errs.iter()
            .any(|e| e.contains("invalid standalone licenseFile")),
        "expected licenseFile error in {errs:?}"
    );
    assert!(
        errs.iter()
            .any(|e| e.contains("junk-skill") && e.contains("invalid or junk file path")),
        "expected dedicated junk file path error in {errs:?}"
    );
    assert!(
        errs.iter()
            .any(|e| e.contains("exceeds 300000 byte file cap")),
        "expected bounded read cap error in {errs:?}"
    );
    assert!(
        errs.iter()
            .any(|e| e.contains("inconsistent local metadata")),
        "expected local metadata error in {errs:?}"
    );
    assert!(
        errs.iter()
            .any(|e| e.contains("invalid or overlapping notice")),
        "expected overlapping notice error in {errs:?}"
    );
}

#[test]
fn r4_p1_4_unattributable_recovery_error_aborts_round_and_legacy_meta_json_does_not_confuse_parser()
{
    let sb = Sandbox::new();
    let v1 = make_skill(
        "alpha",
        &[
            ("SKILL.md", "v1"),
            ("LICENSE", "MIT"),
            ("meta.json", "skill-own-meta"),
        ],
    );
    let v2 = make_skill("beta", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1.clone(), v2.clone()], 100);

    // Case 1: Corrupt structured backup whose skill cannot be identified + missing `alpha` dir.
    // Must abort round WITHOUT recording permanent `deleted` tombstone for `alpha`!
    std::fs::remove_dir_all(sb.skills_root().join("alpha")).unwrap();
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    let corrupt = backups_dir.join("upgrade-corrupt");
    std::fs::create_dir_all(&corrupt).unwrap();
    std::fs::write(corrupt.join("meta.json"), "{ not valid json").unwrap();

    let r_abort = sb.seed(&[v1.clone(), v2.clone()], 200);
    assert!(!r_abort.errors.is_empty());
    assert!(
        r_abort.kept_deleted.is_empty(),
        "unattributable recovery failure must abort before writing deleted tombstones"
    );
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["alpha"].state, "managed");

    std::fs::remove_dir_all(&corrupt).unwrap();

    // Case 2: Legacy backup `<skill>.old.<token>` that contains its own `meta.json` inside the skill
    // MUST still be parsed by filename as legacy (NOT structured container) and recover cleanly when
    // its payload hash matches the current ledger `managed.hash`.
    let legacy = backups_dir.join("alpha.old.999");
    std::fs::create_dir_all(&legacy).unwrap();
    std::fs::write(legacy.join("SKILL.md"), "v1").unwrap();
    std::fs::write(legacy.join("LICENSE"), "MIT").unwrap();
    std::fs::write(legacy.join("meta.json"), "skill-own-meta").unwrap();

    let r_legacy = sb.seed(&[v1, v2], 300);
    assert!(r_legacy.errors.is_empty(), "{:?}", r_legacy.errors);
    assert_eq!(r_legacy.recovered, vec!["alpha".to_string()]);
    assert!(sb.skills_root().join("alpha/meta.json").is_file());
}

#[test]
fn r4_p1_5_recovery_never_resurrects_retired_or_deleted_skills_and_cleans_linked_retire_quarantine()
{
    let sb = Sandbox::new();
    let v1 = make_skill("mysql", &[("SKILL.md", "mysql v1"), ("LICENSE", "MIT")]);
    let v2 = make_skill("wizard", &[("SKILL.md", "wizard v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1.clone(), v2.clone()], 100);

    // Case 1: Simulated cross-device retire crash AFTER `.trash/mysql-500` was finalized and
    // BEFORE quarantine `backups/retire-crashed/payload` and ledger entry were removed.
    let trash_dest = sb.state_dir().join(TRASH_DIR).join("mysql-500");
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    let intents_dir = sb.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(sb.state_dir().join(TRASH_DIR)).unwrap();
    std::fs::create_dir_all(backups_dir.join("retire-crashed/payload")).unwrap();
    std::fs::create_dir_all(&intents_dir).unwrap();

    std::fs::rename(sb.skills_root().join("mysql"), &trash_dest).unwrap();
    std::fs::write(
        backups_dir.join("retire-crashed/payload/SKILL.md"),
        "mysql v1",
    )
    .unwrap();
    std::fs::write(backups_dir.join("retire-crashed/payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        backups_dir.join("retire-crashed/meta.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "newHash": "",
            "repo": "hermes-cn",
            "reclaimed": false
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        intents_dir.join("retire-crashed.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": trash_dest.to_string_lossy(),
            "backupDir": "retire-crashed"
        })
        .to_string(),
    )
    .unwrap();

    let r_retire = sb.seed(std::slice::from_ref(&v2), 600);
    assert!(r_retire.errors.is_empty(), "{:?}", r_retire.errors);
    assert_eq!(r_retire.trashed, vec!["mysql".to_string()]);
    assert!(
        !sb.skills_root().join("mysql").exists(),
        "retired skill must NOT be resurrected into skills/"
    );
    assert!(!backups_dir.join("retire-crashed").exists());
    assert!(!intents_dir.join("retire-crashed.json").exists());
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert!(!ledger.skills.contains_key("mysql"));

    // Case 2: User deleted `wizard` (tombstone recorded), and a stale upgrade backup lingers.
    // Recovery MUST NOT resurrect `wizard` back into skills/!
    std::fs::remove_dir_all(sb.skills_root().join("wizard")).unwrap();
    sb.seed(std::slice::from_ref(&v2), 700);
    let stale_upgrade = backups_dir.join("upgrade-stale");
    std::fs::create_dir_all(stale_upgrade.join("payload")).unwrap();
    std::fs::write(stale_upgrade.join("payload/SKILL.md"), "wizard v1").unwrap();
    std::fs::write(stale_upgrade.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        stale_upgrade.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "wizard",
            "expectedHash": v2.hash,
            "newHash": v2.hash
        })
        .to_string(),
    )
    .unwrap();

    let r_no_resurrect = sb.seed(std::slice::from_ref(&v2), 800);
    assert!(
        r_no_resurrect.errors.is_empty(),
        "{:?}",
        r_no_resurrect.errors
    );
    assert!(!sb.skills_root().join("wizard").exists());
    assert!(!stale_upgrade.exists());
    assert_eq!(r_no_resurrect.kept_deleted, vec!["wizard".to_string()]);
}

#[test]
fn r4_p1_7_intents_init_failure_does_not_strand_live_retired_skill() {
    let sb = Sandbox::new();
    let v1 = make_skill("mysql", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 100);

    // Block `<txn_root>/intents` with a regular file so creating intents dir fails BEFORE quarantine
    let txn_root = sb.state_dir().join(TXN_ROOT_DIR);
    std::fs::create_dir_all(&txn_root).unwrap();
    std::fs::write(txn_root.join("intents"), "blocker file").unwrap();

    let report = sb.seed(&[], 200);
    assert!(!report.errors.is_empty());
    assert!(
        sb.skills_root().join("mysql/SKILL.md").is_file(),
        "live skill must remain intact in skills/ when intents initialization fails"
    );
}

#[test]
fn r4_p2_2_manifest_cap_and_pre_read_total_bundle_budget_enforced() {
    let tmp = TempDir::new().unwrap();
    let vendor_dir = tmp.path().join("vendor");
    std::fs::create_dir_all(&vendor_dir).unwrap();
    let manifest_path = tmp.path().join("manifest.json");

    // Oversized manifest.json (> MAX_MANIFEST_BYTES) is rejected without reading unbounded memory
    std::fs::write(&manifest_path, vec![b' '; MAX_MANIFEST_BYTES + 64]).unwrap();
    let err_manifest = load_bundle_from_dir(&vendor_dir, &manifest_path).unwrap_err();
    assert!(
        err_manifest.iter().any(|e| e.contains("byte file cap")),
        "expected manifest cap error: {err_manifest:?}"
    );

    // Pre-read 6 MB total bundle budget rejects manifest whose cumulative declared bytes exceed MAX_TOTAL_BYTES
    let mut skills_json = Vec::new();
    let per_skill = 250_000usize;
    let count = (MAX_TOTAL_BYTES / per_skill) + 2; // 26 * 250KB = 6.5MB > 6MB
    let body = vec![b'x'; per_skill];
    let lic = b"MIT".to_vec();
    let sha_body = format!("{:x}", Sha256::digest(&body));
    let sha_lic = format!("{:x}", Sha256::digest(&lic));
    let skill_hash = content_hash([("LICENSE", lic.as_slice()), ("SKILL.md", body.as_slice())]);
    for i in 0..count {
        let name = format!("bulk-{i:02}");
        let dir = vendor_dir.join(&name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), &body).unwrap();
        std::fs::write(dir.join("LICENSE"), &lic).unwrap();
        skills_json.push(serde_json::json!({
            "name": name,
            "repo": "hermes-cn",
            "commit": "local",
            "dir": name,
            "category": "productivity",
            "url": "",
            "license": "MIT",
            "licenseFile": "LICENSE",
            "hint": "bulk",
            "local": true,
            "files": [
                { "path": "SKILL.md", "bytes": per_skill, "sha256": sha_body },
                { "path": "LICENSE", "bytes": lic.len(), "sha256": sha_lic }
            ],
            "hash": skill_hash
        }));
    }
    std::fs::write(
        &manifest_path,
        serde_json::to_string(&serde_json::json!({
            "version": MANIFEST_VERSION,
            "skills": skills_json
        }))
        .unwrap(),
    )
    .unwrap();

    let err_budget = load_bundle_from_dir(&vendor_dir, &manifest_path).unwrap_err();
    assert!(
        err_budget
            .iter()
            .any(|e| e.contains("total curated bundle size") && e.contains("6000000")),
        "expected 6MB pre-read budget error: {err_budget:?}"
    );
}

#[test]
fn r4_p2_4_empty_txn_shells_clean_silently_and_lost_ledger_reclaim_upgrade_recovers() {
    let sb = Sandbox::new();
    let v1 = make_skill("handoff", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    let v2 = make_skill("handoff", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 100);

    // Leave empty crash shells (empty dir, meta-only dir, stale stage dir) -> must clean with 0 errors
    let txn_root = sb.state_dir().join(TXN_ROOT_DIR);
    let backups_dir = txn_root.join("backups");
    std::fs::create_dir_all(txn_root.join("stage-handoff-1")).unwrap();
    std::fs::create_dir_all(backups_dir.join("upgrade-empty-1")).unwrap();
    std::fs::create_dir_all(backups_dir.join("upgrade-meta-only-2")).unwrap();
    std::fs::write(
        backups_dir.join("upgrade-meta-only-2/meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "handoff",
            "expectedHash": v1.hash,
            "newHash": v2.hash
        })
        .to_string(),
    )
    .unwrap();

    let r_clean = sb.seed(std::slice::from_ref(&v1), 150);
    assert!(r_clean.errors.is_empty(), "{:?}", r_clean.errors);
    assert!(!txn_root.join("stage-handoff-1").exists());
    assert!(!backups_dir.join("upgrade-empty-1").exists());
    assert!(!backups_dir.join("upgrade-meta-only-2").exists());

    // Lost-ledger reclaim upgrade crash AFTER swap before ledger commit:
    // Ledger is deleted, dest holds v2 WITH genuine v2 bundled provenance meta, and backup records
    // `reclaimed: true` -> recovery verifies full bundled metadata and commits managed(v2)!
    std::fs::remove_file(sb.state_dir().join(LEDGER_FILE)).unwrap();
    let reclaim_backup = backups_dir.join("upgrade-reclaim-3");
    std::fs::create_dir_all(reclaim_backup.join("payload")).unwrap();
    std::fs::write(reclaim_backup.join("payload/SKILL.md"), "v1").unwrap();
    std::fs::write(reclaim_backup.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(sb.skills_root().join("handoff/SKILL.md"), "v2").unwrap();
    std::fs::write(
        sb.skills_root().join("handoff").join(META_FILE),
        serde_json::json!({
            "source": "bundled",
            "name": "handoff",
            "repo": "hermes-cn",
            "bundledHash": v2.hash
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        reclaim_backup.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "handoff",
            "expectedHash": v1.hash,
            "newHash": v2.hash,
            "repo": "hermes-cn",
            "reclaimed": true
        })
        .to_string(),
    )
    .unwrap();

    let r_reclaim = sb.seed(std::slice::from_ref(&v2), 200);
    assert!(r_reclaim.errors.is_empty(), "{:?}", r_reclaim.errors);
    assert!(!reclaim_backup.exists());
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["handoff"].state, "managed");
    assert_eq!(ledger.skills["handoff"].hash, v2.hash);

    // R5 P2 #1: Lost-ledger reclaim crash where `dest/.hermes-bundled-skill.json` has mismatched
    // provenance (wrong repo/hash) MUST refuse to finalize and preserve the backup!
    std::fs::remove_file(sb.state_dir().join(LEDGER_FILE)).unwrap();
    let bad_meta_backup = backups_dir.join("upgrade-reclaim-badmeta");
    std::fs::create_dir_all(bad_meta_backup.join("payload")).unwrap();
    std::fs::write(bad_meta_backup.join("payload/SKILL.md"), "v1").unwrap();
    std::fs::write(bad_meta_backup.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        sb.skills_root().join("handoff").join(META_FILE),
        serde_json::json!({
            "source": "bundled",
            "name": "handoff",
            "repo": "other-org/other-repo",
            "bundledHash": v2.hash
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        bad_meta_backup.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "handoff",
            "expectedHash": v1.hash,
            "newHash": v2.hash,
            "repo": "hermes-cn",
            "reclaimed": true
        })
        .to_string(),
    )
    .unwrap();

    let r_bad_meta = sb.seed(&[v2], 250);
    assert!(!r_bad_meta.errors.is_empty());
    assert!(
        bad_meta_backup.join("payload/SKILL.md").is_file(),
        "mismatched provenance metadata must preserve backup instead of finalizing reclaim"
    );
}

#[test]
fn r5_p1_3_retire_intent_refuses_mismatched_or_polluted_linked_backup_container() {
    let sb = Sandbox::new();
    let v_a = make_skill("skill-a", &[("SKILL.md", "a v1"), ("LICENSE", "MIT")]);
    let v_b = make_skill("skill-b", &[("SKILL.md", "b v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v_a.clone(), v_b.clone()], 100);

    let trash_a = sb.state_dir().join(TRASH_DIR).join("skill-a-500");
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    let intents_dir = sb.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(sb.state_dir().join(TRASH_DIR)).unwrap();
    std::fs::create_dir_all(&intents_dir).unwrap();
    std::fs::rename(sb.skills_root().join("skill-a"), &trash_a).unwrap();

    // `skill-b`'s backup container sits under `retire-b-tok`
    let b_backup = backups_dir.join("retire-b-tok");
    std::fs::create_dir_all(b_backup.join("payload")).unwrap();
    std::fs::write(b_backup.join("payload/SKILL.md"), "b v1").unwrap();
    std::fs::write(b_backup.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        b_backup.join("meta.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "skill-b",
            "expectedHash": v_b.hash,
            "txnToken": "b-tok"
        })
        .to_string(),
    )
    .unwrap();

    // Forged/stale intent for `skill-a` points its `backupDir` at `skill-b`'s backup!
    let intent_a = intents_dir.join("retire-a-tok.json");
    std::fs::write(
        &intent_a,
        serde_json::json!({
            "kind": "retire",
            "skill": "skill-a",
            "expectedHash": v_a.hash,
            "trashPath": trash_a.to_string_lossy(),
            "backupDir": "retire-b-tok",
            "txnToken": "a-tok"
        })
        .to_string(),
    )
    .unwrap();

    let report = sb.seed(&[v_b], 600);
    assert!(!report.errors.is_empty());
    assert!(
        b_backup.join("payload/SKILL.md").is_file(),
        "Phase 1 must NEVER delete or move another skill's backup container"
    );
    assert!(intent_a.is_file(), "mismatched intent must be preserved");
}

#[test]
fn r5_p1_4_stale_retire_intent_never_wipes_reinstalled_newer_version() {
    let sb = Sandbox::new();
    let v1 = make_skill("mysql", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    let v2 = make_skill("mysql", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v2), 100);

    // Suppose a stale retire intent for old `v1` still exists alongside `.trash/mysql-old`,
    // and `mysql` dir happens to be missing (or checked). Phase 1 MUST NOT remove `managed(v2)`!
    let trash_v1 = sb.state_dir().join(TRASH_DIR).join("mysql-50");
    std::fs::create_dir_all(&trash_v1).unwrap();
    std::fs::write(trash_v1.join("SKILL.md"), "v1").unwrap();
    std::fs::write(trash_v1.join("LICENSE"), "MIT").unwrap();

    let intents_dir = sb.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(&intents_dir).unwrap();
    let stale_intent = intents_dir.join("retire-old-v1.json");
    std::fs::write(
        &stale_intent,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": trash_v1.to_string_lossy()
        })
        .to_string(),
    )
    .unwrap();

    // Case A: `mysql` v2 is installed at `dest` -> stale intent cleared cleanly, `managed(v2)` intact!
    let r_present = sb.seed(std::slice::from_ref(&v2), 200);
    assert!(r_present.errors.is_empty(), "{:?}", r_present.errors);
    assert!(!stale_intent.exists());
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["mysql"].state, "managed");
    assert_eq!(ledger.skills["mysql"].hash, v2.hash);

    // Case B: Even if `dest` is missing when stale v1 intent runs, ledger `managed(v2)` is NOT
    // erased as a v1 retirement (only `managed(v1)` would be removed).
    std::fs::remove_dir_all(sb.skills_root().join("mysql")).unwrap();
    std::fs::write(
        &stale_intent,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": trash_v1.to_string_lossy()
        })
        .to_string(),
    )
    .unwrap();
    let r_missing = sb.seed(&[v2], 300);
    assert!(r_missing.trashed.is_empty(), "must not claim v1 retired v2");
    let ledger2 = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger2.skills["mysql"].state, "deleted");
}

#[test]
fn r5_p1_5_missing_trash_copy_with_and_without_linked_quarantine_payload() {
    // Case 1: Missing `.trash` copy WITH NO linked quarantine payload (user emptied `.trash`
    // before restart after crash pre-ledger-write) -> preserve intent, mark unresolved, NEVER write `deleted`!
    let sb1 = Sandbox::new();
    let v1 = make_skill("mysql", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb1.seed(std::slice::from_ref(&v1), 100);
    std::fs::remove_dir_all(sb1.skills_root().join("mysql")).unwrap();

    let intents_dir1 = sb1.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(&intents_dir1).unwrap();
    let intent1 = intents_dir1.join("retire-emptied.json");
    std::fs::write(
        &intent1,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": sb1.state_dir().join(TRASH_DIR).join("mysql-500").to_string_lossy(),
            "backupDir": "retire-emptied",
            "txnToken": "emptied"
        })
        .to_string(),
    )
    .unwrap();

    let r_emptied = sb1.seed(&[], 600);
    assert!(!r_emptied.errors.is_empty());
    assert!(
        r_emptied.kept_deleted.is_empty(),
        "emptied .trash after retire crash must NOT record permanent deleted tombstone"
    );
    assert!(
        intent1.is_file(),
        "intent must be preserved when unresolved"
    );
    let ledger1 = read_ledger(&sb1.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger1.skills["mysql"].state, "managed");

    // Case 2: Missing `.trash` copy WITH intact linked quarantine payload (crashed before trash move)
    // -> clears pre-trash intent and Phase 2 restores live skill from quarantine!
    let sb2 = Sandbox::new();
    sb2.seed(std::slice::from_ref(&v1), 100);
    let backups_dir2 = sb2.state_dir().join(TXN_ROOT_DIR).join("backups");
    let intents_dir2 = sb2.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(backups_dir2.join("retire-pretrash")).unwrap();
    std::fs::create_dir_all(&intents_dir2).unwrap();
    std::fs::rename(
        sb2.skills_root().join("mysql"),
        backups_dir2.join("retire-pretrash/payload"),
    )
    .unwrap();
    std::fs::write(
        backups_dir2.join("retire-pretrash/meta.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "txnToken": "pretrash"
        })
        .to_string(),
    )
    .unwrap();
    let intent2 = intents_dir2.join("retire-pretrash.json");
    std::fs::write(
        &intent2,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": sb2.state_dir().join(TRASH_DIR).join("mysql-500").to_string_lossy(),
            "backupDir": "retire-pretrash",
            "txnToken": "pretrash"
        })
        .to_string(),
    )
    .unwrap();

    let r_pretrash = sb2.seed(std::slice::from_ref(&v1), 600);
    assert!(r_pretrash.errors.is_empty(), "{:?}", r_pretrash.errors);
    assert_eq!(r_pretrash.recovered, vec!["mysql".to_string()]);
    assert!(!intent2.exists());
    assert!(sb2.skills_root().join("mysql/SKILL.md").is_file());
}

#[test]
fn r5_p1_6_rejects_empty_expected_hash_and_never_restores_wrong_version_from_legacy_backup() {
    let sb = Sandbox::new();
    let v1 = make_skill("alpha", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    let v2 = make_skill("alpha", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 100);
    sb.seed(std::slice::from_ref(&v2), 200);

    // Case 1: Structured backup with missing/empty `expectedHash` MUST be rejected (no wildcard!)
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    let bad_empty_hash = backups_dir.join("upgrade-empty-hash");
    std::fs::create_dir_all(bad_empty_hash.join("payload")).unwrap();
    std::fs::write(bad_empty_hash.join("payload/SKILL.md"), "v1").unwrap();
    std::fs::write(bad_empty_hash.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        bad_empty_hash.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "alpha",
            "expectedHash": ""
        })
        .to_string(),
    )
    .unwrap();
    std::fs::remove_dir_all(sb.skills_root().join("alpha")).unwrap();

    let r_reject = sb.seed(std::slice::from_ref(&v2), 300);
    assert!(!r_reject.errors.is_empty());
    assert!(!sb.skills_root().join("alpha").exists());
    assert!(r_reject.kept_deleted.is_empty());
    std::fs::remove_dir_all(&bad_empty_hash).unwrap();

    // Case 2: Legacy `<skill>.old.<token>` backup holds stale `v1` while ledger is `managed(v2)`
    // and `dest` is missing -> MUST NOT restore stale v1 into `skills/`; preserves v1 in `.trash`!
    let legacy_v1 = backups_dir.join("alpha.old.stale1");
    std::fs::create_dir_all(&legacy_v1).unwrap();
    std::fs::write(legacy_v1.join("SKILL.md"), "v1").unwrap();
    std::fs::write(legacy_v1.join("LICENSE"), "MIT").unwrap();

    let r_legacy_stale = sb.seed(&[v2], 400);
    assert!(
        r_legacy_stale.errors.is_empty(),
        "{:?}",
        r_legacy_stale.errors
    );
    assert!(!sb.skills_root().join("alpha").exists());
    assert_eq!(r_legacy_stale.kept_deleted, vec!["alpha".to_string()]);
    let preserved = sb.state_dir().join(TRASH_DIR).join("alpha-recovered-400");
    assert_eq!(
        std::fs::read_to_string(preserved.join("SKILL.md")).unwrap(),
        "v1"
    );
}

#[test]
fn r6_p1_2_and_p1_3_strict_txn_token_and_partial_quarantine_guard() {
    // R6 P1 #2: Single-sided missing `txnToken` MUST NOT match a container that carries `txnToken`!
    let sb = Sandbox::new();
    let v1 = make_skill("mysql", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 100);

    let trash_dest = sb.state_dir().join(TRASH_DIR).join("mysql-500");
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    let intents_dir = sb.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(sb.state_dir().join(TRASH_DIR)).unwrap();
    std::fs::create_dir_all(backups_dir.join("retire-tok1/payload")).unwrap();
    std::fs::create_dir_all(&intents_dir).unwrap();
    std::fs::rename(sb.skills_root().join("mysql"), &trash_dest).unwrap();
    std::fs::write(backups_dir.join("retire-tok1/payload/SKILL.md"), "v1").unwrap();
    std::fs::write(backups_dir.join("retire-tok1/payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        backups_dir.join("retire-tok1/meta.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "txnToken": "tok1"
        })
        .to_string(),
    )
    .unwrap();
    // Intent omits `txnToken` while backup carries `txnToken: "tok1"` -> MUST refuse to match!
    let intent_missing_tok = intents_dir.join("retire-tok1.json");
    std::fs::write(
        &intent_missing_tok,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": trash_dest.to_string_lossy(),
            "backupDir": "retire-tok1"
        })
        .to_string(),
    )
    .unwrap();

    let r_tok = sb.seed(&[], 600);
    assert!(!r_tok.errors.is_empty());
    assert!(
        backups_dir.join("retire-tok1/payload/SKILL.md").is_file(),
        "single-sided missing txnToken must not touch linked backup"
    );
    assert!(intent_missing_tok.is_file());

    // R6 P1 #3: Missing `.trash` + PARTIAL quarantine payload (missing `SKILL.md`) MUST preserve
    // intent, mark unresolved, and NEVER restore the partial directory into `skills/`!
    let sb2 = Sandbox::new();
    sb2.seed(std::slice::from_ref(&v1), 100);
    std::fs::remove_dir_all(sb2.skills_root().join("mysql")).unwrap();
    let b2 = sb2.state_dir().join(TXN_ROOT_DIR).join("backups");
    let i2 = sb2.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(b2.join("retire-part/payload")).unwrap();
    std::fs::create_dir_all(&i2).unwrap();
    // Partial payload: LICENSE only, SKILL.md already gone!
    std::fs::write(b2.join("retire-part/payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        b2.join("retire-part/meta.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "txnToken": "part"
        })
        .to_string(),
    )
    .unwrap();
    let intent_part = i2.join("retire-part.json");
    std::fs::write(
        &intent_part,
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": sb2.state_dir().join(TRASH_DIR).join("mysql-999").to_string_lossy(),
            "backupDir": "retire-part",
            "txnToken": "part"
        })
        .to_string(),
    )
    .unwrap();

    let r_part = sb2.seed(std::slice::from_ref(&v1), 700);
    assert!(!r_part.errors.is_empty());
    assert!(
        !sb2.skills_root().join("mysql").exists(),
        "partial quarantine payload must NEVER be restored to skills/"
    );
    assert!(intent_part.is_file());
    assert!(r_part.kept_deleted.is_empty());

    // R7 P2 #3: Explicit empty `"txnToken": ""` MUST be rejected at deserialization (NEVER enter legacy!)
    let sb3 = Sandbox::new();
    sb3.seed(std::slice::from_ref(&v1), 100);
    let trash3 = sb3.state_dir().join(TRASH_DIR).join("mysql-500");
    let b3 = sb3.state_dir().join(TXN_ROOT_DIR).join("backups");
    let i3 = sb3.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(sb3.state_dir().join(TRASH_DIR)).unwrap();
    std::fs::create_dir_all(b3.join("retire-empty/payload")).unwrap();
    std::fs::create_dir_all(&i3).unwrap();
    std::fs::rename(sb3.skills_root().join("mysql"), &trash3).unwrap();
    std::fs::write(b3.join("retire-empty/payload/SKILL.md"), "v1").unwrap();
    std::fs::write(b3.join("retire-empty/payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        b3.join("retire-empty/meta.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "txnToken": ""
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        i3.join("retire-empty.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": v1.hash,
            "trashPath": trash3.to_string_lossy(),
            "backupDir": "retire-empty",
            "txnToken": ""
        })
        .to_string(),
    )
    .unwrap();

    let r_empty_tok = sb3.seed(&[], 800);
    assert!(
        !r_empty_tok.errors.is_empty(),
        "explicit empty txnToken must be rejected instead of falling back to legacy pairing"
    );
    assert!(b3.join("retire-empty/payload/SKILL.md").is_file());
    assert!(i3.join("retire-empty.json").is_file());
}

#[cfg(unix)]
#[test]
fn r6_p1_4_unreadable_legacy_backup_defers_instead_of_marking_deleted() {
    use std::os::unix::fs::PermissionsExt;

    let sb = Sandbox::new();
    let v1 = make_skill("alpha", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 100);

    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    std::fs::create_dir_all(&backups_dir).unwrap();
    let legacy = backups_dir.join("alpha.old.unreadable1");
    std::fs::rename(sb.skills_root().join("alpha"), &legacy).unwrap();

    let locked_file = legacy.join("SKILL.md");
    std::fs::set_permissions(&locked_file, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&locked_file).is_ok() {
        std::fs::set_permissions(&locked_file, std::fs::Permissions::from_mode(0o644)).unwrap();
        return; // Running as root bypasses 0o000
    }

    let r_blocked = sb.seed(std::slice::from_ref(&v1), 200);
    std::fs::set_permissions(&locked_file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!r_blocked.errors.is_empty());
    assert!(
        r_blocked.kept_deleted.is_empty(),
        "unreadable legacy backup must NOT be treated as stale and cause permanent deleted"
    );
    assert!(
        legacy.is_dir(),
        "unreadable legacy backup must remain in place for retry"
    );

    // Once readable again, recovery restores `alpha` cleanly!
    let r_ok = sb.seed(&[v1], 300);
    assert!(r_ok.errors.is_empty(), "{:?}", r_ok.errors);
    assert_eq!(r_ok.recovered, vec!["alpha".to_string()]);
    assert!(sb.skills_root().join("alpha/SKILL.md").is_file());
}

#[test]
fn r6_p2_1_repo_migration_upgrade_recovery_and_p2_2_same_process_reconverge() {
    // R6 P2 #1: Skill migrated upstream repo (`old-org/skill` -> `new-org/skill`) and crashed
    // after swap before ledger commit -> recovery prefers `BackupMeta.repo` and commits it!
    let sb = Sandbox::new();
    let mut v1 = make_skill("migrated", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    v1.repo = "old-org/skill".to_string();
    sb.seed(std::slice::from_ref(&v1), 100);

    let mut v2 = make_skill("migrated", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    v2.repo = "new-org/skill".to_string();
    std::fs::write(sb.skills_root().join("migrated/SKILL.md"), "v2").unwrap();
    std::fs::write(
        sb.skills_root().join("migrated").join(META_FILE),
        serde_json::json!({
            "source": "bundled",
            "name": "migrated",
            "repo": "new-org/skill",
            "bundledHash": v2.hash
        })
        .to_string(),
    )
    .unwrap();
    let backups_dir = sb.state_dir().join(TXN_ROOT_DIR).join("backups");
    let mig_backup = backups_dir.join("upgrade-mig1");
    std::fs::create_dir_all(mig_backup.join("payload")).unwrap();
    std::fs::write(mig_backup.join("payload/SKILL.md"), "v1").unwrap();
    std::fs::write(mig_backup.join("payload/LICENSE"), "MIT").unwrap();
    std::fs::write(
        mig_backup.join("meta.json"),
        serde_json::json!({
            "kind": "upgrade",
            "skill": "migrated",
            "expectedHash": v1.hash,
            "newHash": v2.hash,
            "repo": "new-org/skill",
            "txnToken": "mig1"
        })
        .to_string(),
    )
    .unwrap();

    let r_mig = sb.seed(std::slice::from_ref(&v2), 200);
    assert!(r_mig.errors.is_empty(), "{:?}", r_mig.errors);
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["migrated"].repo, "new-org/skill");
    assert_eq!(ledger.skills["migrated"].hash, v2.hash);

    // R6 P2 #2: `ensure_seeded_from_dir` finishes an interrupted retirement AND re-installs a
    // returned skill in the bundle in a SINGLE call without permanently caching an incomplete state.
    let sb2 = Sandbox::new();
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let vendor_dir = repo_root.join("curated-skills/vendor");
    let manifest_path = repo_root.join("curated-skills/manifest.json");
    let bundle = load_bundle_from_dir(&vendor_dir, &manifest_path).unwrap();
    let mysql = bundle.iter().find(|s| s.name == "mysql").unwrap().clone();

    // Seed mysql once, then simulate interrupted retirement of mysql before ledger commit.
    seed_at(
        &sb2.skills_root(),
        sb2.state_dir(),
        std::slice::from_ref(&mysql),
        100,
    );
    let trash_dest = sb2.state_dir().join(TRASH_DIR).join("mysql-500");
    std::fs::create_dir_all(sb2.state_dir().join(TRASH_DIR)).unwrap();
    std::fs::rename(sb2.skills_root().join("mysql"), &trash_dest).unwrap();
    let intents_dir = sb2.state_dir().join(TXN_ROOT_DIR).join("intents");
    std::fs::create_dir_all(&intents_dir).unwrap();
    std::fs::write(
        intents_dir.join("retire-reconv.json"),
        serde_json::json!({
            "kind": "retire",
            "skill": "mysql",
            "expectedHash": mysql.hash,
            "trashPath": trash_dest.to_string_lossy(),
            "txnToken": "reconv"
        })
        .to_string(),
    )
    .unwrap();

    // Single `ensure_seeded_from_dir` call must finalize retirement AND re-install `mysql`!
    let r_once = ensure_seeded_from_dir(
        &sb2.skills_root(),
        sb2.state_dir(),
        &vendor_dir,
        &manifest_path,
    )
    .expect("runs seeding");
    assert!(r_once.errors.is_empty(), "{:?}", r_once.errors);
    assert!(r_once.trashed.contains(&"mysql".to_string()));
    assert!(r_once.installed.contains(&"mysql".to_string()));
    assert!(sb2.skills_root().join("mysql/SKILL.md").is_file());
}

#[cfg(unix)]
#[test]
fn r4_p2_5_unreadable_claim_metadata_defers_instead_of_releasing() {
    use std::os::unix::fs::PermissionsExt;

    let sb = Sandbox::new();
    let v1 = make_skill("code-map", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 100);

    // Lose ledger AND make `.hermes-bundled-skill.json` temporarily unreadable (mode 0o000)
    std::fs::remove_file(sb.state_dir().join(LEDGER_FILE)).unwrap();
    let meta_path = sb.skills_root().join("code-map").join(META_FILE);
    std::fs::set_permissions(&meta_path, std::fs::Permissions::from_mode(0o000)).unwrap();
    if std::fs::read(&meta_path).is_ok() {
        std::fs::set_permissions(&meta_path, std::fs::Permissions::from_mode(0o644)).unwrap();
        return; // Running as root bypasses 0o000
    }

    let v2 = make_skill("code-map", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let blocked = sb.seed(std::slice::from_ref(&v2), 200);
    std::fs::set_permissions(&meta_path, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(
        !blocked.errors.is_empty(),
        "unreadable metadata must report error"
    );
    assert!(
        blocked.kept_user_copy.is_empty(),
        "unreadable metadata must NOT permanently release skill"
    );

    // Once readable again, reclaim & upgrade succeeds cleanly!
    let recovered = sb.seed(&[v2], 300);
    assert!(recovered.errors.is_empty(), "{:?}", recovered.errors);
    assert_eq!(recovered.reclaimed, vec!["code-map".to_string()]);
    assert_eq!(recovered.updated, vec!["code-map".to_string()]);
}

#[test]
fn p1_7_cross_skill_rename_is_not_reclaimed_and_stays_released() {
    let sb = Sandbox::new();
    let skill_a = make_skill(
        "skill-a",
        &[("SKILL.md", "shared body"), ("LICENSE", "MIT")],
    );
    sb.seed(&[skill_a], 100);

    // User copies/renames skill-a (including its .hermes-bundled-skill.json) to skill-b and removes ledger
    std::fs::rename(
        sb.skills_root().join("skill-a"),
        sb.skills_root().join("skill-b"),
    )
    .unwrap();
    std::fs::remove_file(sb.state_dir().join(LEDGER_FILE)).unwrap();

    let skill_b = make_skill(
        "skill-b",
        &[("SKILL.md", "shared body"), ("LICENSE", "MIT")],
    );
    let report = sb.seed(&[skill_b], 200);
    assert!(
        report.reclaimed.is_empty(),
        "must not reclaim another skill's metadata"
    );
    assert_eq!(report.kept_user_copy, vec!["skill-b".to_string()]);
    let ledger = read_ledger(&sb.state_dir().join(LEDGER_FILE)).unwrap();
    assert_eq!(ledger.skills["skill-b"].state, "released");
}

#[test]
fn p1_8_regular_file_at_skill_target_is_protected_and_junk_checks_respect_file_type() {
    let sb = Sandbox::new();
    std::fs::create_dir_all(sb.skills_root()).unwrap();
    // User placed a regular file where a bundled skill directory would go
    std::fs::write(sb.skills_root().join("shadcn"), "user note file").unwrap();

    let shadcn = make_skill("shadcn", &[("SKILL.md", "shadcn"), ("LICENSE", "MIT")]);
    let r1 = sb.seed(&[shadcn], 100);
    assert_eq!(r1.kept_user_copy, vec!["shadcn".to_string()]);
    assert!(r1.installed.is_empty());
    assert_eq!(
        std::fs::read_to_string(sb.skills_root().join("shadcn")).unwrap(),
        "user note file"
    );

    // P2 regression: a directory named `desktop.ini` or a regular file named `node_modules` MUST NOT be ignored as junk
    let v1 = make_skill("fastapi", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 100);
    let user_dir = sb.skills_root().join("fastapi/desktop.ini");
    std::fs::create_dir_all(&user_dir).unwrap();
    std::fs::write(user_dir.join("notes.md"), "important").unwrap();
    let v2 = make_skill("fastapi", &[("SKILL.md", "v2"), ("LICENSE", "MIT")]);
    let r2 = sb.seed(&[v2], 200);
    assert_eq!(r2.kept_user_copy, vec!["fastapi".to_string()]);
    assert_eq!(
        sb.read_skill_file("fastapi/SKILL.md").as_deref(),
        Some("v1")
    );
}

#[cfg(unix)]
#[test]
fn p1_8_symlink_roots_and_p1_10_non_exdev_trash_failure_do_not_clobber() {
    use std::os::unix::fs::{symlink, PermissionsExt};

    let tmp = TempDir::new().unwrap();
    let real_skills = tmp.path().join("real-skills");
    std::fs::create_dir_all(&real_skills).unwrap();
    let sym_skills = tmp.path().join("sym-skills");
    symlink(&real_skills, &sym_skills).unwrap();

    let v1 = make_skill("code-map", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    let r_sym = seed_at(&sym_skills, tmp.path(), std::slice::from_ref(&v1), 100);
    assert!(!r_sym.errors.is_empty());
    assert!(!real_skills.join("code-map").exists());

    // P1 #10 regression: permission error on .trash MUST fail instead of falling back to copy-and-delete
    let sb = Sandbox::new();
    sb.seed(&[v1], 100);
    let trash_root = sb.state_dir().join(TRASH_DIR);
    std::fs::create_dir_all(&trash_root).unwrap();
    std::fs::set_permissions(&trash_root, std::fs::Permissions::from_mode(0o555)).unwrap();
    if std::fs::write(trash_root.join("probe"), b"x").is_ok() {
        let _ = std::fs::remove_file(trash_root.join("probe"));
        std::fs::set_permissions(&trash_root, std::fs::Permissions::from_mode(0o755)).unwrap();
        return; // Running as root bypasses 0o555
    }
    let r_trash = sb.seed(&[], 200);
    std::fs::set_permissions(&trash_root, std::fs::Permissions::from_mode(0o755)).unwrap();
    assert!(!r_trash.errors.is_empty());
    assert!(r_trash.trashed.is_empty());
    assert!(
        sb.skills_root().join("code-map/SKILL.md").is_file(),
        "non-EXDEV trash failure must leave skill directory intact"
    );
}

#[test]
fn p1_9_concurrent_ensure_seeded_serializes_on_canonical_root() {
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let vendor_dir = repo_root.join("curated-skills/vendor");
    let manifest_path = repo_root.join("curated-skills/manifest.json");

    let sb = Sandbox::new();
    std::fs::create_dir_all(sb.skills_root()).unwrap();
    let root_a = sb.skills_root();
    let root_b = sb.state_dir().join(".").join("skills");
    let state = sb.state_dir().to_path_buf();

    let barrier = Arc::new(Barrier::new(2));
    let b1 = barrier.clone();
    let s1 = state.clone();
    let v1 = vendor_dir.clone();
    let m1 = manifest_path.clone();
    let t1 = thread::spawn(move || {
        b1.wait();
        let res = ensure_seeded_from_dir(&root_a, &s1, &v1, &m1);
        assert!(root_a.join("evidence-gate/SKILL.md").is_file());
        res.is_some()
    });

    let b2 = barrier.clone();
    let s2 = state;
    let t2 = thread::spawn(move || {
        b2.wait();
        let res = ensure_seeded_from_dir(&root_b, &s2, &vendor_dir, &manifest_path);
        assert!(root_b.join("evidence-gate/SKILL.md").is_file());
        res.is_some()
    });

    let ran1 = t1.join().unwrap();
    let ran2 = t2.join().unwrap();
    assert_eq!(
        usize::from(ran1) + usize::from(ran2),
        1,
        "exactly one concurrent caller must run seeding while the other waits until files exist"
    );
}

#[test]
fn metadata_refresh_and_lost_ledger_reclaim_work_safely() {
    let sb = Sandbox::new();
    let mut v1 = make_skill("handoff", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(std::slice::from_ref(&v1), 111);

    v1.hint = "updated hint".to_string();
    let r_meta = sb.seed(std::slice::from_ref(&v1), 222);
    assert_eq!(r_meta.meta_refreshed, vec!["handoff".to_string()]);
    assert!(r_meta.updated.is_empty());
    let meta: serde_json::Value =
        serde_json::from_str(&sb.read_skill_file(&format!("handoff/{META_FILE}")).unwrap())
            .unwrap();
    assert_eq!(meta["catalogHint"], "updated hint");
    assert_eq!(meta["installedAt"], 111);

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
fn path_and_name_validators_reject_traversal_reserved_names_and_non_ascii() {
    assert!(valid_skill_name("evidence-gate"));
    assert!(valid_skill_name("redis-core"));
    assert!(!valid_skill_name(""));
    assert!(!valid_skill_name("../escape"));
    assert!(!valid_skill_name("UpperCase"));
    assert!(!valid_skill_name("con"));
    assert!(!valid_skill_name("nul.txt"));
    assert!(!valid_skill_name("com1"));
    assert!(!valid_skill_name("lpt9"));
    assert!(!valid_skill_name("bad."));
    assert!(!valid_skill_name(META_FILE));
    assert!(!valid_skill_name("node_modules"));
    assert!(!valid_skill_name("__pycache__"));
    assert!(!valid_skill_name("desktop.ini"));
    assert!(!valid_skill_name("thumbs.db"));
    assert!(!valid_skill_name(".venv"));

    assert!(valid_rel_path("SKILL.md"));
    assert!(valid_rel_path("references/sub/doc.md"));
    assert!(!valid_rel_path(""));
    assert!(!valid_rel_path("/abs.md"));
    assert!(!valid_rel_path("../up.md"));
    assert!(!valid_rel_path("a/../b.md"));
    assert!(!valid_rel_path("a\\b.md"));
    assert!(!valid_rel_path("bad:file.md"));
    assert!(!valid_rel_path("中文.md"));
    assert!(!valid_rel_path("CON.md"));
    assert!(!valid_rel_path("references/aux"));
    assert!(!valid_rel_path("references/bad."));
    assert!(!valid_rel_path("references/bad "));
    assert!(!valid_rel_path(META_FILE));
    assert!(!valid_rel_path(&format!("sub/{META_FILE}")));
}

#[test]
fn load_bundle_from_dir_rejects_proprietary_license_wrong_version_bad_url_and_duplicates() {
    let tmp = TempDir::new().unwrap();
    let vendor_dir = tmp.path().join("vendor");
    let manifest_path = tmp.path().join("manifest.json");

    let prop_dir = vendor_dir.join("pdf");
    std::fs::create_dir_all(&prop_dir).unwrap();
    std::fs::write(prop_dir.join("SKILL.md"), "# pdf").unwrap();
    std::fs::write(prop_dir.join("LICENSE.txt"), "proprietary").unwrap();

    // Unsupported manifest version
    std::fs::write(
        &manifest_path,
        serde_json::json!({ "version": 99, "skills": [] }).to_string(),
    )
    .unwrap();
    let err_ver = load_bundle_from_dir(&vendor_dir, &manifest_path).unwrap_err();
    assert!(err_ver[0].contains("unsupported manifest version"));

    // Disallowed license + tampered remote URL
    let manifest = serde_json::json!({
        "version": MANIFEST_VERSION,
        "skills": [
            {
                "name": "pdf",
                "repo": "anthropics/skills",
                "commit": "0".repeat(40),
                "dir": "skills/pdf",
                "category": "productivity",
                "url": format!("https://github.com/anthropics/skills/tree/{}/skills/pdf", "0".repeat(40)),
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
                "name": "bad-url",
                "repo": "example/repo",
                "commit": "1".repeat(40),
                "dir": "skills/demo",
                "category": "productivity",
                "url": "https://evil.invalid/hijack",
                "license": "MIT",
                "licenseFile": "LICENSE",
                "hint": "bad url",
                "hash": "0".repeat(64),
                "files": []
            }
        ]
    });
    std::fs::write(
        &manifest_path,
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let errors = load_bundle_from_dir(&vendor_dir, &manifest_path).unwrap_err();
    assert_eq!(errors.len(), 2, "expected 2 load errors: {errors:?}");
    assert!(errors[0].contains("disallowed license"));
    assert!(errors[1].contains("url mismatch"));
}

#[cfg(unix)]
#[test]
fn symlink_inside_skill_marks_released_without_following_target() {
    use std::os::unix::fs::symlink;

    let sb = Sandbox::new();
    let v1 = make_skill("git-commit", &[("SKILL.md", "v1"), ("LICENSE", "MIT")]);
    sb.seed(&[v1], 10);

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

    let loaded = load_bundle_from_dir(&vendor_dir, &manifest_path)
        .expect("load_bundle_from_dir must succeed cleanly on repo curated-skills");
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

        let disk_hash = hash_dir(&vendor_dir.join(&skill.name)).expect("hash vendored dir");
        assert_eq!(disk_hash, js_hash, "hash_dir mismatch for {}", skill.name);
    }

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

    let second = ensure_seeded_from_dir(
        &sb.skills_root(),
        sb.state_dir(),
        &vendor_dir,
        &manifest_path,
    );
    assert!(second.is_none());
}
