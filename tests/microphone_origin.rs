// Exercise WebView2's permission-origin comparison on non-Windows CI as well.
#[path = "../src/commands/microphone/origin.rs"]
mod origin;

use origin::{is_app_origin, APP_ORIGIN};

#[test]
fn microphone_accepts_only_the_packaged_http_origin_and_its_default_port() {
    for suffix in ["", "/", ":80", ":80/"] {
        assert!(is_app_origin(&format!("{APP_ORIGIN}{suffix}")), "{suffix}");
    }
    for suffix in [
        ":81",
        ":443/",
        ".example.org",
        "@example.org",
        "/path",
        "?q",
        "#fragment",
    ] {
        assert!(!is_app_origin(&format!("{APP_ORIGIN}{suffix}")), "{suffix}");
    }
    assert!(!is_app_origin(&APP_ORIGIN.replace("http:", "https:")));
    assert!(!is_app_origin(
        &APP_ORIGIN.replace("http://", "http://user@")
    ));
    assert!(!is_app_origin("http://localhost:80"));
}
