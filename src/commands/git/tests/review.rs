use super::*;
use pretty_assertions::assert_eq;
use serde_json::{json, Value};

fn list(dir: &Path) -> Value {
    json!(review_list_impl(
        &dir.to_string_lossy(),
        "uncommitted",
        None
    ))
}

fn diff(dir: &Path, file: &str, staged: bool, full: Option<bool>) -> Value {
    let input: ReviewDiffInput = serde_json::from_value(json!({
        "repoPath": dir, "filePath": file, "scope": "uncommitted",
        "staged": staged, "full": full
    }))
    .unwrap();
    json!(review_diff_impl(&input))
}

#[test]
fn git_disables_hooks_monitors_and_external_diff_for_reads_and_writes() {
    let dir = init_repo();
    let path = dir.path();
    for verb in ["status", "commit", "diff", "add", "push", "worktree"] {
        let cmd = git_command(path, &[verb, "--", "demo"]).unwrap();
        let args: Vec<_> = cmd
            .get_args()
            .map(|s| s.to_string_lossy().to_string())
            .collect();
        assert!(args.iter().any(|s| s == "core.fsmonitor=false"));
        assert!(args.iter().any(|s| s.starts_with("core.hooksPath=")));
        assert!(args.iter().any(|s| s == "diff.external="));
        if verb == "diff" {
            for flag in ["--no-ext-diff", "--no-textconv"] {
                assert!(
                    args.iter().position(|s| s == flag).unwrap()
                        < args.iter().position(|s| s == "--").unwrap()
                );
            }
        }
    }
}

#[test]
fn attributes_cannot_invoke_configured_drivers() {
    let dir = init_repo();
    let path = dir.path();
    fs::write(
        path.join(".gitattributes"),
        "README.md filter=Sample diff=Sample\n",
    )
    .unwrap();
    for key in [
        "filter.Sample.clean",
        "filter.Sample.smudge",
        "diff.Sample.textconv",
        "diff.external",
    ] {
        git(path, &["config", key, "false"]);
    }
    git(path, &["config", "filter.Sample.required", "true"]);
    fs::write(path.join("README.md"), "hello\nsecond\n").unwrap();
    assert!(diff(path, "README.md", false, None)
        .as_str()
        .unwrap()
        .contains("+second"));
    assert!(
        review_stage_impl(&path.to_string_lossy(), Some("README.md")).is_err(),
        "never stage raw content in place of a required conversion"
    );
}

#[test]
fn partial_stage_has_two_zones_and_one_combined_diff() {
    let dir = init_repo();
    let path = dir.path();
    fs::write(path.join("README.md"), "hello\nindex\n").unwrap();
    git(path, &["add", "README.md"]);
    fs::write(path.join("README.md"), "hello\nindex\nworktree\n").unwrap();
    for staged in [true, false] {
        let result = diff(path, "README.md", staged, None);
        let patch = result.as_str().unwrap();
        assert!(
            patch.contains("+index") && patch.contains("+worktree"),
            "{patch}"
        );
    }
    let file = &list(path)["files"][0];
    for key in ["staged", "hasStaged", "hasUnstaged", "hasBothZones"] {
        assert_eq!(file[key], true);
    }
}

#[test]
fn untracked_and_unborn_diff_use_actual_content_and_only_listed_files() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    git(path, &["init", "-q"]);
    fs::write(path.join("new.txt"), "new\n").unwrap();
    assert!(diff(path, "new.txt", false, None)
        .as_str()
        .unwrap()
        .contains("+new"));
    git(path, &["add", "new.txt"]);
    fs::write(path.join("new.txt"), "new\nmore\n").unwrap();
    assert!(diff(path, "new.txt", true, None)
        .as_str()
        .unwrap()
        .contains("+more"));
    assert_eq!(diff(path, ".git/config", false, None), "");
}

#[test]
fn untracked_named_dash_is_a_file_on_every_platform() {
    let dir = init_repo();
    fs::write(dir.path().join("-"), "portable\n").unwrap();
    assert!(diff(dir.path(), "-", false, None)
        .as_str()
        .unwrap()
        .contains("+portable"));
    assert_eq!(diff(dir.path(), "README.md", false, None), "");
}

