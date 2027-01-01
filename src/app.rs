//! Shared desktop startup and Tauri command registration.

mod startup;
#[cfg(test)]
pub(crate) use startup::curated_skills_tests::assert_curated_republished;
use startup::*;
pub(crate) use startup::{seed_managed_homes, seed_managed_profile};

use std::fs;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::Manager;

use crate::background;
use crate::bootstrap::{
    acquire_managed_backend, connect_local_backend, connect_remote_backend, finalize_bootstrap,
    finalize_bootstrap_with_native_gateway, finalize_offline_bootstrap, record_bootstrap_error,
};
use crate::commands;
use crate::commands::profiles::read_active_profile_sticky;
use crate::connection::{self, ConnectionBackend, ConnectionMode};
use crate::desktop_control;
use crate::identity::APP_IDENTITY;
#[cfg(target_os = "macos")]
use crate::mac_quit;
use crate::process::{instance, runtime};
use crate::state::AppState;
use crate::system_resume;
use crate::tray;
use crate::web_process;

pub(crate) struct BootHome {
    pub(crate) hermes_home_base: std::path::PathBuf,
    base_str: String,
    current_profile: String,
    boot_home_str: String,
}

// Offline startup and the first seed pass must use the same selection.
pub(crate) fn initialize_boot_home(state: &AppState) -> Result<BootHome, crate::error::AppError> {
    let (hermes_home_base, mut current_profile) =
        match crate::process::managed_env::isolated_home()? {
            Some(home) => (home, "default".to_owned()),
            None => {
                let home = resolve_hermes_home();
                let profile = read_active_profile_sticky(&home.to_string_lossy());
                (home, profile)
            }
        };
    let base_str = hermes_home_base.to_string_lossy().into_owned();
    let mut boot_home = profile_hermes_home(&hermes_home_base, &current_profile);

    if current_profile != "default" && !boot_home.exists() {
        log::warn!(
            "active_profile points to missing {}; falling back to default",
            current_profile
        );
        current_profile = "default".to_string();
        boot_home = hermes_home_base.clone();
        let _ = fs::remove_file(hermes_home_base.join("active_profile"));
    }

    let boot_home_str = boot_home.to_string_lossy().to_string();

    let mut inner = state.inner.lock()?;
    inner.hermes_home = boot_home_str.clone();
    inner.hermes_home_base = base_str.clone();
    inner.current_profile = current_profile.clone();
    Ok(BootHome {
        hermes_home_base,
        base_str,
        current_profile,
        boot_home_str,
    })
}

fn desktop_builder<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
    app_state: AppState,
    extend: impl FnOnce(tauri::Builder<R>) -> tauri::Builder<R>,
) -> tauri::Builder<R> {
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(crate::network_proxy::NetworkProxyState::default())
        .manage(app_state);
    extend(builder)
}

