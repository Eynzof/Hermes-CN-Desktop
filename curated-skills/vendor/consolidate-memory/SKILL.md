---
name: consolidate-memory
description: Deduplicate and prune MEMORY.md and USER.md within limits.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
platforms: [macos, linux, windows]
metadata:
  hermes:
    category: productivity
    tags: [memory, cleanup, maintenance, profile]
---

# Consolidate Memory Skill

Reviews, deduplicates, verifies, and compacts the active profile's `MEMORY.md` and `USER.md` within Hermes character budgets. Preserves explicit user rules unless the user approves removing them.

## When to Use

- When `MEMORY.md` or `USER.md` approaches its character limit (`memory_char_limit` / `user_char_limit`).
- When the user asks to clean up, deduplicate, audit, or consolidate saved memories.
- When stale task status or outdated file paths have accumulated in memory.

## Prerequisites

- Native `memory` tool (`target: "memory" | "user"` + atomic `operations` array of `add` / `patch` / `remove`).
- `read_file` and `search_files` to verify any repository paths or symbols mentioned in memory entries, plus `terminal` to resolve the active profile's absolute memory directory if inspecting files on disk.

## Quick Reference

- `memory` has no `read` action: read the frozen snapshot already in context, or resolve the active profile's real absolute path first via `terminal` (for example `python -c "from hermes_constants import get_hermes_home; print(get_hermes_home() / 'memories')"`) before passing absolute paths to `read_file`. Never pass an unexpanded `$HERMES_HOME` string to `read_file` or hardcode `~/.hermes`.
- Default budgets in the active profile's `config.yaml`: `memory.memory_char_limit` (default `2200`) and `memory.user_char_limit` (default `1375`).
- Memory edits persist atomically and take effect on the next session; the active session's system prompt stays frozen to preserve prompt caching.

## Procedure

1. **Read the full inventory first.** Inspect all current entries for `MEMORY.md` and `USER.md` from the active session snapshot — and when checking mid-session disk edits, resolve the active profile's absolute `memories/` path via `terminal` and read `<resolved_dir>/MEMORY.md` and `<resolved_dir>/USER.md` with `read_file`. Check the repo's `AGENTS.md` if present to spot repo docs duplicated in personal memory.
2. **Classify every entry.**
   - **Keep**: still accurate, durable, and high-signal.
   - **Merge**: overlapping entries collapsed into one tighter statement keeping the sharpest wording and latest date.
   - **Update**: facts whose referenced path, command, or setting changed — verify against real files with `search_files` or `read_file` before rewriting.
   - **Remove**: finished one-off task status, superseded rules, or statements proven false.
3. **Protect user-stated rules.** Never drop an explicit user preference or hard constraint without asking. When two entries conflict, keep the newer verified rule and explicitly note what was superseded.
4. **Present the plan before destructive edits.** Show a short summary of proposed merges, updates, removals, and projected character usage vs. budget. Wait for user confirmation via `clarify` or reply before deleting any user-stated rule.
5. **Apply atomically with `memory`.** Make one call per target (`target: "memory"` and, if needed, `target: "user"`) using `operations: [{ action: "remove" | "patch" | "add", old_text?, content? }, ...]` so entries stay properly delimited and budget-checked on the final result.

## Pitfalls

- Directly editing `MEMORY.md` or `USER.md` with shell commands instead of `memory`, which bypasses entry delimiters, locks, and character-limit checks.
- Passing unexpanded `$HERMES_HOME/...` strings to `read_file` or assuming `~/.hermes` under a named profile.
- Mixing ephemeral task progress into durable cross-session memory, or dropping active user guardrails just because they are old.

## Verification

Inspect the `memory` tool's returned usage counts for `memory` and `user`, confirm both sit safely below their configured character limits, and report the before/after counts and key changes.
