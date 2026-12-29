#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hermes_agent_cn::run_with_extensions(|| tauri::generate_context!(), std::convert::identity);
}
