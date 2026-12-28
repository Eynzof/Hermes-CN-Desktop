// Profile switching command.
//
// Replaces the switchProfile IPC handler at
// hermes-cn-ui-v1/apps/desktop/src/main/main.ts lines 669-794.
//
// Stops the current dashboard, spawns a new one pointing at the target
// profile's HERMES_HOME, and handles failure recovery (fall back to the
// previous profile if the new one fails to boot).

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::restart::{self, RespawnOutcome};
use crate::error::AppError;
use crate::profile_name::is_valid_profile_name;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchProfileInput {
    pub name: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchProfileResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gateway_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hermes_home: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recovered_previous_profile: Option<bool>,
    /// True when switched in-place on a multiplexed unified Managed Gateway
    /// without restarting the backend process or disconnecting `/api/ws`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soft_switched: Option<bool>,
}

fn profile_hermes_home(base: &str, profile: &str) -> PathBuf {
    if profile == "default" {
        PathBuf::from(base)
    } else {
        Path::new(base).join("profiles").join(profile)
    }
}

fn active_profile_sticky_path(base: &str) -> PathBuf {
    Path::new(base).join("active_profile")
}

fn write_active_profile_sticky(base: &str, profile: &str) {
    let path = active_profile_sticky_path(base);
    if profile == "default" {
        let _ = fs::remove_file(&path);
    } else {
        let _ = fs::write(&path, profile);
    }
}

pub fn read_active_profile_sticky(base: &str) -> String {
    let path = active_profile_sticky_path(base);
    match fs::read_to_string(&path) {
        Ok(content) => {
            let trimmed = content.trim().to_string();
            if trimmed.is_empty() {
                "default".to_string()
            } else {
                trimmed
            }
        }
        Err(_) => "default".to_string(),
    }
}

#[tauri::command]
pub async fn switch_profile(
    input: SwitchProfileInput,
    state: State<'_, AppState>,
) -> Result<SwitchProfileResult, AppError> {
    let name = input.name.trim().to_string();

    if !is_valid_profile_name(&name) {
        return Ok(SwitchProfileResult {
            ok: false,
            error: Some(format!("无效的档案名称：{}", name)),
            ..Default::default()
        });
    }

    // Check preconditions
    let (base, current_profile, _owns_process, previous_home, is_unified_gateway) = {
        let inner = state.inner.lock()?;

        // Profile switching requires a desktop-owned managed backend. Attached
        // local or remote agents own their own process/lifecycle.
        if inner.connection_mode != crate::connection::ConnectionMode::Managed {
            return Ok(SwitchProfileResult {
                ok: false,
                error: Some("当前连接的不是本机内核，不支持在桌面端切换 Profile".to_string()),
                ..Default::default()
            });
        }

        if !inner
            .dashboard_handle
            .as_ref()
            .map(|h| h.owns_process)
            .unwrap_or(false)
        {
            return Ok(SwitchProfileResult {
                ok: false,
                error: Some("当前桌面端并非本机内核的托管者，无法切换档案".to_string()),
                ..Default::default()
            });
        }

        let unified_gateway = inner.native_gateway.is_some();

        if name == inner.current_profile {
            return Ok(SwitchProfileResult {
                ok: true,
                profile_name: Some(inner.current_profile.clone()),
                api_base_url: Some(inner.api_base_url.clone()),
                gateway_url: Some(inner.gateway_url.clone()),
                session_token: inner.session_token.clone(),
                hermes_home: Some(inner.hermes_home.clone()),
                soft_switched: unified_gateway.then_some(true),
                ..Default::default()
            });
        }

        (
            inner.hermes_home_base.clone(),
            inner.current_profile.clone(),
            true,
            inner.hermes_home.clone(),
            unified_gateway,
        )
    };

    let new_home = profile_hermes_home(&base, &name);
    if name != "default" && !new_home.exists() {
        return Ok(SwitchProfileResult {
            ok: false,
            error: Some(format!("找不到档案目录：{}", new_home.display())),
            ..Default::default()
        });
    }

    // Unified Managed Gateway serves every profile multiplexed from one process:
    // persist the sticky active profile locally in Rust and update AppState in
    // place. Only the profile-scoped renderer link is retired.
    if is_unified_gateway {
        return soft_switch_unified_gateway(&state, &name, &base, &new_home);
    }

    // Claim the shared dashboard-restart guard (RAII) so a profile switch and a
    // YOLO toggle / update install can't race two restarts or leak the flag (#16).
    let Some(_guard) = restart::RestartGuard::try_begin(&state)? else {
        return Ok(SwitchProfileResult {
            ok: false,
            error: Some("运行时正在切换中，请稍后再试".to_string()),
            ..Default::default()
        });
    };

    let result = do_switch_profile(
        &state,
        &name,
        &new_home.to_string_lossy(),
        &base,
        &current_profile,
        &previous_home,
    )
    .await;

    Ok(result)
}

