---
name: fewer-permission-prompts
description: Recommend read-only command allowlist rules from history.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
metadata:
  hermes:
    category: productivity
    tags: [permissions, security, allowlist, workflow]
---

# Fewer Permission Prompts Skill

Audits project scripts and recent session commands to propose a minimal, strictly read-only `command_allowlist` for the active Hermes profile's `config.yaml`. Never edits `config.yaml` unasked and never recommends commands that write, delete, install, publish, or access the network.

## When to Use

- When the user wants fewer repetitive terminal approval prompts in a repository.
- When onboarding a new repo and setting up safe read-only inspection defaults.

## Prerequisites

- `read_file` and `search_files` to inspect repository build/test manifests.
- Optional `session_search` to identify frequently run commands in recent sessions of the active profile.

## Quick Reference

- Hermes stores permanent command allowlist entries per profile under `command_allowlist` in `$HERMES_HOME/config.yaml`.
- Only pure read-only, local commands qualify; compound shell operators (`&&`, `||`, `;`, `|`, subshells) are never allowlisted.

## Procedure

1. **Collect candidate commands.**
   - Inspect repo manifests with `read_file` (`package.json`, `Cargo.toml`, `pyproject.toml`, `Makefile`, `justfile`) for status, typecheck, lint, and unit-test commands.
   - Optionally inspect recent interactive sessions with `session_search` to see which inspection commands trigger prompts most often.
2. **Apply the strict read-only filter.**
   - **Keep**: local read-only inspection (`git status`, `git diff`, `git log`, `git show`, `git branch --list`), read-only typecheck/lint/unit-test commands that only touch build or cache directories (`pnpm typecheck`, `cargo check`, `pytest -q`).
   - **Drop without exception**: anything that modifies tracked files, deletes paths, installs dependencies, mutates databases, pushes/fetches remotes, deploys, or makes network calls (`npm install`, `pnpm add`, `git push`, `git pull`, `git fetch`, `git commit`, `rm`, `curl`, `docker run`, DB migrations, `chmod`, `sudo`).
   - **Drop ambiguous scripts**: if a script name in `package.json` or `Makefile` runs unknown side effects, inspect its full definition with `read_file` before considering it; omit it if any branch mutates state or hits the network.
3. **Present the proposal clearly.** Group candidates by frequency (or project category) with one line explaining why each command is read-only and safe, followed by a ready-to-review YAML snippet for `$HERMES_HOME/config.yaml`:
   ```yaml
   command_allowlist:
     - "git status"
     - "git diff"
     - "pnpm typecheck"
   ```
4. **Leave activation to the user.** Remind the user that rules take effect only after they review and add them to their active profile's `$HERMES_HOME/config.yaml` (or choose always-allow on an approval prompt).

## Pitfalls

- Recommending `git fetch`, `git pull`, `npm test` (when it installs deps or hits live APIs), or `find ... -delete/-exec`.
- Allowing broad wildcards or interpreters (`python`, `node`, `bash`, `sh`) that can execute arbitrary code.
- Claiming rules are already active before the user applies them.

## Verification

Re-check every proposed entry against the read-only checklist: zero writes to repo/system state, zero deletes, zero package installs, zero network access, and zero shell-chaining operators.
