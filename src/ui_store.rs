use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::store_atomic::{JsonStore, Load};

const UI_DB_FILE: &str = "desktop-ui.sqlite";
const SCHEMA_VERSION: i64 = 1;
const GLOBAL_TELEMETRY_PREFS_FILE: &str = "desktop-telemetry-prefs.json";
const GLOBAL_TELEMETRY_PREFS_SCHEMA_VERSION: u32 = 1;

pub const TELEMETRY_ENABLED_KEY: &str = "hermes.telemetry-enabled";
pub const HIDE_COMMUNITY_RECOMMENDATIONS_KEY: &str = "hermes.hide-community-recommendations";
pub const DISMISSED_RECOMMENDATIONS_KEY: &str = "hermes.dismissed-recommendations";
pub const GLOBAL_TELEMETRY_KEYS: &[&str] = &[
    TELEMETRY_ENABLED_KEY,
    "hermes.telemetry-monthly-id",
    "hermes.telemetry-last-ping-at",
    "hermes.telemetry-token-usage-last-reported-at",
    "hermes.telemetry-usage-min-allowed-at",
    "hermes.telemetry-device-id",
    HIDE_COMMUNITY_RECOMMENDATIONS_KEY,
    DISMISSED_RECOMMENDATIONS_KEY,
];

pub fn is_global_telemetry_key(key: &str) -> bool {
    GLOBAL_TELEMETRY_KEYS.contains(&key.trim())
}