#[test]
fn lockfile_preview_and_full_are_opt_in_objects() {
    let dir = init_repo();
    let path = dir.path();
    fs::create_dir(path.join("pkg")).unwrap();
    fs::write(path.join("pkg/Cargo.lock"), "line\n".repeat(200)).unwrap();
    let preview = diff(path, "pkg/Cargo.lock", false, Some(false));
    let full = diff(path, "pkg/Cargo.lock", false, Some(true));
    assert_eq!(preview["truncationReason"], "lockfile");
    assert_eq!(preview["truncated"], true);
    assert_eq!(full["truncated"], false);
    assert_eq!(full["truncationReason"], Value::Null);
    let patch = full["diff"].as_str().unwrap();
    assert_eq!(preview["totalBytes"], patch.len());
    assert_eq!(preview["totalLines"], patch.lines().count());
    assert!(patch.starts_with(preview["diff"].as_str().unwrap()));
    assert!(preview["diff"].as_str().unwrap().len() < patch.len());
    assert_eq!(diff(path, "pkg/Cargo.lock", false, None), preview["diff"]);
}

#[test]
fn byte_and_line_limits_are_independent_and_full_is_bounded() {
    let dir = init_repo();
    let path = dir.path();
    for body in ["x\n".repeat(605), "字".repeat(750_000)] {
        fs::write(path.join("data.txt"), &body).unwrap();
        let preview = diff(path, "data.txt", false, Some(false));
        assert_eq!(preview["truncationReason"], "size");
        let patch = preview["diff"].as_str().unwrap();
        assert!(patch.len() <= 120 * 1024 && patch.lines().count() <= 600);
        assert!(!patch.contains('\u{fffd}'));
        let full = diff(path, "data.txt", false, Some(true));
        assert_eq!(full["truncated"], body.len() > 2 * 1024 * 1024);
        assert!(full["diff"].as_str().unwrap().len() <= 2 * 1024 * 1024);
        assert_eq!(preview["totalBytes"], full["totalBytes"]);
        assert!(full["totalBytes"].as_u64().unwrap() > body.len() as u64);
    }
}

#[test]
fn auto_commit_excludes_sensitive_paths_and_stages_literal_names() {
    let dir = init_repo();
    let path = dir.path();
    fs::create_dir(path.join("cfg")).unwrap();
    let sensitive = [
        ".env",
        "cfg/.env.live",
        "cfg/auth.json",
        "cfg/client.PEM",
        "cfg/service-credentials-1.json",
        "id_ed25519",
        "my-secret.txt",
    ];
    for file in sensitive
        .iter()
        .chain([".env.example", "cfg/.env.sample", ".env.template", "[a]"].iter())
    {
        fs::write(path.join(file), "fixture\n").unwrap();
    }
    let result = json!(review_commit_impl(&path.to_string_lossy(), "selected", false).unwrap());
    let tree = run_git_ok(path, &["ls-tree", "-r", "--name-only", "HEAD"]);
    assert!(!tree.lines().any(|s| sensitive.contains(&s)), "{tree}");
    assert!(tree.contains("[a]") && tree.contains("cfg/.env.sample"));
    assert_eq!(result["ok"], true);
    assert_eq!(result["excludedSensitiveFiles"], json!(sensitive));
    let after = list(path);
    assert_eq!(after["sensitiveFiles"], json!(sensitive));
    for row in after["files"].as_array().unwrap() {
        assert_eq!(row["sensitive"], true);
        assert_eq!(row["hasUnstaged"], true);
        assert_eq!(row["hasStaged"], false);
    }
}

#[test]
fn sensitive_only_is_refused_but_explicit_staging_is_respected() {
    let dir = init_repo();
    let path = dir.path();
    let repo = path.to_string_lossy();
    fs::write(path.join(".env"), "fixture\n").unwrap();
    assert!(review_commit_impl(&repo, "auto", false)
        .unwrap_err()
        .to_string()
        .contains("敏感"));
    git(path, &["add", ".env"]);
    fs::write(path.join("other"), "untouched\n").unwrap();
    let result = json!(review_commit_impl(&repo, "manual", false).unwrap());
    assert_eq!(result["excludedSensitiveFiles"], json!([]));
    assert_eq!(list(path)["files"][0]["path"], "other");
}

