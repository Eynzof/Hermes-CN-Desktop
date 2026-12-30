import { beforeEach, describe, expect, it } from "vitest";
import { createStore } from "jotai";
import type { GatewayEvent } from "@hermes/protocol";
import {
  __resetNativeSubagentSessions,
  activeSubagentCount,
  buildSubagentTree,
  clearFinishedSubagentsAtom,
  computeSubagentAggregateTone,
  createSessionSubagentToneAtom,
  delegateTaskPayloads,
  dropFinishedSubagents,
  flattenSubagents,
  hydrateSubagentsAtom,
  idOf,
  markUnfinishedInterrupted,
  mergeSubagentListSnapshot,
  pruneDelegateFallback,
  reduceSubagentList,
  routeSubagentGatewayEventAtom,
  subagentAggregateToneAtom,
  subagentAggregateToneBySessionAtom,
  subagentsBySessionAtom,
  subagentsForProfile,
  triageSubagentRoots,
  type SubagentPayload,
  type SubagentProgress,
} from "./subagents";

const NOW = 1_700_000_000_000;

function progress(over: Partial<SubagentProgress>): SubagentProgress {
  return {
    id: "x",
    parentId: null,
    goal: "goal",
    status: "running",
    taskCount: 1,
    taskIndex: 0,
    startedAt: NOW,
    updatedAt: NOW,
    filesRead: [],
    filesWritten: [],
    stream: [],
    ...over,
  };
}

function event(type: string, sessionId: string, payload: SubagentPayload): GatewayEvent {
  return { type, session_id: sessionId, payload } as GatewayEvent;
}

describe("idOf", () => {
  it("prefers subagent_id", () => {
    expect(idOf({ subagent_id: "sa-1", parent_id: "p", task_index: 2, goal: "g" })).toBe("sa-1");
  });

  it("falls back to parent:taskIndex:goal", () => {
    expect(idOf({ parent_id: "p", task_index: 2, goal: "g" })).toBe("p:2:g");
  });

  it("uses 'root' when no parent", () => {
    expect(idOf({ task_index: 0, goal: "g" })).toBe("root:0:g");
  });
});

describe("reduceSubagentList", () => {
  it("creates an entry when createIfMissing", () => {
    const next = reduceSubagentList([], { subagent_id: "a", goal: "Build" }, true, "subagent.start", NOW);
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: "a", goal: "Build", status: "running" });
  });

  it("no-ops when missing and createIfMissing is false", () => {
    const list: SubagentProgress[] = [];
    const next = reduceSubagentList(list, { subagent_id: "a", goal: "x" }, false, "subagent.progress", NOW);
    expect(next).toBe(list);
  });

  it("updates an existing entry and applies terminal status + summary", () => {
    const start = reduceSubagentList([], { subagent_id: "a", goal: "x" }, true, "subagent.start", NOW);
    const done = reduceSubagentList(
      start,
      { subagent_id: "a", status: "completed", summary: "done!", duration_seconds: 3, output_tokens: 12 },
      false,
      "subagent.complete",
      NOW + 5,
    );
    expect(done[0]).toMatchObject({ id: "a", status: "completed", summary: "done!", durationSeconds: 3, outputTokens: 12 });
    expect(done[0]!.startedAt).toBe(NOW); // preserved across updates
  });

  it("preserves newlines and indentation for multiline fenced JSON summaries on subagent.complete", () => {
    const fencedJson = [
      "```json",
      "{",
      '  "summary": "后端性能排查完成，核心瓶颈在于主线程同步阻塞与锁内磁盘读写。",',
      '  "findings": [',
      "    {",
      '      "severity": "critical",',
      '      "file": "src/worker.rs",',
      '      "line": "128,142",',
      '      "title": "同步子进程阻塞事件循环"',
      "    }",
      "  ]",
      "}",
      "```",
    ].join("\n");

    const start = reduceSubagentList([], { subagent_id: "sa-json", goal: "性能专项评审" }, true, "subagent.start", NOW);
    const done = reduceSubagentList(
      start,
      { subagent_id: "sa-json", status: "completed", summary: fencedJson, duration_seconds: 120 },
      false,
      "subagent.complete",
      NOW + 5,
    );

    const summaryEntry = done[0]!.stream.find((entry) => entry.kind === "summary");
    expect(summaryEntry).toBeDefined();
    expect(summaryEntry!.text).toContain("```json\n{");
    expect(summaryEntry!.text).toContain('  "summary":');
    expect(summaryEntry!.text).toContain('"severity": "critical"');
    expect(summaryEntry!.text).not.toMatch(/^```json[ \t]+\{/);
  });

  it("caps oversized multiline summaries while preserving line breaks", () => {
    const oversized = ["```json", "{", `  "summary": "${"测".repeat(700)}"`, "}", "```"].join("\n");
    const start = reduceSubagentList([], { subagent_id: "sa-long", goal: "长摘要测试" }, true, "subagent.start", NOW);
    const done = reduceSubagentList(
      start,
      { subagent_id: "sa-long", status: "completed", summary: oversized },
      false,
      "subagent.complete",
      NOW + 5,
    );

    const summaryEntry = done[0]!.stream.find((entry) => entry.kind === "summary");
    expect(summaryEntry).toBeDefined();
    expect(summaryEntry!.text.startsWith("```json\n{\n")).toBe(true);
    expect(summaryEntry!.text.endsWith("…")).toBe(true);
    expect(Array.from(summaryEntry!.text).length).toBeLessThanOrEqual(600);
  });

  it("freezes terminal subagents against late events", () => {
    const done = reduceSubagentList([], { subagent_id: "a", goal: "x", status: "completed" }, true, "subagent.complete", NOW);
    const late = reduceSubagentList(done, { subagent_id: "a", status: "running" }, false, "subagent.progress", NOW + 9);
    expect(late).toBe(done);
    expect(late[0]!.status).toBe("completed");
  });
});

