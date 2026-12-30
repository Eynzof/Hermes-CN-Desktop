//! Remove the installed runtime payload while preserving the lifecycle lock,
//! desktop control state and profile data.

use super::runtime::{self, dir_ops};
use crate::error::AppError;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn validate_current_runtime_containment(root: &Path) -> Result<(), AppError> {
    let current_path = root.join("current.json");
    if !current_path.exists() {
        return Ok(());
    }
    let record = runtime::read_current_record().ok_or_else(|| {
        AppError::RuntimeUnavailable("内核安装记录无效，已停止自动删除".to_string())
    })?;
    let versions = root.join("versions");
    let canonical_versions = versions
        .canonicalize()
        .map_err(|e| AppError::FileError("无法检查内核版本目录".into()).with_raw(e))?;
    let canonical_runtime = PathBuf::from(&record.path)
        .canonicalize()
        .map_err(|e| AppError::FileError("无法检查当前内核目录".into()).with_raw(e))?;
    let canonical_executable = PathBuf::from(&record.executable_path)
        .canonicalize()
        .map_err(|e| AppError::FileError("无法检查内核程序".into()).with_raw(e))?;
    if !canonical_runtime.starts_with(&canonical_versions)
        || !canonical_executable.starts_with(&canonical_runtime)
    {
        return Err(AppError::OriginViolation(format!(
            "内核路径不在安装目录内：{}",
            canonical_runtime.display()
        )));
    }
    Ok(())
}

#[derive(Debug)]
pub(crate) struct UninstallPayloadOutcome {
    pub(crate) cleanup_error: Option<String>,
}

pub(crate) fn uninstall_runtime_payload(root: &Path) -> Result<UninstallPayloadOutcome, AppError> {
    uninstall_runtime_payload_with(root, dir_ops::remove_dir_all)
}

