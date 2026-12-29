---
name: code-map
description: Maintain per-path maps of coupled edits, traps, and checks.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
platforms: [macos, linux, windows]
metadata:
  hermes:
    category: software-development
    tags: [architecture, code-map, invariants, maintenance]
---

# Code Map Skill

Maintains location-indexed engineering maps under `docs/code-map/` so coupled edits, past traps, binding decisions, and verification steps stay tied to the files they govern rather than buried in chronological chat history.

## When to Use

- Before modifying a high-risk subsystem to check what else must change alongside it.
- After fixing a subtle bug, hitting a hidden invariant, or recording an architectural decision that future edits could silently break.
- When onboarding a repository or auditing whether `docs/code-map/` paths and symbols have drifted.

## Prerequisites

- `search_files` and `read_file` to locate existing area maps and verify referenced paths and symbols.
- `patch` or `write_file` to create or update `docs/code-map/<area>.md`.

## Quick Reference

Every area file (`docs/code-map/<area>.md`) uses four fixed sections:
1. **`## Coupled Edits` (`一起改`)**: files or symbols that must stay in sync. Reserve `[MUST-SYNC]` (`〔必改〕`) strictly for true invariants where changing A without B is always broken (for example, `file_a::hash_fn` ⇄ `file_b::hash_fn`).
2. **`## Traps` (`雷`)**: failure shape, impact, how to avoid it, and commit/PR provenance.
3. **`## Decisions` (`拍板`)**: dated owner rulings with exact intent so later refactors do not undo settled trade-offs.
4. **`## Verification` (`验证`)**: exact commands and observable checks required after touching this area.

## Procedure

1. **Consult before editing.** Use `search_files` under `docs/code-map/` to find area maps matching the files you plan to touch, then read them with `read_file` before writing code.
2. **Author or update with strict structure.** Use this skeleton for each area file:
   ```markdown
   # <Area Name>

   Scope: `src/area/` `scripts/area.mjs`
   Aliases: <domain terms users say>
   Sensitive commands: `git commit`

   One-sentence summary of what this area owns and its entry point.

   ## Coupled Edits
   - [MUST-SYNC] **<Invariant name>**: `path/a::symA` ⇄ `path/b::symB` — why divergence breaks.

   ## Traps
   - **<Failure shape>**: symptom, consequence, and guard (ref: commit/PR).

   ## Decisions
   - YYYY-MM-DD: <ruling> — <why>.

   ## Verification
   - `<exact test or check command>` — what it proves.
   ```
3. **Keep entries short and verifiable.**
   - Every backticked path must exist in the repository (`search_files target="files"`), and every `path::symbol` anchor must exist in real code (not only in comments).
   - Never backtick deleted filenames or gitignored build/cache artifacts.
   - Keep each bullet to the failure shape, consequence, and provenance; keep narrative history in commits or memory.
4. **Guard `[MUST-SYNC]` precision.** Only link true mirror copies or split halves of one contract with `⇄`. Never tag broad checklists ("adding a feature touches 10 files") as `[MUST-SYNC]` — false alarms cause people to ignore the map.

## Pitfalls

- Letting chronological incident logs pile up instead of updating concise per-location rules.
- Over-tagging loose guidelines as `[MUST-SYNC]`, creating noisy false positives.
- Leaving stale file paths or renamed symbol anchors after a refactor.

## Verification

Verify every referenced path and `path::symbol` in updated `docs/code-map/*.md` files via `search_files` and `read_file`, and confirm any coupled `[MUST-SYNC]` partner was either updated or explicitly justified as unaffected.
