use serde_json::Value;
use std::{env, fs, path::PathBuf, process::Command};

/// The checked-in defaults also support Rust-only builds without Node.
/// Custom builds use the same resolver as the Tauri CLI, Vite and NSIS.
fn compile_identity() {
    const DEFAULTS: &str = "src/identity/defaults.json";
    const RESOLVER: &str = "scripts/app-identity.mjs";
    println!("cargo:rerun-if-changed={DEFAULTS}");
    println!("cargo:rerun-if-changed={RESOLVER}");
    let mut identity: Value = serde_json::from_str(&fs::read_to_string(DEFAULTS).unwrap()).unwrap();
    let mut custom = false;
    println!("cargo:rerun-if-env-changed=TAURI_ENV_PLATFORM");
    for name in identity
        .as_object()
        .unwrap()
        .keys()
        .map(|key| format!("HERMES_DESKTOP_{}", key.to_ascii_uppercase()))
        .chain([
            "HERMES_BAKED_SHELL_UPDATE_ENDPOINT".into(),
            "HERMES_RUNTIME_UPDATE_BASE_URL_DEFAULT".into(),
            "HERMES_UI_UPDATE_BASE_URL_DEFAULT".into(),
            "HERMES_RUNTIME_UPDATE_PUBLIC_KEY_PEM_DEFAULT".into(),
            "HERMES_UI_UPDATE_PUBLIC_KEY_PEM_DEFAULT".into(),
            "HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS".into(),
        ])
    {
        println!("cargo:rerun-if-env-changed={name}");
        custom |= env::var_os(&name).is_some_and(|v| !v.to_string_lossy().trim().is_empty());
    }
    if custom {
        let output = Command::new("node")
            .args([RESOLVER, "--cargo"])
            .output()
            .expect("custom desktop builds require Node.js");
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let resolved: Value = serde_json::from_slice(&output.stdout).unwrap();
        identity = resolved["identity"].clone();
        if let Some(config) = resolved.get("config") {
            // tauri-build and generate_context! must see the same overlay.
            env::set_var("TAURI_CONFIG", config.to_string());
            println!("cargo:rustc-env=TAURI_CONFIG={config}");
        }
    }
    // A CLI-only identifier override would otherwise still drain and update
    // the Community runtime. Keep the existing staging signing-key override.
    if let Ok(raw) = env::var("TAURI_CONFIG") {
        let config: Value = serde_json::from_str(&raw).expect("valid TAURI_CONFIG");
        if let Some(identifier) = config.get("identifier") {
            assert_eq!(
                identifier, &identity["app_identifier"],
                "set HERMES_DESKTOP_APP_IDENTIFIER and use the matching Tauri overlay"
            );
        }
        if let Some(key) = config.pointer("/plugins/updater/pubkey") {
            identity["updater_pubkey"] = key.clone();
        }
    }
    println!(
        "cargo:rustc-env=DESKTOP_UI_SCHEME={}",
        identity["ui_scheme"].as_str().unwrap()
    );
    let mut literal = String::from("AppIdentity {\n");
    for (key, value) in identity.as_object().unwrap() {
        let value = value.as_str().unwrap();
        literal.push_str(&format!("    {key}: {value:?},\n"));
    }
    literal.push('}');
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    fs::write(out.join("app_identity.rs"), literal).unwrap();
}

fn main() {
    compile_identity();
    tauri_build::build();

    // `tauri-build` embeds the Common-Controls v6 manifest into `bin` targets via
    // `embed-resource` (`rustc-link-arg-bins`), but not into `--lib` / integration
    // test executables. `muda` (`CheckMenuItem`/`MenuItem`/`PredefinedMenuItem`)
    // and `rfd` statically import `comctl32.dll` v6 symbols (`SetWindowSubclass` /
    // `TaskDialogIndirect`), so Windows MSVC test binaries also need the ComCtl32
    // v6 manifest dependency to avoid `STATUS_ENTRYPOINT_NOT_FOUND` (0xc0000139).
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("installer")
            .join("windows-test.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}",
            manifest.display()
        );
    }
}
