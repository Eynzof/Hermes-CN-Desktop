use super::*;
#[cfg(unix)]
use serial_test::serial;

#[test]
fn global_cli_home_guard_catches_posix_windows_and_suffix_variants() {
    let tmp = tempfile::TempDir::new().unwrap();
    let home = tmp.path().join("user");
    let lad = tmp.path().join("localappdata");
    let alt_platform_lad = tmp.path().join("platform-data-local");
    fs::create_dir_all(home.join(".hermes")).unwrap();
    fs::create_dir_all(home.join(".hermesdev")).unwrap();
    fs::create_dir_all(home.join(".hermes-dev")).unwrap();
    fs::create_dir_all(lad.join("hermes")).unwrap();
    fs::create_dir_all(lad.join("hermesdev")).unwrap();
    fs::create_dir_all(lad.join("hermes-dev")).unwrap();
    fs::create_dir_all(home.join("AppData").join("Local").join("hermesdev")).unwrap();
    let managed = tmp.path().join("desktop-runtime").join("hermes-home");
    fs::create_dir_all(&managed).unwrap();

    let lad_str = lad.to_string_lossy().to_string();
    let padded_lad = format!("  {lad_str}  ");

    assert!(is_global_cli_home_candidate(
        &home.join(".hermes"),
        Some(&home),
        Some(&lad_str),
        None,
        None
    )
    .is_some());
    // Whitespace-padded LOCALAPPDATA matches Core's `.strip()` (#17).
    assert!(is_global_cli_home_candidate(
        &lad.join("hermes"),
        Some(&home),
        Some(&padded_lad),
        None,
        None
    )
    .is_some());
    // Literal suffix without leading hyphen matches Core (`hermes_constants.py:73-80`) (#17).
    assert!(is_global_cli_home_candidate(
        &home.join(".hermesdev"),
        Some(&home),
        Some(&lad_str),
        None,
        Some("dev")
    )
    .is_some());
    assert!(is_global_cli_home_candidate(
        &lad.join("hermesdev"),
        Some(&home),
        Some(&padded_lad),
        None,
        Some("dev")
    )
    .is_some());
    // Blank LOCALAPPDATA must STILL check ~/AppData/Local even when
    // platform `dirs::data_local_dir()` resolves somewhere else (#17).
    assert!(is_global_cli_home_candidate(
        &home.join("AppData").join("Local").join("hermesdev"),
        Some(&home),
        Some("   "),
        Some(&alt_platform_lad),
        Some("dev")
    )
    .is_some());
    // Literal suffix WITH leading hyphen also matches verbatim.
    assert!(is_global_cli_home_candidate(
        &lad.join("hermes-dev"),
        Some(&home),
        Some(&lad_str),
        None,
        Some("-dev")
    )
    .is_some());
    assert!(is_global_cli_home_candidate(
        &managed,
        Some(&home),
        Some(&lad_str),
        Some(&alt_platform_lad),
        Some("dev")
    )
    .is_none());
}

#[cfg(unix)]
mod persistent;
mod probe;
