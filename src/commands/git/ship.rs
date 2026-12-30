use super::*;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitSummary {
    sha: String,
    message: String,
    relative_time: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CiChecks {
    status: &'static str,
    passed: u32,
    failed: u32,
    pending: u32,
    failed_items: Vec<FailedItem>,
}

#[derive(Debug, Serialize)]
struct FailedItem {
    name: String,
    detail: String,
}

#[derive(Deserialize)]
struct Check {
    name: String,
    bucket: String,
    state: Option<String>,
    description: Option<String>,
}

fn summarize_checks(raw: &str) -> Option<CiChecks> {
    let checks = serde_json::from_str::<Vec<Check>>(raw).ok()?;
    let mut result = CiChecks {
        status: "none",
        passed: 0,
        failed: 0,
        pending: 0,
        failed_items: Vec::new(),
    };
    for check in checks {
        match check.bucket.as_str() {
            "pass" => result.passed += 1,
            "pending" => result.pending += 1,
            "fail" | "cancel" => {
                result.failed += 1;
                result.failed_items.push(FailedItem {
                    name: check.name,
                    detail: check
                        .description
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| check.state.filter(|s| !s.trim().is_empty()))
                        .unwrap_or(check.bucket),
                });
            }
            "skipping" => {}
            _ => return None,
        }
    }
    result.status = if result.failed > 0 {
        "fail"
    } else if result.pending > 0 {
        "pending"
    } else if result.passed > 0 {
        "pass"
    } else {
        "none"
    };
    Some(result)
}

pub(super) fn run_gh(mut cmd: Command, args: &[&str], timeout: Duration) -> AppResult<String> {
    let action = args.iter().take(2).copied().collect::<Vec<_>>().join(" ");
    cmd.args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1");
    let (out, totals) = process::capture(cmd, timeout, 1024 * 1024)
        .map_err(|err| process::spawn_error("gh", err))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    // gh signals failed and pending checks with codes 1 and 8. Preserve the
    // structured result in these cases, without accepting an API error as CI.
    if out.status.success()
        || (action == "pr checks"
            && matches!(out.status.code(), Some(1 | 8))
            && stdout.trim_start().starts_with('['))
    {
        if totals.bytes != out.stdout.len() {
            return Err(AppError::Git("GitHub 返回的数据过大".into()));
        }
        return Ok(stdout.into_owned());
    }
    let stderr = String::from_utf8_lossy(&out.stderr);
    let detail = stderr.trim();
    if action == "pr checks" && detail.starts_with("no checks reported") {
        return Ok("[]".into());
    }
    // "No PR" is an ordinary empty result, like "no checks" above.
    if action == "pr view" && detail.contains("no pull requests found") {
        return Ok(String::new());
    }
    Err(process::exit_error("gh", out.status.code(), detail))
}

fn relative_time(timestamp: u64, now: u64) -> String {
    // Use duration ranges until 30 days, then the UTC calendar date.
    let elapsed = now.saturating_sub(timestamp);
    match elapsed {
        0..60 => "刚刚".into(),
        60..3_600 => format!("{} 分钟前", elapsed / 60),
        3_600..86_400 => format!("{} 小时前", elapsed / 3_600),
        86_400..2_592_000 => format!("{} 天前", elapsed / 86_400),
        _ => {
            let instant = std::time::UNIX_EPOCH + Duration::from_secs(timestamp);
            crate::process::process_util::utc_timestamp(instant)[..10].to_owned()
        }
    }
}

fn summary(cwd: &Path) -> Option<CommitSummary> {
    let line = run_git(cwd, &["log", "-1", "--format=%H%x00%s%x00%ct"]).ok()?;
    let mut fields = line.trim_end().splitn(3, '\0');
    Some(CommitSummary {
        sha: fields.next()?.to_owned(),
        message: fields.next()?.to_owned(),
        relative_time: relative_time(
            fields.next()?.parse().ok()?,
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()?
                .as_secs(),
        ),
    })
}

pub(super) fn ship_info_impl(repo_path: &str, gh: &Path, budget: Duration) -> ShipInfo {
    let Ok(cwd) = review_root(repo_path) else {
        return ShipInfo::default();
    };
    let branch = run_git_ok(&cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    let branch = (!branch.trim().is_empty()).then(|| branch.trim().to_owned());
    let last_commit_summary = summary(&cwd);
    let ahead_count = if branch.is_some() && last_commit_summary.is_some() {
        run_git(&cwd, &["rev-list", "--count", "@{upstream}..HEAD"])
            .or_else(|_| run_git(&cwd, &["rev-list", "--count", "HEAD", "--not", "--remotes"]))
            .ok()
            .and_then(|n| n.trim().parse().ok())
            .unwrap_or(0)
    } else {
        0
    };
    let mut info = ShipInfo {
        branch,
        last_commit_summary,
        ahead_count,
        ..ShipInfo::default()
    };

    // Authentication, PR lookup and checks share one deadline. No GitHub
    // failure should hide the local branch, commit or unpushed count.
    let start = Instant::now();
    let probe = |args: &[&str]| {
        let timeout = budget
            .checked_sub(start.elapsed())
            .ok_or_else(|| AppError::Git("查询 GitHub 超时".into()))?;
        run_gh(command(gh, &cwd), args, timeout)
    };
    if let Err(error) = probe(&["auth", "status"]) {
        info.gh_error = Some(error.to_string());
        return info;
    }
    info.gh_ready = true;
    match probe(&["pr", "view", "--json", "url,state,number"]) {
        Ok(raw) => {
            info.pr = serde_json::from_str::<PrInfo>(&raw)
                .ok()
                .filter(|pr| !pr.url.is_empty());
        }
        Err(error) => info.gh_error = Some(error.to_string()),
    }
    if let Some(pr) = &info.pr {
        info.ci_checks = probe(&[
            "pr",
            "checks",
            &pr.number.to_string(),
            "--json",
            "name,bucket,state,description",
        ])
        .ok()
        .and_then(|raw| summarize_checks(&raw));
    }
    info
}

#[cfg(test)]
mod tests {
    use super::{relative_time, summarize_checks};
    use pretty_assertions::assert_eq;

    #[test]
    fn commit_time_covers_clock_skew_boundaries_and_older_dates() {
        let then = 1_704_067_200; // 2024-01-01 UTC
        assert_eq!(relative_time(then, then - 1), "刚刚");
        for (seconds, expected) in [
            (59, "刚刚"),
            (60, "1 分钟前"),
            (3599, "59 分钟前"),
            (3_600, "1 小时前"),
            (86399, "23 小时前"),
            (86_400, "1 天前"),
            (30 * 86_400 - 1, "29 天前"),
            (30 * 86_400, "2024-01-01"),
        ] {
            assert_eq!(relative_time(then, then + seconds), expected);
        }
    }

    #[test]
    fn check_details_skip_blank_descriptions_and_states() {
        let checks = summarize_checks(
            r#"[
          {"name":"a","bucket":"fail","description":"reason","state":"FAILURE"},
          {"name":"b","bucket":"fail","description":" ","state":"FAILURE"},
          {"name":"c","bucket":"cancel","description":"","state":"  "},
          {"name":"d","bucket":"fail","state":""}
        ]"#,
        )
        .unwrap();
        let details: Vec<_> = checks
            .failed_items
            .iter()
            .map(|item| item.detail.as_str())
            .collect();
        assert_eq!(details, ["reason", "FAILURE", "cancel", "fail"]);
    }
}
