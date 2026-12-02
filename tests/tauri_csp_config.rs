//! 校验 `tauri.conf.json` 中的 CSP 安全策略配置完整性（防止 Issue #422 回归）。

use std::collections::{HashMap, HashSet};

fn parse_csp_directives(csp: &str) -> HashMap<String, HashSet<String>> {
    let mut map = HashMap::new();
    for segment in csp.split(';') {
        let trimmed = segment.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut tokens = trimmed.split_whitespace();
        if let Some(directive) = tokens.next() {
            let sources: HashSet<String> = tokens.map(str::to_string).collect();
            map.insert(directive.to_ascii_lowercase(), sources);
        }
    }
    map
}

#[test]
fn tauri_csp_allows_v2_ipc_and_font_sources() {
    let raw = include_str!("../tauri.conf.json");
    let json: serde_json::Value =
        serde_json::from_str(raw).expect("tauri.conf.json 必须是合法的 JSON");

    let csp = json
        .pointer("/app/security/csp")
        .and_then(serde_json::Value::as_str)
        .expect("tauri.conf.json 必须配置 app.security.csp 字符串");

    let directives = parse_csp_directives(csp);

    // Tauri v2 在 macOS/Linux WebKit 下使用 `ipc:` 自定义协议（`ipc://localhost`），
    // 在 Windows WebView2 下使用 `http://ipc.localhost`，缺失会导致 IPC 被 CSP 拦截白屏。
    let connect_src = directives
        .get("connect-src")
        .expect("CSP 必须包含 connect-src 指令");
    for required in ["'self'", "ipc:", "ipc://localhost", "http://ipc.localhost"] {
        assert!(
            connect_src.contains(required),
            "connect-src 缺少必需的源 `{required}`，当前值: {csp}"
        );
    }

    // 内联 base64 woff2 字体与自定义协议 `hermesui:` 下的打包字体均须在 font-src 中显式放行。
    let font_src = directives
        .get("font-src")
        .expect("CSP 必须包含 font-src 指令");
    for required in ["'self'", "data:", "hermesui:", "http://hermesui.localhost"] {
        assert!(
            font_src.contains(required),
            "font-src 缺少必需的源 `{required}`，当前值: {csp}"
        );
    }
}
