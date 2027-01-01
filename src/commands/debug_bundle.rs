pub(super) mod cloud;

use base64::{engine::general_purpose::STANDARD, Engine};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;
use zip::write::SimpleFileOptions;

use crate::error::{AppError, AppResult};
use crate::process::runtime;
use crate::state::AppState;

const MAX_TEXT_FILE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_TOTAL_SOURCE_BYTES: u64 = 250 * 1024 * 1024;

const CONFIG_FILES: &[&str] = &["config.yaml", ".env", "auth.json", ".anthropic_oauth.json"];

// Match both structured names and assignments (env, headers, JSON and query
// strings). "key" needs a component boundary to avoid matching e.g. "monkey".
static SENSITIVE_KEY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?ix)api[_-]?key | authorization | basic[_-]?auth | secret | password | key_env
        | token | ticket | (?:^|[_.-])(?:key|cookie)(?:$|[_.-])",
    )
    .expect("valid sensitive key regex")
});
static METRIC_KEY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^(?:tokenizer|token[_-]?(?:count|usage|limit)|(?:input|output|max|total|completion|prompt)[_-]?tokens)$")
        .expect("valid token metric regex")
});
static USERINFO_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b([a-z][a-z0-9+.-]*://)[^/\s?#"<>]+@"#).expect("valid URL userinfo regex")
});
static WS_TICKET_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(hermes-(?:gateway|plugin)-ticket\.)[^\s,"'\]]+"#)
        .expect("valid websocket ticket regex")
});
static BEARER_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(Bearer[ \t]+)[A-Za-z0-9_.~+/=-]+").expect("valid bearer redaction regex")
});
static BASIC_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(Basic[ \t]+)([A-Za-z0-9+/]+=*)").expect("valid Basic regex")
});
static LONG_TOKEN_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r"(?-u:\b)(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|gh[pous]_[A-Za-z0-9_]{20,}|xox[abprsu]-[A-Za-z0-9-]{10,}",
        r"|AIza[0-9A-Za-z_-]{35}|(?:AKIA|ASIA)[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})",
    )).expect("valid token redaction regex")
});
static BOT_WEBHOOK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?:https?://)?(?:open\.(?:feishu\.cn|larksuite\.com)/open-apis/bot/v2/hook/|oapi\.dingtalk\.com/robot/send\?|qyapi\.weixin\.qq\.com/cgi-bin/webhook/send\?)[^\\\s"'<>]+"#)
        .expect("valid bot webhook regex")
});
static ASSIGNMENT_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"([a-zA-Z0-9_.%-]+)["']?[ \t]*[:=][ \t]*|(--[a-zA-Z0-9_.-]+)[ \t]+"#)
        .expect("valid assignment regex")
});
static VALUE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?ix)\A(?:
              "(?:\\(?s:.)|[^"\\])*(?:"|\\?\z)
            | '(?:\\(?s:.)|[^'\\])*(?:'|\\?\z)
            | (?:(?:Basic|Bearer)[\x20\t]+)?[^"'\s,;}\]]+
        )"#,
    )
    .expect("valid quoted value regex")
});
// Unquoted proxy exceptions can span comma-separated hosts and IPv6 brackets.
static PROXY_VALUE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\A[^\r\n"'{}]+"#).expect("valid proxy value regex"));
static QUERY_VALUE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\A[^&\s#"']+"#).expect("valid query value regex"));
static URL_QUERY_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)\b([a-z][a-z0-9+.-]*://(?:[^/\\\s?#"<>'`]+@)?(\[[0-9a-f:]+\](?::\d+)?|[^/\\\s?#"<>'`:]+(?::\d+)?)[^\\\s?#"<>'`]*)\?(<query>|[^\\\s#"<>'`,;\)\]}]+)"#,
    )
    .expect("valid URL query regex")
});
// Keep the prefix and trailing separator as separate captures. Handles both
// escaped Windows paths in JSON and two-word usernames. Only allow the second
// word before a path separator so trailing prose remains readable.
static WIN_HOME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(^|[^a-z0-9_])([a-z]:[\\/]+Users[\\/]+)[^\\/\s"'<>|;,)\]}]+(?: [^\\/\s"'<>|;,)\]}]+([\\/]))?"#)
        .expect("valid Windows home regex")
});
static UNIX_HOME_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(^|[^A-Za-z0-9_.-])(/(?:Users|home)/)[^\\/\s"'<>|;,)\]}]+(?: [^\\/\s"'<>|;,)\]}]+([\\/]))?"#)
        .expect("valid Unix home regex")
});
static EMAIL_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b")
        .expect("valid email regex")
});
static EMAIL_SLUG_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(^|[^A-Za-z0-9_.-])[A-Za-z0-9._+]+-(?:(?:gmail|googlemail|outlook|hotmail|icloud|yahoo|qq|163|126|foxmail|protonmail|fastmail)-com|(?:proton|icloud)-me|(?:163|126)-net|qq-cn)($|[^A-Za-z0-9_-])",
    )
    .expect("valid email slug regex")
});

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportDebugBundleInput {
    #[serde(default)]
    pub frontend_debug: Option<Value>,
    #[serde(default)]
    pub renderer_diagnostics: Option<Value>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportDebugBundleResult {
    pub ok: bool,
    pub zip_path: String,
    pub directory_path: String,
    pub size_bytes: u64,
    pub included_files: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone)]
struct RuntimeProcessSnapshot {
    api_base_url: String,
    gateway_url: String,
    hermes_home: String,
    hermes_home_base: String,
    current_profile: String,
    owns_process: bool,
    pid: Option<u32>,
    command_program: Option<String>,
    command_args: Vec<String>,
    command_line: Option<String>,
    gateway_runtime_dir: Option<String>,
    gateway_lock_dir: Option<String>,
    ownership_marker_path: Option<String>,
    ownership_state: Option<String>,
    session_token_present: bool,
    gateway_ws_relay_active: bool,
}

#[derive(Debug, Clone)]
struct DebugStateSnapshot {
    generated_at_unix_ms: u128,
    hermes_home: String,
    hermes_home_base: String,
    current_profile: String,
    runtime_info: Value,
    desktop_state: Value,
    selected_env: Value,
    smoke_failure_output: String,
}

#[tauri::command]
pub async fn export_debug_bundle(
    state: State<'_, AppState>,
    input: Option<ExportDebugBundleInput>,
) -> AppResult<ExportDebugBundleResult> {
    let snapshot = capture_debug_state(&state)?;
    let input = input.unwrap_or_default();

    let mut result =
        tauri::async_runtime::spawn_blocking(move || build_debug_bundle(snapshot, input))
            .await
            .map_err(|e| {
                AppError::Internal("导出诊断包的任务异常结束，请重试".into()).with_raw(e)
            })??;

    if let Err(err) = open::that(&result.directory_path) {
        result.warnings.push(crate::error::logged_error(
            "导出成功，但无法自动打开文件夹",
            err,
        ));
    }

    Ok(result)
}

