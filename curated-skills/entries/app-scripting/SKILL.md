---
name: app-scripting
description: Automate desktop apps via native scripts, CLI, or CDP.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
platforms: [macos, linux, windows]
metadata:
  hermes:
    category: desktop
    tags: [automation, scripting, cdp, desktop]
---

# App Scripting Skill

Drives desktop applications through deterministic interfaces — headless CLIs, OS scripting bridges, or Chromium DevTools Protocol (CDP) for web-engine apps — instead of fragile pixel clicking. Falls back to visual GUI control only when no native programmatic door exists.

## When to Use

- Performing multi-step, batch, or precision work inside a desktop app (office suites, 3D/CAD tools, media editors, Electron chat/note/IDE apps).
- When pixel-clicking screenshots would be slow, ambiguous, or brittle across screen resolutions and themes.

## Prerequisites

- `terminal` for headless CLIs, OS scripting (AppleScript/JXA on macOS, PowerShell COM on Windows), and launching local CDP debug ports.
- `browser_exec` and `browser_cdp` for attaching to web-engine / Electron apps over a local loopback CDP port.
- `vision_analyze` for verifying rendered viewports or exported previews when visual fidelity matters.

## Quick Reference

Choose the highest deterministic door available:
1. **Headless CLI**: `soffice --headless`, `blender -b -P`, `kicad-cli`, `inkscape --actions`, `sqlite3`.
2. **OS Native Scripting**: macOS AppleScript/JXA, Windows PowerShell COM (`New-Object -ComObject ...`).
3. **Web-Engine / Electron CDP**: relaunch with `--remote-debugging-port=<free-port>` on `127.0.0.1`, attach with `browser_exec` / `browser_cdp`.
4. **Embedded App Bridge**: loopback-only local bridge (`127.0.0.1` + auth token + `Origin` rejection) for apps with internal Python/Ruby consoles (Blender, SketchUp, FreeCAD, Maya).
5. **Visual Fallback**: accessibility locators or `computer-use` only when none of the above exists.

## Procedure

1. **Identify the app's best door first.** Before clicking pixels, check via `terminal` whether the app provides a CLI, supports AppleScript/COM, ships an Electron/CEF/WebView2 binary, or exposes an MCP server. Always pass absolute file paths because target apps do not share your working directory.
2. **Prefer headless CLI and OS scripts.**
   - Run one well-scoped, reversible step at a time and capture structured stdout/stderr and exit codes.
   - Avoid modal UI dialogs (`display dialog`, `MsgBox`, `UI.messagebox`) that block indefinitely waiting for a human click.
3. **Drive Electron / WebView2 / CEF apps over CDP.**
   - If the target app is already running, **ask the user via `clarify` or chat before restarting it** because closing windows interrupts active calls, uploads, or unsaved drafts. Never force-kill an app with unsaved work.
   - Launch on a free loopback port (`127.0.0.1`, never `0.0.0.0`) with `--remote-debugging-port=<port>`.
   - Connect via `browser_exec` or `browser_cdp` (`/browser connect` or `BROWSER_CDP_URL`), inspect `Target.getTargets` to locate embedded `<webview>` pages when the outer frame is just chrome, and interact by semantic DOM elements rather than pixel coordinates.
   - **Restore on exit**: when finished, close the debug-enabled instance (or relaunch cleanly without `--remote-debugging-port`) so no local debug port stays exposed.
4. **Build loopback bridges safely for embedded-interpreter apps.**
   - Bind strictly to `127.0.0.1`, require a local per-user auth header stored under the active profile's Hermes home directory, reject requests carrying a browser `Origin` header, dispatch code onto the app's main thread, and wrap mutations in undo transactions when the host API supports it.
5. **Verify results directly.** Read back structured state (file diff, model summary, DOM text) and inspect exported images/renders with `vision_analyze` when geometry or layout matters.

## Pitfalls

- Leaving `--remote-debugging-port` running after finishing a task, which exposes app control to any local process.
- Attempting to automate QR logins, 2FA challenges, CAPTCHAs, or payments — always pause and let the user complete authentication directly.
- Using relative paths inside scripts executed by another application's working directory.

## Verification

Confirm the target artifact or application state via structured read-back (`read_file`, CLI inspection, DOM query, or `vision_analyze`), and verify any temporary debug port or bridge process has been cleanly closed.