pub fn global_telemetry_prefs_path() -> PathBuf {
    crate::process::runtime::runtime_root().join(GLOBAL_TELEMETRY_PREFS_FILE)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiStoreSnapshot {
    pub kv: HashMap<String, Value>,
    /// Authoritative profile owner and generation when read through `AppState` (R5 P0).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_generation: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiStoreSetKvInput {
    pub key: String,
    pub value: Value,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiStoreRemoveKvInput {
    pub key: String,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UiTurnStats {
    pub id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    #[serde(default)]
    pub gateway_session_id: Option<String>,
    #[serde(default)]
    pub client_message_id: Option<String>,
    #[serde(default)]
    pub backend_message_id: Option<i64>,
    #[serde(default)]
    pub turn_index: Option<i64>,
    #[serde(default)]
    pub content_hash: Option<String>,
    #[serde(default)]
    pub metadata: Option<Value>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub first_token_at: Option<i64>,
    #[serde(default)]
    pub completed_at: Option<i64>,
    #[serde(default)]
    pub ttft_ms: Option<i64>,
    #[serde(default)]
    pub duration_ms: Option<i64>,
    #[serde(default)]
    pub tokens_input: Option<i64>,
    #[serde(default)]
    pub tokens_output: Option<i64>,
    #[serde(default)]
    pub tokens_total: Option<i64>,
    #[serde(default)]
    pub cache_read: Option<i64>,
    #[serde(default)]
    pub cache_write: Option<i64>,
    #[serde(default)]
    pub reasoning_tokens: Option<i64>,
    #[serde(default)]
    pub context_used: Option<i64>,
    #[serde(default)]
    pub context_max: Option<i64>,
    #[serde(default)]
    pub api_calls: Option<i64>,
    #[serde(default)]
    pub cost_usd: Option<f64>,
    #[serde(default)]
    pub cost_status: Option<String>,
    #[serde(default)]
    pub finish_reason: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub created_at: Option<i64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTurnStatsQuery {
    pub session_id: String,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UiTurnStatsWindowQuery {
    pub since_ms: Option<i64>,
    pub until_ms: Option<i64>,
    pub limit: Option<i64>,
    pub all_profiles: bool,
    pub min_allowed_ms: Option<i64>,
    pub after_id: Option<String>,
    #[serde(default)]
    pub profile: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiEventInput {
    pub id: String,
    pub ts: i64,
    pub event_name: String,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub props: Option<Value>,
    #[serde(default)]
    pub app_version: Option<String>,
}

pub fn db_path(hermes_home: &str) -> PathBuf {
    Path::new(hermes_home).join(UI_DB_FILE)
}

fn sqlite_err(e: rusqlite::Error) -> AppError {
    AppError::Internal("无法读写界面数据库，请检查数据目录和磁盘空间".into()).with_raw(e)
}

fn json_err(e: serde_json::Error) -> AppError {
    AppError::Internal("界面数据格式无效".into()).with_raw(e)
}

#[cfg(unix)]
type FileIdentity = (u64, u64);

#[cfg(not(unix))]
type FileIdentity = u64;

fn file_identity(path: &Path) -> Option<FileIdentity> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() == 0 {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some((meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        // Use created timestamp (or 1 if unsupported) so a deleted/recreated file re-runs init.
        let created = meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(1);
        Some(created)
    }
}

fn initialized_dbs() -> &'static Mutex<HashMap<PathBuf, FileIdentity>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, FileIdentity>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_db_initialized(path: &Path) -> bool {
    let Some(id) = file_identity(path) else {
        return false;
    };
    initialized_dbs()
        .lock()
        .ok()
        .is_some_and(|map| map.get(path) == Some(&id))
}

fn mark_db_initialized(path: &Path) {
    let Some(id) = file_identity(path) else {
        return;
    };
    if let Ok(mut map) = initialized_dbs().lock() {
        if map.len() > 64 {
            map.clear();
        }
        map.insert(path.to_path_buf(), id);
    }
}

struct PooledConn {
    identity: FileIdentity,
    conn: Connection,
}

fn conn_pool() -> &'static Mutex<HashMap<PathBuf, PooledConn>> {
    static POOL: OnceLock<Mutex<HashMap<PathBuf, PooledConn>>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn open_connection(path: &Path) -> AppResult<Connection> {
    let already_init = is_db_initialized(path);
    if !already_init {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
    }
    let conn = Connection::open(path).map_err(sqlite_err)?;
    conn.pragma_update(None, "busy_timeout", 5000)
        .map_err(sqlite_err)?;
    if !already_init {
        conn.pragma_update(None, "journal_mode", "WAL")
            .map_err(sqlite_err)?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(sqlite_err)?;
        init_schema(&conn)?;
        mark_db_initialized(path);
    } else {
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(sqlite_err)?;
    }
    Ok(conn)
}

fn with_conn<T, F>(hermes_home: &str, f: F) -> AppResult<T>
where
    F: FnOnce(&Connection) -> AppResult<T>,
{
    let path = db_path(hermes_home);
    let mut pool = conn_pool()
        .lock()
        .map_err(|_| AppError::StateLockPoisoned)?;
    let current_id = file_identity(&path);
    let reusable = match (pool.get(&path), current_id) {
        (Some(entry), Some(id)) => entry.identity == id,
        _ => false,
    };
    if !reusable {
        pool.remove(&path);
        if pool.len() >= 16 {
            pool.clear();
        }
        let conn = open_connection(&path)?;
        if let Some(id) = file_identity(&path) {
            pool.insert(path.clone(), PooledConn { identity: id, conn });
        } else {
            return f(&conn);
        }
    }
    let entry = pool
        .get(&path)
        .ok_or_else(|| AppError::Internal("界面数据库连接不可用，请重启应用".into()))?;
    f(&entry.conn)
}

fn init_schema(conn: &Connection) -> AppResult<()> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS ui_schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS ui_kv (
            key TEXT PRIMARY KEY,
            value_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS session_ui_state (
            session_id TEXT PRIMARY KEY,
            title_override TEXT,
            archived INTEGER NOT NULL DEFAULT 0,
            pinned INTEGER NOT NULL DEFAULT 0,
            tags_json TEXT,
            workspace_path TEXT,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS turn_stats (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            gateway_session_id TEXT,
            client_message_id TEXT,
            backend_message_id INTEGER,
            turn_index INTEGER,
            content_hash TEXT,
            metadata_json TEXT,
            model TEXT,
            provider TEXT,
            started_at INTEGER,
            first_token_at INTEGER,
            completed_at INTEGER,
            ttft_ms INTEGER,
            duration_ms INTEGER,
            tokens_input INTEGER,
            tokens_output INTEGER,
            tokens_total INTEGER,
            cache_read INTEGER,
            cache_write INTEGER,
            reasoning_tokens INTEGER,
            context_used INTEGER,
            context_max INTEGER,
            api_calls INTEGER,
            cost_usd REAL,
            cost_status TEXT,
            finish_reason TEXT,
            status TEXT,
            created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_turn_stats_session ON turn_stats(session_id, completed_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_turn_stats_gw_session ON turn_stats(gateway_session_id, completed_at, created_at);
        CREATE INDEX IF NOT EXISTS idx_turn_stats_hash ON turn_stats(session_id, content_hash);

        CREATE TABLE IF NOT EXISTS ui_events (
            id TEXT PRIMARY KEY,
            ts INTEGER NOT NULL,
            session_id TEXT,
            event_name TEXT NOT NULL,
            source TEXT,
            props_json TEXT,
            app_version TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_ui_events_ts ON ui_events(ts);
        CREATE INDEX IF NOT EXISTS idx_ui_events_name ON ui_events(event_name, ts);
        ",
    )
    .map_err(sqlite_err)?;

    conn.execute(
        "INSERT OR IGNORE INTO ui_schema_migrations(version, applied_at) VALUES(?, strftime('%s','now') * 1000)",
        params![SCHEMA_VERSION],
    )
    .map_err(sqlite_err)?;
    Ok(())
}

fn clean_key(key: &str) -> AppResult<String> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::InvalidRequest("界面设置名称不能为空".into()));
    }
    if key.len() > 256 {
        return Err(AppError::InvalidRequest("界面设置名称过长".into()));
    }
    Ok(key.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn snapshot(hermes_home: &str) -> AppResult<UiStoreSnapshot> {
    with_conn(hermes_home, |conn| {
        let mut stmt = conn
            .prepare("SELECT key, value_json FROM ui_kv ORDER BY key")
            .map_err(sqlite_err)?;
        let rows = stmt
            .query_map([], |row| {
                let key: String = row.get(0)?;
                let raw: String = row.get(1)?;
                Ok((key, raw))
            })
            .map_err(sqlite_err)?;

        let mut kv = HashMap::new();
        for row in rows {
            let (key, raw) = row.map_err(sqlite_err)?;
            if let Ok(value) = serde_json::from_str::<Value>(&raw) {
                kv.insert(key, value);
            }
        }
        Ok(UiStoreSnapshot {
            kv,
            profile: None,
            profile_generation: None,
        })
    })
}

pub fn set_kv(hermes_home: &str, input: UiStoreSetKvInput) -> AppResult<()> {
    let key = clean_key(&input.key)?;
    let raw = serde_json::to_string(&input.value).map_err(json_err)?;
    with_conn(hermes_home, |conn| {
        conn.execute(
            "INSERT INTO ui_kv(key, value_json, updated_at)
             VALUES(?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at",
            params![key, raw, now_ms()],
        )
        .map_err(sqlite_err)?;
        Ok(())
    })
}

pub fn remove_kv(hermes_home: &str, input: UiStoreRemoveKvInput) -> AppResult<()> {
    let key = clean_key(&input.key)?;
    with_conn(hermes_home, |conn| {
        conn.execute("DELETE FROM ui_kv WHERE key = ?", params![key])
            .map_err(sqlite_err)?;
        Ok(())
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GlobalTelemetryPrefsFile {
    schema_version: u32,
    kv: HashMap<String, Value>,
}

type GlobalPrefsStore = JsonStore<GlobalTelemetryPrefsFile>;

fn global_prefs_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn global_prefs_store(path: &Path) -> GlobalPrefsStore {
    JsonStore::new(path).with_validator(|prefs: &GlobalTelemetryPrefsFile| {
        prefs.schema_version == GLOBAL_TELEMETRY_PREFS_SCHEMA_VERSION
            && prefs
                .kv
                .get(TELEMETRY_ENABLED_KEY)
                .is_none_or(Value::is_boolean)
            && prefs
                .kv
                .get(HIDE_COMMUNITY_RECOMMENDATIONS_KEY)
                .is_none_or(Value::is_boolean)
    })
}

// None is first migration only. A surviving mirror with no primary means
// reset: never resurrect a previous identifier from the mirror or SQLite.
fn read_global_telemetry_prefs(
    store: &mut GlobalPrefsStore,
) -> AppResult<Option<HashMap<String, Value>>> {
    match store.heal_with_repair(|prefs| {
        // The mirror may predate an opt-out. Never restore consent, even
        // transiently (another process could read the repaired primary).
        prefs
            .kv
            .insert(TELEMETRY_ENABLED_KEY.into(), Value::Bool(false));
    })? {
        Load::Missing if !store.has_mirror()? => Ok(None),
        Load::Missing => Ok(Some(HashMap::new())),
        Load::Healthy(mut prefs) | Load::Restored(mut prefs) => {
            prefs.kv.retain(|k, _| is_global_telemetry_key(k));
            Ok(Some(prefs.kv))
        }
    }
}

fn write_global_telemetry_prefs(
    store: &mut GlobalPrefsStore,
    kv: &HashMap<String, Value>,
) -> AppResult<()> {
    store.save_json_atomic_with_good(&GlobalTelemetryPrefsFile {
        schema_version: GLOBAL_TELEMETRY_PREFS_SCHEMA_VERSION,
        kv: kv.clone(),
    })?;
    Ok(())
}

fn strip_global_telemetry_keys(kv: &mut HashMap<String, Value>) {
    for key in GLOBAL_TELEMETRY_KEYS {
        kv.remove(*key);
    }
}

fn extract_legacy_telemetry_kv(hermes_home: &str) -> HashMap<String, Value> {
    if hermes_home.trim().is_empty() || !db_path(hermes_home).is_file() {
        return HashMap::new();
    }
    let mut out = HashMap::new();
    for key in GLOBAL_TELEMETRY_KEYS {
        if let Ok(Some(value)) = kv_value(hermes_home, key) {
            out.insert((*key).to_string(), value);
        }
    }
    out
}

fn is_explicit_telemetry_off(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Bool(false)))
}

/// Snapshot the active profile's `desktop-ui.sqlite` KV store and overlay
/// cross-profile telemetry preferences from `prefs_path`.
///
/// - When `prefs_path` exists and parses cleanly, all `GLOBAL_TELEMETRY_KEYS`
///   come strictly from `prefs_path` so switching to a fresh profile never
///   silently re-enables telemetry.
/// - When `prefs_path` exists but is unreadable/corrupt, fails closed by
///   forcing `hermes.telemetry-enabled = false`.
/// - On first upgrade (no primary or mirror), migrates any legacy
///   telemetry keys from the active and base profiles conservatively (any
///   explicit `false` wins).
pub fn snapshot_with_global_prefs(
    hermes_home: &str,
    hermes_home_base: Option<&str>,
    prefs_path: &Path,
) -> AppResult<UiStoreSnapshot> {
    let mut snap = snapshot(hermes_home)?;
    let _guard = global_prefs_lock()
        .lock()
        .map_err(|_| AppError::StateLockPoisoned)?;

    let mut store = global_prefs_store(prefs_path);
    match read_global_telemetry_prefs(&mut store) {
        Ok(Some(global_kv)) => {
            strip_global_telemetry_keys(&mut snap.kv);
            snap.kv.extend(global_kv);
        }
        Err(err) => {
            log::warn!("Failed to read global telemetry prefs (fail-closed): {err}");
            strip_global_telemetry_keys(&mut snap.kv);
            snap.kv
                .insert(TELEMETRY_ENABLED_KEY.to_string(), Value::Bool(false));
        }
        Ok(None) => {
            let active_legacy: HashMap<String, Value> = GLOBAL_TELEMETRY_KEYS
                .iter()
                .filter_map(|key| {
                    snap.kv
                        .get(*key)
                        .cloned()
                        .map(|val| ((*key).to_string(), val))
                })
                .collect();
            let base_legacy = hermes_home_base
                .map(str::trim)
                .filter(|base| !base.is_empty() && *base != hermes_home)
                .map(extract_legacy_telemetry_kv)
                .unwrap_or_default();

            if !active_legacy.is_empty() || !base_legacy.is_empty() {
                let any_off = is_explicit_telemetry_off(active_legacy.get(TELEMETRY_ENABLED_KEY))
                    || is_explicit_telemetry_off(base_legacy.get(TELEMETRY_ENABLED_KEY));
                let any_hide_recs = matches!(
                    active_legacy.get(HIDE_COMMUNITY_RECOMMENDATIONS_KEY),
                    Some(Value::Bool(true))
                ) || matches!(
                    base_legacy.get(HIDE_COMMUNITY_RECOMMENDATIONS_KEY),
                    Some(Value::Bool(true))
                );
                let mut merged = base_legacy;
                merged.extend(active_legacy);
                if any_off {
                    merged.insert(TELEMETRY_ENABLED_KEY.to_string(), Value::Bool(false));
                }
                if any_hide_recs {
                    merged.insert(
                        HIDE_COMMUNITY_RECOMMENDATIONS_KEY.to_string(),
                        Value::Bool(true),
                    );
                }
                if let Err(err) = write_global_telemetry_prefs(&mut store, &merged) {
                    log::warn!(
                        "Failed to persist migrated global telemetry prefs to {}: {err}",
                        prefs_path.display()
                    );
                }
                strip_global_telemetry_keys(&mut snap.kv);
                snap.kv.extend(merged);
            }
        }
    }

    Ok(snap)
}

/// Persist a UI KV entry, routing `GLOBAL_TELEMETRY_KEYS` into the cross-profile
/// global prefs file instead of the per-profile SQLite store.
pub fn set_kv_with_global_prefs(
    hermes_home: &str,
    prefs_path: &Path,
    input: UiStoreSetKvInput,
) -> AppResult<()> {
    let key = clean_key(&input.key)?;
    if !is_global_telemetry_key(&key) {
        return set_kv(hermes_home, input);
    }

    let _guard = global_prefs_lock()
        .lock()
        .map_err(|_| AppError::StateLockPoisoned)?;
    let mut store = global_prefs_store(prefs_path);
    let mut map = read_global_telemetry_prefs(&mut store)?
        .unwrap_or_else(|| extract_legacy_telemetry_kv(hermes_home));
    map.insert(key, input.value);
    write_global_telemetry_prefs(&mut store, &map)
}

/// Remove a UI KV entry, routing `GLOBAL_TELEMETRY_KEYS` into the cross-profile
/// global prefs file (and clearing any stale legacy row in the profile SQLite).
pub fn remove_kv_with_global_prefs(
    hermes_home: &str,
    prefs_path: &Path,
    input: UiStoreRemoveKvInput,
) -> AppResult<()> {
    let key = clean_key(&input.key)?;
    if !is_global_telemetry_key(&key) {
        return remove_kv(hermes_home, input);
    }

    let _guard = global_prefs_lock()
        .lock()
        .map_err(|_| AppError::StateLockPoisoned)?;
    let mut store = global_prefs_store(prefs_path);
    let global = read_global_telemetry_prefs(&mut store)?;
    let migrating = global.is_none();
    let mut map = global.unwrap_or_else(|| extract_legacy_telemetry_kv(hermes_home));
    if map.remove(&key).is_some() && !(migrating && map.is_empty()) {
        write_global_telemetry_prefs(&mut store, &map)?;
    }
    if !hermes_home.trim().is_empty() && db_path(hermes_home).is_file() {
        let _ = remove_kv(hermes_home, UiStoreRemoveKvInput { key, profile: None });
    }
    Ok(())
}

pub fn set_session_archived(hermes_home: &str, session_id: &str, archived: bool) -> AppResult<()> {
    let session_id = session_id.trim();
    if session_id.is_empty() {
        return Err(AppError::InvalidRequest("会话编号不能为空".into()));
    }
    with_conn(hermes_home, |conn| {
        conn.execute(
            "INSERT INTO session_ui_state(session_id, archived, updated_at)
             VALUES(?, ?, ?)
             ON CONFLICT(session_id) DO UPDATE SET archived=excluded.archived, updated_at=excluded.updated_at",
            params![session_id, if archived { 1 } else { 0 }, now_ms()],
        )
        .map_err(sqlite_err)?;
        Ok(())
    })
}

pub fn read_archived_session_ids(hermes_home: &str) -> HashSet<String> {
    with_conn(hermes_home, |conn| {
        let mut stmt = conn
            .prepare("SELECT session_id FROM session_ui_state WHERE archived = 1")
            .map_err(sqlite_err)?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(sqlite_err)?;
        Ok(rows.filter_map(Result::ok).collect())
    })
    .unwrap_or_default()
}

pub fn record_turn_stats(hermes_home: &str, mut stat: UiTurnStats) -> AppResult<()> {
    if stat.id.trim().is_empty() {
        return Err(AppError::InvalidRequest("缺少对话统计编号".into()));
    }
    if stat.session_id.trim().is_empty() {
        return Err(AppError::InvalidRequest("缺少对话统计的会话编号".into()));
    }
    let has_usage = stat
        .metadata
        .as_ref()
        .and_then(|m| m.get("turnUsage"))
        .and_then(Value::as_object)
        .is_some_and(|usage| {
            !usage.is_empty()
                && (stat.tokens_total.is_some()
                    || stat.tokens_input.is_some()
                    || stat.tokens_output.is_some()
                    || usage.values().any(Value::is_number))
        });
    let metadata_json = match &stat.metadata {
        Some(value) => Some(serde_json::to_string(value).map_err(json_err)?),
        None => None,
    };
    with_conn(hermes_home, |conn| {
        // Stamp admission under the writer lock so late completions enter the next window.
        stat.created_at.get_or_insert_with(now_ms);
        conn.execute(
            "INSERT INTO turn_stats(
            id, session_id, gateway_session_id, client_message_id, backend_message_id,
            turn_index, content_hash, metadata_json, model, provider, started_at,
            first_token_at, completed_at, ttft_ms, duration_ms, tokens_input,
            tokens_output, tokens_total, cache_read, cache_write, reasoning_tokens,
            context_used, context_max, api_calls, cost_usd, cost_status,
            finish_reason, status, created_at
         ) VALUES(
            ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         )
         ON CONFLICT(id) DO UPDATE SET
            session_id=excluded.session_id,
            gateway_session_id=excluded.gateway_session_id,
            client_message_id=excluded.client_message_id,
            backend_message_id=excluded.backend_message_id,
            turn_index=excluded.turn_index,
            content_hash=excluded.content_hash,
            metadata_json=excluded.metadata_json,
            model=excluded.model,
            provider=excluded.provider,
            started_at=excluded.started_at,
            first_token_at=excluded.first_token_at,
            completed_at=CASE WHEN json_type(turn_stats.metadata_json, '$.turnUsage') = 'object'
                              THEN turn_stats.completed_at ELSE excluded.completed_at END,
            ttft_ms=excluded.ttft_ms,
            duration_ms=excluded.duration_ms,
            tokens_input=excluded.tokens_input,
            tokens_output=excluded.tokens_output,
            tokens_total=excluded.tokens_total,
            cache_read=excluded.cache_read,
            cache_write=excluded.cache_write,
            reasoning_tokens=excluded.reasoning_tokens,
            context_used=excluded.context_used,
            context_max=excluded.context_max,
            api_calls=excluded.api_calls,
            cost_usd=excluded.cost_usd,
            cost_status=excluded.cost_status,
            finish_reason=excluded.finish_reason,
            status=excluded.status,
            created_at=CASE WHEN json_type(turn_stats.metadata_json, '$.turnUsage') = 'object'
                            THEN turn_stats.created_at ELSE excluded.created_at END
         WHERE ? OR json_type(turn_stats.metadata_json, '$.turnUsage') IS NOT 'object'
                 OR json_extract(turn_stats.metadata_json, '$.turnUsage') = '{}'",
            params![
                stat.id,
                stat.session_id,
                stat.gateway_session_id,
                stat.client_message_id,
                stat.backend_message_id,
                stat.turn_index,
                stat.content_hash,
                metadata_json,
                stat.model,
                stat.provider,
                stat.started_at,
                stat.first_token_at,
                stat.completed_at,
                stat.ttft_ms,
                stat.duration_ms,
                stat.tokens_input,
                stat.tokens_output,
                stat.tokens_total,
                stat.cache_read,
                stat.cache_write,
                stat.reasoning_tokens,
                stat.context_used,
                stat.context_max,
                stat.api_calls,
                stat.cost_usd,
                stat.cost_status,
                stat.finish_reason,
                stat.status,
                stat.created_at,
                has_usage,
            ],
        )
        .map_err(sqlite_err)?;
        Ok(())
    })
}

fn row_to_turn_stats(row: &rusqlite::Row<'_>) -> rusqlite::Result<UiTurnStats> {
    let metadata_raw: Option<String> = row.get("metadata_json")?;
    let metadata = metadata_raw
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
    Ok(UiTurnStats {
        id: row.get("id")?,
        session_id: row.get("session_id")?,
        profile: None,
        gateway_session_id: row.get("gateway_session_id")?,
        client_message_id: row.get("client_message_id")?,
        backend_message_id: row.get("backend_message_id")?,
        turn_index: row.get("turn_index")?,
        content_hash: row.get("content_hash")?,
        metadata,
        model: row.get("model")?,
        provider: row.get("provider")?,
        started_at: row.get("started_at")?,
        first_token_at: row.get("first_token_at")?,
        completed_at: row.get("completed_at")?,
        ttft_ms: row.get("ttft_ms")?,
        duration_ms: row.get("duration_ms")?,
        tokens_input: row.get("tokens_input")?,
        tokens_output: row.get("tokens_output")?,
        tokens_total: row.get("tokens_total")?,
        cache_read: row.get("cache_read")?,
        cache_write: row.get("cache_write")?,
        reasoning_tokens: row.get("reasoning_tokens")?,
        context_used: row.get("context_used")?,
        context_max: row.get("context_max")?,
        api_calls: row.get("api_calls")?,
        cost_usd: row.get("cost_usd")?,
        cost_status: row.get("cost_status")?,
        finish_reason: row.get("finish_reason")?,
        status: row.get("status")?,
        created_at: row.get("created_at")?,
    })
}

pub fn get_turn_stats(hermes_home: &str, session_id: &str) -> AppResult<Vec<UiTurnStats>> {
    with_conn(hermes_home, |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT * FROM turn_stats
                 WHERE session_id = ? OR gateway_session_id = ?
                 ORDER BY COALESCE(completed_at, created_at), created_at, id",
            )
            .map_err(sqlite_err)?;
        let rows = stmt
            .query_map(params![session_id, session_id], row_to_turn_stats)
            .map_err(sqlite_err)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(sqlite_err)?);
        }
        Ok(out)
    })
}

pub fn get_turn_stats_window(
    hermes_home: &str,
    since_ms: Option<i64>,
    limit: Option<i64>,
) -> AppResult<Vec<UiTurnStats>> {
    get_turn_stats_between(hermes_home, since_ms, None, limit)
}

pub(crate) fn get_turn_stats_between(
    hermes_home: &str,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
    limit: Option<i64>,
) -> AppResult<Vec<UiTurnStats>> {
    with_conn(hermes_home, |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT * FROM turn_stats
             WHERE (?1 IS NULL OR COALESCE(completed_at, created_at) >= ?1)
               AND (?2 IS NULL OR COALESCE(completed_at, created_at) < ?2)
             ORDER BY COALESCE(completed_at, created_at) DESC, created_at DESC, id DESC
             LIMIT ?3",
            )
            .map_err(sqlite_err)?;
        let rows = stmt
            .query_map(
                params![since_ms, until_ms, limit.unwrap_or(5_000).clamp(1, 20_000)],
                row_to_turn_stats,
            )
            .map_err(sqlite_err)?;
        rows.collect::<Result<_, _>>().map_err(sqlite_err)
    })
}

fn existing_file_type(path: &Path) -> AppResult<Option<fs::FileType>> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta.file_type())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}

// Only return fields needed for local deduplication and aggregation. Keep full
// message metadata, routes and hashes out of the cross-profile IPC.
fn telemetry_stat(row: &rusqlite::Row<'_>) -> rusqlite::Result<UiTurnStats> {
    let scope: Option<String> = row.get("scope")?;
    Ok(UiTurnStats {
        id: row.get("id")?,
        metadata: Some(serde_json::json!({"turnUsage":{"scope":scope}})),
        model: row.get("model")?,
        provider: row.get("provider")?,
        tokens_input: row.get("tokens_input")?,
        tokens_output: row.get("tokens_output")?,
        tokens_total: row.get("tokens_total")?,
        cache_read: row.get("cache_read")?,
        cache_write: row.get("cache_write")?,
        reasoning_tokens: row.get("reasoning_tokens")?,
        api_calls: row.get("api_calls")?,
        finish_reason: row.get("finish_reason")?,
        status: row.get("status")?,
        ..Default::default()
    })
}

/// Read a page by immutable id. Lock and I/O failures abort the batch so the
/// shared watermark can retry. A broken secondary database is isolated.
pub(crate) fn telemetry_turn_stats_window(
    home: &str,
    include_named: bool,
    query: &UiTurnStatsWindowQuery,
) -> AppResult<Vec<UiTurnStats>> {
    if home.trim().is_empty() {
        return Err(AppError::InvalidRequest(
            "找不到统计数据所在的档案目录".into(),
        ));
    }
    // Wait for writers already stamped before the renderer captured until_ms.
    // Later writes get a fresh created_at under this same lock.
    drop(
        conn_pool()
            .lock()
            .map_err(|_| AppError::StateLockPoisoned)?,
    );
    // Resolve the trusted root once (macOS /var itself is a symlink). Never
    // resolve a profile or database symlink below this root.
    let root = fs::canonicalize(home)?;
    let mut paths = vec![root.join(UI_DB_FILE)];
    let profiles = root.join("profiles");
    if include_named && existing_file_type(&profiles)?.is_some_and(|ty| ty.is_dir()) {
        for entry in fs::read_dir(profiles)? {
            let entry = entry?;
            if entry.file_type()?.is_dir()
                && entry
                    .file_name()
                    .to_str()
                    .is_some_and(crate::profile_name::is_valid_profile_name)
                && !crate::profile_name::profile_is_tombstoned(&entry.path())
            {
                paths.push(entry.path().join(UI_DB_FILE));
            }
        }
        paths[1..].sort();
    }

    let limit = query.limit.unwrap_or(5_000).clamp(1, 20_000);
    let mut page = BTreeMap::new();
    for (index, path) in paths.into_iter().enumerate() {
        if !existing_file_type(&path)?.is_some_and(|ty| ty.is_file()) {
            continue;
        }
        let result = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .and_then(|conn| read_telemetry_page(&conn, query, limit));
        let rows = match result {
            Ok(Some(rows)) => rows,
            Ok(None) if index > 0 => {
                log::warn!("Skipping secondary telemetry database without turn_stats");
                continue;
            }
            Err(error) if index > 0 && corrupt_telemetry_database(&error) => {
                log::warn!("Skipping corrupt secondary telemetry database");
                continue;
            }
            Ok(None) => return Err(AppError::Internal("主数据库中没有对话统计记录".into())),
            Err(error) => return Err(sqlite_err(error)),
        };
        // Prefer the default, then lexical profile order. At most one page
        // per database is needed to compute the first N unique ids globally.
        for row in rows {
            page.entry(row.id.clone()).or_insert(row);
            if page.len() > limit as usize {
                page.pop_last();
            }
        }
    }
    Ok(page.into_values().collect())
}

fn corrupt_telemetry_database(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    )
}