/// Run the desktop with additional Tauri plugins. The binary supplies its
/// own context (including capabilities), evaluated only after startup checks.
/// Register custom commands on a plugin. The desktop installs its application
/// setup and invoke handler after this hook.
///
/// ```no_run
/// #[tauri::command]
/// fn ping() -> &'static str { "pong" }
///
/// hermes_agent_cn::run_with_extensions(|| tauri::generate_context!(), |builder| {
///     builder.plugin(tauri::plugin::Builder::<_>::new("example")
///         .invoke_handler(tauri::generate_handler![ping])
///         .build())
/// });
/// ```
pub fn run_with_extensions(
    context: impl FnOnce() -> tauri::Context<tauri::Wry>,
    extend: impl FnOnce(tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry>,
) {
    let started = std::time::Instant::now();
    if let Some(code) = runtime::verify_runtime_zip_cli_if_requested() {
        std::process::exit(code);
    }

    #[cfg(windows)]
    if commands::app_update::run_windows_updater_helper_if_requested() {
        return;
    }

    env_logger::init();
    install_panic_log();

    // Windows: keep the WebView2 user-data folder (network cache, IndexedDB,
    // service workers, GPU cache — all of which grow over time) under the same
    // converged runtime root as everything else, instead of letting it default
    // to %LOCALAPPDATA%\cn.org.hermesagent.desktop\EBWebView on C:. WebView2
    // honors WEBVIEW2_USER_DATA_FOLDER; it must be set before the webview
    // environment is created, so do it first thing in main().
    #[cfg(windows)]
    {
        let webview_dir = runtime::runtime_root().join("webview2");
        let _ = fs::create_dir_all(&webview_dir);
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
    }

    // Single-instance guard per runtime root (issue #366): a second launch
    // against the SAME data root focuses the incumbent window and exits;
    // distinct roots (portable copies side by side) keep coexisting. The
    // Release it in RunEvent::Exit, before Tauri spawns a replacement process.
    // Holding it until process exit makes a restart look like a second launch.
    let launched_at_login = crate::autostart::launched_at_login();
    // 只对这次启动有效，不传给内核等子进程。
    std::env::remove_var(crate::autostart::RELAUNCH_ENV);
    let mut instance_guard = match instance::try_acquire() {
        instance::SingleInstance::Acquired(guard) => Some(guard),
        instance::SingleInstance::AlreadyRunning => {
            log::info!(
                "another desktop instance owns {}; requesting focus and exiting",
                runtime::runtime_root().display()
            );
            // 登录项启动时应用已经开着（系统恢复了上次的窗口），不用抢到前台。
            if !launched_at_login {
                instance::notify_running_instance();
            }
            return;
        }
        instance::SingleInstance::Unavailable(reason) => {
            // Fail open: the guard must never lock users out of their app.
            log::warn!("single-instance lock unavailable ({reason}); continuing");
            None
        }
    };

    let mut app_state = AppState::new();
    app_state
        .startup
        .get_mut()
        .unwrap_or_else(|e| e.into_inner())
        .begin_process(started, &runtime::runtime_root());
    let quit_requested = Arc::new(AtomicBool::new(false));
    let close_quit_requested = Arc::clone(&quit_requested);
    let tray_available = Arc::new(AtomicBool::new(false));
    let setup_tray_available = Arc::clone(&tray_available);
    let close_tray_available = Arc::clone(&tray_available);

    let builder = desktop_builder(tauri::Builder::default(), app_state, extend);
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        if webview.label() == tray::MAIN_WINDOW_LABEL {
            commands::voice_live::shutdown();
            log::warn!("Main WebView WebContent process terminated; arming reload self-heal");
            if tray::main_window_hidden_to_tray() {
                tray::mark_web_content_terminated();
            } else if let Err(err) = webview.reload() {
                log::warn!("Immediate reload after WebContent termination failed: {err}");
                tray::mark_web_content_terminated();
            }
        }
    });
    let app = builder
        // Track B UI hot update: serve the webview from the writable
        // `ui/versions/<v>/` tree (signed `appVersionFloor` gate + path-traversal
        // guard, embedded frontendDist fallback, dev bypass) so the React UI can
        // update without touching the kernel or the shell binary.
        .register_asynchronous_uri_scheme_protocol(APP_IDENTITY.ui_scheme, |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn(async move {
                let response = build_hermesui_response(&app, &path);
                responder.respond(response);
            });
        })
        .setup(move |app| {
            let _ = app.state::<AppState>().desktop.set(app.handle().clone());
            use tauri::Manager;
            let state = app.state::<AppState>();
            commands::software_update::initialize(app.handle().clone());

            let BootHome { hermes_home_base, base_str, current_profile, boot_home_str } =
                initialize_boot_home(&state)?;
            // Bind once, before the first custom-protocol request can observe the port.
            let offline = crate::ui_store::artifact_sandbox_offline(&boot_home_str);
            let started = std::time::Instant::now();
            let sandbox = crate::preview_sandbox::start_for_app(app.handle().clone(), offline)?;
            log::debug!("preview bind took {:?}", started.elapsed());
            state.inner.lock()
                .map_err(|_| crate::error::AppError::StateLockPoisoned)?
                .preview_sandbox = Some(sandbox);

            // Create the main window: production loads the hot-updatable UI
            // through the `hermesui:` custom scheme; dev builds keep the Vite
            // dev server (http://localhost:9545) so HMR is unaffected.
            let window_url = match resolve_dev_url() {
                Some(dev_url) => tauri::WebviewUrl::External(
                    dev_url.parse().expect("valid dev URL"),
                ),
                None => tauri::WebviewUrl::CustomProtocol(
                    APP_IDENTITY.ui_url()
                        .parse()
                        .expect("valid internal UI URL"),
                ),
            };
            let window_builder = tauri::WebviewWindowBuilder::new(app, tray::MAIN_WINDOW_LABEL, window_url)
                .title(APP_IDENTITY.window_title)
                .inner_size(1240.0, 820.0)
                .min_inner_size(960.0, 680.0)
                // 收到托盘后页面还要发通知、刷新状态；系统默认几分钟后会把隐藏的页面整个暂停。
                .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle);
            #[cfg(target_os = "macos")]
            let window_builder = window_builder
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(14.0, 28.0));
            // 开机自启时不弹主窗口，从托盘或 Dock 打开。Linux 的托盘不一定可见，照常显示。
            let start_hidden = launched_at_login && !cfg!(target_os = "linux");
            let main_window = window_builder.visible(!start_hidden).build()?;
            #[cfg(target_os = "macos")]
            {
                configure_macos_titlebar(&main_window);
                configure_macos_high_refresh_rate(&main_window);
                crate::macos_wheel::install(&main_window);
                if let Err(err) = mac_quit::install_mac_quit_hook(app.handle()) {
                    log::warn!("Failed to install AppKit quit hook: {err}");
                }
            }
            #[cfg(windows)]
            if let Err(err) = web_process::install_windows(&main_window, runtime::runtime_root()) {
                log::warn!("Failed to schedule WebView2 recovery: {err}");
            }
            #[cfg(not(any(windows, target_os = "macos")))]
            let _ = &main_window;
            if start_hidden {
                tray::mark_hidden_to_tray();
            }
            let bundled_resource_dir = app.path().resource_dir().ok();
            if let Some(resources) = &bundled_resource_dir {
                runtime::register_plugin_resources(resources);
            }

            #[cfg(target_os = "macos")]
            if let Err(err) = install_macos_app_menu(app) {
                log::warn!("Failed to install custom macOS application menu: {err}");
            }

            #[cfg(target_os = "windows")]
            win_end_session::install(app);

            // Focus & quit channels for the single-instance guard & NSIS installer:
            // consume any stale requests from a previous run, then watch for new ones.
            instance::clear_stale_focus_request();
            instance::clear_stale_quit_request();
            instance::spawn_focus_watcher(app.handle().clone());
            system_resume::spawn(app.handle().clone());

            match tray::install(app) {
                Ok(()) => {
                    setup_tray_available.store(true, Ordering::Relaxed);
                }
                Err(err) => {
                    log::warn!("Failed to install system tray: {}", err);
                    if start_hidden {
                        tray::show_main_window(app.handle());
                    }
                }
            }

            crate::autostart::refresh_moved_entry();

            // Data-root diagnostics: one line so support logs show where the
            // tree is anchored and whether the portable marker was honored.
            log::info!(
                "runtime root: {} (portable: {})",
                runtime::runtime_root().display(),
                runtime::portable_mode_active()
            );

            // macOS Gatekeeper App Translocation runs a quarantined app from a
            // randomized read-only path, which hides the portable marker next
            // to the real .app — a portable unzip would silently fall back to
            // ~/Library. One non-blocking heads-up tells the user how to fix
            // it (harmless generic advice for DMG installs too).
            #[cfg(target_os = "macos")]
            if std::env::current_exe()
                .map(|p| p.components().any(|c| c.as_os_str() == "AppTranslocation"))
                .unwrap_or(false)
            {
                use tauri_plugin_dialog::DialogExt;
                log::warn!(
                    "running from an App Translocation path; a portable marker (if any) is invisible"
                );
                app.dialog()
                    .message(
                        "macOS 正从临时目录运行此应用。请将应用拖入「应用程序」文件夹后重新打开。\n\n\
                         如果你使用免安装版，当前无法将数据保存到解压目录。请将解压后的整个文件夹移到其他位置再启动。\n\
                         确认应用来源可信后，也可以在终端执行：xattr -dr com.apple.quarantine <解压目录>",
                    )
                    .title("检测到 macOS 应用隔离")
                    .show(|_| {});
            }

            let async_bootstrap = std::env::var("HERMES_DESKTOP_SYNC_BOOTSTRAP").is_err();

            // Activate macOS App Nap guard (default ON) and persisted power policy
            // immediately at startup so background timers are never throttled.
            let initial_bg_settings = background::read_settings(&boot_home_str);
            crate::prevent_sleep::apply_policy(initial_bg_settings.sleep_policy());

            // Persist the first-install/migration decision before resolving or
            // installing any backend. Clean installs open the 3-step /guide
            // while prewarming the managed runtime in the background; existing
            // installs keep guide_state=completed without interruption.
            let control = match desktop_control::initialize() {
                Ok(control) => control,
                Err(error) => {
                    record_bootstrap_error(
                        app.handle(),
                        format!("无法初始化桌面控制状态: {}", error),
                    );
                    return Ok(());
                }
            };

            // Resolve the backend for this boot: env override → connection.json
            // local/remote attachment → managed runtime. An env URL without a token
            // is the one fatal misconfiguration (matching the official desktop).
            let backend = match connection::resolve_connection_backend() {
                Ok(backend) => backend,
                Err(msg) => {
                    record_bootstrap_error(app.handle(), msg);
                    return Ok(());
                }
            };

            if matches!(backend, ConnectionBackend::Managed)
                && !desktop_control::should_start_managed_runtime(&control)
            {
                finalize_offline_bootstrap(app.handle());
                return Ok(());
            }

            // Never wait on disk hashes or another process's ledger lock, even
            // when the caller explicitly requested synchronous gateway startup.
            seed_curated_skills_on_startup(app.handle(), &backend, hermes_home_base);

            // --- Default path: connect to the managed gateway in the background. ---
            if async_bootstrap {
                let app_handle = app.handle().clone();
                let resource_dir = bundled_resource_dir.clone();
                let boot_home_for_task = boot_home_str.clone();
                let base_for_task = base_str.clone();
                let profile_for_task = current_profile.clone();

                tauri::async_runtime::spawn(async move {
                    let (handle, native_gateway, mode) = match backend {
                        ConnectionBackend::Remote(remote) => (
                            connect_remote_backend(&app_handle, &remote).await,
                            None,
                            ConnectionMode::Remote,
                        ),
                        ConnectionBackend::Local(local) => {
                            let (handle, native) = connect_local_backend(&app_handle, &local).await;
                            (handle, native, ConnectionMode::Local)
                        }
                        ConnectionBackend::Managed => {
                            match acquire_managed_backend(
                                &app_handle,
                                &boot_home_for_task,
                                resource_dir,
                                true,
                            )
                            .await
                            {
                                Ok(b) => (b.handle, Some(b.native_gateway), ConnectionMode::Managed),
                                // Error already surfaced to the UI via runtime-status.
                                Err(_) => return,
                            }
                        }
                    };

                    crate::bootstrap::finalize_bootstrap_with_native_gateway(
                        &app_handle,
                        handle,
                        native_gateway,
                        boot_home_for_task,
                        base_for_task,
                        profile_for_task,
                        mode,
                    )
                    .await;
                    tray::sync_menu_from_runtime(&app_handle);
                    if mode == ConnectionMode::Managed {
                        crate::supervisor::ensure_managed_background_tasks_started(
                            &app_handle,
                        );
                    }
                });

                log::info!("{} bootstrapping in background", APP_IDENTITY.window_title);
                return Ok(());
            }

            // --- Synchronous fallback (HERMES_DESKTOP_SYNC_BOOTSTRAP). ---
            match backend {
                ConnectionBackend::Remote(remote) => {
                    let handle = tauri::async_runtime::block_on(connect_remote_backend(
                        app.handle(),
                        &remote,
                    ));
                    tauri::async_runtime::block_on(finalize_bootstrap(
                        app.handle(),
                        handle,
                        boot_home_str,
                        base_str,
                        current_profile,
                        ConnectionMode::Remote,
                    ));
                    return Ok(());
                }
                ConnectionBackend::Local(local) => {
                    let (handle, native_gateway) = tauri::async_runtime::block_on(
                        connect_local_backend(app.handle(), &local),
                    );
                    tauri::async_runtime::block_on(
                        crate::bootstrap::finalize_bootstrap_with_native_gateway(
                            app.handle(),
                            handle,
                            native_gateway,
                            boot_home_str,
                            base_str,
                            current_profile,
                            ConnectionMode::Local,
                        ),
                    );
                    return Ok(());
                }
                ConnectionBackend::Managed => {}
            }

            if runtime::read_current_record().is_none() && runtime::updates_configured() {
                // First run with the update channel configured but no managed
                // runtime on disk yet. Open the window now and finish boot in
                // the background rather than freezing for 10-30s.
                let app_handle = app.handle().clone();
                let resource_dir = bundled_resource_dir.clone();
                let boot_home_for_task = boot_home_str.clone();
                let base_for_task = base_str.clone();
                let profile_for_task = current_profile.clone();

                tauri::async_runtime::spawn(async move {
                    let backend =
                        match acquire_managed_backend(&app_handle, &boot_home_for_task, resource_dir, true)
                            .await
                        {
                            Ok(b) => b,
                            Err(_) => return,
                        };
                    finalize_bootstrap_with_native_gateway(
                        &app_handle,
                        backend.handle,
                        Some(backend.native_gateway),
                        boot_home_for_task,
                        base_for_task,
                        profile_for_task,
                        ConnectionMode::Managed,
                    )
                    .await;
                    tray::sync_menu_from_runtime(&app_handle);
                    crate::supervisor::ensure_managed_background_tasks_started(
                        &app_handle,
                    );
                });

                log::info!("{} bootstrapping in background", APP_IDENTITY.window_title);
                return Ok(());
            }

            // Managed runtime already present (or update channel not configured):
            // block on the happy path — fast on a normal launch.
            let backend = match tauri::async_runtime::block_on(acquire_managed_backend(
                app.handle(),
                &boot_home_str,
                bundled_resource_dir.clone(),
                true,
            )) {
                Ok(b) => b,
                Err(e) => {
                    return Err(Box::new(std::io::Error::other(e)) as Box<dyn std::error::Error>)
                }
            };

            tauri::async_runtime::block_on(finalize_bootstrap_with_native_gateway(
                app.handle(),
                backend.handle,
                Some(backend.native_gateway),
                boot_home_str,
                base_str,
                current_profile,
                ConnectionMode::Managed,
            ));

            crate::supervisor::ensure_managed_background_tasks_started(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::gateway::get_runtime_config,
            commands::gateway::managed_gateway_status,
            commands::gateway::start_managed_gateway,
            commands::gateway::refresh_gateway_url,
            commands::fatal_error::fatal_error_and_exit,
            #[cfg(windows)]
            commands::microphone::windows_microphone_permission,
            commands::proxy::proxy_get_status,
            commands::proxy::proxy_test_draft,
            commands::proxy::proxy_save_config,
            commands::proxy::proxy_reset_to_system,
            commands::connection::get_connection_config,
            commands::connection::save_connection_config,
            commands::connection::probe_connection_config,
            commands::connection::test_connection_config,
            commands::connection::apply_connection_config,
            commands::connection_auth::connection_oauth_login,
            commands::connection_auth::connection_password_login,
            commands::connection_auth::connection_auth_me,
            commands::connection_auth::connection_oauth_logout,
            commands::backup::backup_export_profile,
            commands::backup::backup_import_profile,
            commands::browser_companion::open_browser_companion,
            commands::config_migration::config_migration_scan,
            commands::config_migration::config_migration_import,
            commands::im_onboarding::im_onboarding_state,
            commands::im_onboarding::im_onboarding_begin,
            commands::im_onboarding::im_onboarding_poll,
            commands::im_onboarding::im_onboarding_apply,
            commands::clipboard_files::read_clipboard_files,
            web_process::web_memory_status,
            #[cfg(windows)]
            web_process::set_low_memory_target,
            #[cfg(target_os = "macos")]
            mac_quit::exit_flush_ack,
            #[cfg(target_os = "macos")]
            web_process::swap_web_process,
            commands::file_dialogs::pick_files,
            commands::file_dialogs::pick_directory,
            commands::file_dialogs::classify_dropped_paths,
            commands::file_dialogs::create_workspace_project,
            commands::file_dialogs::open_workspace_path,
            commands::file_dialogs::open_external_url,
            commands::artifacts::artifact_sandbox_info,
            commands::artifacts::set_artifact_sandbox_offline,
            commands::artifacts::reveal_in_file_manager,
            commands::artifacts::open_artifact_in_browser,
            commands::artifacts::save_artifact_export,
            commands::log_export::export_log_snapshot,
            commands::file_save::save_download_file,
            commands::session_export::export_session_json,
            commands::debug_bundle::export_debug_bundle,
            commands::pe_rescue::read_offline_log_tail,
            commands::pe_rescue::inspect_config_yaml,
            commands::pe_rescue::reset_config_yaml_with_backup,
            commands::pe_rescue::build_external_ai_rescue_prompt,
            commands::feedback::feedback_get_config,
            commands::feedback::prepare_feedback_preview,
            commands::feedback::submit_feedback,
            commands::feedback::export_feedback_fallback,
            commands::feedback::feedback_get_status,
            commands::feedback::feedback_post_reply,
            commands::desktop_update::desktop_check_update,
            commands::software_update::software_update_snapshot,
            commands::software_update::software_update_check,
            commands::software_update::software_update_download,
            commands::software_update::software_update_cancel,
            commands::software_update::software_update_apply,
            commands::software_update::software_update_acknowledge,
            commands::software_update::software_update_rollback,
            commands::app_update::app_update_check,
            commands::app_update::app_update_pending,
            commands::app_update::app_update_download,
            commands::app_update::app_update_install,
            crate::update_config::get_update_config,
            crate::update_config::set_update_config,
            crate::update_config::import_update_invitation,
            crate::update_config::get_update_credential_status,
            commands::devtools::toggle_devtools,
            commands::environment::environment_check,
            commands::coding_agents::coding_agents_check,
            commands::computer_use::computer_use_driver_info,
            commands::computer_use::computer_use_install_driver,
            commands::computer_use::computer_use_uninstall_driver,
            commands::computer_use::computer_use_prepare_macos_app,
            commands::computer_use::computer_use_open_permission_settings,
            commands::computer_use::computer_use_reveal_driver_app,
            commands::computer_use::computer_use_reset_macos_permissions,
            commands::local_gateways::local_gateways_discover,
            commands::local_gateways::import_allowlisted_env_key,
            commands::local_subscriptions::local_subscriptions_discover,
            commands::mcp_discovery::discover_local_mcp_servers,
            commands::mcp_discovery::resolve_discovered_mcp_servers,
            commands::external_access::external_access_status,
            commands::external_access::external_access_install_shim,
            commands::external_access::external_access_uninstall_shim,
            commands::external_access::external_access_test_mcp,
            commands::external_access::external_access_test_acp,
            commands::external_access::external_access_write_zed_config,
            commands::external_access::external_access_get_api_key,
            commands::external_access::external_access_save_local_api,
            commands::external_access::external_access_probe_local_api,
            commands::api_proxy::api_request,
            commands::api_proxy::external_request,
            commands::api_proxy::upload_file,
            commands::api_proxy::download_external_image,
            commands::remote_config::verify_remote_config_manifest,
            commands::remote_config::verify_remote_config_extensions_manifest,
            crate::clipboard_media::read_clipboard_media,
            commands::runtime_manager::runtime_info,
            commands::runtime_manager::runtime_clear_quarantined_version,
            commands::runtime_manager::runtime_check_update,
            commands::runtime_manager::runtime_install_update,
            commands::runtime_manager::runtime_rollback,
            commands::runtime_manager::get_desktop_control_state,
            commands::runtime_manager::set_guide_state,
            commands::runtime_manager::managed_runtime_install,
            commands::runtime_manager::managed_runtime_start,
            commands::runtime_manager::managed_runtime_stop,
            commands::runtime_manager::managed_runtime_restart,
            commands::runtime_manager::managed_runtime_uninstall,
            commands::runtime_manager::managed_runtime_reinstall,
            commands::profiles::switch_profile,
            commands::profiles::seed_profile_curated_skills,
            commands::autostart::autostart_status,
            commands::autostart::set_autostart,
            commands::background::background_status,
            commands::background::get_background_settings,
            commands::background::save_background_settings,
            commands::background::background_wake_reconnect,
            commands::background::background_notify_network_online,
            commands::background::background_request_quit,
            commands::background::background_confirm_quit,
            commands::background::background_cancel_quit,
            commands::background::take_pending_tray_route,
            commands::yolo::get_yolo_mode,
            commands::yolo::set_yolo_mode,
            commands::external_memory::external_memory_discover,
            commands::external_memory::external_memory_files,
            commands::external_memory::external_memory_preview,
            commands::external_memory::external_memory_connect,
            commands::external_memory::external_memory_refresh,
            commands::external_memory::external_memory_remove,
            commands::external_memory::external_memory_disconnect,
            commands::external_memory::inspect_workspace_git_handoff,
            commands::memory::read_memory,
            commands::memory::add_memory_entry,
            commands::memory::update_memory_entry,
            commands::memory::remove_memory_entry,
            commands::memory::write_user_profile,
            commands::notify::desktop_notify,
            crate::gateway_link::gateway_link_open,
            crate::gateway_link::gateway_link_send,
            crate::gateway_link::gateway_link_poll,
            crate::gateway_link::gateway_link_status,
            crate::gateway_link::gateway_link_close,
            commands::kanban_events::kanban_events_open,
            commands::kanban_events::kanban_events_close,
            commands::voice_live::voice_live_open,
            commands::voice_live::voice_live_send_text,
            commands::voice_live::voice_live_send_audio,
            commands::voice_live::voice_live_close,
            commands::kanban_attachments::kanban_reveal_attachment,
            commands::soul_store::soul_store_read,
            commands::soul_store::soul_store_write,
            commands::soul_store::soul_store_remove,
            commands::ui_store::desktop_outbox,
            commands::ui_store::ui_store_snapshot,
            commands::ui_store::ui_store_set_kv,
            commands::ui_store::ui_store_remove_kv,
            commands::ui_store::ui_store_record_turn_stats,
            commands::ui_store::ui_store_get_turn_stats,
            commands::ui_store::ui_store_get_turn_stats_window,
            commands::ui_store::ui_store_record_event,
            commands::terminal::terminal_start,
            commands::terminal::terminal_list,
            commands::terminal::terminal_attach,
            commands::terminal::terminal_open_external,
            commands::terminal::terminal_write,
            commands::terminal::terminal_resize,
            commands::terminal::terminal_close,
            crate::preview_sandbox::workspace::register_workspace_preview_root,
            commands::tabular_preview::read_tabular_preview,
            commands::webview_snapshot::capture_preview_snapshot,
            commands::preview::read_workspace_file_bytes,
            commands::preview::read_attachment_data_url,
            commands::preview::read_media_data_url,
            commands::artifacts::grant_artifact_preview,
            commands::preview::read_workspace_file,
            commands::preview::write_workspace_file,
            commands::preview::watch_preview_file,
            commands::preview::stop_preview_file_watch,
            commands::git::git_review_list,
            commands::git::git_review_diff,
            commands::git::git_review_stage,
            commands::git::git_review_unstage,
            commands::git::git_review_revert,
            commands::git::git_review_rev_parse,
            commands::git::git_review_commit,
            commands::git::git_review_commit_context,
            commands::git::git_review_push,
            commands::git::git_review_ship_info,
            commands::git::git_review_create_pr,
            commands::git::git_worktree_list,
            commands::git::git_worktree_add,
            commands::git::git_worktree_remove,
            commands::git::git_branch_list,
            commands::git::git_branch_switch,
            commands::git::git_repo_status,
            commands::hot_update::hot_update_backend,
            commands::ui_update::ui_check_update,
            commands::ui_update::ui_install_update,
            commands::ui_update::ui_rollback,
        ])
        // Tauri dispatches native drops on the window or its child webview
        // depending on platform. Enter, hover and JS events never grant access.
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if webview.label() == tray::MAIN_WINDOW_LABEL {
                    let _ = crate::capability_registry::grant_attachments(&webview.state::<AppState>(), None, paths);
                }
            }
        })
        .on_window_event(move |window, event| match event {
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. })
                if window.label() == tray::MAIN_WINDOW_LABEL =>
            {
                let _ = crate::capability_registry::grant_attachments(&window.state::<AppState>(), None, paths);
            }
            tauri::WindowEvent::CloseRequested { api, .. }
                if window.label() == tray::MAIN_WINDOW_LABEL
                    && !background::is_explicit_quit_requested()
                    && !close_quit_requested.load(Ordering::Relaxed) =>
            {
                let app_handle = tauri::Manager::app_handle(window);
                let hermes_home = app_handle
                    .state::<AppState>()
                    .inner
                    .lock()
                    .map(|inner| inner.hermes_home.clone())
                    .unwrap_or_default();
                let settings = background::read_settings(&hermes_home);
                let tray_ok = close_tray_available.load(Ordering::Relaxed);
                api.prevent_close();
                if settings.close_behavior.hide_on_window_close(tray_ok) {
                    tray::hide_main_window_to_tray(window);
                    if background::claim_one_shot_hint(
                        &hermes_home,
                        background::KV_CLOSE_TO_TRAY_HINT_SHOWN,
                    ) {
                        commands::notify::notify_background_system(
                            app_handle,
                            "Hermes 仍在后台运行",
                            close_to_tray_hint_body(),
                            false,
                        );
                    }
                } else {
                    background::request_explicit_quit(app_handle);
                }
            }
            // 托盘以外的途径让收起的主窗口重新出现（拿到焦点）也算重新显示：
            // 通知页面核对收起期间的回合（F-19）。没收起过时什么都不做。
            tauri::WindowEvent::Focused(true) if window.label() == tray::MAIN_WINDOW_LABEL => {
                tray::note_main_window_shown(tauri::Manager::app_handle(window));
            }
            tauri::WindowEvent::Destroyed if window.label() == tray::MAIN_WINDOW_LABEL => {
                #[cfg(target_os = "macos")]
                crate::macos_wheel::uninstall();
                commands::voice_live::shutdown();
                log::info!("Main window destroyed");
            }
            _ => {}
        })
        .build(context())
        .unwrap_or_else(|err| panic!("error while building {}: {err}", APP_IDENTITY.window_title));

    let code = app.run_return(move |app_handle, event| match event {
        tauri::RunEvent::ExitRequested { code, api, .. } => {
            #[cfg(target_os = "macos")]
            if mac_quit::defer_exit(app_handle, code, &api) {
                return;
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (code, api);
            quit_requested.store(true, Ordering::Relaxed);
            background::mark_explicit_quit_requested();
        }
        tauri::RunEvent::Exit => {
            shutdown_owned_runtime(app_handle, "app exit");
            drop(instance_guard.take());
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => {
            tray::show_main_window(app_handle);
        }
        _ => {}
    });
    std::process::exit(commands::fatal_error::process_exit_code(code));
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    #[test]
    fn extra_plugin_keeps_desktop_state_and_built_in_plugins() {
        use tauri_plugin_dialog::DialogExt;

        struct Extra;
        let mut context = mock_context(noop_assets());
        context
            .config_mut()
            .plugins
            .0
            .insert("updater".into(), serde_json::json!({"pubkey":"test"}));
        let app = desktop_builder(mock_builder(), AppState::new(), |builder| {
            builder.plugin(
                tauri::plugin::Builder::<_>::new("example")
                    .setup(|app, _| {
                        app.manage(Extra);
                        Ok(())
                    })
                    .build(),
            )
        })
        .build(context)
        .unwrap();

        assert!(app.try_state::<AppState>().is_some());
        assert!(app.try_state::<Extra>().is_some());
        let _ = app.dialog();
    }
}