#[test]
fn failed_restore_does_not_report_success_or_clean_other_files() {
    let dir = init_repo();
    let path = dir.path();
    fs::write(path.join("README.md"), "edited\n").unwrap();
    fs::write(path.join("keep.txt"), "keep\n").unwrap();
    fs::write(path.join(".git/index.lock"), "").unwrap();
    let err = review_revert_impl(&path.to_string_lossy(), None).unwrap_err();
    assert!(err.to_string().contains("仓库正在被占用"), "{err}");
    assert!(json!(err)["details"]["raw"]
        .as_str()
        .unwrap()
        .contains("index.lock"));
    assert!(path.join("keep.txt").is_file());
    assert!(review_revert_impl(&path.to_string_lossy(), Some("missing")).is_err());
}

#[test]
fn revert_unborn_handles_untracked_and_protects_divergent_index() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    git(path, &["init", "-q"]);
    fs::write(path.join("new"), "first\n").unwrap();
    git(path, &["add", "new"]);
    fs::write(path.join("new"), "second\n").unwrap();
    fs::write(path.join("other"), "scratch\n").unwrap();
    let repo = path.to_string_lossy();
    review_revert_impl(&repo, Some("other")).unwrap();
    assert!(!path.join("other").exists());
    assert!(review_revert_impl(&repo, Some("new")).is_err());
    assert_eq!(run_git_ok(path, &["show", ":new"]), "first\n");
    assert_eq!(fs::read_to_string(path.join("new")).unwrap(), "second\n");
}

#[test]
fn ranges_report_real_status_and_rename_target() {
    let dir = init_repo();
    let path = dir.path();
    fs::write(path.join("delete"), "gone\n").unwrap();
    fs::write(path.join("edit"), "old\n").unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", "base"]);
    git(path, &["switch", "-qc", "feature"]);
    git(path, &["mv", "README.md", "新 名.md"]);
    fs::remove_file(path.join("delete")).unwrap();
    fs::write(path.join("edit"), "changed\n").unwrap();
    fs::write(path.join("added"), "fresh\n").unwrap();
    git(path, &["add", "."]);
    git(path, &["commit", "-qm", "head"]);
    for scope in ["branch", "lastTurn"] {
        let list = review_list_impl(&path.to_string_lossy(), scope, Some("main"));
        let rows: Vec<_> = list
            .files
            .iter()
            .map(|f| (f.path.as_str(), f.status.as_str(), f.added))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("added", "A", 1),
                ("delete", "D", 0),
                ("edit", "M", 1),
                ("新 名.md", "R", 0)
            ]
        );
    }
}

#[cfg(unix)]
fn mock_gh(path: &Path, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let file = path.join("mock-gh");
    fs::write(&file, format!("#!/bin/sh\n{script}\n")).unwrap();
    fs::set_permissions(file, fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[test]
fn ship_metadata_survives_missing_gh_with_a_clean_tree() {
    let dir = init_repo();
    let path = dir.path();
    git(path, &["switch", "-qc", "topic"]);
    git(path, &["branch", "--set-upstream-to=main"]);
    git(path, &["commit", "--allow-empty", "-qm", "ready"]);
    let info = json!(ship_info_impl(
        &path.to_string_lossy(),
        &path.join("mock-gh"),
        Duration::from_secs(4)
    ));
    assert_eq!(info["ghReady"], false);
    assert_eq!(info["branch"], "topic");
    assert_eq!(info["aheadCount"], 1);
    assert_eq!(info["lastCommitSummary"]["message"], "ready");
    assert!(!info["lastCommitSummary"]["relativeTime"]
        .as_str()
        .unwrap()
        .is_empty());
    assert!(info["lastCommitSummary"]["sha"].as_str().unwrap().len() >= 7);
    assert_eq!(info["ciChecks"], Value::Null);
}

#[cfg(unix)]
#[test]
fn checks_keep_nonzero_exit_json_and_gh_errors_reach_the_caller() {
    let dir = init_repo();
    let path = dir.path();
    mock_gh(
        path,
        r#"
case "$1 $2" in
 "auth status") exit 0 ;;
 "pr view") echo '{"url":"https://example.org/pull/1","state":"OPEN","number":1}' ;;
 "pr checks") echo '[{"name":"lint","bucket":"fail","state":"FAILURE","description":"format"},{"name":"unit","bucket":"pass"},{"name":"win","bucket":"pending"}]'; exit 1 ;;
 *) echo "permission denied on branch" >&2; exit 1 ;;