describe("buildSubagentTree", () => {
  it("nests children under parents and sorts roots by startedAt", () => {
    const items: SubagentProgress[] = [
      progress({ id: "child", parentId: "root-b", goal: "child", startedAt: NOW + 30 }),
      progress({ id: "root-b", parentId: null, goal: "b", startedAt: NOW + 20 }),
      progress({ id: "root-a", parentId: null, goal: "a", startedAt: NOW + 10 }),
    ];
    const tree = buildSubagentTree(items);
    expect(tree.map((n) => n.id)).toEqual(["root-a", "root-b"]);
    expect(tree[1]!.children.map((n) => n.id)).toEqual(["child"]);
    expect(flattenSubagents(tree).map((n) => n.id)).toEqual(["root-a", "root-b", "child"]);
  });
});

describe("delegateTaskPayloads", () => {
  it("returns [] for non-delegate tools", () => {
    expect(delegateTaskPayloads({ name: "bash" }, "running", "tool.start")).toEqual([]);
  });

  it("splits tasks into rows with delegate-tool ids and running status", () => {
    const payload: SubagentPayload = {
      name: "delegate_task",
      tool_id: "t1",
      args: { tasks: [{ goal: "A" }, { goal: "B" }] },
    };
    const rows = delegateTaskPayloads(payload, "running", "tool.start");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ subagent_id: "delegate-tool:t1:0", goal: "A", status: "running", task_count: 2 });
    expect(rows[1]!.subagent_id).toBe("delegate-tool:t1:1");
  });

  it("marks completed (or failed) on the complete phase", () => {
    const ok = delegateTaskPayloads({ name: "delegate_task", tool_id: "t", context: "C" }, "complete", "tool.complete");
    expect(ok[0]).toMatchObject({ status: "completed", subagent_id: "delegate-tool:t:0" });
    const failed = delegateTaskPayloads({ name: "delegate_task", tool_id: "t", error: "boom" }, "complete", "tool.complete");
    expect(failed[0]!.status).toBe("failed");
    const canonicalFailed = delegateTaskPayloads(
      {
        name: "delegate_task",
        tool_id: "t-canon",
        is_error: true,
        result: JSON.stringify({ error: "delegation timed out" }),
      },
      "complete",
      "tool.complete",
    );
    expect(canonicalFailed[0]).toMatchObject({
      status: "failed",
      summary: "delegation timed out",
      output_tail: [{ is_error: true, preview: "delegation timed out", tool: "delegate_task" }],
    });
  });
});