fn capture_debug_state(state: &State<'_, AppState>) -> AppResult<DebugStateSnapshot> {
    let startup = state.startup.lock()?.snapshot().waterfall;
    let (last_error, process, mut desktop_state) = {
        let inner = state.inner.lock()?;
        let dashboard = inner.dashboard_handle.as_ref();
        let process = dashboard.map(|handle| RuntimeProcessSnapshot {
            api_base_url: inner.api_base_url.clone(),
            gateway_url: inner.gateway_url.clone(),
            hermes_home: inner.hermes_home.clone(),
            hermes_home_base: inner.hermes_home_base.clone(),
            current_profile: inner.current_profile.clone(),
            owns_process: handle.is_managed(),
            pid: handle.attached_pid,
            command_program: handle.command_program.clone(),
            command_args: handle.command_args.clone(),
            command_line: handle.command_program.as_ref().map(|program| {
                std::iter::once(program.as_str())
                    .chain(handle.command_args.iter().map(|arg| arg.as_str()))
                    .map(shell_quote)
                    .collect::<Vec<_>>()
                    .join(" ")
            }),
            gateway_runtime_dir: handle.gateway_runtime_dir.clone(),
            gateway_lock_dir: handle.gateway_lock_dir.clone(),
            ownership_marker_path: handle.ownership_marker_path.clone(),
            ownership_state: handle.ownership_state.clone(),
            session_token_present: inner.session_token.is_some(),
            gateway_ws_relay_active: inner.gateway_links.is_live(),
        });

        let desktop_state = json!({
            "startupWaterfall": startup,
            "appVersion": env!("CARGO_PKG_VERSION"),
            "packageName": env!("CARGO_PKG_NAME"),
            "os": std::env::consts::OS,
            "arch": std::env::consts::ARCH,
            "currentExe": std::env::current_exe().ok().map(|p| p.to_string_lossy().to_string()),
            "currentDir": std::env::current_dir().ok().map(|p| p.to_string_lossy().to_string()),
            "apiBaseUrl": inner.api_base_url,
            "gatewayUrl": inner.gateway_url,
            "hermesHome": inner.hermes_home,
            "hermesHomeBase": inner.hermes_home_base,
            "currentProfile": inner.current_profile,
            "sessionTokenPresent": inner.session_token.is_some(),
            "dashboardRestartInFlight": inner.dashboard_restart_in_flight,
            "lastRuntimeError": inner.last_runtime_error,
            "yoloMode": inner.yolo_mode,
            "dashboard": process.as_ref().map(|p| json!({
                "ownsProcess": p.owns_process,
                "pid": p.pid,
                "commandProgram": p.command_program,
                "commandArgs": p.command_args,
                "commandLine": p.command_line,
                "gatewayRuntimeDir": p.gateway_runtime_dir,
                "gatewayLockDir": p.gateway_lock_dir,
                "ownershipMarkerPath": p.ownership_marker_path,
                "ownershipState": p.ownership_state,
                "gatewayWsRelayActive": p.gateway_ws_relay_active,
            })),
        });

        (inner.last_runtime_error.clone(), process, desktop_state)
    };

    let mut runtime_info = runtime::get_runtime_info(last_error);
    if let Some(process) = process.clone() {
        runtime_info.process = Some(runtime::RuntimeProcessInfo {
            api_base_url: process.api_base_url,
            gateway_url: process.gateway_url,
            hermes_home: process.hermes_home.clone(),
            hermes_home_base: process.hermes_home_base.clone(),
            current_profile: process.current_profile.clone(),
            owns_process: process.owns_process,
            pid: process.pid,
            command_program: process.command_program,
            command_args: process.command_args,
            command_line: process.command_line,
            gateway_runtime_dir: process.gateway_runtime_dir,
            gateway_lock_dir: process.gateway_lock_dir,
            ownership_marker_path: process.ownership_marker_path,
            ownership_state: process.ownership_state,
            session_token_present: process.session_token_present,
            gateway_ws_relay_active: process.gateway_ws_relay_active,
        });
    }

    let runtime_info_value = serde_json::to_value(&runtime_info)
        .map_err(|e| AppError::Internal("无法生成内核诊断信息".into()).with_raw(e))?;

    let hermes_home = process
        .as_ref()
        .map(|p| p.hermes_home.clone())
        .or_else(|| {
            desktop_state
                .get("hermesHome")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        })
        .unwrap_or_default();
    let hermes_home_base = process
        .as_ref()
        .map(|p| p.hermes_home_base.clone())
        .or_else(|| {
            desktop_state
                .get("hermesHomeBase")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        })
        .unwrap_or_default();
    let current_profile = process
        .as_ref()
        .map(|p| p.current_profile.clone())
        .or_else(|| {
            desktop_state
                .get("currentProfile")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        })
        .unwrap_or_else(|| "default".to_string());

    // Broken inputs of the kernel spawn: sources and variable names, no values.
    let env_file = crate::env_file::read_env_file(&hermes_home);
    if let Some(state) = desktop_state.as_object_mut() {
        state.insert(
            "spawnInputs".to_string(),
            json!({
                "pathNulSources": crate::path_resolver::snapshot()
                    .nul_sources
                    .iter()
                    .map(|source| format!("{source:?}"))
                    .collect::<Vec<_>>(),
                "envFileNulNames": env_file.nul_names,
                "envFileProblems": env_file.problems,
            }),
        );
    }

    Ok(DebugStateSnapshot {
        generated_at_unix_ms: now_unix_ms(),
        hermes_home,
        hermes_home_base,
        current_profile,
        runtime_info: runtime_info_value,
        desktop_state,
        selected_env: selected_environment(),
        smoke_failure_output: runtime::smoke_output::last_failure_output(),
    })
}

fn build_debug_bundle(
    snapshot: DebugStateSnapshot,
    input: ExportDebugBundleInput,
) -> AppResult<ExportDebugBundleResult> {
    let output_dir = debug_output_dir();
    fs::create_dir_all(&output_dir)?;
    let zip_path = unique_debug_zip_path(&output_dir, snapshot.generated_at_unix_ms);
    let file = File::create(&zip_path)?;
    let mut bundle = DebugBundleWriter::new(file);

    bundle.add_text(
        "README.txt",
        &debug_bundle_readme(crate::identity::APP_IDENTITY.window_title),
    )?;

    add_diagnostics(&mut bundle, &snapshot, input)?;
    add_config_snapshots(&mut bundle, &snapshot);
    add_log_directories(&mut bundle, &snapshot);
    add_runtime_artifacts(&mut bundle, &snapshot);

    let included_files = bundle.included_files;
    let mut warnings = bundle.finish()?;
    let size_bytes = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);

    warnings.sort();
    warnings.dedup();

    Ok(ExportDebugBundleResult {
        ok: true,
        zip_path: zip_path.to_string_lossy().to_string(),
        directory_path: output_dir.to_string_lossy().to_string(),
        size_bytes,
        included_files,
        warnings,
    })
}

fn add_diagnostics(
    bundle: &mut DebugBundleWriter,
    snapshot: &DebugStateSnapshot,
    input: ExportDebugBundleInput,
) -> AppResult<()> {
    bundle.add_json(
        "diagnostics/manifest.json",
        &json!({
            "generatedAtUnixMs": snapshot.generated_at_unix_ms,
            "appVersion": env!("CARGO_PKG_VERSION"),
            "currentProfile": snapshot.current_profile,
            "hermesHome": snapshot.hermes_home,
            "hermesHomeBase": snapshot.hermes_home_base,
            "limits": {
                "maxTextFileBytes": MAX_TEXT_FILE_BYTES,
                "maxTotalSourceBytes": MAX_TOTAL_SOURCE_BYTES,
            },
        }),
    )?;
    bundle.add_json("diagnostics/desktop-state.json", &snapshot.desktop_state)?;
    bundle.add_json("diagnostics/runtime-info.json", &snapshot.runtime_info)?;
    if let (Some(root), Some(executable)) = (
        snapshot.runtime_info["runtimeRoot"].as_str(),
        snapshot.runtime_info["current"]["executablePath"].as_str(),
    ) {
        let entries = runtime::cli_entrypoint_status(
            &Path::new(root).join("desktop-bin"),
            Path::new(executable),
        );
        bundle.add_json("diagnostics/cli-entrypoints.json", &json!(entries))?;
    }
    bundle.add_json("diagnostics/selected-env.json", &snapshot.selected_env)?;

    if let Some(renderer) = input.renderer_diagnostics {
        bundle.add_json("diagnostics/renderer.json", &renderer)?;
    }
    if let Some(frontend_debug) = input.frontend_debug {
        bundle.add_json("diagnostics/frontend-debug-bus.json", &frontend_debug)?;
    }

    if !snapshot.smoke_failure_output.is_empty() {
        bundle.add_text("runtime/smoke-check.txt", &snapshot.smoke_failure_output)?;
    }

    Ok(())
}

struct DebugBundleWriter {
    zip: zip::ZipWriter<File>,
    included_files: usize,
    source_bytes: u64,
    warnings: Vec<String>,
}

