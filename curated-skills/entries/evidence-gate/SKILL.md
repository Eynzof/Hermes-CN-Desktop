---
name: evidence-gate
description: Require fresh tool output before claiming task completion.
version: "1.0.0"
author: Hermes Agent CN Contributors
license: MIT
platforms: [macos, linux, windows]
metadata:
  hermes:
    category: software-development
    tags: [verification, quality, workflow, evidence]
---

# Evidence Gate Skill

Enforces direct, same-turn verification before reporting that work is complete, fixed, working, or verified. Writing code or calling an editing tool is not proof of runtime correctness.

## When to Use

- Before claiming a bug is fixed, a feature works, a build succeeds, or checks pass.
- When answering "is it ready?", closing out a task, or preparing a PR summary.
- When reporting partial results where some checks passed and others failed or could not run.

## Prerequisites

- Access to native Hermes verification tools (`terminal`, `read_file`, `search_files`, `browser_exec`, `vision_analyze`) appropriate for the change.

## Quick Reference

| Claim type | Required evidence from the current turn |
| --- | --- |
| Build / test / lint | Exact `terminal` command, exit code `0`, and pass counts |
| File / config edit | Confirmed read-back via `read_file` or `search_files` plus downstream check |
| API / service behavior | Real response status and payload from `terminal` or `browser_exec` |
| UI / visual state | Fresh screenshot inspected via `browser_exec` or `vision_analyze` plus console check |
| Unverified scope | Explicit statement of what did not run and why |

## Procedure

1. **Run the verification command after the final edit.** Any code or config edit invalidates earlier test runs; re-run the relevant check with `terminal` or `browser_exec` before concluding.
2. **Inspect the full result.** Confirm exit code, test totals, error logs, or visual output directly rather than relying on memory or assumptions.
3. **Inline evidence with the claim.** Attach the concrete observation directly to the conclusion (for example, `pnpm test:unit exited 0 with 93 test files passing`), rather than relying on an unsubstantiated summary.
4. **Report failures before passes.** When a suite partially fails or a step is blocked, lead with the failure or gap before summarizing what succeeded.
5. **Label non-measured judgments plainly.** If an assessment covers visual polish, tone, or UX feel rather than an automated assertion, state explicitly that it is an observational judgment rather than a test result.
6. **Date-check volatile external claims.** For versions, pricing, quotas, or release status, verify against fresh tool output or primary sources with an explicit verification date; re-check facts older than 3 days before citing them.

## Pitfalls

- Treating `patch` or `write_file` success as proof that code compiles or passes tests.
- Citing a test run from before the latest edit or conflict resolution.
- Saying "should work" or "looks fine" when an environment blocker prevented running the check; write "not verified because <reason>" instead.

## Verification

Before sending the final response, confirm every completion verb ("done", "fixed", "verified", "passing") is paired with a same-turn tool observation or replaced with an explicit unverified notice.
