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
- `read_file` and `search_files` to verify repository paths or symbols mentioned in memory entries.

## Quick Reference

- `memory` has no `read` action: inspect the frozen memory snapshot already loaded in the current session context. Only call `read_file` on disk memory files if the active profile's exact absolute path is already explicitly provided in context; otherwise skip raw disk reads and never guess `~/.hermes` or pass unexpanded `$HERMES_HOME`.
- Default budgets in the active profile's `config.yaml`: `memory.memory_char_limit` (default `2200`) and `memory.user_char_limit` (default `1375`).
- Memory edits persist atomically and take effect on the next session; the active session's system prompt stays frozen to preserve prompt caching.

## Procedure

1. **Read the full inventory first.** Inspect all current entries for `MEMORY.md` and `USER.md` from the active session snapshot. Only read on-disk memory files with `read_file` when their exact absolute path is already explicitly given in context; if not resolved, skip disk reads rather than guessing paths. Check the repo's `AGENTS.md` if present to spot repo docs duplicated in personal memory.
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
- Passing unexpanded `$HERMES_HOME/...` strings to `read_file`, guessing `~/.hermes` under a named profile, or running subprocess imports of internal Hermes modules to locate files.
- Mixing ephemeral task progress into durable cross-session memory, or dropping active user guardrails just because they are old.

## Verification

Inspect the `memory` tool's returned usage counts for `memory` and `user`, confirm both sit safely below their configured character limits, and report the before/after counts and key changes.