esac"#,
    );
    let info = json!(ship_info_impl(
        &path.to_string_lossy(),
        &path.join("mock-gh"),
        Duration::from_secs(4)
    ));
    assert_eq!(
        info["ciChecks"],
        json!({"status":"fail","passed":1,"pending":1,"failed":1,
        "failedItems":[{"name":"lint","detail":"format"}]})
    );
}

#[cfg(unix)]
#[test]
fn missing_pull_request_does_not_report_a_github_failure() {
    let dir = init_repo();
    let path = dir.path();
    mock_gh(
        path,
        r#"
if [ "$1" = "auth" ]; then exit 0; fi
echo 'no pull requests found for branch "main"' >&2
exit 1"#,
    );
    let info = json!(ship_info_impl(
        &path.to_string_lossy(),
        &path.join("mock-gh"),
        CHILD_TIMEOUT
    ));
    assert_eq!(info["ghReady"], true);
    assert!(info["pr"].is_null());
    assert!(info["ghError"].is_null());
    assert!(info["lastCommitSummary"]["relativeTime"]
        .as_str()
        .is_some_and(|t| t == "刚刚" || t.ends_with('前') || t.contains('-')));
}

#[cfg(unix)]
#[test]
fn failed_gh_uses_stderr() {
    let dir = init_repo();
    mock_gh(dir.path(), "echo 'permission denied on branch' >&2; exit 1");
    let error = run_gh(
        command(dir.path().join("mock-gh"), dir.path()),
        &["pr", "create", "--fill"],
        CHILD_TIMEOUT,
    )
    .unwrap_err();
    assert!(error.to_string().contains("权限不足"));
    assert_eq!(
        json!(error)["details"]["raw"],
        "permission denied on branch"
    );
}

#[test]
fn nested_revert_all_stays_within_the_opened_project() {
    let dir = init_repo();
    let path = dir.path();
    let project = path.join("nested");
    fs::create_dir(&project).unwrap();
    fs::write(project.join("scratch"), "inside\n").unwrap();
    fs::write(path.join("README.md"), "outside\n").unwrap();
    fs::write(path.join("keep"), "outside\n").unwrap();
    review_revert_impl(&project.to_string_lossy(), None).unwrap();
    assert!(!project.join("scratch").exists());
    assert!(path.join("keep").exists());
    assert_eq!(
        fs::read_to_string(path.join("README.md")).unwrap(),
        "outside\n"
    );
}