// Collect a profile before merging it. A failure halfway through a corrupt
// database must not leave a partial profile in the outgoing page.
fn read_telemetry_page(
    conn: &Connection,
    query: &UiTurnStatsWindowQuery,
    limit: i64,
) -> rusqlite::Result<Option<Vec<UiTurnStats>>> {
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let has_table: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='turn_stats')",
        [],
        |row| row.get(0),
    )?;
    if !has_table {
        return Ok(None);
    }
    // Admission may lag completion. The consent floor always applies to
    // completion itself, even if a disabled-period row reaches SQLite late.
    let mut stmt = conn.prepare(
        "SELECT id, COALESCE(model, json_extract(metadata_json, '$.turnUsage.model')) AS model,
                COALESCE(provider, json_extract(metadata_json, '$.turnUsage.provider')) AS provider,
                json_extract(metadata_json, '$.turnUsage.scope') AS scope,
                tokens_input, tokens_output, tokens_total, cache_read, cache_write,
                reasoning_tokens, api_calls, finish_reason, status
         FROM turn_stats
         WHERE id > ?1
           AND COALESCE(completed_at, created_at) >= ?2
           AND MAX(COALESCE(completed_at, created_at), created_at) >= ?3
           AND MAX(COALESCE(completed_at, created_at), created_at) < ?4
           AND json_valid(metadata_json)
           AND json_type(metadata_json, '$.turnUsage') = 'object'
           AND json_extract(metadata_json, '$.turnUsage') <> '{}'
         ORDER BY id LIMIT ?5",
    )?;
    let rows = stmt.query_map(
        params![
            query.after_id.as_deref().unwrap_or(""),
            query.min_allowed_ms.unwrap_or(i64::MIN),
            query.since_ms.unwrap_or(i64::MIN),
            query.until_ms.unwrap_or(i64::MAX),
            limit,
        ],
        telemetry_stat,
    )?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map(Some)
}