impl DebugBundleWriter {
    fn new(file: File) -> Self {
        Self {
            zip: zip::ZipWriter::new(file),
            included_files: 0,
            source_bytes: 0,
            warnings: Vec::new(),
        }
    }

    fn add_json(&mut self, entry_name: &str, value: &Value) -> AppResult<()> {
        let text = serde_json::to_string_pretty(&redact_json(value))
            .map_err(|e| AppError::Internal("无法生成诊断数据".into()).with_raw(e))?;
        self.write_entry(entry_name, &format!("{text}\n"))
    }

    fn add_text(&mut self, entry_name: &str, text: &str) -> AppResult<()> {
        self.write_entry(entry_name, &redact_text(text))
    }

    // Accept only sanitized content, including already serialized JSON/YAML.
    fn write_entry(&mut self, entry_name: &str, text: &str) -> AppResult<()> {
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .unix_permissions(0o644);
        self.zip
            .start_file(safe_entry_name(&redact_text(entry_name)), opts)
            .map_err(zip_err)?;
        self.zip.write_all(text.as_bytes())?;
        self.included_files += 1;
        Ok(())
    }

    fn add_redacted_file(&mut self, path: &Path, entry_name: &str) -> AppResult<()> {
        // Managed host-state contains bare credentials, including atomic
        // write temps like host-serve.token.tmp. There is no key to match.
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase();
        // Exclude primary and launch preferences (including scoped names
        // and private atomic-write temporaries) before opening any file.
        if name.trim_start_matches('.').starts_with("network-proxy") {
            return Ok(());
        }
        if name
            .split('.')
            .any(|part| matches!(part, "token" | "ticket" | "key" | "pem" | "secret"))
        {
            return Ok(());
        }
        let meta = match fs::symlink_metadata(path) {
            Ok(meta) => meta,
            Err(err) => {
                self.warnings.push(crate::error::logged_error(
                    &format!("无法读取文件：{}", path.display()),
                    err,
                ));
                return Ok(());
            }
        };
        if meta.file_type().is_symlink() {
            self.warnings
                .push(format!("已跳过符号链接文件 {}", path.display()));
            return Ok(());
        }
        if !meta.is_file() {
            return Ok(());
        }
        if self.source_bytes >= MAX_TOTAL_SOURCE_BYTES {
            self.warnings.push(format!(
                "已达到诊断包的读取上限 {} MB，跳过 {}",
                MAX_TOTAL_SOURCE_BYTES / 1024 / 1024,
                path.display()
            ));
            return Ok(());
        }

        let mut file = File::open(path)?;
        let size = meta.len();
        if CONFIG_FILES.contains(&name.as_str())
            && size > MAX_TEXT_FILE_BYTES.min(MAX_TOTAL_SOURCE_BYTES - self.source_bytes)
        {
            return self.add_text(entry_name, "[设置内容超出读取上限，内容已省略]");
        }
        let take_tail = size > MAX_TEXT_FILE_BYTES;
        let read_bytes = if take_tail {
            self.warnings.push(format!(
                "{} 超过 {} MB，仅收录尾部内容",
                path.display(),
                MAX_TEXT_FILE_BYTES / 1024 / 1024
            ));
            file.seek_to_tail(MAX_TEXT_FILE_BYTES)?;
            MAX_TEXT_FILE_BYTES
        } else {
            size
        };
        let allowed = (MAX_TOTAL_SOURCE_BYTES - self.source_bytes).min(read_bytes);
        if allowed == 0 {
            return Ok(());
        }

        let mut bytes = Vec::with_capacity(allowed.min(1024 * 1024) as usize);
        let mut limited = file.take(allowed);
        limited.read_to_end(&mut bytes)?;
        self.source_bytes = self.source_bytes.saturating_add(bytes.len() as u64);

        if name == ".env" {
            // Even a custom variable or a comment can contain a credential.
            // Retain the names only, never interpolated values or parse errors.
            let mut names = String::new();
            for item in dotenvy::from_read_iter(bytes.as_slice()) {
                let Ok((key, _)) = item else {
                    self.warnings
                        .push("无法完整解析 .env，仅收录已解析的变量名".into());
                    break;
                };
                names.push_str(&format!("{key}=***\n"));
            }
            return self.add_text(entry_name, &names);
        }
        if name == "config.yaml" {
            // Folded and block scalars can put the whole secret on later lines.
            return match serde_yaml::from_slice::<Value>(&bytes)
                .and_then(|value| serde_yaml::to_string(&redact_json(&value)))
            {
                Ok(text) => self.write_entry(entry_name, &text),
                Err(_) => self.add_text(entry_name, "[无法解析设置，内容已省略]"),
            };
        }
        if matches!(name.as_str(), "auth.json" | ".anthropic_oauth.json") {
            // Decode escaped property names before checking them. Don't fall
            // back to partially parsed plaintext for a damaged credential file.
            return match serde_json::from_slice::<Value>(&bytes) {
                Ok(value) => self.add_json(entry_name, &value),
                Err(_) => self.add_text(entry_name, "[无法解析凭据文件，内容已省略]"),
            };
        }
        let mut text = String::from_utf8_lossy(&bytes).to_string();
        if take_tail {
            // The first partial line may have lost its credential name.
            let tail = text.split_once('\n').map_or("", |(_, tail)| tail);
            text = format!(
                "[Hermes Debug Bundle] 原文件大小 {} bytes；此文件仅收录尾部 {} bytes。\n\n{}",
                size,
                bytes.len(),
                tail
            );
        }
        self.add_text(entry_name, &text)
    }

    fn add_redacted_dir(&mut self, dir: &Path, zip_prefix: &str) -> AppResult<()> {
        if !dir.exists() {
            self.warnings
                .push(format!("目录不存在，已跳过：{}", dir.display()));
            return Ok(());
        }
        let meta = fs::symlink_metadata(dir)?;
        if meta.file_type().is_symlink() {
            self.warnings
                .push(format!("已跳过符号链接目录 {}", dir.display()));
            return Ok(());
        }
        if !meta.is_dir() {
            self.warnings
                .push(format!("不是目录，已跳过：{}", dir.display()));
            return Ok(());
        }

        let mut stack = vec![dir.to_path_buf()];
        while let Some(current) = stack.pop() {
            let mut entries = match fs::read_dir(&current) {
                Ok(entries) => entries.filter_map(Result::ok).collect::<Vec<_>>(),
                Err(err) => {
                    self.warnings.push(crate::error::logged_error(
                        &format!("无法读取目录：{}", current.display()),
                        err,
                    ));
                    continue;
                }
            };
            entries.sort_by_key(|entry| entry.file_name());
            entries.reverse();
            for entry in entries {
                let path = entry.path();
                let meta = match fs::symlink_metadata(&path) {
                    Ok(meta) => meta,
                    Err(err) => {
                        self.warnings.push(crate::error::logged_error(
                            &format!("无法读取路径：{}", path.display()),
                            err,
                        ));
                        continue;
                    }
                };
                if meta.file_type().is_symlink() {
                    self.warnings
                        .push(format!("已跳过符号链接 {}", path.display()));
                    continue;
                }
                if meta.is_dir() {
                    stack.push(path);
                    continue;
                }
                if !meta.is_file() {
                    continue;
                }
                let rel = match path.strip_prefix(dir) {
                    Ok(rel) => rel,
                    Err(_) => continue,
                };
                let entry_name = join_entry_path(zip_prefix, rel);
                self.add_redacted_file(&path, &entry_name)?;
            }
        }
        Ok(())
    }

    fn finish(self) -> AppResult<Vec<String>> {
        self.zip.finish().map_err(zip_err)?;
        Ok(self
            .warnings
            .iter()
            .map(|warning| redact_text(warning))
            .collect())
    }
}

trait SeekTail {
    fn seek_to_tail(&mut self, max_bytes: u64) -> std::io::Result<()>;
}

impl SeekTail for File {
    fn seek_to_tail(&mut self, max_bytes: u64) -> std::io::Result<()> {
        use std::io::{Seek, SeekFrom};
        let len = self.metadata()?.len();
        let start = len.saturating_sub(max_bytes);
        self.seek(SeekFrom::Start(start))?;
        Ok(())
    }
}

