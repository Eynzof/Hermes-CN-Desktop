---
name: explain-usage
description: Break down session token usage and suggest context trims.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
platforms: [macos, linux, windows]
metadata:
  hermes:
    category: productivity
    tags: [tokens, context, diagnostics, cost]
---

# Explain Usage Skill

Explains where the current session's context window and token budget went, visualizes the largest contributors, and recommends concrete Hermes-native steps to shrink context size. Reports only measured or observable numbers without guessing billing prices.

## When to Use

- When the user asks where their tokens went, why responses became slower, or why context usage jumped.
- Before deciding whether to run `/compress`, start a fresh session with `/new`, or hand off work.
- When diagnosing unexpected prompt-cache misses or bloated tool outputs.

## Prerequisites

- Current conversation context plus any `/usage` output or session telemetry provided by the user or retrieved via `session_search`.

## Quick Reference

| Category | Common bloat source in Hermes |
| --- | --- |
| Tool outputs | Unbounded `terminal` logs, whole-file `read_file` calls, large JSON dumps |
| Repeated reads | Reading the same large file across multiple turns |
| Visual embeds | `browser_exec` screenshots and `vision_analyze` images retained in history |
| Conversation turns | Long pasted logs, multi-topic threads, back-and-forth debugging |
| System baseline | Loaded skills index, `MEMORY.md`, `USER.md`, and project `AGENTS.md` |

## Procedure

1. **Gather real metrics.** Read any `/usage` snapshot or context-window stats visible in the session. If exact per-category counters are unavailable, state clearly which totals are exact (from `/usage`) and which category shares are estimates computed from the observed transcript.
2. **Audit the largest drivers.** Scan the session for heavy tool results (large `terminal` output, full-file `read_file`, big `search_files` dumps), repeated reads of the same file, long pasted artifacts, and retained screenshots (native vision embeds re-send on every subsequent API turn).
3. **Render a concise horizontal bar chart.** Show at most 6 categories sorted largest-first using plain Markdown bars with token/character figures and share percentages so it renders cleanly across desktop, TUI, and messaging channels:
   ```text
   Tool outputs   ████████████░░░░  ~48k (52%)
   Conversation   ██████░░░░░░░░░░  ~24k (26%)
   System+Skills  ███░░░░░░░░░░░░░  ~12k (13%)
   Screenshots    ██░░░░░░░░░░░░░░   ~8k  (9%)
   ```
4. **Give 2–3 actionable next steps.** Match the advice to the dominant driver:
   - High conversation + stale tool history: run `/compress` to summarize older turns cleanly.
   - Multi-topic or finished milestone: write a compact brief (or use `handoff`) and start `/new`.
   - Large file/command reads: use `read_file` with targeted line ranges and filter `terminal` output at the source.
   - Heavy system baseline: run `consolidate-memory` or disable unused skills.

## Pitfalls

- Guessing dollar costs or provider billing rates when no pricing telemetry is present.
- Recommending mid-session system-prompt or toolset churn that breaks per-conversation prompt caching.
- Producing a wall of text instead of a scannable chart plus 3–5 plain sentences.

## Verification

Check that every number cited is either directly observed or explicitly marked as an estimate, the chart has 6 or fewer bars sorted descending, and every recommendation maps to a real Hermes action.
