use std::sync::OnceLock;
use std::time::Duration;

use tauri::State;

use crate::connection::ConnectionMode;
use crate::error::AppError;
use crate::local_subscriptions::{
    discover_local_subscriptions, empty_non_managed_result, LocalSubscriptionPresenceResult,
};
use crate::probe_cache::ProbeCache;
use crate::state::AppState;

const LOCAL_SUBSCRIPTIONS_DISCOVER_TTL: Duration = Duration::from_secs(20);

fn local_subscriptions_cache() -> &'static ProbeCache<LocalSubscriptionPresenceResult> {
    static CACHE: OnceLock<ProbeCache<LocalSubscriptionPresenceResult>> = OnceLock::new();
    CACHE.get_or_init(|| ProbeCache::new(LOCAL_SUBSCRIPTIONS_DISCOVER_TTL))
}

pub fn invalidate_local_subscriptions_cache() {
    local_subscriptions_cache().invalidate_all();
}

/// 仅在受管本地模式（`ConnectionMode::Managed`）下执行零密钥 `stat`-only 本机订阅存在性探测。
/// 在远程连接模式（`Remote`）或外接模式（`Local`）下直接短路返回空结果，不接触本机文件系统。
#[tauri::command]
pub async fn local_subscriptions_discover(
    force_refresh: Option<bool>,
    state: State<'_, AppState>,
) -> Result<LocalSubscriptionPresenceResult, AppError> {
    let connection_mode = state
        .inner
        .lock()
        .map(|inner| inner.connection_mode)
        .unwrap_or(ConnectionMode::Managed);

    if connection_mode != ConnectionMode::Managed {
        return Ok(empty_non_managed_result());
    }

    let force = force_refresh.unwrap_or(false);
    let result = local_subscriptions_cache()
        .get_or_probe("managed", force, || async {
            tokio::task::spawn_blocking(discover_local_subscriptions)
                .await
                .unwrap_or_else(|_| empty_non_managed_result())
        })
        .await;
    Ok(result)
}