fn add_config_snapshots(bundle: &mut DebugBundleWriter, snapshot: &DebugStateSnapshot) {
    let home = Path::new(&snapshot.hermes_home);
    if home.as_os_str().is_empty() {
        bundle
            .warnings
            .push("未指定数据目录，无法收录配置摘要".to_string());
        return;
    }

    for rel in CONFIG_FILES {
        let path = home.join(rel);
        if path.exists() {
            let entry = format!(
                "config/active-profile/{}.redacted.txt",
                rel.replace('/', "__")
            );
            let _ = bundle.add_redacted_file(&path, &entry);
        }
    }
}

fn add_log_directories(bundle: &mut DebugBundleWriter, snapshot: &DebugStateSnapshot) {
    let mut seen = HashSet::new();
    add_log_dir_if_exists(
        bundle,
        Path::new(&snapshot.hermes_home).join("logs"),
        "logs/active-profile",
        &mut seen,
    );

    let base = Path::new(&snapshot.hermes_home_base);
    add_log_dir_if_exists(bundle, base.join("logs"), "logs/default-profile", &mut seen);
    // Desktop shell panics (see install_panic_log in main.rs).
    add_log_dir_if_exists(
        bundle,
        crate::process::runtime::runtime_root().join("logs"),
        "logs/desktop",
        &mut seen,
    );

    let profiles_dir = base.join("profiles");
    if let Ok(entries) = fs::read_dir(&profiles_dir) {
        let mut entries = entries.filter_map(Result::ok).collect::<Vec<_>>();
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let profile_name = sanitize_component(&entry.file_name().to_string_lossy());
            add_log_dir_if_exists(
                bundle,
                path.join("logs"),
                &format!("logs/profiles/{profile_name}"),
                &mut seen,
            );
        }
    }
}

fn add_runtime_artifacts(bundle: &mut DebugBundleWriter, snapshot: &DebugStateSnapshot) {
    for (path, entry) in [
        (
            runtime::last_good_record_path(),
            "runtime/last-good.json.redacted.txt",
        ),
        (
            runtime::bad_versions_path(),
            "runtime/bad-versions.json.redacted.txt",
        ),
    ] {
        if path.exists() {
            let _ = bundle.add_redacted_file(&path, entry);
        }
    }

    if let Some(path) = snapshot
        .runtime_info
        .get("currentRecordPath")
        .and_then(Value::as_str)
    {
        let path = Path::new(path);
        if path.exists() {
            let _ = bundle.add_redacted_file(path, "runtime/current.json.redacted.txt");
        }
    }

    if let Some(path) = snapshot
        .desktop_state
        .get("dashboard")
        .and_then(|v| v.get("ownershipMarkerPath"))
        .and_then(Value::as_str)
    {
        let path = Path::new(path);
        if path.exists() {
            let _ = bundle.add_redacted_file(path, "runtime/desktop-owner.json.redacted.txt");
        }
    }

    if let Some(dir) = snapshot
        .runtime_info
        .get("gatewayRuntimeDir")
        .and_then(Value::as_str)
    {
        let path = Path::new(dir);
        if path.exists() {
            let _ = bundle.add_redacted_dir(path, "runtime/gateway-runtime");
        }
    }
}

fn add_log_dir_if_exists(
    bundle: &mut DebugBundleWriter,
    path: PathBuf,
    zip_prefix: &str,
    seen: &mut HashSet<PathBuf>,
) {
    if !path.exists() {
        return;
    }
    let key = path.canonicalize().unwrap_or_else(|_| path.clone());
    if !seen.insert(key) {
        return;
    }
    let _ = bundle.add_redacted_dir(&path, zip_prefix);
}

fn proxy_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    upper.ends_with("_PROXY")
        || upper.starts_with("HERMES_MANAGED_PROXY_")
        || matches!(
            upper.as_str(),
            "PROXY-AUTHORIZATION" | "PROXY_AUTHORIZATION"
        )
}

fn selected_environment() -> Value {
    let mut vars = serde_json::Map::new();
    let mut summaries = Vec::new();
    for (key, value) in std::env::vars_os() {
        let Some(key) = key.to_str() else {
            continue;
        };
        if proxy_key(key) {
            // Never put the original value in the captured JSON, even briefly.
            let scheme = value
                .to_str()
                .and_then(|v| v.split_once("://"))
                .map(|(s, _)| s.to_ascii_lowercase())
                .filter(|s| matches!(s.as_str(), "http" | "https" | "socks5" | "socks5h"));
            summaries.push(json!({"name":key,"source":"environment","configured":!value.is_empty(),"scheme":scheme}));
        } else if key.starts_with("HERMES_")
            || key.starts_with("TAURI_")
            || matches!(key, "RUST_LOG" | "RUST_BACKTRACE")
        {
            vars.insert(
                key.to_owned(),
                Value::String(value.to_string_lossy().into_owned()),
            );
        }
    }
    vars.insert("proxySettings".into(), Value::Array(summaries));
    let summary = match crate::network_proxy::current() {
        Ok(pool) => json!({
            "mode":pool.config.mode,
            "manualScheme":(pool.config.mode==crate::network_proxy::Mode::Manual).then(||pool.config.manual.scheme()),
            "system":pool.summary(),
        }),
        Err(code) => json!({"error":crate::network_proxy::describe_error(code), "code": code}),
    };
    vars.insert("networkProxy".into(), summary);
    Value::Object(vars)
}

fn debug_output_dir() -> PathBuf {
    dirs::download_dir()
        .or_else(dirs::document_dir)
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Hermes Debug Reports")
}

fn unique_debug_zip_path(output_dir: &Path, unix_ms: u128) -> PathBuf {
    let mut path = output_dir.join(format!("hermes-debug-{unix_ms}.zip"));
    let mut i = 2;
    while path.exists() {
        path = output_dir.join(format!("hermes-debug-{unix_ms}-{i}.zip"));
        i += 1;
    }
    path
}

fn now_unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn shell_quote(value: &str) -> String {
    if value.is_empty() {
        return "''".to_string();
    }
    if value
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '.' | '_' | '-' | ':' | '='))
    {
        return value.to_string();
    }
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn redact_json(value: &Value) -> Value {
    match value {
        Value::String(s) => Value::String(redact_text(s)),
        Value::Array(items) => {
            let mut mask_next = false;
            Value::Array(
                items
                    .iter()
                    .map(|item| {
                        let mask = mask_next;
                        mask_next = item.as_str().is_some_and(|arg| {
                            arg.starts_with("--") && !arg.contains('=') && is_sensitive_key(arg)
                        });
                        if mask {
                            json!("***")
                        } else {
                            redact_json(item)
                        }
                    })
                    .collect(),
            )
        }
        Value::Object(map) => {
            let mut next = serde_json::Map::new();
            for (key, value) in map {
                let safe = if is_sensitive_key(key) && !value.is_boolean() {
                    json!("***")
                } else {
                    redact_json(value)
                };
                next.insert(redact_text(key), safe);
            }
            Value::Object(next)
        }
        other => other.clone(),
    }
}

