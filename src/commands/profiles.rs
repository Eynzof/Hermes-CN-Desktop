//! Select the active profile on the existing multiplexed managed Gateway.
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands::restart;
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
    pub hermes_home: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// True when switched in-place on a multiplexed unified Managed Gateway
    /// without restarting the backend process or disconnecting `/api/ws`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub soft_switched: Option<bool>,
    /// Authoritative monotonic `AppState.profile_generation` committed by this switch (R5 P0).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile_generation: Option<u64>,
}

impl SwitchProfileResult {
    fn selected(inner: &crate::state::AppStateInner) -> Self {
        Self {
            ok: true,
            profile_name: Some(inner.current_profile.clone()),
            api_base_url: Some(inner.api_base_url.clone()),
            gateway_url: Some(inner.gateway_url.clone()),
            hermes_home: Some(inner.hermes_home.clone()),
            error: None,
            soft_switched: Some(true),
            profile_generation: Some(inner.profile_generation),
        }
    }
}

pub(crate) fn profile_hermes_home(base: &str, profile: &str) -> PathBuf {
    if profile == "default" {
        PathBuf::from(base)
    } else {
        Path::new(base).join("profiles").join(profile)
    }
}

fn active_profile_sticky_path(base: &str) -> PathBuf {
    Path::new(base).join("active_profile")
}