fn soft_switch_unified_gateway(
    state: &AppState,
    name: &str,
    base: &str,
    new_home: &Path,
) -> Result<SwitchProfileResult, AppError> {
    // Serialize soft switch with managed restarts/stops via RestartGuard so an
    // in-flight `spawn_and_adopt` cannot overwrite `inner.hermes_home` with a
    // stale pre-switch profile home (#16).
    let Some(_guard) = restart::RestartGuard::try_begin(state)? else {
        return Ok(SwitchProfileResult {
            ok: false,
            error: Some("运行时正在切换中，请稍后再试".to_string()),
            ..Default::default()
        });
    };
    let new_home_str = new_home.to_string_lossy().to_string();
    let sandbox_offline = crate::ui_store::artifact_sandbox_offline(&new_home_str);
    let (api_base_url, gateway_url) = {
        let mut inner = state.inner.lock()?;
        if inner.dashboard_handle.is_none() {
            return Ok(SwitchProfileResult {
                ok: false,
                error: Some("内置网关当前未运行，无法切换档案".to_string()),
                ..Default::default()
            });
        }
        write_active_profile_sticky(base, name);
        inner.gateway_links.invalidate();
        inner.current_profile = name.to_string();
        inner.hermes_home = new_home_str.clone();
        // Unified multiplexed Gateway never uses process-global HERMES_YOLO_MODE.
        inner.yolo_mode = false;
        if let Some(ref sandbox) = inner.preview_sandbox {
            sandbox.set_pure_offline(sandbox_offline);
        }
        (inner.api_base_url.clone(), inner.gateway_url.clone())
    };
    Ok(SwitchProfileResult {
        ok: true,
        profile_name: Some(name.to_string()),
        api_base_url: Some(api_base_url),
        gateway_url: Some(gateway_url),
        session_token: None,
        hermes_home: Some(new_home_str),
        error: None,
        recovered_previous_profile: None,
        soft_switched: Some(true),
    })
}

fn commit_switched_profile_state(state: &AppState, name: &str, new_home: &str, base: &str) {
    let (yolo_effective, sandbox_offline) = restart::read_profile_runtime_flags(new_home);
    if let Ok(mut inner) = state.inner.lock() {
        inner.gateway_links.invalidate();
        inner.current_profile = name.to_string();
        inner.hermes_home = new_home.to_string();
        restart::apply_profile_runtime_flags(&mut inner, yolo_effective, sandbox_offline);
    }
    write_active_profile_sticky(base, name);
}

