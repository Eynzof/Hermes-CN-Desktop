//! These modules are compiled here until the application entry points are wired.
use std::{fs, time::Duration};
use tempfile::TempDir;

pub use hermes_agent_cn::{connection, error, state};

#[path = "../src/commands/clipboard_files.rs"]
pub mod clipboard_files;
#[path = "../src/mac_quit.rs"]
pub mod mac_quit;
#[path = "../src/store_atomic.rs"]
pub mod store_atomic;
#[path = "../src/web_process.rs"]
pub mod web_process;

#[test]
fn save_heal_reset_and_block_an_empty_overwrite() {
    use store_atomic::{JsonStore, Load};
    let dir = TempDir::new().unwrap();
    let path = dir.path().join("prefs.json");
    let good = dir.path().join("prefs.json.good");
    let mut store = JsonStore::<Vec<u32>>::new(&path);
    assert!(store.save_json_atomic_with_good(&vec![]).is_err());
    assert_eq!(store.heal_json_file().unwrap(), Load::Missing);
    store.save_json_atomic_with_good(&vec![42]).unwrap();
    assert_eq!(fs::read(&good).unwrap(), fs::read(&path).unwrap());
    for corrupt in [b"[".as_slice(), b"", b"\0\0", b"[1]\0"] {
        fs::write(&path, corrupt).unwrap();
        assert_eq!(store.heal_json_file().unwrap(), Load::Restored(vec![42]));
        assert_eq!(fs::read(&path).unwrap(), fs::read(&good).unwrap());
    }
    fs::write(&path, "[77]").unwrap();
    assert_eq!(store.heal_json_file().unwrap(), Load::Healthy(vec![77]));
    assert_eq!(fs::read(&good).unwrap(), b"[77]");
    fs::remove_file(&path).unwrap();
    assert_eq!(store.heal_json_file().unwrap(), Load::Missing);
    assert!(!path.exists());
    fs::write(&path, "[").unwrap();
    fs::write(&good, "null").unwrap();
    assert!(store.heal_json_file().is_err());
    assert!(store.save_json_atomic_with_good(&vec![]).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"[");
    fs::write(&path, "[1]").unwrap();
    assert_eq!(store.heal_json_file().unwrap(), Load::Healthy(vec![1]));
    store.save_json_atomic_with_good(&vec![2]).unwrap();
}

#[test]
fn browser_restart_budget_survives_fresh_calls_and_corrupt_state() {
    use web_process::{reserve_restart, Recovery::*};
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    assert_eq!(reserve_restart(root, 100), Restart);
    assert_eq!(reserve_restart(root, 200), Restart);
    assert_eq!(reserve_restart(root, 600_099), AskUser);
    assert_eq!(reserve_restart(root, 600_100), Restart);
    assert_eq!(reserve_restart(root, 0), AskUser);
    fs::write(root.join("engine-restarts.json"), b"[").unwrap();
    assert_eq!(reserve_restart(root, 900_000), AskUser);
}

#[test]
fn acknowledgements_only_extend_their_own_window() {
    use mac_quit::{ExitFlushCoordinator, HEAR_WAIT, TOTAL_WAIT};
    let mut quit = ExitFlushCoordinator::new(["a", "b", "c"]);
    quit.heard("a", Duration::ZERO);
    quit.flushed("b");
    assert!(!quit.ready(HEAR_WAIT));
    quit.heard("c", HEAR_WAIT + Duration::from_millis(1));
    quit.flushed("a");
    assert!(quit.ready(HEAR_WAIT + Duration::from_millis(2)));
    assert!(quit.ready(TOTAL_WAIT));
}

#[test]
fn clipboard_metadata_matches_the_attachment_wire_format() {
    let dir = TempDir::new().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let document = root.join("报告 1.pdf");
    fs::write(&document, "test").unwrap();
    let files = clipboard_files::validate_files([
        root.join("missing"),
        root.clone(),
        document.clone(),
        document,
    ]);
    assert_eq!(files.len(), 1);
    let wire = serde_json::to_value(&files).unwrap();
    assert_eq!(wire[0]["name"], "报告 1.pdf");
    assert_eq!(wire[0]["size"], 4);
    assert!(wire[0]["path"].as_str().unwrap().ends_with("报告 1.pdf"));
}

#[test]
fn ipc_entry_points_compile_with_tauri() {
    let _handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        clipboard_files::read_clipboard_files,
        web_process::web_memory_status,
        #[cfg(target_os = "windows")]
        web_process::set_low_memory_target,
        #[cfg(target_os = "macos")]
        mac_quit::exit_flush_ack,
        #[cfg(target_os = "macos")]
        web_process::swap_web_process,
    ];
    #[cfg(target_os = "macos")]
    let _ = (mac_quit::install_mac_quit_hook, mac_quit::defer_exit);
    #[cfg(target_os = "windows")]
    let _ = web_process::install_windows;
}