#[test]
fn revert_staged_new_files_with_and_without_a_commit() {
    for with_head in [true, false] {
        let dir = if with_head {
            init_repo()
        } else {
            tempfile::tempdir().unwrap()
        };
        let path = dir.path();
        if !with_head {
            git(path, &["init", "-q"]);
        }
        fs::write(path.join("[a]"), "stage\n").unwrap();
        fs::write(path.join("a"), "untracked\n").unwrap();
        git(path, &["add", "--", ":(literal)[a]"]);
        review_revert_impl(&path.to_string_lossy(), Some("[a]")).unwrap();
        assert!(!path.join("[a]").exists());
        assert_eq!(fs::read_to_string(path.join("a")).unwrap(), "untracked\n");
        assert_eq!(list(path)["files"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn commit_context_and_auto_stage_skip_modified_tracked_secrets() {
    let dir = init_repo();
    let path = dir.path();
    fs::write(path.join(".env"), "placeholder\n").unwrap();
    git(path, &["add", ".env"]);
    git(path, &["commit", "-qm", "fixture"]);
    fs::write(path.join(".env"), "sensitive-fixture\n").unwrap();
    fs::write(path.join("README.md"), "public\n").unwrap();
    let repo = path.to_string_lossy();
    let context = commit_context_impl(&repo);
    assert!(context.diff.contains("+public"));
    assert!(!context.diff.contains("sensitive-fixture"));
    let result = review_commit_impl(&repo, "public only", false).unwrap();
    assert_eq!(result.excluded_sensitive_files, vec![".env"]);
    assert_eq!(run_git_ok(path, &["show", "HEAD:.env"]), "placeholder\n");
}

#[test]
fn filenames_are_literal_and_sensitive_rules_cover_all_known_patterns() {
    for name in [
        "a/.env",
        ".env.local",
        "a/AUTH.json",
        "ID_RSA",
        "id_ed25519",
        "app.p12",
        "app.PFX",
        "a.key",
        "a.pem",
        "git-credentials-v1.json",
        "secret",
    ] {
        assert!(sensitive(name), "{name}");
    }
    for name in [
        ".env.example",
        "dir/.env.template",
        ".env.sample",
        "public.md",
    ] {
        assert!(!sensitive(name), "{name}");
    }
    #[cfg(unix)]
    {
        let dir = init_repo();
        let name = "a -> {b => c}\tfile\n.md";
        fs::write(dir.path().join(name), "literal\n").unwrap();
        let file = &list(dir.path())["files"][0];
        assert_eq!(file["path"], name);
        assert_eq!(file["added"], 1);
    }
}

#[cfg(unix)]
#[test]
fn git_does_not_run_the_repository_hook() {
    use std::os::unix::fs::PermissionsExt;
    let dir = init_repo();
    let path = dir.path();
    let hook = path.join(".git/hooks/pre-commit");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(hook, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(path.join("README.md"), "safe\n").unwrap();
    review_commit_impl(&path.to_string_lossy(), "without hooks", false).unwrap();
}

#[cfg(unix)]
#[test]
fn checks_pending_empty_skipped_and_timeout_preserve_local_and_pr_data() {
    let dir = init_repo();
    let path = dir.path();
    let repo = path.to_string_lossy();
    for (reply, status) in [
        (
            r#"echo '[{"name":"tests","bucket":"pending"}]'; exit 8"#,
            "pending",
        ),
        (
            r#"echo '[{"name":"tests","bucket":"pass"},{"name":"skip","bucket":"skipping"}]'"#,
            "pass",
        ),
        ("echo '[]'", "none"),
        ("echo 'bad json'", ""),
        ("exec sleep 12", ""),
    ] {
        mock_gh(
            path,
            &format!(
                r#"
case "$1 $2" in
 "auth status") exit 0 ;;
 "pr view") echo '{{"url":"https://example.org/pull/1","state":"OPEN","number":1}}' ;;
 "pr checks") {reply} ;;
esac"#
            ),
        );
        let start = Instant::now();
        let info = json!(ship_info_impl(
            &repo,
            &path.join("mock-gh"),
            Duration::from_secs(1)
        ));
        assert!(start.elapsed() < Duration::from_secs(6));
        assert_eq!(info["ghReady"], true);
        assert_eq!(info["branch"], "main");
        assert_eq!(info["pr"]["number"], 1);
        if status.is_empty() {
            assert_eq!(info["ciChecks"], Value::Null);
        } else {
            assert_eq!(info["ciChecks"]["status"], status);
        }
    }
}

#[cfg(unix)]
#[test]
fn ship_view_error_is_available_without_hiding_the_local_commit() {
    let dir = init_repo();
    let path = dir.path();
    mock_gh(
        path,
        r#"
if [ "$1" = "auth" ]; then exit 0; fi
echo 'unable to reach API' >&2
exit 1"#,
    );
    let info = json!(ship_info_impl(
        &path.to_string_lossy(),
        &path.join("mock-gh"),
        Duration::from_secs(4)
    ));
    assert_eq!(info["ghReady"], true);
    assert!(info["ghError"]
        .as_str()
        .is_some_and(|s| s.contains("无法连接到 GitHub")));
    assert_eq!(info["lastCommitSummary"]["message"], "init");
    assert_eq!(info["ciChecks"], Value::Null);
}

fn assert_first_push_keeps_branch_name(name: &str) {
    let dir = init_repo();
    let path = dir.path();
    let remote = tempfile::tempdir().unwrap();
    git(remote.path(), &["init", "-q", "--bare"]);
    git(
        remote.path(),
        &["config", "receive.denyNonFastForwards", "true"],
    );
    git(
        path,
        &["remote", "add", "origin", remote.path().to_str().unwrap()],
    );
    git(path, &["config", "push.default", "nothing"]);

    let reference = format!("refs/heads/{name}");
    git(path, &["update-ref", &reference, "HEAD"]);
    git(path, &["symbolic-ref", "HEAD", &reference]);
    assert!(!has_upstream(path));
    push_current(path).unwrap();

    let refs = run_git(
        remote.path(),
        &["for-each-ref", "--format=%(refname)", "refs/heads"],
    )
    .unwrap();
    assert_eq!(refs.trim(), reference);
    assert_eq!(
        run_git(remote.path(), &["rev-parse", "--verify", &reference]).unwrap(),
        run_git(path, &["rev-parse", "--verify", "HEAD"]).unwrap()
    );
    assert!(has_upstream(path));
}

#[test]
fn first_push_treats_a_dash_prefix_as_branch_data() {
    // A harmless option makes argument parsing observable without running any helper.
    assert_first_push_keeps_branch_name("--dry-run");
}

#[test]
fn first_push_keeps_a_literal_plus_in_the_destination() {
    assert_first_push_keeps_branch_name("+topic");
}

#[test]
fn branch_base_accepts_only_remote_default_branch_targets() {
    let dir = init_repo();
    let path = dir.path();
    let trunk = run_git(path, &["rev-parse", "HEAD"]).unwrap();
    git(path, &["switch", "-qc", "topic"]);
    git(path, &["commit", "--allow-empty", "-qm", "topic"]);
    for name in ["--dry-run", "+topic"] {
        let local = format!("refs/heads/{name}");
        git(path, &["update-ref", &local, "HEAD"]);
        git(path, &["symbolic-ref", "refs/remotes/origin/HEAD", &local]);
        assert_eq!(branch_base(path).as_deref(), Some(trunk.trim()));
    }
    git(path, &["update-ref", "refs/remotes/origin/stable", "HEAD"]);
    git(
        path,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/stable",
        ],
    );
    let head = run_git(path, &["rev-parse", "HEAD"]).unwrap();
    assert_eq!(branch_base(path).as_deref(), Some(head.trim()));
}

#[test]
fn worktree_rejects_an_option_like_base_before_initialization() {
    let dir = tempfile::tempdir().unwrap();
    let result = add_worktree_impl(
        &dir.path().to_string_lossy(),
        Some("test"),
        None,
        Some(" --quiet"),
        None,
    );
    assert!(matches!(result, Err(AppError::InvalidRequest(_))));
    assert!(!dir.path().join(".git").exists());
}

#[test]
fn staged_rename_patch_keeps_both_paths_and_worktree_edits() {
    let dir = init_repo();
    let path = dir.path();
    let old = "old name.txt";
    let new = "new name.txt";
    let content = "stable data\n".repeat(20);
    fs::write(path.join(old), &content).unwrap();
    git(path, &["add", old]);
    git(path, &["commit", "-qm", "before rename"]);
    git(path, &["mv", old, new]);
    git(path, &["config", "diff.renames", "false"]);
    for edited in [false, true] {
        if edited {
            fs::write(path.join(new), format!("{content}extra\n")).unwrap();
        }
        let result = diff(path, new, true, Some(false));
        let patch = result["diff"].as_str().unwrap();
        assert!(patch.contains("rename from old name.txt"), "{patch}");
        assert!(patch.contains("rename to new name.txt"), "{patch}");
        assert!(!patch.contains("new file mode") && !patch.contains("+stable data"));
        assert_eq!(patch.contains("+extra"), edited);
    }
}