fn redact_assignments(text: &str, format: PathFormat) -> String {
    let mut out = String::new();
    let mut offset = 0;
    // Scan names first so "stderr: KEY=..." and "url=...?token=..." cannot
    // swallow nested assignments. A quoted secret is consumed in its entirety.
    for captures in ASSIGNMENT_RE.captures_iter(text) {
        let key = captures.get(1).or_else(|| captures.get(2)).unwrap();
        if key.start() < offset {
            continue;
        }
        let decoded = urlencoding::decode(key.as_str()).unwrap_or_else(|_| key.as_str().into());
        if !is_sensitive_key(&decoded) {
            continue;
        }
        let start = captures.get(0).unwrap().end();
        let query = text[..key.start()].ends_with(['?', '&', '#'])
            && text[..start].trim_end().ends_with('=')
            && !text[start..].starts_with(['"', '\'']);
        let pattern = if query {
            &QUERY_VALUE_RE
        } else if proxy_key(&decoded) && !text[start..].starts_with(['"', '\'']) {
            &PROXY_VALUE_RE
        } else {
            &VALUE_RE
        };
        let Some(value) = pattern.find(&text[start..]) else {
            continue;
        };
        out.push_str(&text[offset..start]);
        if format != PathFormat::LocalBundle
            && value
                .as_str()
                .split_whitespace()
                .next()
                .is_some_and(|s| s.eq_ignore_ascii_case("bearer"))
            && value.as_str().contains([' ', '\t'])
        {
            out.push_str("Bearer ");
        }
        match value.as_str().as_bytes()[0] {
            b'"' => out.push_str(r#""***""#),
            b'\'' => out.push_str("'***'"),
            _ => out.push_str("***"),
        }
        offset = start + value.end();
    }
    out.push_str(&text[offset..]);
    out
}

fn is_allowlisted_url_host(host_port: &str) -> bool {
    let host = if let Some(rest) = host_port.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    let lower = host.to_ascii_lowercase();
    if lower == "localhost" || lower == "::1" {
        return true;
    }
    lower
        .parse::<std::net::Ipv4Addr>()
        .is_ok_and(|ip| ip.is_loopback() || ip.is_unspecified())
}

fn scrub_url_queries(text: &str) -> String {
    URL_QUERY_RE
        .replace_all(text, |caps: &regex::Captures<'_>| {
            let prefix = &caps[1];
            let host_port = &caps[2];
            let query = &caps[3];
            if is_allowlisted_url_host(host_port) || query == "<query>" {
                caps[0].to_string()
            } else {
                format!("{prefix}?<query>")
            }
        })
        .into_owned()
}

fn current_home_variants() -> Vec<String> {
    let mut raw_homes: Vec<String> = Vec::new();
    for key in ["HOME", "USERPROFILE"] {
        if let Ok(val) = std::env::var(key) {
            raw_homes.push(val);
        }
    }
    if let Some(dir) = dirs::home_dir() {
        raw_homes.push(dir.to_string_lossy().into_owned());
    }
    let mut variants: Vec<String> = Vec::new();
    for raw in raw_homes {
        let trimmed = raw.trim().trim_end_matches(['/', '\\']);
        if trimmed.len() < 3 || (trimmed.len() == 2 && trimmed.ends_with(':')) {
            continue;
        }
        variants.push(trimmed.to_string());
        if trimmed.contains('\\') {
            variants.push(trimmed.replace('\\', "\\\\"));
            variants.push(trimmed.replace('\\', "/"));
        }
    }
    variants.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    variants.dedup();
    variants
}

fn replace_path_prefix_bounded(text: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() || !text.contains(needle) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    while let Some(rel) = text[cursor..].find(needle) {
        let start = cursor + rel;
        let end = start + needle.len();
        let before_ok = text[..start]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric() && c != '_');
        let after_ok = text[end..].chars().next().is_none_or(|c| {
            matches!(
                c,
                '/' | '\\' | '"' | '\'' | '`' | ',' | ';' | ':' | ')' | ']' | '}' | '<' | '>'
            ) || c.is_whitespace()
        });
        if before_ok && after_ok {
            out.push_str(&text[cursor..start]);
            out.push_str(replacement);
            cursor = end;
        } else {
            out.push_str(&text[cursor..end]);
            cursor = end;
        }
    }
    out.push_str(&text[cursor..]);
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum PathFormat {
    LocalBundle,
    Cloud,
    PreserveLocalForAgent,
}

fn redact_user_paths(text: &str, homes: &[String], format: PathFormat) -> String {
    let (exact, generic) = match format {
        PathFormat::LocalBundle => ("<home>", "$1<home>$3"),
        PathFormat::Cloud => ("<HOME>", "$1$2<USER>$3"),
        PathFormat::PreserveLocalForAgent => return text.to_owned(),
    };
    let mut current = text.to_string();
    for home in homes {
        current = replace_path_prefix_bounded(&current, home, exact);
    }
    let current = WIN_HOME_RE.replace_all(&current, generic);
    UNIX_HOME_RE.replace_all(&current, generic).into_owned()
}

fn scrub_emails(text: &str) -> String {
    let text = EMAIL_RE.replace_all(text, "<email>");
    EMAIL_SLUG_RE
        .replace_all(&text, "${1}<email>${2}")
        .into_owned()
}

/// Feedback preserves the OS-specific root, never the local username.
pub fn redact_feedback_text(input: &str) -> String {
    redact_diagnostic_text(input, PathFormat::Cloud)
}

pub(crate) fn redact_text(input: &str) -> String {
    redact_diagnostic_text(input, PathFormat::LocalBundle)
}

pub(super) fn redact_diagnostic_text(input: &str, format: PathFormat) -> String {
    let text = BOT_WEBHOOK_RE.replace_all(input, "***");
    let text = USERINFO_RE.replace_all(&text, "${1}***@");
    let text = redact_assignments(&text, format);
    let text = WS_TICKET_RE.replace_all(&text, "${1}***");
    let text = BEARER_RE.replace_all(&text, "${1}***");
    let text = BASIC_RE.replace_all(&text, |captures: &regex::Captures<'_>| {
        // Standalone Basic credentials must decode to user:pass. Ordinary
        // phrases such as "Basic settings" must remain readable.
        if STANDARD
            .decode(&captures[2])
            .is_ok_and(|bytes| bytes.contains(&b':'))
        {
            format!("{}***", &captures[1])
        } else {
            captures[0].to_string()
        }
    });
    let text = LONG_TOKEN_RE.replace_all(&text, "***");
    let text = scrub_url_queries(&text);
    let text = if format == PathFormat::PreserveLocalForAgent {
        text
    } else {
        redact_user_paths(&text, &current_home_variants(), format)
    };
    scrub_emails(&text)
}

pub(super) fn is_sensitive_key(key: &str) -> bool {
    proxy_key(key) || (SENSITIVE_KEY_RE.is_match(key) && !METRIC_KEY_RE.is_match(key))
}

fn join_entry_path(prefix: &str, rel: &Path) -> String {
    let mut out = safe_entry_name(prefix);
    for component in rel.components() {
        if let std::path::Component::Normal(part) = component {
            out.push('/');
            out.push_str(&sanitize_component(&part.to_string_lossy()));
        }
    }
    out
}

