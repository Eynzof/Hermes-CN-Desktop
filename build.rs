fn main() {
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
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTDEPENDENCY:type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'"
        );
    }
}
