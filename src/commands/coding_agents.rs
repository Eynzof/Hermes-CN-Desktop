use std::sync::OnceLock;
use std::time::Duration;

use crate::coding_agents::{collect_coding_agents_check, CodingAgentsCheckResult};
use crate::error::AppError;
use crate::probe_cache::ProbeCache;

const CODING_AGENTS_CHECK_TTL: Duration = Duration::from_secs(20);

fn coding_agents_cache() -> &'static ProbeCache<CodingAgentsCheckResult> {
    static CACHE: OnceLock<ProbeCache<CodingAgentsCheckResult>> = OnceLock::new();
    CACHE.get_or_init(|| ProbeCache::new(CODING_AGENTS_CHECK_TTL))
}

pub fn invalidate_coding_agents_cache() {
    coding_agents_cache().invalidate_all();
}

#[tauri::command]
pub async fn coding_agents_check(
    force_refresh: Option<bool>,
) -> Result<CodingAgentsCheckResult, AppError> {
    let force = force_refresh.unwrap_or(false);
    coding_agents_cache()
        .get_or_try_probe("global", force, move || async move {
            tokio::task::spawn_blocking(move || {
                // 与 environment_check 同款：缓存未命中或强制刷新时同步刷新 PATH，
                // 让新装好的 claude/codex 无需重启应用即可被识别。
                let _ = crate::path_resolver::refresh_blocking(
                    crate::path_resolver::SHELL_PROBE_TIMEOUT,
                    force,
                );
                collect_coding_agents_check()
            })
            .await
            .map_err(|err| {
                crate::error::logged_error("检查编程助手时后台任务异常结束，请重试", err)
            })
        })
        .await
        .map_err(AppError::Internal)
}
