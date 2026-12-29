use hermes_agent_cn::external_memory_bridge::inspect_workspace_git_handoff;
use std::{fs, process::Command};

#[tokio::test]
async fn explicit_git_summary_is_read_only_redacted_and_capped() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path();
    #[cfg(unix)]
    let normalized = path.canonicalize().unwrap();
    #[cfg(unix)]
    let path = normalized.as_path();
    assert!(inspect_workspace_git_handoff(path).await.is_err());
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .arg("-C")
            .arg(path)
            .args(args)
            .output()
            .unwrap();
        assert!(result.status.success(), "{:?}", result.stderr);
    };
    git(&["init", "-q"]);
    fs::write(path.join("note.md"), "hello").unwrap();
    git(&["add", "note.md"]);
    let index = fs::read(path.join(".git/index")).unwrap();
    fs::write(path.join("note.md"), "new content").unwrap();
    fs::write(path.join("sk-canaryXYZ987654321.md"), "not read").unwrap();
    let msg = inspect_workspace_git_handoff(path).await.unwrap();
    assert!(msg.contains("note.md") && msg.contains("insertion"));
    assert!(!msg.contains("canary") && !msg.contains("new content"));
    for n in 0..125 {
        fs::write(path.join(format!("{n:04}-{}.md", "x".repeat(88))), "").unwrap();
    }
    let msg = inspect_workspace_git_handoff(path).await.unwrap();
    assert!(msg.len() <= 8192 && msg.contains("截断"));
    assert_eq!(index, fs::read(path.join(".git/index")).unwrap());
}

#[tokio::test]
async fn no_fallback_to_an_ancestor_repo_or_repository_helpers() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path();
    #[cfg(unix)]
    let normalized = path.canonicalize().unwrap();
    #[cfg(unix)]
    let path = normalized.as_path();
    assert!(Command::new("git")
        .arg("-C")
        .arg(path)
        .arg("init")
        .arg("-q")
        .status()
        .unwrap()
        .success());
    let child = path.join("nested");
    fs::create_dir_all(child.join(".git")).unwrap();
    assert!(inspect_workspace_git_handoff(&child).await.is_err());
    fs::write(
        path.join(".git/config"),
        "[filter \"custom\"]\n clean = example\n",
    )
    .unwrap();
    assert!(inspect_workspace_git_handoff(path).await.is_err());
}

#[tokio::test]
async fn handoff_checks_every_config_and_same_line_sections_in_linked_worktrees() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    #[cfg(unix)]
    let root = &root.canonicalize().unwrap();
    let workspace = root.join("linked");
    let common = root.join("common");
    let gitdir = common.join("worktrees/linked");
    for dir in [
        workspace.clone(),
        gitdir.clone(),
        common.join("refs"),
        common.join("objects"),
    ] {
        fs::create_dir_all(dir).unwrap();
    }
    fs::write(
        workspace.join(".git"),
        format!("gitdir: {}\n", gitdir.display()),
    )
    .unwrap();
    fs::write(gitdir.join("HEAD"), "ref: refs/heads/topic\n").unwrap();
    fs::write(gitdir.join("commondir"), "../..\n").unwrap();
    fs::write(common.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    let safe = "[core]\n bare = false # [filter \"no\"]\n[notes]\n text = \"[include]\"\n";
    fs::write(common.join("config"), safe).unwrap();
    assert!(inspect_workspace_git_handoff(&workspace).await.is_ok());
    for (path, body) in [
        (
            gitdir.join("config"),
            "[filter \"custom\"]\n clean = example",
        ),
        (
            common.join("config"),
            "[core][filter \"custom\"]\n clean = example",
        ),
        (
            gitdir.join("config.worktree"),
            "[core] [include]\n path = absent",
        ),
        (
            common.join("config"),
            "[core][includeIf \"gitdir:never\"]\n path = absent",
        ),
        (gitdir.join("config"), "[core]\n fsMonitor = false"),
        (
            gitdir.join("config.worktree"),
            "[diff]\n external = example",
        ),
        (
            common.join("config"),
            "[diff \"test\"]\n textConv = example",
        ),
    ] {
        fs::write(&path, body).unwrap();
        assert!(
            inspect_workspace_git_handoff(&workspace)
                .await
                .is_err_and(|message| message.contains("已跳过交接")),
            "{path:?}: {body}"
        );
        fs::write(&path, safe).unwrap();
    }
    assert!(inspect_workspace_git_handoff(&workspace).await.is_ok());
}