describe("pruneDelegateFallback / activeSubagentCount", () => {
  it("drops delegate-tool rows only", () => {
    const list = [progress({ id: "delegate-tool:t:0" }), progress({ id: "native-1" })];
    expect(pruneDelegateFallback(list).map((n) => n.id)).toEqual(["native-1"]);
  });

  it("returns the same ref when nothing to prune", () => {
    const list = [progress({ id: "native-1" })];
    expect(pruneDelegateFallback(list)).toBe(list);
  });

  it("counts running and queued", () => {
    const list = [
      progress({ id: "1", status: "running" }),
      progress({ id: "2", status: "queued" }),
      progress({ id: "3", status: "completed" }),
    ];
    expect(activeSubagentCount(list)).toBe(2);
  });

  it("markUnfinishedInterrupted flips only non-terminal rows (same ref when none)", () => {
    const done = [progress({ id: "1", status: "completed" })];
    expect(markUnfinishedInterrupted(done)).toBe(done);
    const mixed = [progress({ id: "1", status: "running" }), progress({ id: "2", status: "failed" })];
    expect(markUnfinishedInterrupted(mixed).map((n) => n.status)).toEqual(["interrupted", "failed"]);
  });

  it("dropFinishedSubagents keeps running/queued only (same ref when nothing to drop)", () => {
    const activeOnly = [progress({ id: "1", status: "running" })];
    expect(dropFinishedSubagents(activeOnly)).toBe(activeOnly);
    const mixed = [
      progress({ id: "1", status: "running" }),
      progress({ id: "2", status: "completed" }),
      progress({ id: "3", status: "queued" }),
    ];
    expect(dropFinishedSubagents(mixed).map((n) => n.id)).toEqual(["1", "3"]);
  });
});

describe("routeSubagentGatewayEventAtom", () => {
  beforeEach(() => {
    __resetNativeSubagentSessions();
  });

  it("ingests native subagent.start under the session_id", () => {
    const store = createStore();
    store.set(routeSubagentGatewayEventAtom, event("subagent.start", "s1", { subagent_id: "a", goal: "Build" }), NOW);
    expect(store.get(subagentsBySessionAtom).s1).toHaveLength(1);
    expect(store.get(subagentsBySessionAtom).s1![0]).toMatchObject({ id: "a", goal: "Build" });
  });

  it("keeps background children running across parent turns and accepts their later completion", () => {
    const store = createStore();
    store.set(
      routeSubagentGatewayEventAtom,
      event("subagent.start", "s1", { subagent_id: "done", goal: "g" }),
      NOW,
    );
    store.set(
      routeSubagentGatewayEventAtom,
      event("subagent.complete", "s1", { subagent_id: "done", status: "completed" }),
      NOW + 1,
    );
    store.set(
      routeSubagentGatewayEventAtom,
      event("subagent.start", "s1", { subagent_id: "hanging", goal: "g2" }),
      NOW + 2,
    );
    store.set(routeSubagentGatewayEventAtom, event("message.start", "s1", {}), NOW + 3);

    const list = store.get(subagentsBySessionAtom).s1!;
    expect(list.map((n) => [n.id, n.status])).toEqual([
      ["done", "completed"],
      ["hanging", "running"],
    ]);
    store.set(routeSubagentGatewayEventAtom, event("subagent.complete", "s1", { subagent_id: "hanging", status: "completed" }), NOW + 4);
    expect(store.get(subagentsBySessionAtom).s1![1].status).toBe("completed");
  });

  it("clearFinishedSubagentsAtom drops terminal rows only", () => {
    const store = createStore();
    store.set(routeSubagentGatewayEventAtom, event("subagent.start", "s1", { subagent_id: "a", goal: "g" }), NOW);
    store.set(
      routeSubagentGatewayEventAtom,
      event("subagent.complete", "s1", { subagent_id: "a", status: "completed" }),
      NOW + 1,
    );
    store.set(routeSubagentGatewayEventAtom, event("subagent.start", "s1", { subagent_id: "b", goal: "g2" }), NOW + 2);

    store.set(clearFinishedSubagentsAtom, ["s1", undefined, "missing"]);
    expect(store.get(subagentsBySessionAtom).s1!.map((n) => n.id)).toEqual(["b"]);
  });

  it("synthesizes delegate fallback rows, then prunes them when native events arrive", () => {
    const store = createStore();
    store.set(
      routeSubagentGatewayEventAtom,
      event("tool.start", "s1", { name: "delegate_task", tool_id: "t", args: { tasks: [{ goal: "A" }] } }),
      NOW,
    );
    expect(store.get(subagentsBySessionAtom).s1!.map((n) => n.id)).toEqual(["delegate-tool:t:0"]);

    store.set(routeSubagentGatewayEventAtom, event("subagent.start", "s1", { subagent_id: "native", goal: "Native" }), NOW + 1);
    expect(store.get(subagentsBySessionAtom).s1!.map((n) => n.id)).toEqual(["native"]);
  });

  it("ignores delegate fallback once a session has gone native", () => {
    const store = createStore();
    store.set(routeSubagentGatewayEventAtom, event("subagent.start", "s1", { subagent_id: "native", goal: "g" }), NOW);
    store.set(
      routeSubagentGatewayEventAtom,
      event("tool.start", "s1", { name: "delegate_task", tool_id: "t", args: { tasks: [{ goal: "A" }] } }),
      NOW + 1,
    );
    expect(store.get(subagentsBySessionAtom).s1!.map((n) => n.id)).toEqual(["native"]);
  });
});