pub(crate) fn write_active_profile_sticky(base: &str, profile: &str) -> Result<(), AppError> {
    let path = active_profile_sticky_path(base);
    let result = if profile == "default" {
        match fs::remove_file(&path) {
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    } else {
        fs::write(&path, profile)
    };
    result.map_err(|err| AppError::FileError(format!("无法保存当前档案：{err}")))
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

/// Backup restore and migration can publish a new named home without
/// going through switch_active_profile. Core's ticker would see it.
pub(crate) fn allows_named_profiles(inner: &crate::state::AppStateInner) -> bool {
    use crate::process::managed_env::{current_managed_gateway_scope, ManagedGatewayScope};
    let attached = inner
        .dashboard_handle
        .as_ref()
        .and_then(|h| h.managed_gateway.as_ref());
    !matches!(
        current_managed_gateway_scope(),
        ManagedGatewayScope::Isolated(_)
    ) && !attached.is_some_and(|meta| meta.policy.isolated().is_some())
}

pub(crate) fn require_profile(
    inner: &crate::state::AppStateInner,
    profile: &str,
) -> Result<(), AppError> {
    if profile != "default" {
        require_named_profiles(inner)?;
    }
    Ok(())
}

pub(crate) fn require_named_profiles(inner: &crate::state::AppStateInner) -> Result<(), AppError> {
    if !allows_named_profiles(inner) {
        return Err(AppError::InvalidRequest("隔离网关仅支持默认档案".into()));
    }
    Ok(())
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeedProfileCuratedSkillsResult {
    pub seeded: usize,
    pub updated: usize,
    pub skipped: bool,
}

impl SeedProfileCuratedSkillsResult {
    fn skipped() -> Self {
        Self {
            seeded: 0,
            updated: 0,
            skipped: true,
        }
    }
}

fn ensure_real_dir(path: &Path, missing_msg: String, invalid_msg: String) -> Result<(), AppError> {
    let meta = fs::symlink_metadata(path).map_err(|_| AppError::InvalidRequest(missing_msg))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(AppError::InvalidRequest(invalid_msg));
    }
    Ok(())
}

#[tauri::command]
pub async fn seed_profile_curated_skills(
    profile_name: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<SeedProfileCuratedSkillsResult, AppError> {
    use tauri::Manager;

    let resource_dir = app.path().resource_dir().ok();
    let app_handle = app.clone();
    seed_profile_curated_skills_with(&state, profile_name, resource_dir, move || {
        app_handle
            .state::<AppState>()
            .inner
            .lock()
            .is_ok_and(|inner| {
                inner.connection_mode == crate::connection::ConnectionMode::Managed
                    && !inner
                        .dashboard_handle
                        .as_ref()
                        .is_some_and(|h| !h.is_managed())
            })
    })
    .await
}

pub(crate) async fn seed_profile_curated_skills_with<F>(
    state: &AppState,
    profile_name: Option<String>,
    resource_dir: Option<PathBuf>,
    is_still_managed: F,
) -> Result<SeedProfileCuratedSkillsResult, AppError>
where
    F: Fn() -> bool + Send + 'static,
{
    let target_profile = match profile_name {
        None => "default".to_string(),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed != raw || !is_valid_profile_name(trimmed) {
                return Err(AppError::InvalidRequest(format!("无效的档案名称：{raw}")));
            }
            trimmed.to_string()
        }
    };
    let is_named = target_profile != "default";

    let base = {
        let inner = state.inner.lock()?;
        if inner.connection_mode != crate::connection::ConnectionMode::Managed
            || inner
                .dashboard_handle
                .as_ref()
                .is_some_and(|h| !h.is_managed())
        {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        }
        if is_named && !allows_named_profiles(&inner) {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        }
        if inner.hermes_home_base.trim().is_empty() {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        }
        PathBuf::from(&inner.hermes_home_base)
    };

    tokio::task::spawn_blocking(move || {
        if !is_still_managed() {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        }

        ensure_real_dir(
            &base,
            "找不到托管档案根目录".into(),
            "托管档案根目录路径无效".into(),
        )?;

        let profile_home = if is_named {
            let profiles_dir = base.join("profiles");
            ensure_real_dir(
                &profiles_dir,
                format!("找不到档案目录：{target_profile}"),
                "档案父目录路径无效".into(),
            )?;
            let dir = profiles_dir.join(&target_profile);
            ensure_real_dir(
                &dir,
                format!("找不到档案目录：{target_profile}"),
                format!("档案目录路径无效：{target_profile}"),
            )?;
            dir
        } else {
            base
        };

        let Some(source) =
            crate::process::runtime::bundled_curated_skills_dir(resource_dir.as_deref())
        else {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        };

        if !crate::profile_name::can_seed_curated_skills(&profile_home, is_named) {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        }

        // Bypass the process-lifetime fast-path cache so an explicit manual sync
        // or opt-out recovery reconciles against disk and the current manifest.
        crate::bundled_skills_ledger::invalidate_seeded_root(&profile_home.join("skills"));
        let batch = crate::bundled_skills_ledger::SeedBatch::new(&source);
        let Some(report) = batch.seed_profile(&profile_home, is_named, &is_still_managed) else {
            return Ok(SeedProfileCuratedSkillsResult::skipped());
        };

        let seeded = report.installed.len();
        let updated = report.updated.len();
        if !report.errors.is_empty() {
            log::warn!(
                "Curated skills manual seed for {} had errors: {:?}",
                profile_home.display(),
                report.errors
            );
            if seeded == 0 && updated == 0 {
                return Err(AppError::FileError("同步精选技能失败，请稍后重试".into()));
            }
        }

        Ok(SeedProfileCuratedSkillsResult {
            seeded,
            updated,
            skipped: false,
        })
    })
    .await
    .map_err(|err| AppError::FileError(format!("精选技能同步任务异常结束：{err}")))?
}

#[tauri::command]
pub async fn switch_profile(
    input: SwitchProfileInput,
    state: State<'_, AppState>,
) -> Result<SwitchProfileResult, AppError> {
    switch_active_profile(&state, input.name.trim()).await
}

pub(crate) async fn switch_active_profile(
    state: &AppState,
    name: &str,
) -> Result<SwitchProfileResult, AppError> {
    if !is_valid_profile_name(name) {
        return Ok(SwitchProfileResult {
            ok: false,
            error: Some(format!("无效的档案名称：{}", name)),
            ..Default::default()
        });
    }

    let Some(guard) = restart::RestartGuard::try_begin(state)? else {
        return Ok(SwitchProfileResult {
            error: Some("运行时正在切换中，请稍后再试".to_string()),
            ..Default::default()
        });
    };
    let (base, generation, meta) = {
        let inner = state.inner.lock()?;
        if inner.connection_mode != crate::connection::ConnectionMode::Managed
            || !inner
                .dashboard_handle
                .as_ref()
                .is_some_and(|h| h.is_managed())
            || inner.native_gateway.is_none()
        {
            return Ok(SwitchProfileResult {
                error: Some("未连接托管网关，无法切换档案。请先启动或更新内置内核。".into()),
                ..Default::default()
            });
        }
        if let Some(meta) = inner
            .dashboard_handle
            .as_ref()
            .and_then(|h| h.managed_gateway.as_ref())
        {
            crate::desktop_control::require_committed_policy()?;
            meta.policy.check()?;
            if meta.policy.isolated().is_some() && name != "default" {
                return Err(AppError::ProfileNotOwner);
            }
        }
        if name == inner.current_profile {
            return Ok(SwitchProfileResult::selected(&inner));
        }
        (
            inner.hermes_home_base.clone(),
            inner.backend_generation,
            inner
                .dashboard_handle
                .as_ref()
                .and_then(|h| h.managed_gateway.clone()),
        )
    };
    let new_home = profile_hermes_home(&base, name);
    if name != "default" && !new_home.is_dir() {
        return Ok(SwitchProfileResult {
            ok: false,
            error: Some(format!("找不到档案目录：{}", new_home.display())),
            ..Default::default()
        });
    }

    if let Some(meta) = &meta {
        crate::process::runtime::prepare_live_profile(meta, &new_home).await;
        meta.policy.check()?;
    }
    let new_home_str = new_home.to_string_lossy().to_string();
    let sandbox_offline = crate::ui_store::artifact_sandbox_offline(&new_home_str);
    let selected = {
        let mut inner = state.inner.lock()?;
        if inner.native_gateway.is_none() || inner.backend_generation != generation {
            return Err(AppError::NotReady);
        }
        write_active_profile_sticky(&base, name)?;
        // Invalidate profile-bound HTTP work, including A → B → A. The
        // authenticated /api/ws link serves all profiles and stays installed.
        inner.profile_generation = inner
            .profile_generation
            .checked_add(1)
            .expect("exhausted profile generations");
        inner.current_profile = name.to_string();
        inner.hermes_home = new_home_str;
        restart::apply_profile_runtime_flags(&mut inner, sandbox_offline);
        SwitchProfileResult::selected(&inner)
    };
    drop(guard);
    // The gateway owns ordinary profile creation. A newly selected profile
    // may not have existed during the desktop's startup scan.
    crate::app::seed_managed_profile(state, new_home, name != "default");
    crate::gateway_telemetry::trigger_wake("profile");
    Ok(selected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use pretty_assertions::assert_eq;
    use tempfile::TempDir;

    fn mock_managed_gateway(inner: &mut crate::state::AppStateInner) {
        let url = "http://127.0.0.1:49152";
        let mut handle = crate::state::DashboardHandle::local_gateway(url.into());
        handle.ownership = crate::state::BackendOwnership::ManagedDetached;
        inner.dashboard_handle = Some(handle);
        inner.native_gateway = Some(crate::state::test_native_client(url));
    }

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
        write_active_profile_sticky(base, "myprofile").unwrap();
        assert_eq!(read_active_profile_sticky(base), "myprofile");
    }

    #[test]
    fn write_default_removes_sticky_file() {
        let dir = TempDir::new().unwrap();
        let base = dir.path().to_str().unwrap();
        write_active_profile_sticky(base, "alpha").unwrap();
        assert!(dir.path().join("active_profile").exists());
        write_active_profile_sticky(base, "default").unwrap();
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

    #[tokio::test]
    async fn soft_switch_updates_state_and_sticky_without_restarting_gateway() {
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
            mock_managed_gateway(&mut inner);
        }

        let res = switch_active_profile(&state, "work").await.unwrap();
        assert!(res.ok);
        assert_eq!(res.soft_switched, Some(true));
        assert_eq!(res.profile_name.as_deref(), Some("work"));
        assert_eq!(res.profile_generation, Some(1));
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

    #[tokio::test]
    async fn soft_switch_rejects_when_managed_restart_is_in_flight() {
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
            mock_managed_gateway(&mut inner);
        }

        let _active_restart = restart::RestartGuard::try_begin(&state)
            .unwrap()
            .expect("should claim restart guard");
        let res = switch_active_profile(&state, "work").await.unwrap();
        assert!(!res.ok);
        assert!(res.error.unwrap_or_default().contains("切换中"));
        assert_eq!(read_active_profile_sticky(base), "default");
        let inner = state.inner.lock().unwrap();
        assert_eq!(inner.current_profile, "default");
        assert_eq!(inner.hermes_home, base);
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn soft_switch_syncs_preview_sandbox_and_clears_yolo_mode() {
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
            mock_managed_gateway(&mut inner);
        }

        let res = switch_active_profile(&state, "work").await.unwrap();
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

    // -------- seed_profile_curated_skills_with --------

    const CURATED_OVERRIDE_ENV: &str = "HERMES_DESKTOP_BUNDLED_CURATED_SKILLS_DIR";

    struct ClearCuratedOverride(Option<std::ffi::OsString>);

    impl ClearCuratedOverride {
        fn new() -> Self {
            let prev = std::env::var_os(CURATED_OVERRIDE_ENV);
            std::env::remove_var(CURATED_OVERRIDE_ENV);
            Self(prev)
        }
    }

    impl Drop for ClearCuratedOverride {
        fn drop(&mut self) {
            match self.0.take() {
                Some(v) => std::env::set_var(CURATED_OVERRIDE_ENV, v),
                None => std::env::remove_var(CURATED_OVERRIDE_ENV),
            }
        }
    }

    fn stage_single_curated_skill(resources: &Path) -> PathBuf {
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("curated-skills");
        let bundle = resources.join("bundled-curated-skills");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(source.join("manifest.json")).unwrap()).unwrap();
        manifest["skills"]
            .as_array_mut()
            .unwrap()
            .retain(|s| s["name"] == "evidence-gate");
        let target = bundle.join("evidence-gate");
        fs::create_dir_all(&target).unwrap();
        for file in ["SKILL.md", "LICENSE"] {
            fs::copy(
                source.join("vendor/evidence-gate").join(file),
                target.join(file),
            )
            .unwrap();
        }
        fs::write(bundle.join("manifest.json"), manifest.to_string()).unwrap();
        bundle
    }

    fn managed_state_for_base(base: &Path) -> AppState {
        let state = AppState::new();
        let mut inner = state.inner.lock().unwrap();
        inner.connection_mode = crate::connection::ConnectionMode::Managed;
        inner.hermes_home_base = base.to_string_lossy().to_string();
        inner.hermes_home = base.to_string_lossy().to_string();
        mock_managed_gateway(&mut inner);
        drop(inner);
        state
    }

    #[tokio::test]
    async fn seed_curated_skills_is_noop_in_remote_and_local_modes() {
        let dir = TempDir::new().unwrap();
        for mode in [
            crate::connection::ConnectionMode::Remote,
            crate::connection::ConnectionMode::Local,
        ] {
            let state = AppState::new();
            {
                let mut inner = state.inner.lock().unwrap();
                inner.connection_mode = mode;
                inner.hermes_home_base = dir.path().to_string_lossy().to_string();
            }
            let res =
                seed_profile_curated_skills_with(&state, Some("researcher".into()), None, || false)
                    .await
                    .unwrap();
            assert_eq!(
                res,
                SeedProfileCuratedSkillsResult {
                    seeded: 0,
                    updated: 0,
                    skipped: true,
                }
            );
        }
    }

    #[tokio::test]
    async fn seed_curated_skills_rejects_invalid_and_traversal_profile_names() {
        let dir = TempDir::new().unwrap();
        let state = managed_state_for_base(dir.path());
        for bad in [
            "",
            "   ",
            "../etc",
            "a/b",
            " research",
            "-bad",
            &"a".repeat(65),
        ] {
            let err = seed_profile_curated_skills_with(&state, Some(bad.into()), None, || true)
                .await
                .expect_err(&format!("must reject profile name {bad:?}"));
            assert!(
                matches!(err, AppError::InvalidRequest(_)),
                "expected InvalidRequest for {bad:?}, got {err:?}"
            );
        }
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn seed_curated_skills_respects_opt_out_and_seeds_immediately_after_opt_out_cleared() {
        let _env = ClearCuratedOverride::new();
        let dir = TempDir::new().unwrap();
        let resources = TempDir::new().unwrap();
        stage_single_curated_skill(resources.path());

        let researcher = dir.path().join("profiles").join("researcher");
        fs::create_dir_all(&researcher).unwrap();
        fs::write(researcher.join("config.yaml"), "{}\n").unwrap();
        fs::write(researcher.join(".no-bundled-skills"), "").unwrap();

        let state = managed_state_for_base(dir.path());

        // While opted out, seeding is skipped and nothing is installed.
        let skipped = seed_profile_curated_skills_with(
            &state,
            Some("researcher".into()),
            Some(resources.path().to_path_buf()),
            || true,
        )
        .await
        .unwrap();
        assert_eq!(
            skipped,
            SeedProfileCuratedSkillsResult {
                seeded: 0,
                updated: 0,
                skipped: true,
            }
        );
        assert!(!researcher.join("skills/evidence-gate/SKILL.md").exists());

        // Once Core clears `.no-bundled-skills`, re-seeding installs immediately.
        fs::remove_file(researcher.join(".no-bundled-skills")).unwrap();
        let seeded = seed_profile_curated_skills_with(
            &state,
            Some("researcher".into()),
            Some(resources.path().to_path_buf()),
            || true,
        )
        .await
        .unwrap();
        assert_eq!(
            seeded,
            SeedProfileCuratedSkillsResult {
                seeded: 1,
                updated: 0,
                skipped: false,
            }
        );
        assert!(researcher.join("skills/evidence-gate/SKILL.md").is_file());
        assert!(researcher
            .join(crate::bundled_skills_ledger::LEDGER_FILE)
            .is_file());

        // Repeating the call is idempotent with 0 newly seeded entries.
        let repeat = seed_profile_curated_skills_with(
            &state,
            Some("researcher".into()),
            Some(resources.path().to_path_buf()),
            || true,
        )
        .await
        .unwrap();
        assert_eq!(
            repeat,
            SeedProfileCuratedSkillsResult {
                seeded: 0,
                updated: 0,
                skipped: false,
            }
        );
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn seed_curated_skills_targets_default_home_and_skips_when_bundle_missing() {
        let _env = ClearCuratedOverride::new();
        let dir = TempDir::new().unwrap();
        let empty_resources = TempDir::new().unwrap();
        let resources = TempDir::new().unwrap();
        stage_single_curated_skill(resources.path());

        let state = managed_state_for_base(dir.path());

        // Missing curated bundle is a clean no-op.
        let no_bundle = seed_profile_curated_skills_with(
            &state,
            None,
            Some(empty_resources.path().to_path_buf()),
            || true,
        )
        .await
        .unwrap();
        assert_eq!(no_bundle, SeedProfileCuratedSkillsResult::skipped());

        // None and Some("default") target managed hermes-home directly.
        let seeded = seed_profile_curated_skills_with(
            &state,
            Some("default".into()),
            Some(resources.path().to_path_buf()),
            || true,
        )
        .await
        .unwrap();
        assert_eq!(
            seeded,
            SeedProfileCuratedSkillsResult {
                seeded: 1,
                updated: 0,
                skipped: false,
            }
        );
        assert!(dir.path().join("skills/evidence-gate/SKILL.md").is_file());
    }

    #[tokio::test]
    #[serial_test::serial]
    async fn seed_curated_skills_rejects_missing_named_profile_dir() {
        let _env = ClearCuratedOverride::new();
        let dir = TempDir::new().unwrap();
        fs::create_dir_all(dir.path().join("profiles")).unwrap();
        let state = managed_state_for_base(dir.path());

        let err = seed_profile_curated_skills_with(&state, Some("missing".into()), None, || true)
            .await
            .expect_err("missing named profile must be rejected");
        assert!(matches!(err, AppError::InvalidRequest(_)));
    }

    #[cfg(unix)]
    #[tokio::test]
    #[serial_test::serial]
    async fn seed_curated_skills_rejects_symlink_profile_dir() {
        let _env = ClearCuratedOverride::new();
        let dir = TempDir::new().unwrap();
        let external = TempDir::new().unwrap();
        fs::write(external.path().join("config.yaml"), "{}\n").unwrap();
        let profiles_dir = dir.path().join("profiles");
        fs::create_dir_all(&profiles_dir).unwrap();
        std::os::unix::fs::symlink(external.path(), profiles_dir.join("linked")).unwrap();

        let state = managed_state_for_base(dir.path());
        let err = seed_profile_curated_skills_with(&state, Some("linked".into()), None, || true)
            .await
            .expect_err("symlinked profile directory must be rejected");
        assert!(matches!(err, AppError::InvalidRequest(_)));
        assert!(!external.path().join("skills").exists());
    }
}
