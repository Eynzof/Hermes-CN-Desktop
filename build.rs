use serde_json::Value;
use std::{env, fs, path::PathBuf, process::Command};

/// Normalizes URL scheme and host/authority to lowercase (plus default `:443` stripping
/// and trailing slash trimming) so Rust `build.rs` matches Node WHATWG `new URL()` exactly.
fn normalize_url_for_compare(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(scheme_end) = trimmed.find("://") {
        let scheme = trimmed[..scheme_end].to_ascii_lowercase();
        let after_scheme = &trimmed[scheme_end + 3..];
        let auth_end = after_scheme
            .find(['/', '?', '#'])
            .unwrap_or(after_scheme.len());
        let authority_lower = after_scheme[..auth_end].to_ascii_lowercase();
        let authority = if scheme == "https" {
            authority_lower
                .strip_suffix(":443")
                .unwrap_or(&authority_lower)
        } else {
            authority_lower.as_str()
        };
        let rest = &after_scheme[auth_end..];
        format!("{scheme}://{authority}{rest}")
            .trim_end_matches('/')
            .to_string()
    } else {
        trimmed.trim_end_matches('/').to_string()
    }
}

/// Mirrors `isCommunityBuildIsolated` in `scripts/app-identity.mjs` so Rust
/// `APP_IDENTITY.remote_config_public_key_pem` can never diverge from Vite isolation.
fn is_community_build_isolated(defaults: &Value, identity: &Value) -> bool {
    let promos_disabled = env::var("HERMES_DESKTOP_DISABLE_COMMUNITY_PROMOS")
        .ok()
        .is_some_and(|raw| {
            let trimmed = raw.trim();
            trimmed == "1" || trimmed.eq_ignore_ascii_case("true")
        });
    if promos_disabled {
        return true;
    }
    if identity["app_identifier"] != defaults["app_identifier"] {
        return true;
    }
    const URL_FIELDS: &[&str] = &[
        "site_base_url",
        "release_manifest_url",
        "runtime_base_url",
        "ui_base_url",
        "download_url",
        "shell_update_endpoint",
    ];
    const SOURCE_FIELDS: &[&str] = &[
        "site_base_url",
        "release_manifest_url",
        "runtime_base_url",
        "ui_base_url",
        "download_url",
        "shell_update_endpoint",
        "control_hosts",
        "download_hosts",
        "update_repository",
        "model_catalog_url",
        "skills_registry_url",
        "skills_registry_root_key",
    ];
    let community_control_hosts: Vec<String> = defaults["control_hosts"]
        .as_str()
        .unwrap_or("")
        .split(',')
        .map(|h| h.trim().to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .collect();
    for field in SOURCE_FIELDS {
        let actual_raw = identity[*field].as_str().unwrap_or("").trim();
        let expected_raw = defaults[*field].as_str().unwrap_or("").trim();
        let (actual, expected) = if URL_FIELDS.contains(field) {
            (
                normalize_url_for_compare(actual_raw),
                normalize_url_for_compare(expected_raw),
            )
        } else if *field == "control_hosts" || *field == "download_hosts" {
            (
                actual_raw.to_ascii_lowercase(),
                expected_raw.to_ascii_lowercase(),
            )
        } else {
            (actual_raw.to_string(), expected_raw.to_string())
        };
        if actual == expected {
            continue;
        }
        if *field == "shell_update_endpoint" {
            let host = actual
                .strip_prefix("https://")
                .and_then(|rest| rest.split(['/', ':', '?', '#']).next())
                .unwrap_or("");
            if !host.is_empty() && community_control_hosts.iter().any(|h| h == host) {
                continue;
            }
        }
        return true;
    }
    false
}

/// The checked-in defaults also support Rust-only builds without Node.
/// Custom builds use the same resolver as the Tauri CLI, Vite and NSIS.
fn compile_identity() {
    const DEFAULTS: &str = "src/identity/defaults.json";
    const RESOLVER: &str = "scripts/app-identity.mjs";
    println!("cargo:rerun-if-changed={DEFAULTS}");
    println!("cargo:rerun-if-changed={RESOLVER}");
    let defaults: Value = serde_json::from_str(&fs::read_to_string(DEFAULTS).unwrap()).unwrap();
    let mut identity = defaults.clone();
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
    // Enforce unified community isolation in Rust identical to Vite `webIdentity`.
    if is_community_build_isolated(&defaults, &identity) {
        for field in [
            "remote_config_public_key_pem",
            "model_catalog_url",
            "skills_registry_url",
            "skills_registry_root_key",
        ] {
            identity[field] = Value::String(String::new());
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