describe("subagent aggregate tone selectors & triage ordering (H250 1.10)", () => {
  it("computes highest-severity aggregate tone strictly in order failed > waiting > running > idle", () => {
    expect(computeSubagentAggregateTone([])).toBe("idle");
    expect(computeSubagentAggregateTone([progress({ status: "completed" })])).toBe("idle");
    expect(computeSubagentAggregateTone([progress({ status: "interrupted" })])).toBe("idle");
    expect(computeSubagentAggregateTone([], ["killed"])).toBe("idle");
    expect(computeSubagentAggregateTone([progress({ status: "completed" }), progress({ status: "running" })])).toBe(
      "running",
    );
    expect(computeSubagentAggregateTone([progress({ status: "running" }), progress({ status: "queued" })])).toBe(
      "waiting",
    );
    expect(
      computeSubagentAggregateTone([
        progress({ status: "running" }),
        progress({ status: "queued" }),
        progress({ status: "failed" }),
      ]),
    ).toBe("failed");

    const store = createStore();
    store.set(subagentsBySessionAtom, {
      s1: [progress({ id: "r1", status: "running" }), progress({ id: "q1", status: "queued" })],
      s2: [progress({ id: "f1", status: "failed" })],
      s3: [progress({ id: "c1", status: "completed" })],
    });
    expect(store.get(subagentAggregateToneBySessionAtom)).toEqual({
      s1: "waiting",
      s2: "failed",
      s3: "idle",
    });
    expect(store.get(subagentAggregateToneAtom)).toBe("failed");
    expect(store.get(createSessionSubagentToneAtom(["missing", "s1"]))).toBe("waiting");
    expect(store.get(createSessionSubagentToneAtom(["s3"]))).toBe("idle");
  });

  it("triages failed/waiting/running to top and sorts completed newest-first", () => {
    const roots = buildSubagentTree([
      progress({ id: "c-old", status: "completed", startedAt: NOW + 1, updatedAt: NOW + 10 }),
      progress({ id: "run-1", status: "running", startedAt: NOW + 2, updatedAt: NOW + 20 }),
      progress({ id: "fail-1", status: "failed", startedAt: NOW + 3, updatedAt: NOW + 30 }),
      progress({ id: "c-new", status: "completed", startedAt: NOW + 4, updatedAt: NOW + 40 }),
      progress({ id: "wait-1", status: "queued", startedAt: NOW + 5, updatedAt: NOW + 50 }),
    ]);

    const triaged = triageSubagentRoots(roots);
    expect(triaged.attention.map((n) => n.id)).toEqual(["fail-1", "wait-1", "run-1"]);
    expect(triaged.completed.map((n) => n.id)).toEqual(["c-new", "c-old"]);
    expect(triaged.ordered.map((n) => n.id)).toEqual(["fail-1", "wait-1", "run-1", "c-new", "c-old"]);
  });
});

