---
name: desktop-release-sync-landing
description: Use only for stable/public Hermes Agent CN Desktop releases that should be visible to all users. Ensures the desktop repo version is synchronized and the separate landing repository (Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing) updates its website version and https://desktop.hermesagent.org.cn/latest.json manifest (pointing to CNB public Releases) for the same stable release. Do not use for rc, beta, alpha, canary, or other internal prereleases.
---

# Desktop Release Sync Landing

## Overview

Use this skill only when a **stable/public** desktop release is prepared, published, fixed, or documented. A stable release is not complete until `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing` has been updated so `/latest.json`, `/windows-latest.json`, and download buttons point at the same version (via CNB public Release direct links with GitHub `sourceUrl` preserved).

## Prerelease Rule

**RC / beta / alpha / canary and any other prerelease or internal-test version must not touch the landing repository.** Do not open a landing branch, do not update website copy, and do not point `https://desktop.hermesagent.org.cn/latest.json` at a prerelease.

## Release workflow

1. Treat root `package.json` in this repository as the desktop version source of truth. After changing it, run `pnpm run version:sync` and `pnpm version:check`.
2. Run the matching desktop checks (`pnpm verify`, plus Rust checks when touched).
3. After the GitHub Release is published AND mirrored to CNB (`https://cnb.cool/hermesagent-cn/Hermes-CN-Desktop/-/releases/tag/v$VERSION`), fetch authoritative metadata:

   ```bash
   gh release view v$VERSION -R Eynzof/Hermes-CN-Desktop --json tagName,publishedAt,url,assets
   ```

   Confirm CNB public Release assets return HTTP 200/302 before switching website links; if either GitHub or CNB assets are missing, stop and report the blocker. If `$VERSION` contains a prerelease suffix (`-rc`, `-beta`, `-alpha`, `-canary`), stop immediately.
4. In a dedicated branch/worktree of `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing`, run its release sync script (`scripts/sync-release.mjs`) to update `public/latest.json`, `public/windows-latest.json`, `public/_worker.js`, and versioned site copy so download URLs point to `https://cnb.cool/hermesagent-cn/Hermes-CN-Desktop/-/releases/download/v$VERSION/...` while retaining GitHub `sourceUrl`.
5. Validate the landing build (`pnpm build` and tests) and verify `/latest.json` & `/download/*` responses match the exact asset names, sizes, and SHA-256 digests of the GitHub Release.
6. Open a PR on `Hermes-Agent-CN-Community/hermes-agent-cn-desktop-landing` and confirm with a human before merging/deploying to production. Mention the landing PR from the desktop release PR.

## Guardrails

- Never fabricate `size`, `sha256`, `publishedAt`, or download URLs; always derive them from live release artifacts.
- Never publish or merge production landing changes without human confirmation (see `AGENTS.md`).
- For prerelease tasks, explicitly state that landing/`latest.json` was intentionally left unchanged.