pub fn record_event(hermes_home: &str, input: UiEventInput) -> AppResult<()> {
    if input.id.trim().is_empty() || input.event_name.trim().is_empty() {
        return Err(AppError::InvalidRequest(
            "界面事件编号和名称不能为空".into(),
        ));
    }
    let props_json = match &input.props {
        Some(value) => Some(serde_json::to_string(value).map_err(json_err)?),
        None => None,
    };
    with_conn(hermes_home, |conn| {
        conn.execute(
            "INSERT OR REPLACE INTO ui_events(id, ts, session_id, event_name, source, props_json, app_version)
             VALUES(?, ?, ?, ?, ?, ?, ?)",
            params![
                input.id,
                input.ts,
                input.session_id,
                input.event_name,
                input.source,
                props_json,
                input.app_version,
            ],
        )
        .map_err(sqlite_err)?;
        Ok(())
    })
}

pub fn kv_value(hermes_home: &str, key: &str) -> AppResult<Option<Value>> {
    let key = clean_key(key)?;
    with_conn(hermes_home, |conn| {
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM ui_kv WHERE key = ?",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(sqlite_err)?;
        raw.map(|value| serde_json::from_str::<Value>(&value).map_err(json_err))
            .transpose()
    })
}

/// UI-store KV key holding the desktop "YOLO mode" preference, scoped to the
/// active profile's HERMES_HOME. When truthy, the desktop launches the managed
/// runtime with `HERMES_YOLO_MODE=1`, which makes the backend auto-approve
/// dangerous-command prompts (equivalent to the `--yolo` CLI flag).
pub const YOLO_MODE_KEY: &str = "desktop.yoloMode";

fn value_is_truthy(value: &Value) -> bool {
    match value {
        Value::Bool(b) => *b,
        // Accept both integer (1) and float (1.0) JSON numbers; legacy or
        // hand-edited values may be either.
        Value::Number(n) => n.as_f64().map(|v| v != 0.0).unwrap_or(false),
        Value::String(s) => crate::util::str_is_truthy(s),
        _ => false,
    }
}

/// Read the persisted desktop YOLO-mode preference for `hermes_home`.
///
/// Returns `false` when the key is unset or on any read error — YOLO mode must
/// never be enabled by accident, so we fail closed.
pub fn yolo_mode_enabled(hermes_home: &str) -> bool {
    match kv_value(hermes_home, YOLO_MODE_KEY) {
        Ok(Some(value)) => value_is_truthy(&value),
        _ => false,
    }
}

/// Read the persisted desktop YOLO-mode preference for `hermes_home` as an
/// explicit tri-state.
///
/// `None` means the user has never set it — the inherited `HERMES_YOLO_MODE`
/// env var may still act as a default. `Some(false)` is an authoritative "off"
/// that overrides any inherited env flag; `Some(true)` is an explicit "on".
/// Read errors fail closed to `None` (no persisted opinion).
pub fn yolo_mode_preference(hermes_home: &str) -> Option<bool> {
    match kv_value(hermes_home, YOLO_MODE_KEY) {
        Ok(Some(value)) => Some(value_is_truthy(&value)),
        _ => None,
    }
}

/// Persist the desktop YOLO-mode preference for `hermes_home`.
pub fn set_yolo_mode(hermes_home: &str, enabled: bool) -> AppResult<()> {
    set_kv(
        hermes_home,
        UiStoreSetKvInput {
            key: YOLO_MODE_KEY.to_string(),
            value: Value::Bool(enabled),
            profile: None,
        },
    )
}

/// UI-store KV key holding the artifact preview sandbox pure-offline flag.
/// When true, the loopback sandbox CSP strips all external static CDN origins.
pub const ARTIFACT_SANDBOX_OFFLINE_KEY: &str = "artifact_sandbox_offline";