describe("mergeSubagentListSnapshot & hydrateSubagentsAtom (H272)", () => {
  beforeEach(() => {
    __resetNativeSubagentSessions();
  });

  it("hydrates missing children and durable failed delegations without clobbering live stream entries", () => {
    const store = createStore();
    store.set(
      routeSubagentGatewayEventAtom,
      event("subagent.start", "s-hyd", {
        subagent_id: "sa-live",
        goal: "Inspect dashboard boot",
        model: "claude-sonnet-4.6",
        tool_name: "read_file",
        tool_preview: "src/process/dashboard.rs",
      }),
      NOW,
    );
    store.set(
      routeSubagentGatewayEventAtom,
      event("subagent.progress", "s-hyd", {
        subagent_id: "sa-live",
        text: "Found 800ms retry loop",
      }),
      NOW + 1_000,
    );

    store.set(hydrateSubagentsAtom, {
      sessionId: "s-hyd",
      now: NOW + 2_000,
      snapshot: {
        subagents: [
          {
            subagent_id: "sa-live",
            goal: "Inspect dashboard boot",
            status: "running",
            tool_count: 5,
            last_tool: "grep",
            accepting_steer: true,
            child_session_id: "child-live-01",
            started_at: Math.floor(NOW / 1000),
          },
          {
            subagent_id: "sa-reloaded",
            parent_id: "sa-live",
            goal: "Check cache scope",
            model: "claude-haiku-4.5",
            status: "timeout",
            tool_count: 2,
            last_tool: "terminal",
            accepting_steer: false,
            child_session_id: "child-reloaded-02",
            started_at: Math.floor((NOW + 500) / 1000),
          },
        ],
        delegations: [
          {
            delegation_id: "del-42",
            task_index: 1,
            status: "failed",
            goal: "Verify codesign ticket",
            error: "codesign timed out after 90s",
            dispatched_at: Math.floor(NOW / 1000),
            completed_at: Math.floor((NOW + 90_000) / 1000),
          },
        ],
      },
    });

    const list = store.get(subagentsBySessionAtom)["s-hyd"]!;
    expect(list).toHaveLength(3);

    const live = list.find((item) => item.id === "sa-live")!;
    // Live stream entries remain completely intact!
    expect(live.stream.length).toBeGreaterThanOrEqual(2);
    expect(live.stream.some((e) => e.text.includes("Found 800ms retry loop"))).toBe(true);
    expect(live.childSessionId).toBe("child-live-01");
    expect(live.acceptingSteer).toBe(true);
    expect(live.lastTool).toBe("grep");
    expect(live.toolCount).toBe(5);

    const reloaded = list.find((item) => item.id === "sa-reloaded")!;
    expect(reloaded.status).toBe("failed");
    expect(reloaded.parentId).toBe("sa-live");
    expect(reloaded.childSessionId).toBe("child-reloaded-02");
    expect(reloaded.startedAt).toBe(Math.floor((NOW + 500) / 1000) * 1000);

    const failedDel = list.find((item) => item.id === "delegation:del-42:1")!;
    expect(failedDel.status).toBe("failed");
    expect(failedDel.goal).toBe("Verify codesign ticket");
    expect(failedDel.summary).toBe("codesign timed out after 90s");
    expect(failedDel.durationSeconds).toBe(90);

    // Re-hydrating identical snapshot returns the exact same array reference (0 wasted renders).
    const sameRef = mergeSubagentListSnapshot(
      list,
      {
        subagents: [
          {
            subagent_id: "sa-live",
            goal: "Inspect dashboard boot",
            status: "running",
            tool_count: 5,
            last_tool: "grep",
            accepting_steer: true,
            child_session_id: "child-live-01",
            started_at: Math.floor(NOW / 1000),
          },
        ],
        delegations: [
          {
            delegation_id: "del-42",
            task_index: 1,
            status: "failed",
            goal: "Verify codesign ticket",
            error: "codesign timed out after 90s",
          },
        ],
      },
      NOW + 5_000,
    );
    expect(sameRef).toBe(list);
  });

  it("prunes delegate-tool synthetic rows on native snapshot hydration and preserves terminal freeze", () => {
    const existing = [
      progress({ id: "delegate-tool:t1:0", goal: "Synthetic", status: "running" }),
      progress({
        id: "sa-done",
        goal: "Done work",
        status: "completed",
        startedAt: NOW,
        updatedAt: NOW + 5_000,
        summary: "All good",
      }),
    ];

    const merged = mergeSubagentListSnapshot(
      existing,
      {
        subagents: [
          {
            subagent_id: "sa-done",
            status: "running",
            started_at: Math.floor(NOW / 1000),
            child_session_id: "child-done-99",
          },
        ],
        delegations: [],
      },
      NOW + 6_000,
    );

    expect(merged.map((x) => x.id)).toEqual(["sa-done"]);
    // Terminal status is NOT reverted by an older running snapshot, while childSessionId is backfilled.
    expect(merged[0]!.status).toBe("completed");
    expect(merged[0]!.childSessionId).toBe("child-done-99");
  });

  it("P0: isolates subagents by profile when two profiles share the same sessionId", () => {
    const store = createStore();
    store.set(
      routeSubagentGatewayEventAtom,
      { ...event("subagent.start", "s-shared", { subagent_id: "sa-def", goal: "Default task" }), profile: "default" },
      NOW,
    );
    store.set(
      hydrateSubagentsAtom,
      {
        sessionId: "s-shared",
        ownerProfile: "work",
        now: NOW + 1_000,
        snapshot: {
          subagents: [
            { subagent_id: "sa-work", goal: "Work task", status: "running", started_at: Math.floor(NOW / 1000) },
          ],
          delegations: [
            { delegation_id: "del-w", task_index: 0, status: "failed", goal: "Work failed", error: "boom" },
          ],
        },
      },
    );

    const all = store.get(subagentsBySessionAtom)["s-shared"]!;
    expect(subagentsForProfile(all, "default").map((x) => x.id)).toEqual(["sa-def"]);
    expect(subagentsForProfile(all, "work").map((x) => x.id)).toEqual(["sa-work", "delegation:del-w:0"]);

    // Clearing finished rows for "default" never deletes "work" durable failed rows.
    store.set(clearFinishedSubagentsAtom, ["s-shared"], "default");
    expect(subagentsForProfile(store.get(subagentsBySessionAtom)["s-shared"]!, "work").map((x) => x.id)).toEqual([
      "sa-work",
      "delegation:del-w:0",
    ]);

    // Clearing finished rows for "work" drops only work's failed row, keeping work's running row & default's row.
    store.set(clearFinishedSubagentsAtom, ["s-shared"], "work");
    expect(subagentsForProfile(store.get(subagentsBySessionAtom)["s-shared"]!, "work").map((x) => x.id)).toEqual([
      "sa-work",
    ]);
    expect(subagentsForProfile(store.get(subagentsBySessionAtom)["s-shared"]!, "default").map((x) => x.id)).toEqual([
      "sa-def",
    ]);
  });

  it("P1-3: never corrupts a running batch sibling or drops failed delegation when snapshot lacks task_index", () => {
    const merged = mergeSubagentListSnapshot(
      [],
      {
        subagents: [
          {
            subagent_id: "sa-run-sibling",
            delegation_id: "del-batch",
            goal: "Check boot latency",
            status: "running",
            started_at: Math.floor(NOW / 1000),
          },
          {
            subagent_id: "sa-done-sibling",
            delegation_id: "del-batch",
            goal: "Check WS handshake",
            status: "completed",
            started_at: Math.floor(NOW / 1000),
          },
        ],
        delegations: [
          {
            delegation_id: "del-batch",
            task_index: 0,
            status: "failed",
            goal: "Verify codesign ticket",
            error: "codesign timeout 90s",
          },
        ],
      },
      NOW + 1_000,
    );

    expect(merged).toHaveLength(3);
    const runningSibling = merged.find((x) => x.id === "sa-run-sibling")!;
    expect(runningSibling.status).toBe("running");
    expect(runningSibling.summary).toBeUndefined();

    const completedSibling = merged.find((x) => x.id === "sa-done-sibling")!;
    expect(completedSibling.status).toBe("completed");
    expect(completedSibling.summary).toBeUndefined();

    const failedDelegation = merged.find((x) => x.id === "delegation:del-batch:0")!;
    expect(failedDelegation.status).toBe("failed");
    expect(failedDelegation.summary).toBe("codesign timeout 90s");

    // When a snapshot already has a failed row with matching delegation_id & exact goal, enrich it instead of duplicating.
    const enriched = mergeSubagentListSnapshot(
      [],
      {
        subagents: [
          {
            subagent_id: "sa-failed-snap",
            delegation_id: "del-batch-2",
            goal: "Verify codesign ticket",
            status: "failed",
            started_at: Math.floor(NOW / 1000),
          },
        ],
        delegations: [
          {
            delegation_id: "del-batch-2",
            task_index: 0,
            status: "failed",
            goal: "Verify codesign ticket",
            error: "codesign timeout 90s",
          },
        ],
      },
      NOW + 2_000,
    );
    expect(enriched).toHaveLength(1);
    expect(enriched[0]!.id).toBe("sa-failed-snap");
    expect(enriched[0]!.summary).toBe("codesign timeout 90s");
  });
});
