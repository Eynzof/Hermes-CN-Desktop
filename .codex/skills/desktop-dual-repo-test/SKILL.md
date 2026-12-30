---
name: desktop-dual-repo-test
description: Use when starting or verifying Hermes Agent CN Desktop with the latest Hermes-CN-Desktop and Hermes-CN-Core branches — dev smoke test (pnpm tauri:dev), packaged QA/release install, runtime badge, WS relay, or regression after merging both repos. Covers dual-repo sync, dev-runtime isolation, clean DMG install, and the Route A/B verification report.
---

# Desktop Dual-Repo Test

## Overview

Hermes Agent CN Desktop is a **two-repo** product:

| Repo | Role | Default branch / sibling path |
|------|------|-------------------------------|
| `Eynzof/Hermes-CN-Desktop` | Tauri shell + React UI | `main` (this repo) |
| `Eynzof/Hermes-CN-Core` | Managed runtime / kernel / Dashboard | `release/v1.0-stable` (`../Hermes-CN-Core`) |

Always sync **both** repos to the intended branches before testing. Compare packaged UI commits against the Desktop release tag SHA and kernel commits against the bundled Core runtime tag SHA.

## Guardrails

- **Managed runtime port is allocated dynamically** via the desktop control channel (do not hardcode a port). Port **9120** is only the optional external dashboard port for browser dev / E2E; never collide with **9119** (user global Hermes Agent).
- Dev and packaged apps share `~/.hermes` profile data but use **separate runtime trees**:
  - Dev (`pnpm tauri:dev`): `<data_dir>/cn.org.hermesagent.desktop/dev-runtime/`
  - Packaged app: `<data_dir>/cn.org.hermesagent.desktop/runtime/`
- If a packaged app unexpectedly shows `dev-local` in its runtime record, production `runtime/current.json` was polluted by an old dev session — run `node scripts/migrate-runtime-trees.mjs` instead of rebuilding.
- macOS: detach stale `Hermes Agent CN Desktop*` DMG volumes (`hdiutil detach`) before inspecting or installing a newly downloaded DMG.

## Step 0 — Sync and record SHAs

Confirm both repositories are on the intended branches/worktrees (Desktop `main`, Core `release/v1.0-stable` or target feature branches) without destructive resets, then record both SHAs:

```bash
cd /path/to/Hermes-CN-Desktop && git rev-parse --short HEAD
cd /path/to/Hermes-CN-Core && git rev-parse --short HEAD
```

## Route A — Dev verification (both repos, latest code)

Use before cutting a release/QA candidate or when validating UI + gateway changes locally:

```bash
cd /path/to/Hermes-CN-Desktop
pnpm tauri:dev -- --source ../Hermes-CN-Core
# add --force to reinstall local Core into dev-runtime
```

What this does:
1. `scripts/install-local-runtime.mjs` stages local `Hermes-CN-Core` into `dev-runtime/versions/dev-local-*` and writes `dev-runtime/current.json`.
2. `tauri dev` loads WebView from Vite (`http://localhost:9545`), starts the managed gateway on a dynamically allocated local port, and disables PATH `hermes`.

**Expected dev signals**

| Check | Expected |
|-------|----------|
| Footer kernel line | `v<core-version> · <Core short SHA>` from local source |
| Footer UI line | desktop `package.json` version · `<Desktop short SHA>` |
| 设置 → 高级 → 内核徽章 | `dev-local · <commit>` (not `runtime-v*`) |
| Chat round-trip | Send one message; streaming completes cleanly |

Pre-flight checks:

```bash
pnpm verify
# Add pnpm verify:e2e when layout, shell, E2E, or gateway-client files changed
```

## Route B — Packaged verification (signed build)

Use after a QA/release build exists (tag `v<X.Y.Z>`). Requires network unless `--dmg` is provided.

### Install (macOS arm64 example)

```bash
cd /path/to/Hermes-CN-Desktop
node scripts/install-release-dmg.mjs \
  --tag v<X.Y.Z> \
  --expected-runtime <core-semver>-cn.<N>
open -a "Hermes Agent CN Desktop"
```

Verify the installed bundle before UI checks:

```bash
defaults read "/Applications/Hermes Agent CN Desktop.app/Contents/Info.plist" CFBundleShortVersionString
cat "/Applications/Hermes Agent CN Desktop.app/Contents/Resources/bundled-runtime/README.generated.txt"
```

`README.generated.txt` must show `repo=Eynzof/Hermes-CN-Core`, `tag=runtime-v<core-semver>-cn.<N>`, and `runtimeVersion=` matching `--expected-runtime`. Intel Mac assets use `_x64.dmg`; Windows uses the matching release installer or portable zip.

### Packaged checks

Wait for the managed gateway to report ready, then verify:
1. **设置 → 高级 → 内核徽章** shows `runtime-v<core-semver>-cn.<N>` (not `dev-local`).
2. **Gateway WS connection** completes one real chat round-trip.
3. **Core regression**: session switch without flash, soul/skills revisit, turn stats bar, approval + interrupt once.

## Report table

| # | Item | Result |
|---|------|--------|
| 0 | Machine arch / OS · Desktop SHA · Core SHA | |
| 1 | Route (A dev / B packaged) · tag if B | |
| 2 | Kernel badge text & version | |
| 3 | Gateway WS status & chat round-trip | |
| 4 | Session switch / revisit / stats / interrupt | |
| 5 | Anomalies | |

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| Packaged app shows `dev-local` | `runtime/current.json` polluted by old dev session | Run `node scripts/migrate-runtime-trees.mjs` and restart app |
| Installed app version looks old | Mounted stale DMG volume | `hdiutil detach "/Volumes/Hermes Agent CN Desktop"*`, rerun `install-release-dmg.mjs` |
| `pnpm tauri:dev` runs old Core code | Stale `dev-runtime` cache | `pnpm tauri:dev -- --source ../Hermes-CN-Core --force` |

## Route selection

- **Before tagging / QA** → Route A on Desktop `main` + Core `release/v1.0-stable` (or target branches).
- **After signed build** → Route B on packaged artifact (Route A does not substitute for packaged runtime reconciliation or notarization checks).
- **Stable public release only** → follow with `.codex/skills/desktop-release-sync-landing/SKILL.md` (never for prereleases).