/// Read the persisted artifact preview sandbox pure-offline flag for
/// `hermes_home`. Defaults to `false` when unset or on any read error.
pub fn artifact_sandbox_offline(hermes_home: &str) -> bool {
    if hermes_home.trim().is_empty() {
        return false;
    }
    match kv_value(hermes_home, ARTIFACT_SANDBOX_OFFLINE_KEY) {
        Ok(Some(value)) => value_is_truthy(&value),
        _ => false,
    }
}

/// Persist the artifact preview sandbox pure-offline flag for `hermes_home`.
pub fn set_artifact_sandbox_offline(hermes_home: &str, offline: bool) -> AppResult<()> {
    set_kv(
        hermes_home,
        UiStoreSetKvInput {
            key: ARTIFACT_SANDBOX_OFFLINE_KEY.to_string(),
            value: Value::Bool(offline),
            profile: None,
        },
    )
}

/// Flush and truncate the SQLite WAL journal of `desktop-ui.sqlite` on app exit
/// so that unclean/fast Windows shutdowns never leave unmerged WAL frames behind.
/// No-ops if `hermes_home` is empty or the database file does not exist yet.
pub fn checkpoint_wal(hermes_home: &str) {
    if hermes_home.trim().is_empty() {
        return;
    }
    let path = db_path(hermes_home);
    if let Ok(mut pool) = conn_pool().lock() {
        pool.remove(&path);
    }
    if !path.is_file() {
        return;
    }
    let conn = match Connection::open(&path) {
        Ok(conn) => conn,
        Err(err) => {
            log::debug!("Skipping desktop-ui.sqlite WAL checkpoint (open failed): {err}");
            return;
        }
    };
    let _ = conn.pragma_update(None, "busy_timeout", 800);
    if let Err(err) = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);") {
        log::debug!("desktop-ui.sqlite WAL checkpoint failed: {err}");
    } else {
        log::info!("desktop-ui.sqlite WAL checkpoint(TRUNCATE) completed");
    }
}

// A separate FULL-synchronous database survives profile swaps and home restores.
// Each step compares the version observed by the sender, so a late receipt cannot
// resurrect a settled operation or roll back a committed rewind.
const OUTBOX_FILE: &str = "desktop-outbox.sqlite";
const OUTBOX_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1_000;

#[derive(Debug, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum OutboxOperation {
    List,
    Put {
        envelope: Value,
    },
    Remove {
        owner_key: String,
        submission_id: String,
        version: i64,
    },
}

pub fn desktop_outbox(operation: OutboxOperation) -> AppResult<Vec<Value>> {
    outbox_transaction(
        &crate::process::runtime::runtime_root(),
        operation,
        now_ms(),
    )
}