async fn do_switch_profile(
    state: &State<'_, AppState>,
    name: &str,
    new_home: &str,
    base: &str,
    previous_profile: &str,
    previous_home: &str,
) -> SwitchProfileResult {
    let (host, port) = restart::host_and_port();

    // Stop the current dashboard and respawn against the target profile's home,
    // falling back to the previous profile's home if the target fails to boot.
    let respawn =
        match restart::respawn_managed_dashboard(state, &host, port, new_home, previous_home).await
        {
            Ok(r) => r,
            Err(e) => {
                return SwitchProfileResult {
                    ok: false,
                    error: Some(e.to_string()),
                    ..Default::default()
                }
            }
        };

    match respawn.outcome {
        RespawnOutcome::Spawned => {
            // respawn already adopted the new connection + hermes_home; record
            // the profile-specific state (current_profile, yolo_mode, sandbox)
            // and persist the sticky default.
            commit_switched_profile_state(state, name, new_home, base);
            SwitchProfileResult {
                ok: true,
                profile_name: Some(name.to_string()),
                api_base_url: respawn.api_base_url,
                gateway_url: respawn.gateway_url,
                session_token: respawn.session_token,
                hermes_home: Some(new_home.to_string()),
                error: None,
                recovered_previous_profile: None,
                soft_switched: None,
            }
        }
        RespawnOutcome::Recovered { error } => SwitchProfileResult {
            ok: false,
            error: Some(format!("切换到 {name} 失败：{error}")),
            recovered_previous_profile: Some(true),
            ..Default::default()
        },
        RespawnOutcome::Down {
            error,
            recovery_error,
        } => SwitchProfileResult {
            ok: false,
            error: Some(format!(
                "切换失败 ({error})；恢复 {previous_profile} 也失败 ({recovery_error})。重启桌面端。"
            )),
            recovered_previous_profile: Some(false),
            ..Default::default()
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    // -------- profile_hermes_home --------

    #[test]
    fn profile_home_default_returns_base_unchanged() {
        let p = profile_hermes_home("/tmp/base", "default");
        assert_eq!(p, PathBuf::from("/tmp/base"));
    }

    #[test]
    fn profile_home_non_default_nested_under_profiles() {
        let p = profile_hermes_home("/tmp/base", "alpha");
        assert_eq!(p, PathBuf::from("/tmp/base").join("profiles").join("alpha"));
    }

    // -------- is_valid_profile_name --------

    #[test]
    fn valid_profile_names_accepted() {
        assert!(is_valid_profile_name("default"));
        assert!(is_valid_profile_name("my-profile"));
        assert!(is_valid_profile_name("test_2"));
        assert!(is_valid_profile_name("A"));
        assert!(is_valid_profile_name("z9"));
    }

    #[test]
    fn invalid_profile_names_rejected() {
        // Empty
        assert!(!is_valid_profile_name(""));
        // Path separators / traversal
        assert!(!is_valid_profile_name("a/b"));
        assert!(!is_valid_profile_name(".."));
        assert!(!is_valid_profile_name("../etc"));
        // Special chars
        assert!(!is_valid_profile_name("a b"));
        assert!(!is_valid_profile_name("a:b"));
        assert!(!is_valid_profile_name("a.b"));
        // Cannot start with hyphen / underscore
        assert!(!is_valid_profile_name("-leading-hyphen"));
        assert!(!is_valid_profile_name("_leading-underscore"));
        // Too long (>64 chars)
        assert!(!is_valid_profile_name(&"a".repeat(65)));
    }

    #[test]
    fn profile_name_length_boundary() {
        // 64 chars exactly is the shared Core/Web maximum.
        assert!(is_valid_profile_name(&"a".repeat(64)));
        assert!(!is_valid_profile_name(&"a".repeat(65)));
    }

    // -------- read / write active_profile sticky --------

    #[test]
    fn read_active_profile_defaults_when_file_missing() {
        let dir = TempDir::new().unwrap();
        assert_eq!(
            read_active_profile_sticky(dir.path().to_str().unwrap()),
            "default"
        );
    }

    #[test]
    fn write_then_read_sticky_roundtrip() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        write_active_profile_sticky(base, "myprofile");
        assert_eq!(read_active_profile_sticky(base), "myprofile");
    }

    #[test]
    fn write_default_removes_sticky_file() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        write_active_profile_sticky(base, "alpha");
        assert!(dir.path().join("active_profile").exists());
        write_active_profile_sticky(base, "default");
        assert!(!dir.path().join("active_profile").exists());
        assert_eq!(read_active_profile_sticky(base), "default");
    }

    #[test]
    fn read_trims_whitespace_in_sticky_file() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("active_profile"), "  beta\n").unwrap();
        assert_eq!(
            read_active_profile_sticky(dir.path().to_str().unwrap()),
            "beta"
        );
    }

    #[test]
    fn read_returns_default_when_sticky_is_blank() {
        let dir = TempDir::new().unwrap();
        std::fs::write(dir.path().join("active_profile"), "   ").unwrap();
        assert_eq!(
            read_active_profile_sticky(dir.path().to_str().unwrap()),
            "default"
        );
    }

    #[test]
    fn soft_switch_updates_state_and_sticky_without_restarting_gateway() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        let work_home = dir.path().join("profiles").join("work");
        std::fs::create_dir_all(&work_home).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = base.to_string();
            inner.hermes_home_base = base.to_string();
            inner.current_profile = "default".to_string();
            inner.dashboard_handle = Some(crate::state::DashboardHandle::local_gateway(
                "http://127.0.0.1:49152".to_string(),
            ));
        }

        let res = soft_switch_unified_gateway(&state, "work", base, &work_home).unwrap();
        assert!(res.ok);
        assert_eq!(res.soft_switched, Some(true));
        assert_eq!(res.profile_name.as_deref(), Some("work"));
        assert_eq!(res.api_base_url.as_deref(), Some("http://127.0.0.1:49152"));
        assert_eq!(read_active_profile_sticky(base), "work");

        let inner = state.inner.lock().unwrap();
        assert_eq!(inner.current_profile, "work");
        assert_eq!(inner.hermes_home, work_home.to_string_lossy());
        assert!(
            inner.dashboard_handle.is_some(),
            "soft switch must keep the live gateway handle untouched"
        );
    }

    #[test]
    fn soft_switch_rejects_when_managed_restart_is_in_flight() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        let work_home = dir.path().join("profiles").join("work");
        std::fs::create_dir_all(&work_home).unwrap();

        let state = AppState::new();
        {
            let mut inner = state.inner.lock().unwrap();
            inner.hermes_home = base.to_string();
            inner.hermes_home_base = base.to_string();
            inner.current_profile = "default".to_string();
            inner.dashboard_handle = Some(crate::state::DashboardHandle::local_gateway(
                "http://127.0.0.1:49152".to_string(),
            ));
        }

        let _active_restart = restart::RestartGuard::try_begin(&state)
            .unwrap()
            .expect("should claim restart guard");
        let res = soft_switch_unified_gateway(&state, "work", base, &work_home).unwrap();
        assert!(!res.ok);
        assert!(res.error.unwrap_or_default().contains("切换中"));
        assert_eq!(read_active_profile_sticky(base), "default");
        let inner = state.inner.lock().unwrap();
        assert_eq!(inner.current_profile, "default");
        assert_eq!(inner.hermes_home, base);
    }

    #[test]
    #[serial_test::serial]
    fn commit_switched_profile_state_syncs_yolo_mode_and_preview_sandbox() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        let work_home = dir.path().join("profiles").join("work");
        std::fs::create_dir_all(&work_home).unwrap();
        let work_home_str = work_home.to_string_lossy().to_string();

        crate::ui_store::set_yolo_mode(base, false).unwrap();
        crate::ui_store::set_artifact_sandbox_offline(base, false).unwrap();
        crate::ui_store::set_yolo_mode(&work_home_str, true).unwrap();
        crate::ui_store::set_artifact_sandbox_offline(&work_home_str, true).unwrap();

        let state = AppState::new();
        let sandbox = crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false);
        {
            let mut inner = state.inner.lock().unwrap();
            inner.hermes_home = base.to_string();
            inner.hermes_home_base = base.to_string();
            inner.current_profile = "default".to_string();
            inner.yolo_mode = false;
            inner.preview_sandbox = Some(sandbox.clone());
        }

        commit_switched_profile_state(&state, "work", &work_home_str, base);
        {
            let inner = state.inner.lock().unwrap();
            assert_eq!(inner.current_profile, "work");
            assert_eq!(inner.hermes_home, work_home_str);
            assert!(
                inner.yolo_mode,
                "legacy switch must sync yolo_mode from target profile"
            );
            assert!(
                sandbox.pure_offline(),
                "legacy switch must sync preview_sandbox"
            );
        }
        assert_eq!(read_active_profile_sticky(base), "work");

        // Switching back to default must clear both flags back to default's stored values.
        commit_switched_profile_state(&state, "default", base, base);
        {
            let inner = state.inner.lock().unwrap();
            assert_eq!(inner.current_profile, "default");
            assert_eq!(inner.hermes_home, base);
            assert!(
                !inner.yolo_mode,
                "switching back to default must clear yolo_mode"
            );
            assert!(
                !sandbox.pure_offline(),
                "switching back to default must sync preview_sandbox"
            );
        }
        assert_eq!(read_active_profile_sticky(base), "default");
    }

    #[test]
    #[serial_test::serial]
    fn soft_switch_syncs_preview_sandbox_and_clears_yolo_mode() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        let work_home = dir.path().join("profiles").join("work");
        std::fs::create_dir_all(&work_home).unwrap();
        let work_home_str = work_home.to_string_lossy().to_string();

        crate::ui_store::set_yolo_mode(&work_home_str, true).unwrap();
        crate::ui_store::set_artifact_sandbox_offline(&work_home_str, true).unwrap();

        let state = AppState::new();
        let sandbox = crate::preview_sandbox::PreviewSandboxHandle::dummy_for_tests(false);
        {
            let mut inner = state.inner.lock().unwrap();
            inner.api_base_url = "http://127.0.0.1:49152".to_string();
            inner.gateway_url = "ws://127.0.0.1:49152/api/ws".to_string();
            inner.hermes_home = base.to_string();
            inner.hermes_home_base = base.to_string();
            inner.current_profile = "default".to_string();
            inner.yolo_mode = true;
            inner.preview_sandbox = Some(sandbox.clone());
            inner.dashboard_handle = Some(crate::state::DashboardHandle::local_gateway(
                "http://127.0.0.1:49152".to_string(),
            ));
        }

        let res = soft_switch_unified_gateway(&state, "work", base, &work_home).unwrap();
        assert!(res.ok);
        let inner = state.inner.lock().unwrap();
        assert!(
            !inner.yolo_mode,
            "unified gateway soft switch must keep yolo_mode false"
        );
        assert!(
            sandbox.pure_offline(),
            "unified gateway soft switch must sync preview_sandbox to target profile"
        );
    }
}