fn safe_entry_name(name: &str) -> String {
    name.split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .map(sanitize_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn sanitize_component(value: &str) -> String {
    let out = value
        .chars()
        .map(|c| match c {
            '/' | '\\' | '\0' | '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect::<String>();
    if out.is_empty() {
        "_".to_string()
    } else {
        out
    }
}

fn zip_err(err: zip::result::ZipError) -> AppError {
    AppError::FileError("无法写入诊断压缩包".into()).with_raw(err)
}

fn debug_bundle_readme(window_title: &str) -> String {
    format!(
        "{window_title} 诊断包。\n\n此压缩包包含桌面端和内核的运行信息、调试面板快照、已脱敏的设置摘要，以及数据目录和本地服务目录中的日志。\n导出时已自动脱敏密钥凭据、邮箱地址、本机用户主目录用户名以及外部 URL 查询参数。\n请将完整压缩包提供给开发者用于排查问题。\n"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::win_console::HideConsoleWindow;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    #[test]
    fn redacts_bare_keys_jwts_and_bot_webhooks() {
        for secret in [
            "sk-ant-0123456789ABCDE-",
            "AIzaXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX-",
            "AKIA1234567890ABCDEF",
            "ASIA1234567890ABCDEF",
            "eyJ0123456789.aBcDeFGhIJ.kLMnoPqrS-",
            "https://open.feishu.cn/open-apis/bot/v2/hook/private-code",
            "https://open.larksuite.com/open-apis/bot/v2/hook/private-code",
            "https://oapi.dingtalk.com/robot/send?access_token=private&timestamp=123&sign=private",
            "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private",
        ] {
            assert_eq!(
                redact_text(&format!("error {secret} failed")),
                "error *** failed"
            );
            assert_eq!(
                redact_json(&json!({(secret): secret})),
                json!({"***": "***"})
            );
            let escaped =
                serde_json::to_string(&json!({"nested": json!({"value": secret}).to_string()}))
                    .unwrap();
            let clean: Value = serde_json::from_str(&redact_feedback_text(&escaped)).unwrap();
            let inner: Value = serde_json::from_str(clean["nested"].as_str().unwrap()).unwrap();
            assert_eq!(inner["value"], "***");
        }
    }

    #[test]
    fn preserves_embedded_sk_words() {
        let text = "hermes-task-scheduler-worker disk-space-monitor-warning ask-clarify-tool-response mask-diagnostic-authorization";
        assert_eq!(redact_text(text), text);
        assert_eq!(redact_feedback_text(text), text);
    }

    #[test]
    fn preserves_prose_after_user_paths() {
        let input = "Error reading /Users/alice while loading config.yaml\nCannot copy /Users/alice to sub/dir\nOpening /home/bob failed with error\nCannot copy C:\\Users\\alice to sub\\dir";
        for (format, mac, linux, win) in [
            (PathFormat::LocalBundle, "<home>", "<home>", "<home>"),
            (
                PathFormat::Cloud,
                "/Users/<USER>",
                "/home/<USER>",
                "C:\\Users\\<USER>",
            ),
        ] {
            let expected = format!("Error reading {mac} while loading config.yaml\nCannot copy {mac} to sub/dir\nOpening {linux} failed with error\nCannot copy {win} to sub\\dir");
            assert_eq!(redact_user_paths(input, &[], format), expected);
        }
    }

    #[test]
    fn masks_usernames_in_diagnostics() {
        let paths = r"/Users/alice/x /Users/alice2/y /home/bob/file C:\Users\carol\log C:\\Users\\carol\\log";
        let homes = ["/Users/alice".to_string()];
        assert_eq!(
            redact_user_paths(paths, &homes, PathFormat::Cloud),
            r"<HOME>/x /Users/<USER>/y /home/<USER>/file C:\Users\<USER>\log C:\\Users\\<USER>\\log"
        );
        let cloud = redact_feedback_text(
            r"C:\Users\Jane Doe\log /home/bob/file jane@example.org https://example.org/home/docs?code=secret",
        );
        assert_eq!(
            cloud,
            r"C:\Users\<USER>\log /home/<USER>/file <email> https://example.org/home/docs?<query>"
        );
        assert_eq!(redact_feedback_text(&cloud), cloud);
        let out = redact_text(paths);
        for name in ["alice", "bob", "carol"] {
            assert!(!out.contains(name), "{out}");
        }
        assert_eq!(redact_text(&out), out);
    }

    #[test]
    fn redacts_tokens_in_text() {
        let input = "Authorization: Bearer abcdefghijklmnop\napi_key=sk-abcdefghijklmnop123456\nurl=/api/ws?token=secret-token";
        let out = redact_text(input);
        assert!(!out.contains("abcdefghijklmnop"));
        assert!(!out.contains("secret-token"));
        assert!(out.contains("Authorization: ***"));
        assert!(out.contains("api_key=***"));
        assert!(out.contains("?token=***"));
    }

    #[test]
    fn redacts_sensitive_json_fields() {
        let value = json!({
            "sessionToken": "abc123456789",
            "nested": { "api_key": "sk-abcdefghijklmnop123456", "normal": "ok" }
        });
        let out = redact_json(&value);
        assert_eq!(out["sessionToken"], "***");
        assert_eq!(out["nested"]["api_key"], "***");
        assert_eq!(out["nested"]["normal"], "ok");
    }

    #[test]
    fn redacts_compound_keys_and_complete_quoted_values() {
        let out = redact_text(
            r#"FEISHU_ENCRYPT_KEY=privateEnc API_SERVER_KEY=privateServer
FEISHU_APP_SECRET='private app value' OPENAI_API_KEY=privateOpenAI
export ANTHROPIC_API_KEY="private \"quoted\" tail" FOO_PASSWORD=privatePass
FOO_SECRET="a b c" BAR_TOKEN=privateToken OTHER_KEY=privateOther
{"webappBasicAuthPasswordHash":"privateHash","APP_TOKEN_BACKUP":"privateBackup","port":9120}"#,
        );
        for fragment in ["private", "app value", "quoted", "tail", "b c"] {
            assert!(!out.contains(fragment), "{out}");
        }
        assert!(out.contains(r#""port":9120"#));
    }

    #[test]
    fn rescue_keeps_bearer_scheme_but_removes_the_credential() {
        let input = "Authorization: Bearer eyJhbGciOi...";
        assert_eq!(redact_feedback_text(input), "Authorization: Bearer ***");
    }

    #[test]
    #[serial_test::serial]
    fn rescue_bundle_contains_both_scrubbed_recovery_records() {
        let dir = TempDir::new().unwrap();
        let previous = std::env::var_os(runtime::RUNTIME_ROOT_ENV);
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, dir.path());
        for path in [
            runtime::last_good_record_path(),
            runtime::bad_versions_path(),
        ] {
            fs::write(
                path,
                r#"{"runtimeVersion":"1.2.3","token":"private-value"}"#,
            )
            .unwrap();
        }
        let zip = dir.path().join("report.zip");
        let mut writer = DebugBundleWriter::new(File::create(&zip).unwrap());
        add_runtime_artifacts(
            &mut writer,
            &DebugStateSnapshot {
                generated_at_unix_ms: 0,
                hermes_home: String::new(),
                hermes_home_base: String::new(),
                current_profile: "default".into(),
                runtime_info: Value::Null,
                desktop_state: Value::Null,
                selected_env: Value::Null,
                smoke_failure_output: String::new(),
            },
        );
        writer.finish().unwrap();
        match previous {
            Some(root) => std::env::set_var(runtime::RUNTIME_ROOT_ENV, root),
            None => std::env::remove_var(runtime::RUNTIME_ROOT_ENV),
        }
        let mut archive = zip::ZipArchive::new(File::open(zip).unwrap()).unwrap();
        for name in ["last-good", "bad-versions"] {
            let mut text = String::new();
            archive
                .by_name(&format!("runtime/{name}.json.redacted.txt"))
                .unwrap()
                .read_to_string(&mut text)
                .unwrap();
            assert!(text.contains("1.2.3"));
            assert!(!text.contains("private-value"));
        }
    }

    #[test]
    fn redacts_auth_headers_proxy_urls_and_ticket_protocols() {
        let out = redact_text(
            "https://privateUser:p%40ss@host/p?token=privateA&profile=dev&token=privateB&api_key=privateC\n\
             http://127.0.0.1:9120/p?token=privateA&profile=dev&token=privateB&api_key=privateC\n\
             url=?%74oken=private;privateTail,privateValue&mode=dev&token=<private>\n\
             HTTP_PROXY=http://privateHttp:privatePwd@proxy:8888\n\
             ALL_PROXY=socks5h://privateProxy:privatePass@proxy:1080\n\
             Authorization: Basic cHJpdmF0ZQ==\nAuthorization: Bearer short\n\
             X-Hermes-Gateway-Ticket: privateHeader\n\
             Sec-WebSocket-Protocol: hermes-gateway-v1, hermes-gateway-ticket.privateWs, hermes-plugin-ticket.privatePlugin",
        );
        for fragment in ["private", "p%40ss", "cHJpdmF0ZQ", "short"] {
            assert!(!out.contains(fragment), "{out}");
        }
        assert!(out.contains("https://***@host/p?<query>"), "{out}");
        assert!(
            out.contains("http://127.0.0.1:9120/p?token=***&profile=dev&token=***&api_key=***"),
            "{out}"
        );
        assert!(!out.contains("proxy:1080"));
        assert_eq!(redact_text(&out), out);
    }

    #[test]
    fn redacts_nested_webapp_env_and_gateway_diagnostics() {
        let out = redact_json(&json!({
            "rendererRuntime": {
                "sessionTokenPresent": false,
                "wsUrl": "wss://host/ws?ticket=privateQuery",
                "nested": [{"gatewayTicket": "privateTicket", "API_SERVER_KEY": "privateServer"}],
                "webappBasicAuth": { "username": "privateUser", "passwordHash": "privateHash" }
            },
            "HERMES_DASHBOARD_BASIC_AUTH_USERNAME": "privateUsername",
            "HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH": "privateHash",
            "HERMES_DASHBOARD_BASIC_AUTH_SECRET": "privateSecret",
            "HTTP_PROXY": "http://privateUser:privatePass@proxy:8080"
        }));
        assert!(!out.to_string().contains("private"), "{out}");
        assert_eq!(out["rendererRuntime"]["sessionTokenPresent"], false);
    }

    #[test]
    fn safe_entry_name_strips_path_traversal() {
        assert_eq!(safe_entry_name("logs/../evil/./x"), "logs/evil/x");
        assert_eq!(safe_entry_name("/absolute/path"), "absolute/path");
    }

    #[test]
    fn network_proxy_preferences_and_launch_records_are_excluded_before_read() {
        let dir = TempDir::new().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir_all(&logs).unwrap();
        for name in [
            "network-proxy.json",
            "network-proxy.launch.json",
            "network-proxy-abc123.json",
            "network-proxy-abc123.launch.json",
            ".network-proxy.json.saving-123-4.tmp",
            ".network-proxy-abc123.launch.json.saving-1-2.tmp",
        ] {
            fs::write(
                logs.join(name),
                r#"{"host":"privateHost","bypass":["privateSite"]}"#,
            )
            .unwrap();
        }
        let zip = dir.path().join("report.zip");
        let mut writer = DebugBundleWriter::new(File::create(&zip).unwrap());
        writer.add_redacted_dir(&logs, "logs").unwrap();
        assert_eq!(writer.source_bytes, 0);
        writer.finish().unwrap();
        assert!(zip::ZipArchive::new(File::open(zip).unwrap())
            .unwrap()
            .is_empty());
    }

    #[test]
    fn gateway_runtime_omits_raw_host_tokens_including_atomic_write_temps() {
        let dir = TempDir::new().unwrap();
        let runtime = dir.path().join("gateway-runtime");
        let state = runtime.join("host-state");
        fs::create_dir_all(&state).unwrap();
        for name in ["host-serve.token", "host-gateway.token.tmp"] {
            fs::write(state.join(name), "opaque-without-key-or-prefix").unwrap();
        }
        fs::write(state.join("host-serve.json"), r#"{"pid":1234}"#).unwrap();
        let zip = dir.path().join("report.zip");
        let mut writer = DebugBundleWriter::new(File::create(&zip).unwrap());
        writer
            .add_redacted_dir(&runtime, "runtime/gateway-runtime")
            .unwrap();
        writer.finish().unwrap();
        let archive = zip::ZipArchive::new(File::open(zip).unwrap()).unwrap();
        assert_eq!(
            archive.file_names().collect::<Vec<_>>(),
            ["runtime/gateway-runtime/host-state/host-serve.json"]
        );
    }

    #[test]
    fn redacts_cli_arguments_and_standalone_http_credentials() {
        let out = redact_json(&json!({
            "commandLine": "gateway --token privateArg --api-key 'private key' --port 9120",
            "commandArgs": ["--token", "privateArg", "--api-key", "private key", "--port", "9120"],
            "message": "Basic dXNlcjpwYXNz Bearer privateBearer",
            "stats": "Basic settings: tokenizer=fast token_count=18 max_tokens=1024",
        }));
        assert!(!out.to_string().contains("private"), "{out}");
        assert!(!out.to_string().contains("dXNlcjpwYXNz"));
        assert_eq!(out["commandArgs"][5], "9120");
        assert_eq!(
            out["stats"],
            "Basic settings: tokenizer=fast token_count=18 max_tokens=1024"
        );
    }

    #[test]
    fn bundle_redacts_config_smoke_failure_output_and_diagnostics_at_write_time() {
        let dir = TempDir::new().unwrap();
        let home = dir.path();
        fs::write(
            home.join("config.yaml"),
            "webapp:\n  basic_auth:\n    password: |\n      private multi\n      line tail\nport: 9120\n",
        ).unwrap();
        fs::write(
            home.join(".env"),
            "FEISHU_ENCRYPT_KEY=privateEnv\nAPI_SERVER_KEY=\"private value tail\"\n\
             HERMES_DASHBOARD_BASIC_AUTH_PASSWORD_HASH=privateHash\nCUSTOM_CREDENTIAL=privateOpaque\n",
        )
        .unwrap();
        fs::write(
            home.join("auth.json"),
            r#"{"providers":[{"api_key":"private one tail","ticket":"privateAuth","refresh\u005ftoken":"privateRefresh"}]}"#,
        )
        .unwrap();
        fs::write(
            home.join(".anthropic_oauth.json"),
            r#"{"accessToken":"private access tail","refreshToken":"privateRefresh"}"#,
        )
        .unwrap();
        let snapshot = DebugStateSnapshot {
            generated_at_unix_ms: 0,
            hermes_home: home.to_string_lossy().into_owned(),
            hermes_home_base: String::new(),
            current_profile: "default?token=privateManifest".into(),
            runtime_info: json!({"stderr": "Authorization: Basic cHJpdmF0ZQ=="}),
            desktop_state: json!({
                "lastRuntimeError": "gateway failed ?token=privateError",
                "startupWaterfall": crate::bootstrap::progress::Startup::default().snapshot().waterfall,
            }),
            selected_env: json!({"HERMES_DASHBOARD_BASIC_AUTH_PASSWORD": "privatePassword"}),
            smoke_failure_output: "stderr: API_SERVER_KEY=\"private smoke tail\"\nstdout: https://privateUser:privatePass@host?token=privateSmoke".into(),
        };
        let zip = home.join("report.zip");
        let mut writer = DebugBundleWriter::new(File::create(&zip).unwrap());
        add_config_snapshots(&mut writer, &snapshot);
        add_diagnostics(
            &mut writer,
            &snapshot,
            ExportDebugBundleInput {
                renderer_diagnostics: Some(
                    json!({"rendererRuntime":{"sessionToken":"privateSession"}}),
                ),
                frontend_debug: Some(json!({"stdout":"FEISHU_ENCRYPT_KEY=privateKey"})),
            },
        )
        .unwrap();
        writer.finish().unwrap();

        let mut archive = zip::ZipArchive::new(File::open(zip).unwrap()).unwrap();
        assert_eq!(archive.len(), 11);
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let mut text = String::new();
            entry.read_to_string(&mut text).unwrap();
            for fragment in ["private", "tail", "cHJpdmF0ZQ"] {
                assert!(!text.contains(fragment), "{}: {text}", entry.name());
            }
            assert!(text.contains("***"), "{}: {text}", entry.name());
            if entry.name().ends_with(".json") {
                serde_json::from_str::<Value>(&text).unwrap();
            }
            if entry.name() == "diagnostics/desktop-state.json" {
                let state: Value = serde_json::from_str(&text).unwrap();
                let boot = &state["startupWaterfall"];
                assert_eq!(boot["phase"], "checking-env");
                assert_eq!(boot["launchKind"], "cold_start");
                assert!(boot["rustEnvMs"].is_u64());
                assert!(boot.get("message").is_none());
            }
            if entry.name().ends_with("config.yaml.redacted.txt") {
                assert!(text.contains("9120"));
            }
            if entry.name() == "runtime/smoke-check.txt" {
                assert!(text.contains("stderr:") && text.contains("stdout:"));
            }
        }
    }

    #[test]
    fn bundle_writer_collects_redacted_log_dir() {
        let dir = TempDir::new().unwrap();
        let logs = dir.path().join("logs");
        fs::create_dir_all(&logs).unwrap();
        fs::write(logs.join("agent.log"), "hello token=secret-value\n").unwrap();
        let zip_path = dir.path().join("debug.zip");
        let file = File::create(&zip_path).unwrap();
        let mut writer = DebugBundleWriter::new(file);
        writer.add_redacted_dir(&logs, "logs/active").unwrap();
        writer.finish().unwrap();

        let file = File::open(zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();
        let mut entry = archive.by_name("logs/active/agent.log").unwrap();
        let mut content = String::new();
        entry.read_to_string(&mut content).unwrap();
        assert!(content.contains("token=***"));
        assert!(!content.contains("secret-value"));
    }

    #[test]
    fn debug_bundle_readme_uses_compiled_window_title() {
        let current = debug_bundle_readme(crate::identity::APP_IDENTITY.window_title);
        assert!(current.starts_with(&format!(
            "{} 诊断包。\n\n",
            crate::identity::APP_IDENTITY.window_title
        )));
        if crate::identity::APP_IDENTITY.app_identifier == crate::identity::COMMUNITY_APP_IDENTIFIER
        {
            assert!(current.starts_with("Hermes Agent 中文社区桌面版 诊断包。\n\n"));
        } else {
            assert!(!current.contains("Hermes Agent"));
        }

        let custom = debug_bundle_readme("Example Reader");
        assert!(custom.starts_with("Example Reader 诊断包。\n\n"));
        assert!(!custom.contains("Hermes Agent"));
        assert!(custom.contains("邮箱"));
        assert!(custom.contains("用户主目录"));
        assert!(custom.contains("URL 查询参数"));
    }

    #[test]
    fn scrubs_home_paths_emails_and_external_url_queries_preserving_readability() {
        let input = concat!(
            "mac=/Users/alice/Library/Application Support/Hermes/logs/app.log\n",
            "linux=/home/bob/.config/hermes/config.yaml\n",
            "win=C:\\Users\\张三\\AppData\\Roaming\\Hermes\\logs\\gateway.log\n",
            "win_json=\"C:\\\\Users\\\\张三\\\\AppData\\\\Local\\\\Hermes\"\n",
            "email=alice@example.com slug=/Users/alice/.stillfail/homes/alice-gmail-com/agy\n",
            "cb=https://example.com/cb?code=secret&state=123\n",
            "local=http://127.0.0.1:9120/api/sessions?limit=50&token=mySecretTok\n",
            "web=https://example.com/home/docs keep=hermes-agent-cn pkg=pnpm@9.15.0\n",
            "auth_url=https://alice:hunter2@api.example.com/v1/chat?foo=bar"
        );
        let out = redact_text(input);

        for leaked in [
            "/Users/alice",
            "/home/bob",
            "C:\\Users\\张三",
            "C:\\\\Users\\\\张三",
            "alice@example.com",
            "alice-gmail-com",
            "code=secret",
            "state=123",
            "mySecretTok",
            "hunter2",
        ] {
            assert!(!out.contains(leaked), "leaked {leaked} in:\n{out}");
        }

        assert!(
            out.contains("mac=<home>/Library/Application Support/Hermes/logs/app.log"),
            "{out}"
        );
        assert!(
            out.contains("linux=<home>/.config/hermes/config.yaml"),
            "{out}"
        );
        assert!(
            out.contains("win=<home>\\AppData\\Roaming\\Hermes\\logs\\gateway.log"),
            "{out}"
        );
        assert!(
            out.contains("win_json=\"<home>\\\\AppData\\\\Local\\\\Hermes\""),
            "{out}"
        );
        assert!(
            out.contains("email=<email> slug=<home>/.stillfail/homes/<email>/agy"),
            "{out}"
        );
        assert!(out.contains("cb=https://example.com/cb?<query>"), "{out}");
        assert!(
            out.contains("local=http://127.0.0.1:9120/api/sessions?limit=50&token=***"),
            "{out}"
        );
        assert!(out.contains("web=https://example.com/home/docs"), "{out}");
        assert!(out.contains("keep=hermes-agent-cn"), "{out}");
        assert!(out.contains("pkg=pnpm@9.15.0"), "{out}");
        assert!(
            out.contains("auth_url=https://***@api.example.com/v1/chat?<query>"),
            "{out}"
        );
        // Must be idempotent across repeated passes.
        assert_eq!(redact_text(&out), out);
    }

    #[test]
    #[serial_test::serial]
    fn scrubs_custom_env_home_directory() {
        let prev = std::env::var_os("HOME");
        std::env::set_var("HOME", "/opt/custom-users/jane doe");
        let out = redact_text("path=/opt/custom-users/jane doe/hermes/logs/app.log");
        match prev {
            Some(val) => std::env::set_var("HOME", val),
            None => std::env::remove_var("HOME"),
        }
        assert_eq!(out, "path=<home>/hermes/logs/app.log");
    }

    #[test]
    fn escaped_json_url_queries_stay_valid_json_and_zip_entries_are_windows_safe() {
        let escaped = r#"{"payload":"{\"url\":\"https://example.com/cb?code=secret&state=123\",\"host\":\"mirror-aliyun-cn\",\"stream\":\"stream-live-io\"}"}"#;
        let scrubbed = redact_text(escaped);
        let outer: Value =
            serde_json::from_str(&scrubbed).expect("outer JSON must stay valid after scrubbing");
        let inner_raw = outer["payload"].as_str().unwrap();
        let inner: Value =
            serde_json::from_str(inner_raw).expect("inner escaped JSON must stay valid");
        assert_eq!(inner["url"], "https://example.com/cb?<query>");
        assert_eq!(inner["host"], "mirror-aliyun-cn");
        assert_eq!(inner["stream"], "stream-live-io");

        // Windows-illegal characters introduced by placeholders (<email>, <home>, ?<query>)
        // must be sanitized in zip entry paths.
        let safe = safe_entry_name(&redact_text(
            "logs/alice@example.com/cb?code=secret/app.log",
        ));
        assert!(
            !safe
                .chars()
                .any(|c| matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*')),
            "zip entry contains Windows-illegal chars: {safe}"
        );
        assert_eq!(safe, "logs/_email_/cb_code=secret/app.log");
    }

    #[test]
    #[serial_test::serial]
    fn proxy_values_are_discarded_before_bundle_redaction() {
        const CHILD: &str = "PROXY_BUNDLE_TEST_CHILD";
        if std::env::var_os(CHILD).is_none() {
            let root = tempfile::tempdir().unwrap();
            let mut cmd = std::process::Command::new(std::env::current_exe().unwrap());
            cmd.hide_console_window();
            cmd.env(runtime::RUNTIME_ROOT_ENV, root.path())
                .arg("proxy_values_are_discarded_before_bundle_redaction")
                .arg("--nocapture")
                .env(CHILD, "1");
            for key in [
                "HTTP_PROXY",
                "https_proxy",
                "No_Proxy",
                "DDGS_PROXY",
                "primp_proxy",
                "WS_PROXY",
                "wss_proxy",
                "SOCKS_PROXY",
                "HERMES_OTHER_PROXY",
                "HERMES_MANAGED_PROXY_URL",
                "HERMES_MANAGED_PROXY_BYPASS",
            ] {
                cmd.env(key, "http://privateUser:privatePass@secretHost:1234");
            }
            assert!(cmd.status().unwrap().success());
            return;
        }
        let raw = selected_environment();
        for word in ["privateUser", "privatePass", "secretHost"] {
            assert!(!raw.to_string().contains(word));
        }
        let summaries = raw["proxySettings"].as_array().unwrap();
        for name in [
            "HTTP_PROXY",
            "primp_proxy",
            "DDGS_PROXY",
            "HERMES_OTHER_PROXY",
        ] {
            let item = summaries.iter().find(|v| v["name"] == name).unwrap();
            assert_eq!(item["configured"], true);
            assert_eq!(item["scheme"], "http");
        }
        let out=redact_text("HERMES_MANAGED_PROXY_URL=socks5h://secretHost:1234\nProxy-Authorization: Basic sensitive\nNO_PROXY=secretHost,secondHost\nDDGS_PROXY=secretHost");
        for word in ["secretHost", "secondHost", "sensitive"] {
            assert!(!out.contains(word));
        }
    }
}
