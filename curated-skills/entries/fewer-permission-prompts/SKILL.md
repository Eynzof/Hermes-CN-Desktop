---
name: fewer-permission-prompts
description: Recommend read-only command allowlist rules from history.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
platforms: [macos, linux, windows]
metadata:
  hermes:
    category: productivity
    tags: [permissions, security, allowlist, workflow]
---

# Fewer Permission Prompts Skill

Audits recent session commands to propose a minimal, conservative read-only `command_allowlist` for the active Hermes profile's `config.yaml`. Never edits `config.yaml` unasked and never recommends commands that modify tracked files, delete paths, install packages, publish, reach the network, or execute repository-controlled build/test scripts.

## When to Use

- When the user wants fewer repetitive terminal approval prompts for routine read-only inspection.
- When onboarding a workstation profile and setting up conservative read-only defaults.

## Prerequisites

- `read_file` and `search_files` for inspecting project structure when needed.
- Optional `session_search` to identify frequently run read-only commands in recent sessions of the active profile.

## Quick Reference

- Hermes stores permanent command allowlist entries per profile under `command_allowlist` in the active profile's `config.yaml`, and those rules apply across every repository opened in that profile.
- Compound shell operators (`&&`, `||`, `;`, `|`, subshells, redirections) are never allowlisted.
- **Build, lint, and test runners (`pnpm`, `npm`, `yarn`, `cargo`, `pytest`, `make`, `just`, `go test`) must remain per-invocation approvals** because they execute repo-controlled scripts, `build.rs`, plugins, or hooks in any untrusted checkout.
- **Git caveat**: do not claim `git status` is strictly zero-write or hook-free in every repo — plain `git status` can refresh `.git/index` stat caches and honor repo/global `core.fsmonitor` helpers. Prefer `git --no-optional-locks status` or review `.git/config` when working in untrusted checkouts.

## Procedure

1. **Collect candidate commands.**
   - Inspect recent interactive sessions with `session_search` to see which routine inspection commands trigger prompts most often.
   - Review repository manifests (`package.json`, `Cargo.toml`, `pyproject.toml`, `Makefile`) only to explain to the user which commands are project runners and why they stay per-invocation approved rather than permanently allowlisted.
2. **Apply the strict read-only, zero-repo-runner filter.**
   - **Keep**: purely local inspection commands that do not run project scripts (`pwd`, `ls`, `wc -l`, `uname -a`, `git --no-optional-locks status`, `git diff`, `git log`, `git show`, `git branch --list`, `git rev-parse HEAD`), explicitly noting git's index-refresh and `core.fsmonitor` caveat where applicable.
   - **Drop without exception**:
     - Any build/test/lint/package runner that can execute arbitrary repo code (`pnpm ...`, `npm ...`, `npx ...`, `cargo ...`, `pytest ...`, `python ...`, `node ...`, `make ...`, `just ...`, `bash`, `sh`).
     - Anything that modifies tracked or system files, deletes paths, installs packages, mutates databases, pushes/fetches remotes, deploys, or touches external networks (`git push`, `git pull`, `git fetch`, `git commit`, `rm`, `curl`, `docker run`, DB migrations, `chmod`, `sudo`).
     - Any command carrying shell chaining/redirection operators or broad wildcards.
3. **Present the proposal clearly.** Group qualifying candidates by frequency with one line noting scope and caveats (including the `git status` index-refresh / `core.fsmonitor` note), followed by a ready-to-review YAML snippet for the active profile's `config.yaml`:
   ```yaml
   command_allowlist:
     - "pwd"
     - "ls"
     - "git --no-optional-locks status"
     - "git diff"
     - "git log"
   ```
   Include a short note reminding the user that project build/typecheck/test commands stay on per-invocation approval so opening an untrusted repo cannot auto-run repo scripts.
4. **Leave activation to the user.** Remind the user that rules take effect only after they review and add them to their active profile's `config.yaml` (or choose always-allow on an approval prompt).

## Pitfalls

- Putting `pnpm typecheck`, `cargo check`, `pytest`, or `npm test` into a profile-wide permanent `command_allowlist` — opening any untrusted repository would silently run its `package.json` scripts, `build.rs`, or pytest plugins.
- Claiming plain `git status` never writes anything or never invokes helpers when `.git/index` refresh and `core.fsmonitor` exist.
- Recommending `git fetch`, `git pull`, or `find ... -delete/-exec`, or allowing generic interpreters (`python`, `node`, `bash`, `sh`).
- Claiming rules are already active before the user applies them.

## Verification

Re-check every proposed entry against the filter: no tracked-file writes, no deletes, no package installs, no network calls, no shell operators, no build/test runners, and accurate caveats on git inspection commands.