fn outbox_transaction(root: &Path, operation: OutboxOperation, now: i64) -> AppResult<Vec<Value>> {
    fs::create_dir_all(root)
        .map_err(|e| AppError::Internal("无法创建数据目录".into()).with_raw(e))?;
    let mut db = Connection::open(root.join(OUTBOX_FILE)).map_err(sqlite_err)?;
    db.execute_batch(
        "PRAGMA busy_timeout=5000;
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS desktop_outbox (
            owner_key TEXT NOT NULL, submission_id TEXT NOT NULL,
            version INTEGER NOT NULL, expires_at INTEGER NOT NULL, envelope TEXT NOT NULL,
            PRIMARY KEY(owner_key,submission_id)
        );",
    )
    .map_err(sqlite_err)?;
    // Probe outside the transaction so concurrent readers never have to
    // upgrade a shared SQLite lock to a write lock during TTL cleanup.
    let write = !matches!(operation, OutboxOperation::List)
        || db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM desktop_outbox WHERE expires_at <= ?1)",
                [now],
                |row| row.get::<_, bool>(0),
            )
            .map_err(sqlite_err)?;
    let tx = if write {
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(sqlite_err)?;
        tx.execute("DELETE FROM desktop_outbox WHERE expires_at <= ?1", [now])
            .map_err(sqlite_err)?;
        tx
    } else {
        db.transaction().map_err(sqlite_err)?
    };
    let mut rows = Vec::new();
    match operation {
        OutboxOperation::List => {
            let mut stmt = tx
                .prepare("SELECT envelope FROM desktop_outbox WHERE expires_at > ?1 ORDER BY rowid")
                .map_err(sqlite_err)?;
            for raw in stmt
                .query_map([now], |r| r.get::<_, String>(0))
                .map_err(sqlite_err)?
            {
                rows.push(serde_json::from_str(&raw.map_err(sqlite_err)?).map_err(json_err)?);
            }
        }
        OutboxOperation::Put { envelope } => {
            let invalid = || AppError::Internal("待发送消息格式无效".into());
            let key = |name: &str| {
                envelope[name]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or_else(invalid)
            };
            let owner = key("owner_key")?;
            let id = key("submission_id")?;
            let version = envelope["version"]
                .as_i64()
                .filter(|n| *n >= 0)
                .ok_or_else(invalid)?;
            let data = serde_json::to_string(&envelope).map_err(json_err)?;
            let changed = if version == 0 {
                tx.execute(
                    "INSERT OR IGNORE INTO desktop_outbox VALUES (?1,?2,0,?3,?4)",
                    params![owner, id, now + OUTBOX_TTL_MS, data],
                )
            } else {
                tx.execute(
                    "UPDATE desktop_outbox SET envelope=?1, version=?2
                    WHERE owner_key=?3 AND submission_id=?4 AND version=?5",
                    params![data, version, owner, id, version - 1],
                )
            }
            .map_err(sqlite_err)?;
            if changed != 1 {
                return Err(AppError::Internal("待发送消息已更新，请刷新后重试".into()));
            }
        }
        OutboxOperation::Remove {
            owner_key,
            submission_id,
            version,
        } => {
            tx.execute(
                "DELETE FROM desktop_outbox WHERE owner_key=?1 AND submission_id=?2 AND version=?3",
                params![owner_key, submission_id, version],
            )
            .map_err(sqlite_err)?;
        }
    }
    tx.commit().map_err(sqlite_err)?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    #[test]
    #[serial_test::serial]
    fn outbox_survives_reopen_at_runtime_root() {
        let dir = TempDir::new().unwrap();
        let old = std::env::var_os(crate::process::runtime::RUNTIME_ROOT_ENV);
        std::env::set_var(crate::process::runtime::RUNTIME_ROOT_ENV, dir.path());
        let envelope = serde_json::json!({
            "owner_key": "[1,2,3,4]", "submission_id": "send-1", "rewind_request_id": "rewind-1",
            "version": 0, "frozen_payload": {"attachments": [], "expected_route": "r"}
        });
        let write = desktop_outbox(OutboxOperation::Put {
            envelope: envelope.clone(),
        });
        let read = desktop_outbox(OutboxOperation::List);
        if let Some(value) = old {
            std::env::set_var(crate::process::runtime::RUNTIME_ROOT_ENV, value);
        } else {
            std::env::remove_var(crate::process::runtime::RUNTIME_ROOT_ENV);
        }
        write.unwrap();
        assert_eq!(read.unwrap(), vec![envelope]);
        assert!(dir.path().join(OUTBOX_FILE).exists());
        assert!(!dir.path().join("hermes-home").exists());
    }

    #[test]
    fn outbox_list_does_not_compete_with_a_writer_and_concurrent_updates_survive() {
        use std::sync::{mpsc, Barrier};
        use std::time::Duration;

        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let list = || outbox_transaction(root, OutboxOperation::List, 1);
        assert!(list().unwrap().is_empty());
        let db = Connection::open(root.join(OUTBOX_FILE)).unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        std::thread::scope(|scope| {
            let (sender, receiver) = mpsc::channel();
            scope.spawn(move || sender.send(list()).unwrap());
            let concurrent_read = receiver.recv_timeout(Duration::from_secs(2));
            db.execute_batch("ROLLBACK").unwrap();
            assert!(concurrent_read
                .expect("List waited for the write lock")
                .unwrap()
                .is_empty());
        });

        let barrier = Barrier::new(8);
        std::thread::scope(|scope| {
            for owner in 0..8 {
                let barrier = &barrier;
                scope.spawn(move || {
                    let owner_key = owner.to_string();
                    barrier.wait();
                    for version in 0..4 {
                        let operation = OutboxOperation::Put {
                            envelope: serde_json::json!({
                                "owner_key": owner_key, "submission_id": "same",
                                "version": version, "paused": "unknown", "admission_id": "id",
                            }),
                        };
                        outbox_transaction(root, operation, 1).unwrap();
                        assert!(list()
                            .unwrap()
                            .iter()
                            .any(|row| row["owner_key"] == owner_key.as_str()
                                && row["version"] == version));
                    }
                });
            }
        });
        let rows = list().unwrap();
        assert_eq!(rows.len(), 8);
        assert!(rows.iter().all(|row| row["version"] == 3));
    }

    #[test]
    fn outbox_fences_stale_updates_deletes_and_expires_by_owner() {
        let dir = TempDir::new().unwrap();
        let apply = |op, now| outbox_transaction(dir.path(), op, now);
        let put = |owner, version| OutboxOperation::Put {
            envelope: serde_json::json!({
                "owner_key": owner, "submission_id": "same", "version": version,
                "rewind_confirmed": version > 0
            }),
        };
        apply(put("a", 0), 10).unwrap();
        apply(put("b", 0), 10).unwrap();
        apply(put("a", 1), 12).unwrap();
        assert!(apply(put("a", 1), 13).is_err());
        let remove = |version| OutboxOperation::Remove {
            owner_key: "a".into(),
            submission_id: "same".into(),
            version,
        };
        apply(remove(0), 14).unwrap();
        let rows = apply(OutboxOperation::List, 15).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["rewind_confirmed"], true);
        apply(remove(1), 16).unwrap();
        assert_eq!(
            apply(OutboxOperation::List, 17).unwrap()[0]["owner_key"],
            "b"
        );
        assert!(apply(OutboxOperation::List, 10 + OUTBOX_TTL_MS)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn kv_roundtrip() {
        let dir = TempDir::new().unwrap();
        set_kv(
            dir.path().to_str().unwrap(),
            UiStoreSetKvInput {
                key: "hello".into(),
                value: serde_json::json!({ "world": true }),
                profile: None,
            },
        )
        .unwrap();
        let snap = snapshot(dir.path().to_str().unwrap()).unwrap();
        assert_eq!(snap.kv["hello"], serde_json::json!({ "world": true }));
    }

    #[test]
    fn archived_sessions_roundtrip() {
        let dir = TempDir::new().unwrap();
        set_session_archived(dir.path().to_str().unwrap(), "s1", true).unwrap();
        assert!(read_archived_session_ids(dir.path().to_str().unwrap()).contains("s1"));
        set_session_archived(dir.path().to_str().unwrap(), "s1", false).unwrap();
        assert!(!read_archived_session_ids(dir.path().to_str().unwrap()).contains("s1"));
    }

    #[test]
    fn yolo_mode_defaults_off_and_roundtrips() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        // Unset → fail closed.
        assert!(!yolo_mode_enabled(home));
        set_yolo_mode(home, true).unwrap();
        assert!(yolo_mode_enabled(home));
        set_yolo_mode(home, false).unwrap();
        assert!(!yolo_mode_enabled(home));
    }

    #[test]
    fn turn_stats_gateway_session_index_and_pooled_queries() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        record_turn_stats(
            home,
            UiTurnStats {
                id: "ts-1".into(),
                session_id: "rest-1".into(),
                profile: None,
                gateway_session_id: Some("gw-1".into()),
                client_message_id: None,
                backend_message_id: None,
                turn_index: Some(1),
                content_hash: Some("abc".into()),
                metadata: None,
                model: Some("test-model".into()),
                provider: Some("test".into()),
                started_at: Some(100),
                first_token_at: Some(120),
                completed_at: Some(200),
                ttft_ms: Some(20),
                duration_ms: Some(100),
                tokens_input: Some(10),
                tokens_output: Some(20),
                tokens_total: Some(30),
                cache_read: None,
                cache_write: None,
                reasoning_tokens: None,
                context_used: None,
                context_max: None,
                api_calls: Some(1),
                cost_usd: None,
                cost_status: None,
                finish_reason: Some("stop".into()),
                status: Some("complete".into()),
                created_at: Some(100),
            },
        )
        .unwrap();

        let by_gw = get_turn_stats(home, "gw-1").unwrap();
        assert_eq!(by_gw.len(), 1);
        assert_eq!(by_gw[0].id, "ts-1");

        // Verify the gateway_session_id index exists so lookups avoid full table scans.
        let index_exists: i64 = with_conn(home, |conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_turn_stats_gw_session'",
                [],
                |row| row.get(0),
            )
            .map_err(sqlite_err)
        })
        .unwrap();
        assert_eq!(index_exists, 1);
    }

    #[test]
    fn artifact_sandbox_offline_defaults_false_and_roundtrips() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        assert!(!artifact_sandbox_offline(""));
        assert!(!artifact_sandbox_offline(home));
        set_artifact_sandbox_offline(home, true).unwrap();
        assert!(artifact_sandbox_offline(home));
        assert_eq!(
            kv_value(home, ARTIFACT_SANDBOX_OFFLINE_KEY).unwrap(),
            Some(Value::Bool(true))
        );
        set_artifact_sandbox_offline(home, false).unwrap();
        assert!(!artifact_sandbox_offline(home));
    }

    #[test]
    fn yolo_mode_preference_is_tri_state() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        // Never set → no persisted opinion.
        assert_eq!(yolo_mode_preference(home), None);
        // Explicit on/off round-trip as Some.
        set_yolo_mode(home, true).unwrap();
        assert_eq!(yolo_mode_preference(home), Some(true));
        set_yolo_mode(home, false).unwrap();
        assert_eq!(yolo_mode_preference(home), Some(false));
    }

    #[test]
    fn yolo_mode_reads_legacy_truthy_values() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        for raw in [
            serde_json::json!(1),
            serde_json::json!("1"),
            serde_json::json!("true"),
            serde_json::json!("on"),
        ] {
            set_kv(
                home,
                UiStoreSetKvInput {
                    key: YOLO_MODE_KEY.into(),
                    value: raw.clone(),
                    profile: None,
                },
            )
            .unwrap();
            assert!(yolo_mode_enabled(home), "expected truthy for {raw}");
        }
        for raw in [
            serde_json::json!(0),
            serde_json::json!("0"),
            serde_json::json!("false"),
            serde_json::json!(null),
        ] {
            set_kv(
                home,
                UiStoreSetKvInput {
                    key: YOLO_MODE_KEY.into(),
                    value: raw.clone(),
                    profile: None,
                },
            )
            .unwrap();
            assert!(!yolo_mode_enabled(home), "expected falsy for {raw}");
        }
    }

    #[test]
    fn turn_stats_protect_existing_usage_against_empty_replays() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        let row = UiTurnStats {
            id: "one".into(),
            session_id: "chat".into(),
            tokens_total: Some(100),
            metadata: Some(serde_json::json!({"turnUsage":{"total":100}})),
            ..Default::default()
        };
        record_turn_stats(home, row.clone()).unwrap();
        for metadata in [
            None,
            Some(serde_json::json!({"turnUsage": null})),
            Some(serde_json::json!({"turnUsage": {}})),
            Some(serde_json::json!({"turnUsage": {"scope":"core"}})),
            Some(serde_json::json!({"sessionUsage": {"total": 900}})),
        ] {
            record_turn_stats(
                home,
                UiTurnStats {
                    metadata,
                    tokens_total: None,
                    ..row.clone()
                },
            )
            .unwrap();
            let stats = get_turn_stats(home, "chat").unwrap();
            assert_eq!(stats[0].tokens_total, Some(100));
            assert_eq!(stats[0].metadata, row.metadata);
        }
        record_turn_stats(
            home,
            UiTurnStats {
                metadata: Some(serde_json::json!({"turnUsage":{"total":0}})),
                tokens_total: Some(0),
                ..row
            },
        )
        .unwrap();
        assert_eq!(
            get_turn_stats(home, "chat").unwrap()[0].tokens_total,
            Some(0)
        );
    }

    #[test]
    fn turn_stats_roundtrip() {
        let dir = TempDir::new().unwrap();
        record_turn_stats(
            dir.path().to_str().unwrap(),
            UiTurnStats {
                id: "t1".into(),
                session_id: "s1".into(),
                content_hash: Some("h".into()),
                metadata: Some(serde_json::json!({ "usage": { "tokensTotal": 12 } })),
                tokens_total: Some(12),
                ..Default::default()
            },
        )
        .unwrap();
        let stats = get_turn_stats(dir.path().to_str().unwrap(), "s1").unwrap();
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0].tokens_total, Some(12));
        assert_eq!(
            stats[0].metadata.as_ref().unwrap()["usage"]["tokensTotal"],
            12
        );
    }

    #[test]
    fn checkpoint_wal_noops_on_missing_db_and_truncates_existing_wal() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        // Missing DB must not create a new file on exit.
        checkpoint_wal(home);
        assert!(!db_path(home).exists());

        set_kv(
            home,
            UiStoreSetKvInput {
                key: "k".into(),
                value: serde_json::json!(1),
                profile: None,
            },
        )
        .unwrap();
        checkpoint_wal(home);
        assert_eq!(kv_value(home, "k").unwrap(), Some(serde_json::json!(1)));
    }

    #[test]
    fn turn_stats_window_filters_by_completion_time() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        record_turn_stats(
            home,
            UiTurnStats {
                id: "old".into(),
                session_id: "s1".into(),
                completed_at: Some(1_000),
                tokens_total: Some(1),
                created_at: Some(1_000),
                ..Default::default()
            },
        )
        .unwrap();
        record_turn_stats(
            home,
            UiTurnStats {
                id: "new".into(),
                session_id: "s2".into(),
                completed_at: Some(2_000),
                tokens_total: Some(2),
                created_at: Some(2_000),
                ..Default::default()
            },
        )
        .unwrap();

        let stats = get_turn_stats_window(home, Some(1_500), Some(10)).unwrap();
        assert_eq!(stats.len(), 1);
        assert_eq!(stats[0].id, "new");
        let half_open = get_turn_stats_between(home, Some(1_000), Some(2_000), None).unwrap();
        assert_eq!(half_open.len(), 1);
        assert_eq!(half_open[0].id, "old");
        let legacy: UiTurnStatsWindowQuery =
            serde_json::from_value(serde_json::json!({"sinceMs":1_500,"limit":10})).unwrap();
        assert_eq!(legacy.since_ms, Some(1_500));
        assert_eq!(legacy.until_ms, None);
        assert!(!legacy.all_profiles);
    }

    fn insert_usage(home: &Path, id: &str, completed: i64, created: i64, total: i64) {
        record_turn_stats(home.to_str().unwrap(), UiTurnStats {
            id: id.into(),
            session_id: "private-session".into(),
            metadata: Some(serde_json::json!({
                "turnUsage":{"scope":"core","provider":"deepseek","model":"deepseek-chat","total":total},
                "private":"profile details"
            })),
            completed_at: Some(completed),
            created_at: Some(created),
            tokens_total: Some(total),
            ..Default::default()
        }).unwrap();
    }

    #[test]
    fn telemetry_pages_merge_profiles_read_only_and_deduplicate_equal_timestamps() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let home = root.to_str().unwrap();
        let alpha = root.join("profiles/alpha");
        let beta = root.join("profiles/beta");
        let untouched = root.join("profiles/fresh");
        fs::create_dir_all(&untouched).unwrap();
        insert_usage(root, "c", 100, 100, 30);
        insert_usage(root, "e", 100, 100, 50);
        insert_usage(&beta, "b", 100, 100, 999);
        insert_usage(&beta, "bb", 100, 100, 25);
        insert_usage(&beta, "a", 100, 100, 10);
        insert_usage(&alpha, "b", 100, 100, 20);
        insert_usage(&alpha, "c", 100, 100, 999);
        insert_usage(&alpha, "d", 100, 100, 40);
        insert_usage(&alpha, "excluded", 200, 200, 999);
        record_turn_stats(
            home,
            UiTurnStats {
                id: "0-legacy".into(),
                session_id: "legacy".into(),
                created_at: Some(100),
                tokens_total: Some(999),
                ..Default::default()
            },
        )
        .unwrap();
        let mut query: UiTurnStatsWindowQuery = serde_json::from_value(serde_json::json!({
            "sinceMs":100,"untilMs":200,"minAllowedMs":80,"limit":2,"allProfiles":true
        }))
        .unwrap();
        assert!(query.all_profiles);
        let isolated = telemetry_turn_stats_window(home, false, &query).unwrap();
        assert_eq!(
            isolated.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["c", "e"]
        );
        let mut totals = vec![];
        for expected_len in [2, 2, 2, 0] {
            let page = telemetry_turn_stats_window(home, true, &query).unwrap();
            assert_eq!(page.len(), expected_len);
            query.after_id = page.last().map(|row| row.id.clone());
            for row in page {
                assert!(row.session_id.is_empty());
                assert_eq!(row.model.as_deref(), Some("deepseek-chat"));
                assert_eq!(row.provider.as_deref(), Some("deepseek"));
                assert_eq!(
                    row.metadata.unwrap(),
                    serde_json::json!({"turnUsage":{"scope":"core"}})
                );
                totals.push(row.tokens_total.unwrap());
            }
        }
        assert_eq!(totals, [10, 20, 25, 30, 40, 50]);
        assert!(!untouched.join(UI_DB_FILE).exists());
    }

    #[test]
    fn telemetry_ignores_tombstoned_named_profiles() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        insert_usage(root, "base", 100, 100, 1);
        insert_usage(&root.join("profiles/removed"), "gone", 100, 100, 2);
        fs::create_dir_all(root.join("profiles/.deleted")).unwrap();
        fs::write(root.join("profiles/.deleted/removed"), b"true").unwrap();
        let rows =
            telemetry_turn_stats_window(root.to_str().unwrap(), true, &Default::default()).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].id, "base");
    }

    #[test]
    fn telemetry_sets_busy_timeout_and_retries_locked_or_unreadable_profiles() {
        use rusqlite::ffi;
        let conn = Connection::open_in_memory().unwrap();
        conn.busy_timeout(std::time::Duration::ZERO).unwrap();
        assert!(read_telemetry_page(&conn, &Default::default(), 2)
            .unwrap()
            .is_none());
        let timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(timeout, 5000);
        for code in [
            ffi::SQLITE_BUSY,
            ffi::SQLITE_LOCKED,
            ffi::SQLITE_IOERR,
            ffi::SQLITE_CANTOPEN,
        ] {
            let error = rusqlite::Error::SqliteFailure(ffi::Error::new(code), None);
            assert!(!corrupt_telemetry_database(&error));
        }
        for code in [ffi::SQLITE_CORRUPT, ffi::SQLITE_NOTADB] {
            let error = rusqlite::Error::SqliteFailure(ffi::Error::new(code), None);
            assert!(corrupt_telemetry_database(&error));
        }
    }

    #[test]
    fn telemetry_skips_only_broken_secondary_databases() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let home = root.to_str().unwrap();
        insert_usage(root, "base", 100, 100, 1);
        insert_usage(&root.join("profiles/zwork"), "healthy", 100, 100, 2);
        for name in ["bad", "empty", "missingtable"] {
            fs::create_dir_all(root.join("profiles").join(name)).unwrap();
        }
        fs::write(
            root.join("profiles/bad").join(UI_DB_FILE),
            b"invalid database",
        )
        .unwrap();
        let empty = root.join("profiles/empty").join(UI_DB_FILE);
        fs::write(&empty, []).unwrap();
        Connection::open(root.join("profiles/missingtable").join(UI_DB_FILE))
            .unwrap()
            .execute_batch("CREATE TABLE legacy (id TEXT);")
            .unwrap();
        let rows = telemetry_turn_stats_window(home, true, &Default::default()).unwrap();
        assert_eq!(
            rows.into_iter().map(|r| r.id).collect::<Vec<_>>(),
            ["base", "healthy"]
        );
        assert_eq!(fs::metadata(empty).unwrap().len(), 0);

        let broken = TempDir::new().unwrap();
        fs::write(broken.path().join(UI_DB_FILE), b"invalid database").unwrap();
        assert!(telemetry_turn_stats_window(
            broken.path().to_str().unwrap(),
            true,
            &Default::default()
        )
        .is_err());
    }

    #[test]
    fn telemetry_carries_late_writes_forward_without_recounting_boundaries_or_disabled_turns() {
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let home = root.to_str().unwrap();
        insert_usage(root, "first", 100, 100, 10);
        insert_usage(root, "boundary", 200, 200, 20);
        insert_usage(root, "later", 201, 201, 30);
        let read = |start| {
            telemetry_turn_stats_window(
                home,
                true,
                &UiTurnStatsWindowQuery {
                    since_ms: Some(start),
                    until_ms: Some(start + 100),
                    min_allowed_ms: Some(100),
                    ..Default::default()
                },
            )
            .unwrap()
            .into_iter()
            .map(|row| row.id)
            .collect::<Vec<_>>()
        };
        assert_eq!(read(100), ["first"]);
        insert_usage(root, "late", 199, 202, 40);
        insert_usage(root, "disabled", 99, 203, 999);
        insert_usage(root, "first", 204, 204, 10);
        assert_eq!(read(200), ["boundary", "late", "later"]);
        assert!(read(300).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn telemetry_ignores_symlinks_to_unrelated_profiles_and_databases() {
        use std::os::unix::fs::symlink;
        let dir = TempDir::new().unwrap();
        let root = dir.path();
        let outside = root.join("unrelated");
        insert_usage(&outside, "private", 100, 100, 999);
        fs::create_dir_all(root.join("profiles/other")).unwrap();
        symlink(&outside, root.join("profiles/link")).unwrap();
        symlink(
            outside.join(UI_DB_FILE),
            root.join("profiles/other").join(UI_DB_FILE),
        )
        .unwrap();
        let rows =
            telemetry_turn_stats_window(root.to_str().unwrap(), true, &Default::default()).unwrap();
        assert!(rows.is_empty());
        assert!(!root.join(UI_DB_FILE).exists());
    }

    #[test]
    fn telemetry_floor_is_persisted_globally_and_separately_from_the_last_report() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        let work = dir.path().join("profiles/work");
        let path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);
        let floor = "hermes.telemetry-usage-min-allowed-at";
        let cursor = "hermes.telemetry-token-usage-last-reported-at";
        for (key, value) in [(floor, 100), (cursor, 200)] {
            set_kv_with_global_prefs(
                home,
                &path,
                UiStoreSetKvInput {
                    key: key.into(),
                    value: Value::from(value),
                    profile: None,
                },
            )
            .unwrap();
        }
        let snapshot =
            snapshot_with_global_prefs(work.to_str().unwrap(), Some(home), &path).unwrap();
        assert_eq!(snapshot.kv[floor], 100);
        assert_eq!(snapshot.kv[cursor], 200);
        assert_eq!(kv_value(home, floor).unwrap(), None);
    }

    #[test]
    fn global_telemetry_prefs_survive_profile_switch_to_fresh_profile() {
        let dir = TempDir::new().unwrap();
        let default_home = dir.path().join("default");
        let work_home = dir.path().join("profiles").join("work");
        fs::create_dir_all(&default_home).unwrap();
        fs::create_dir_all(&work_home).unwrap();
        let prefs_path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);

        set_kv_with_global_prefs(
            default_home.to_str().unwrap(),
            &prefs_path,
            UiStoreSetKvInput {
                key: TELEMETRY_ENABLED_KEY.into(),
                value: Value::Bool(false),
                profile: Some("default".into()),
            },
        )
        .unwrap();

        // Fresh profile `work` has no desktop-ui.sqlite entries, yet telemetry stays disabled.
        let work_snap = snapshot_with_global_prefs(
            work_home.to_str().unwrap(),
            Some(default_home.to_str().unwrap()),
            &prefs_path,
        )
        .unwrap();
        assert_eq!(
            work_snap.kv.get(TELEMETRY_ENABLED_KEY),
            Some(&Value::Bool(false))
        );
    }

    #[test]
    fn global_telemetry_prefs_migrates_legacy_default_opt_out_to_new_profile() {
        let dir = TempDir::new().unwrap();
        let default_home = dir.path().join("default");
        let work_home = dir.path().join("profiles").join("work");
        fs::create_dir_all(&default_home).unwrap();
        fs::create_dir_all(&work_home).unwrap();
        let prefs_path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);

        // Pre-v1.0.8 state: opt-out lived only inside default/desktop-ui.sqlite.
        set_kv(
            default_home.to_str().unwrap(),
            UiStoreSetKvInput {
                key: TELEMETRY_ENABLED_KEY.into(),
                value: Value::Bool(false),
                profile: None,
            },
        )
        .unwrap();

        let work_snap = snapshot_with_global_prefs(
            work_home.to_str().unwrap(),
            Some(default_home.to_str().unwrap()),
            &prefs_path,
        )
        .unwrap();
        assert_eq!(
            work_snap.kv.get(TELEMETRY_ENABLED_KEY),
            Some(&Value::Bool(false))
        );
        assert!(prefs_path.is_file());
    }

    #[test]
    fn telemetry_repairs_a_corrupt_primary_without_reviving_consent_or_stale_sqlite() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        let path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);
        let mirror = path.with_extension("json.good");
        let id = "hermes.telemetry-device-id";
        let entry = |key: &str, value| UiStoreSetKvInput {
            key: key.into(),
            value,
            profile: None,
        };
        set_kv(home, entry(id, Value::from("legacy"))).unwrap();
        set_kv_with_global_prefs(home, &path, entry(id, Value::from("saved"))).unwrap();
        set_kv_with_global_prefs(home, &path, entry(TELEMETRY_ENABLED_KEY, Value::Bool(true)))
            .unwrap();
        assert_eq!(fs::read(&path).unwrap(), fs::read(&mirror).unwrap());

        fs::write(&path, "{").unwrap();
        for _ in 0..2 {
            let snap = snapshot_with_global_prefs(home, None, &path).unwrap();
            assert_eq!(snap.kv[id], "saved");
            assert_eq!(snap.kv[TELEMETRY_ENABLED_KEY], false);
        }
        assert_eq!(fs::read(&path).unwrap(), fs::read(&mirror).unwrap());
        remove_kv_with_global_prefs(
            home,
            &path,
            UiStoreRemoveKvInput {
                key: id.into(),
                profile: None,
            },
        )
        .unwrap();
        assert_eq!(fs::read(&path).unwrap(), fs::read(&mirror).unwrap());
        assert!(!snapshot_with_global_prefs(home, None, &path)
            .unwrap()
            .kv
            .contains_key(id));

        set_kv(home, entry(id, Value::from("legacy"))).unwrap();
        fs::remove_file(&path).unwrap();
        let reset = snapshot_with_global_prefs(home, None, &path).unwrap();
        assert!(!reset.kv.contains_key(id));
        assert!(!reset.kv.contains_key(TELEMETRY_ENABLED_KEY));
        assert!(!path.exists());
    }

    #[test]
    fn telemetry_read_errors_and_unknown_versions_block_set_and_remove() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().to_str().unwrap();
        let path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);
        let mirror = path.with_extension("json.good");
        let key = TELEMETRY_ENABLED_KEY;
        let enable = || UiStoreSetKvInput {
            key: key.into(),
            value: Value::Bool(true),
            profile: None,
        };
        set_kv(home, enable()).unwrap();
        let check_blocked = || {
            let snap = snapshot_with_global_prefs(home, None, &path).unwrap();
            assert_eq!(snap.kv[key], false);
            assert!(set_kv_with_global_prefs(home, &path, enable()).is_err());
            assert!(remove_kv_with_global_prefs(
                home,
                &path,
                UiStoreRemoveKvInput {
                    key: key.into(),
                    profile: None
                }
            )
            .is_err());
            assert_eq!(kv_value(home, key).unwrap(), Some(Value::Bool(true)));
        };
        fs::write(&mirror, r#"{"schemaVersion":1,"kv":{}}"#).unwrap();
        let good = fs::read(&mirror).unwrap();
        fs::create_dir(&path).unwrap();
        check_blocked();
        fs::remove_dir(&path).unwrap();
        for contents in [
            r#"{"schemaVersion":2,"kv":{"future":"keep"}}"#,
            r#"{"schemaVersion":1,"kv":{"hermes.telemetry-enabled":"unknown"}}"#,
            "null",
        ] {
            fs::write(&path, contents).unwrap();
            check_blocked();
            assert_eq!(fs::read_to_string(&path).unwrap(), contents);
            assert_eq!(fs::read(&mirror).unwrap(), good);
        }
        fs::write(&path, "{").unwrap();
        fs::write(&mirror, r#"{"schemaVersion":2,"kv":{}}"#).unwrap();
        check_blocked();
        assert_eq!(fs::read(&path).unwrap(), b"{");
    }

    #[test]
    fn global_telemetry_prefs_fails_closed_when_file_is_corrupt() {
        let dir = TempDir::new().unwrap();
        let home = dir.path().join("default");
        fs::create_dir_all(&home).unwrap();
        let prefs_path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);

        // Even if profile SQLite claims true, corrupt global prefs must fail closed to false.
        set_kv(
            home.to_str().unwrap(),
            UiStoreSetKvInput {
                key: TELEMETRY_ENABLED_KEY.into(),
                value: Value::Bool(true),
                profile: None,
            },
        )
        .unwrap();
        fs::write(&prefs_path, "{corrupt json").unwrap();

        let snap = snapshot_with_global_prefs(home.to_str().unwrap(), None, &prefs_path).unwrap();
        assert_eq!(
            snap.kv.get(TELEMETRY_ENABLED_KEY),
            Some(&Value::Bool(false))
        );
    }

    #[test]
    fn removing_global_telemetry_key_prevents_stale_sqlite_resurrection() {
        let dir = TempDir::new().unwrap();
        let default_home = dir.path().join("default");
        fs::create_dir_all(&default_home).unwrap();
        let prefs_path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);

        // Legacy monthly id in sqlite + migrated into global prefs.
        set_kv(
            default_home.to_str().unwrap(),
            UiStoreSetKvInput {
                key: "hermes.telemetry-monthly-id".into(),
                value: serde_json::json!({ "month": "2026-12", "id": "old-id" }),
                profile: None,
            },
        )
        .unwrap();
        set_kv_with_global_prefs(
            default_home.to_str().unwrap(),
            &prefs_path,
            UiStoreSetKvInput {
                key: TELEMETRY_ENABLED_KEY.into(),
                value: Value::Bool(false),
                profile: None,
            },
        )
        .unwrap();
        remove_kv_with_global_prefs(
            default_home.to_str().unwrap(),
            &prefs_path,
            UiStoreRemoveKvInput {
                key: "hermes.telemetry-monthly-id".into(),
                profile: None,
            },
        )
        .unwrap();

        let snap =
            snapshot_with_global_prefs(default_home.to_str().unwrap(), None, &prefs_path).unwrap();
        assert_eq!(snap.kv.get("hermes.telemetry-monthly-id"), None);
        assert_eq!(
            snap.kv.get(TELEMETRY_ENABLED_KEY),
            Some(&Value::Bool(false))
        );
    }

    #[test]
    fn recommendation_visibility_prefs_persist_across_profiles() {
        let dir = TempDir::new().unwrap();
        let default_home = dir.path().join("default");
        let work_home = dir.path().join("profiles").join("work");
        fs::create_dir_all(&default_home).unwrap();
        fs::create_dir_all(&work_home).unwrap();
        let prefs_path = dir.path().join(GLOBAL_TELEMETRY_PREFS_FILE);

        set_kv_with_global_prefs(
            default_home.to_str().unwrap(),
            &prefs_path,
            UiStoreSetKvInput {
                key: HIDE_COMMUNITY_RECOMMENDATIONS_KEY.into(),
                value: Value::Bool(true),
                profile: Some("default".into()),
            },
        )
        .unwrap();
        set_kv_with_global_prefs(
            default_home.to_str().unwrap(),
            &prefs_path,
            UiStoreSetKvInput {
                key: DISMISSED_RECOMMENDATIONS_KEY.into(),
                value: serde_json::json!({ "rec-web-agentkey-2026": 1 }),
                profile: Some("default".into()),
            },
        )
        .unwrap();

        let work_snap = snapshot_with_global_prefs(
            work_home.to_str().unwrap(),
            Some(default_home.to_str().unwrap()),
            &prefs_path,
        )
        .unwrap();
        assert_eq!(
            work_snap.kv.get(HIDE_COMMUNITY_RECOMMENDATIONS_KEY),
            Some(&Value::Bool(true))
        );
        assert_eq!(
            work_snap.kv.get(DISMISSED_RECOMMENDATIONS_KEY),
            Some(&serde_json::json!({ "rec-web-agentkey-2026": 1 }))
        );
    }
}
