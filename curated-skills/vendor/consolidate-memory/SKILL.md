---
name: consolidate-memory
description: Deduplicate and prune MEMORY.md and USER.md within limits.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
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

- Native `memory` tool for reading and applying batch updates to `$HERMES_HOME/memories/MEMORY.md` and `$HERMES_HOME/memories/USER.md`.
- `read_file` and `search_files` to verify any repository paths or symbols mentioned in memory entries.

## Quick Reference

- Active profile memory directory: `$HERMES_HOME/memories/` (never assume `~/.hermes/memories/` when running under a named profile).
- Default budgets in `$HERMES_HOME/config.yaml`: `memory.memory_char_limit` (default `2200`) and `memory.user_char_limit` (default `1375`).
- Memory edits take effect on the next session; the active session's system prompt remains frozen to preserve prompt caching.

## Procedure

1. **Read the full inventory first.** Inspect all current entries in both `MEMORY.md` and `USER.md` via `read_file` on `$HERMES_HOME/memories/MEMORY.md` and `$HERMES_HOME/memories/USER.md` (and check the active repo's `AGENTS.md` if present to spot repo docs duplicated in personal memory).
2. **Classify every entry.**
   - **Keep**: still accurate, durable, and high-signal.
   - **Merge**: overlapping entries collapsed into one tighter statement keeping the sharpest wording and latest date.
   - **Update**: facts whose referenced path, command, or setting changed — verify against real files with `search_files` or `read_file` before rewriting.
   - **Remove**: finished one-off task status, superseded rules, or statements proven false.
3. **Protect user-stated rules.** Never drop an explicit user preference or hard constraint without asking. When two entries conflict, keep the newer verified rule and explicitly note what was superseded.
4. **Present the plan before destructive edits.** Show a short summary of proposed merges, updates, removals, and projected character usage vs. budget. Wait for user confirmation via `clarify` or reply before deleting any user-stated rule.
5. **Apply atomically with `memory`.** Use `memory` (`patch`, `remove`, `add`, or batch `operations`) so entries stay properly delimited and validated against character limits.

## Pitfalls

- Directly overwriting `$HERMES_HOME/memories/MEMORY.md` with raw shell commands instead of using `memory`, which bypasses entry delimiters, locks, and char-limit checks.
- Mixing project-specific ephemeral progress notes into durable cross-session memory.
- Dropping a rule just because it looks old when it is still an active user guardrail.

## Verification

Inspect the `memory` tool's returned usage counts for `memory` and `user`, confirm both sit safely below their configured character limits, and report the before/after counts and key changes.