fn uninstall_runtime_payload_with(
    root: &Path,
    remove_versions: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<UninstallPayloadOutcome, AppError> {
    validate_current_runtime_containment(root)?;
    let versions = root.join("versions");
    let current = root.join("current.json");
    let current_contents = std::fs::read(&current).ok();
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let quarantine = root.join(format!("versions.uninstalling-{}", stamp));

    let had_versions = versions
        .try_exists()
        .map_err(|e| AppError::FileError("无法检查内核版本目录".into()).with_raw(e))?;
    if had_versions {
        dir_ops::rename(&versions, &quarantine).map_err(|e| {
            AppError::FileError("无法移动内核目录，请先确认内核已停止运行".into()).with_raw(e)
        })?;
    }
    let restore_versions = || {
        dir_ops::rename(&quarantine, &versions).map_err(|e| {
            log::warn!("无法恢复内核目录 {}：{e}", quarantine.display());
            format!("无法恢复内核目录（原目录保留于 {}）", quarantine.display())
        })
    };
    if current.exists() {
        if let Err(error) = std::fs::remove_file(&current) {
            if had_versions {
                if let Err(rollback) = restore_versions() {
                    return Err(
                        AppError::FileError(format!("无法删除内核安装记录；{rollback}"))
                            .with_raw(error),
                    );
                }
            }
            return Err(
                AppError::FileError("无法删除内核安装记录，已回退内核目录".into()).with_raw(error),
            );
        }
    }

    if had_versions {
        if let Err(error) = remove_versions(&quarantine) {
            let rollback = restore_versions().and_then(|()| {
                if let Some(contents) = current_contents {
                    std::fs::write(&current, contents).map_err(|e| {
                        log::warn!("无法恢复 current.json：{e}");
                        "无法恢复内核版本记录".to_string()
                    })?;
                }
                Ok(())
            });
            let detail = rollback
                .err()
                .unwrap_or_else(|| "已回退内核目录和版本记录".into());
            return Err(
                AppError::FileError(format!("无法删除内核版本目录；{detail}")).with_raw(error),
            );
        }
    }

    let mut cleanup_errors = Vec::new();
    // Keep gateway-runtime/host-state/lifecycle.lock on the same inode.
    for path in [root.join("downloads"), root.join("gateway-locks")] {
        if path.exists() {
            if let Err(error) = dir_ops::remove_dir_all(&path) {
                log::warn!("无法清理内核缓存 {}：{error}", path.display());
                cleanup_errors.push(path.display().to_string());
            }
        }
    }
    Ok(UninstallPayloadOutcome {
        cleanup_error: (!cleanup_errors.is_empty()).then(|| {
            format!(
                "内核已卸载，但部分缓存未清理：{}",
                cleanup_errors.join("；")
            )
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serial_test::serial;
    use tempfile::TempDir;

    fn with_runtime_root<T>(f: impl FnOnce(&std::path::Path) -> T) -> T {
        let dir = TempDir::new().expect("tempdir");
        std::env::set_var(runtime::RUNTIME_ROOT_ENV, dir.path());
        let out = f(dir.path());
        std::env::remove_var(runtime::RUNTIME_ROOT_ENV);
        out
    }

    /// Write a minimal current.json so read_current_record() returns Some.
    fn write_current_record(root: &std::path::Path, version: &str, exe: &std::path::Path) {
        let versions_dir = root.join("versions").join(version);
        std::fs::create_dir_all(&versions_dir).unwrap();
        // Touch the executable file so version_dir.exists() is true.
        std::fs::write(exe, "fake").unwrap();
        // read_current_record validates platform/arch match current_platform() /
        // current_arch() (private fns). current_platform() returns "win32" on
        // Windows, "darwin" on macOS, "linux" on Linux.
        let platform = if cfg!(target_os = "windows") {
            "win32"
        } else if cfg!(target_os = "macos") {
            "darwin"
        } else {
            "linux"
        };
        let arch = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "x64"
        };
        let record = serde_json::json!({
            "schemaVersion": 2,
            "runtimeVersion": version,
            "kernelVersion": "1.0.0",
            "runtimeFlavor": "standard",
            "runtimeRevision": 1,
            "platform": platform,
            "arch": arch,
            "path": versions_dir.to_string_lossy(),
            "executablePath": exe.to_string_lossy(),
            "source": "bundled",
            "installedAt": "2026-01-01T00:00:00.000Z",
            "sourceRepo": "/repo/hermes-agent-cn",
            "sourceCommit": "abc123",
            "localDirtyHash": null,
            "artifactSha256": null,
            "previousRuntimeVersion": null,
        });
        let current_json = root.join("current.json");
        std::fs::write(&current_json, serde_json::to_string(&record).unwrap()).unwrap();
    }

    #[test]
    #[serial]
    fn uninstall_removes_version_dir_and_current_json() {
        with_runtime_root(|root| {
            let exe_path = root.join("versions").join("1.0.0").join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            write_current_record(root, "1.0.0", &exe_path);

            // Pre-conditions
            assert!(exe_path.exists());
            assert!(root.join("current.json").exists());

            // Verify read_current_record returns Some
            let record = runtime::read_current_record();
            assert!(record.is_some(), "read_current_record must return Some");

            uninstall_runtime_payload(root).unwrap();

            // Post-conditions: version dir gone, current.json gone
            assert!(!exe_path.exists(), "version executable should be removed");
            assert!(
                !root.join("current.json").exists(),
                "current.json should be removed"
            );
            assert!(
                !root.join("versions").join("1.0.0").exists(),
                "1.0.0 subdirectory should be removed"
            );
        });
    }

    #[test]
    #[serial]
    fn uninstall_noop_when_no_current_record() {
        with_runtime_root(|root| {
            std::fs::create_dir_all(root).unwrap();
            std::fs::create_dir_all(root.join("downloads/cache")).unwrap();
            std::fs::write(root.join("downloads/cache/runtime.zip"), "cached").unwrap();
            uninstall_runtime_payload(root).unwrap();
            assert!(!root.join("downloads").exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_rejects_invalid_current_record() {
        with_runtime_root(|root| {
            // current.json exists but the version directory doesn't
            let platform = if cfg!(target_os = "windows") {
                "win32"
            } else if cfg!(target_os = "macos") {
                "darwin"
            } else {
                "linux"
            };
            let arch = if cfg!(target_arch = "aarch64") {
                "arm64"
            } else {
                "x64"
            };
            let record = serde_json::json!({
                "schemaVersion": 2,
                "runtimeVersion": "2.0.0",
                "kernelVersion": "2.0.0",
                "runtimeFlavor": "standard",
                "runtimeRevision": 1,
                "platform": platform,
                "arch": arch,
                "path": root.join("versions").join("2.0.0").to_string_lossy(),
                "executablePath": "",
                "source": "bundled",
                "installedAt": "2026-01-01T00:00:00.000Z",
                "sourceRepo": "/repo/hermes-agent-cn",
                "sourceCommit": "abc123",
                "localDirtyHash": null,
                "artifactSha256": null,
                "previousRuntimeVersion": null,
            });
            std::fs::write(
                root.join("current.json"),
                serde_json::to_string(&record).unwrap(),
            )
            .unwrap();

            let error = uninstall_runtime_payload(root).expect_err("must reject invalid record");
            assert!(error.to_string().contains("内核安装记录无效"));
            assert!(root.join("current.json").exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_rejects_runtime_path_outside_versions_root() {
        with_runtime_root(|root| {
            let outside = TempDir::new().expect("outside tempdir");
            let exe = outside.path().join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            std::fs::write(&exe, "fake").unwrap();
            std::fs::create_dir_all(root.join("versions")).unwrap();
            write_current_record(root, "1.0.0", &exe);
            // write_current_record creates the normal version directory but the
            // executable field points outside it, which must fail containment.
            let error = uninstall_runtime_payload(root).expect_err("must reject escape");
            assert!(error.to_string().contains("安装目录"));
            assert!(root.join("current.json").exists());
            assert!(exe.exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_preserves_hermes_home_and_desktop_control() {
        with_runtime_root(|root| {
            let exe = root.join("versions/1.0.0").join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            write_current_record(root, "1.0.0", &exe);
            std::fs::create_dir_all(root.join("hermes-home")).unwrap();
            std::fs::write(root.join("hermes-home/config.yaml"), "model: test").unwrap();
            std::fs::write(root.join("desktop-control.json"), "{}").unwrap();

            uninstall_runtime_payload(root).unwrap();

            assert!(root.join("hermes-home/config.yaml").exists());
            assert!(root.join("desktop-control.json").exists());
        });
    }

    #[test]
    #[serial]
    fn failed_uninstall_rollback_identifies_preserved_directory() {
        with_runtime_root(|root| {
            let versions = root.join("versions");
            std::fs::create_dir_all(versions.join("old")).unwrap();
            let error = uninstall_runtime_payload_with(root, |quarantine| {
                assert!(quarantine.join("old").exists());
                std::fs::create_dir_all(versions.join("other"))?;
                Err(std::io::Error::other("locked"))
            })
            .unwrap_err();
            let message = error.to_string();
            assert!(message.contains("versions.uninstalling-"), "{message}");
            let serialized = serde_json::to_value(&error).unwrap();
            let raw = serialized
                .pointer("/details/raw")
                .and_then(|v| v.as_str())
                .unwrap_or_default();
            assert!(raw.contains("locked"), "raw diagnostic missing: {raw}");
            assert!(versions.join("other").exists());
        });
    }

    #[test]
    #[serial]
    fn uninstall_rolls_back_when_version_delete_fails() {
        with_runtime_root(|root| {
            let exe = root.join("versions/1.0.0").join(if cfg!(windows) {
                "hermes.exe"
            } else {
                "hermes"
            });
            write_current_record(root, "1.0.0", &exe);
            let original = std::fs::read(root.join("current.json")).unwrap();

            let error = uninstall_runtime_payload_with(root, |_| {
                Err(std::io::Error::other("simulated file lock"))
            })
            .unwrap_err();

            assert!(error.to_string().contains("已回退"));
            assert!(root.join("versions/1.0.0").exists());
            assert_eq!(std::fs::read(root.join("current.json")).unwrap(), original);
        });
    }
}
