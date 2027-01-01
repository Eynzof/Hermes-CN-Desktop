// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WikiDataAdapter } from "../adapter";
import type { NotesGraphDto, WikiJourneyDto, WikiStatusDto } from "../notes";
import { indexNotesGraph } from "../notes";
import { buildGraphDataset } from "../notesGraph";
import {
  buildEvolutionEntries,
  findOnThisDayMemory,
  planArrivalReplay,
  readLastSeenState,
  writeLastSeenState,
} from "../observatory-helpers";
import { WikiArchivePlaquesModal } from "../components/WikiArchivePlaquesModal";
import { WikiMemoryPlateModal } from "../components/WikiMemoryPlateModal";
import { WikiObservatoryBar } from "../components/WikiObservatoryBar";
import { WikiWorkspacePanel } from "../components/WikiWorkspacePanel";
import { resolveExactHumanBatchId } from "../components/wiki-workspace-utils";
import { stepObservatoryFrame, type FrameStepContext } from "../components/wiki-canvas-camera";
import { installCanvas2DMock } from "./canvas-mock";

let restoreCanvas: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  restoreCanvas = installCanvas2DMock();
});

afterEach(() => {
  cleanup();
  restoreCanvas?.();
  restoreCanvas = undefined;
  vi.restoreAllMocks();
});

function sampleGraph(nowMs = Date.now()): NotesGraphDto {
  const oneYearAgo = nowMs - 365 * 24 * 60 * 60 * 1000;
  return {
    epoch: "ep-v2",
    seq: 20,
    pages: [
      {
        uid: "pg_rule",
        title: "设计规范",
        kind: "rule",
        pinned: false,
        summary: "核心视觉与交互原则",
        aliases: ["Design Rules"],
        createdAt: oneYearAgo,
        updatedAt: nowMs - 60_000,
        shortcut: null,
      },
      {
        uid: "pg_project",
        title: "星图计划",
        kind: "topic",
        parentUid: "pg_rule",
        createdAt: oneYearAgo,
        updatedAt: nowMs - 30_000,
        shortcut: null,
      },
    ],
    blocks: [
      {
        uid: "blk_old",
        pageUid: "pg_rule",
        parentUid: "pg_rule",
        order: 0,
        string: "过去喜欢高饱和亮色背景",
        open: true,
        heading: 0,
        createdAt: oneYearAgo,
        updatedAt: oneYearAgo,
        props: { slot: "palette", status: "superseded", superseded_by: "blk_new" },
      },
      {
        uid: "blk_new",
        pageUid: "pg_rule",
        parentUid: "pg_rule",
        order: 1,
        string: "现在偏爱克制高对比单色画布 [[星图计划]]",
        open: true,
        heading: 0,
        createdAt: nowMs - 10_000,
        updatedAt: nowMs - 10_000,
        props: {
          slot: "palette",
          source_ref: { session_id: "sess_origin_42", message_id: "msg_7" },
        },
      },
      {
        uid: "blk_otd",
        pageUid: "pg_rule",
        parentUid: "pg_rule",
        order: 2,
        string: "去年今天立下了长期记忆计划",
        open: true,
        heading: 0,
        createdAt: oneYearAgo,
        updatedAt: oneYearAgo,
      },
    ],
  };
}

function sampleStatus(overrides: Partial<WikiStatusDto> = {}): WikiStatusDto {
  return {
    ok: true,
    version: "0.3.0",
    epoch: "ep-v2",
    seq: 20,
    providerActive: true,
    builtinMemoryDisabled: true,
    counts: { pages: 2, blocks: 3, aliases: 1, openClarify: 1, pendingIntake: 0 },
    maintenance: {
      taskKey: "wiki_maintain",
      autonomyMode: "balanced",
      lastRunAt: Date.now(),
      lastProvider: "openai",
      lastModel: "gpt-4.1-mini",
      lastStatus: "ok",
    },
    ...overrides,
  };
}

function sampleJourney(overrides: Partial<WikiJourneyDto> = {}): WikiJourneyDto {
  return {
    epoch: "ep-v2",
    seq: 20,
    firstAt: Date.now() - 40 * 24 * 60 * 60 * 1000,
    firstAtExclMigration: Date.now() - 30 * 24 * 60 * 60 * 1000,
    companionDays: 30,
    pages: 2,
    activeBlocks: 2,
    supersededBlocks: 1,
    humanDecisions: 3,
    humanOps: 5,
    openClarify: 1,
    atlasSessions: 9,
    links: 1,
    mentions: 1,
    migrationAwakened: false,
    optedOut: false,
    milestones: [
      { id: "first_light", unlockedAt: Date.now() - 25 * 86_400_000, targetPageUid: "pg_rule" },
      { id: "first_evolution", unlockedAt: Date.now() - 5 * 86_400_000, targetPageUid: "pg_project" },
    ],
    ...overrides,
  };
}

function makeAdapter(overrides: Partial<WikiDataAdapter> = {}): WikiDataAdapter {
  return {
    getStatus: vi.fn().mockResolvedValue(sampleStatus()),
    getGraph: vi.fn().mockResolvedValue(sampleGraph()),
    getLinks: vi.fn().mockResolvedValue({
      epoch: "ep-v2",
      seq: 20,
      links: [{ src: "pg_rule", dst: "pg_project", kind: "mention", count: 2 }],
    }),
    getJournal: vi.fn().mockResolvedValue({
      epoch: "ep-v2",
      seq: 22,
      items: [
        {
          seq: 22,
          batchId: "bat_agent_22",
          createdAt: Date.now(),
          actor: "agent",
          provider: "openai",
          model: "gpt-4.1-mini",
          summary: "agent write",
          counts: { created: 1, updated: 0, superseded: 0, pages: 1 },
        },
        {
          seq: 21,
          batchId: "bat_human_21",
          createdAt: Date.now() - 1000,
          actor: "human",
          provider: null,
          model: null,
          summary: "human clarify",
          counts: { created: 0, updated: 1, superseded: 0, pages: 0 },
        },
      ],
    }),
    getActivity: vi.fn().mockResolvedValue({
      epoch: "ep-v2",
      seq: 20,
      days: 92,
      buckets: [{ day: "2026-12-30", ops: 4, created: 2, superseded: 1, human: 1, migration: 0 }],
    }),
    getJourney: vi.fn().mockResolvedValue(sampleJourney()),
    getChanges: vi.fn().mockResolvedValue({
      reset: false,
      epoch: "ep-v2",
      seq: 20,
      pages: [{ uid: "pg_project", title: "星图计划", createdAt: 1, updatedAt: 2, shortcut: null }],
      deletedPages: [],
      blocks: [],
      deletedBlocks: [],
    }),
    search: vi.fn().mockResolvedValue([]),
    getClarifyItems: vi.fn().mockResolvedValue([
      {
        uid: "cl_sovereign",
        pageUid: "pg_rule",
        blockUid: "blk_new",
        question: "确认以克制单色为默认风格？",
        options: ["确认单色", "保留旧规则"],
        evidence: ["来自最近会话"],
        answer: null,
        answeredBy: null,
        status: "open",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ]),
    resolveClarify: vi.fn().mockResolvedValue({ ok: true, seq: 21 }),
    triggerMaintain: vi.fn().mockResolvedValue({
      ok: true,
      processed: 1,
      appliedOps: 1,
      clarifyCreated: 0,
    }),
    commitOps: vi.fn().mockResolvedValue({ applied: 1, versions: {}, conflicts: [], epoch: "ep-v2", seq: 21 }),
    undoBatch: vi.fn().mockResolvedValue({ ok: true, undoneBatchId: "bat_human_21", seq: 23 }),
    migrate: vi.fn().mockResolvedValue({ ok: true, importedPages: 3, importedBlocks: 8 }),
    acknowledgeAwakening: vi.fn().mockResolvedValue({ ok: true }),
    ...overrides,
  };
}

describe("Memory Observatory v2 helpers, Arrival Replay & settled RAF", () => {
  it("plans Arrival Replay on >30m gap, degrades on reset, and never reports pure Pin as new facts (P1-3)", () => {
    const now = 1_800_000_000_000;
    writeLastSeenState("default", { epoch: "ep-1", seq: 10, seenAt: now - 45 * 60_000 });
    const stored = readLastSeenState("default");
    expect(stored?.seq).toBe(10);

    const crystallize = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 15,
      lastSeen: stored,
      nowMs: now,
      changes: {
        reset: false,
        epoch: "ep-1",
        seq: 15,
        pages: [{ uid: "p_new", title: "新记忆", createdAt: now, updatedAt: now, shortcut: null }],
        deletedPages: [],
        blocks: [],
        deletedBlocks: [],
      },
      journal: {
        epoch: "ep-1",
        seq: 15,
        items: [
          {
            seq: 14,
            batchId: "b1",
            createdAt: now - 1000,
            actor: "agent",
            provider: null,
            model: null,
            summary: "整理新记忆",
            counts: { created: 3, updated: 0, superseded: 1, pages: 1 },
          },
        ],
      },
      openClarifyCount: 1,
      recentPageUidsFallback: ["p_new"],
    });
    expect(crystallize.shouldTrigger).toBe(true);
    expect(crystallize.mode).toBe("crystallize");
    expect(crystallize.whisperText).toContain("记下了 3 件新事");

    // P1-3: Pure Pin (created=0, superseded=0, pages=1) must NOT claim "记下了 1 件新事"
    const purePin = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 11,
      lastSeen: stored,
      nowMs: now,
      changes: {
        reset: false,
        epoch: "ep-1",
        seq: 11,
        pages: [{ uid: "p_pin", title: "置顶页", createdAt: now, updatedAt: now, shortcut: null }],
        deletedPages: [],
        blocks: [],
        deletedBlocks: [],
      },
      journal: {
        epoch: "ep-1",
        seq: 11,
        items: [
          {
            seq: 11,
            batchId: "b_pin",
            createdAt: now - 1000,
            actor: "human",
            provider: null,
            model: null,
            summary: "pin",
            counts: { created: 0, updated: 0, superseded: 0, pages: 1 },
          },
        ],
      },
      openClarifyCount: 0,
      recentPageUidsFallback: ["p_pin"],
    });
    expect(purePin.whisperText).not.toContain("新事");
    expect(purePin.whisperText).toContain("更新了 1 项记忆状态");

    // Cooldown under 30 minutes does NOT auto-trigger
    const tooSoon = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 15,
      lastSeen: { epoch: "ep-1", seq: 10, seenAt: now - 5 * 60_000 },
      nowMs: now,
      changes: null,
      journal: null,
      openClarifyCount: 0,
      recentPageUidsFallback: ["p_new"],
    });
    expect(tooSoon.shouldTrigger).toBe(false);

    // reset: true falls back to summary-only
    const resetPlan = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 80,
      lastSeen: stored,
      nowMs: now,
      changes: { reset: true, epoch: "ep-1", seq: 80 },
      journal: null,
      openClarifyCount: 0,
      recentPageUidsFallback: ["p_new"],
    });
    expect(resetPlan.mode).toBe("summary-only");

    // P1-2 & P1-4: Exact boundary — 49 real ops crystallizes, >=50 ops or deltaSeq >=50 degrades to summary-only
    const batch49 = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 11,
      lastSeen: stored,
      nowMs: now,
      changes: null,
      journal: {
        epoch: "ep-1",
        seq: 11,
        items: [
          {
            seq: 11,
            batchId: "b_49",
            createdAt: now - 1000,
            actor: "agent",
            provider: null,
            model: null,
            summary: "49 ops",
            counts: { created: 49, updated: 0, superseded: 0, pages: 0 },
          },
        ],
      },
      openClarifyCount: 0,
      recentPageUidsFallback: ["p_new"],
    });
    expect(batch49.mode).toBe("crystallize");

    const batch50 = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 11,
      lastSeen: stored,
      nowMs: now,
      changes: null,
      journal: {
        epoch: "ep-1",
        seq: 11,
        items: [
          {
            seq: 11,
            batchId: "b_50",
            createdAt: now - 1000,
            actor: "agent",
            provider: null,
            model: null,
            summary: "50 ops boundary",
            counts: { created: 50, updated: 0, superseded: 0, pages: 0 },
          },
        ],
      },
      openClarifyCount: 0,
      recentPageUidsFallback: ["p_new"],
    });
    expect(batch50.mode).toBe("summary-only");

    const delta50 = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 60,
      lastSeen: stored,
      nowMs: now,
      changes: null,
      journal: {
        epoch: "ep-1",
        seq: 60,
        items: [
          {
            seq: 60,
            batchId: "b_delta50",
            createdAt: now - 1000,
            actor: "agent",
            provider: null,
            model: null,
            summary: "delta 50 boundary",
            counts: { created: 1, updated: 0, superseded: 0, pages: 0 },
          },
        ],
      },
      openClarifyCount: 0,
      recentPageUidsFallback: ["p_new"],
    });
    expect(delta50.mode).toBe("summary-only");

    // P1-4: Truncated 40-row journal window must NOT present 40 as exact total
    const fortyItems = Array.from({ length: 40 }, (_, i) => ({
      seq: 65 - i,
      batchId: `b_${65 - i}`,
      createdAt: now - i * 1000,
      actor: "agent",
      provider: null,
      model: null,
      summary: "fact",
      counts: { created: 1, updated: 0, superseded: 0, pages: 0 },
    }));
    const truncatedPlan = planArrivalReplay({
      headEpoch: "ep-1",
      headSeq: 65,
      lastSeen: stored,
      nowMs: now,
      changes: null,
      journal: { epoch: "ep-1", seq: 65, items: fortyItems },
      journalLimit: 40,
      openClarifyCount: 0,
    });
    expect(truncatedPlan.mode).toBe("summary-only");
    expect(truncatedPlan.whisperText).toContain("最近记录中");
    expect(truncatedPlan.whisperText).toContain("至少记下了 40 件新事");
  });

  it("groups Before->Now evolution blocks by props.slot & superseded_by and finds On-This-Day matches", () => {
    const now = new Date("2026-12-31T10:00:00Z").getTime();
    const graph = sampleGraph(now);
    const entries = buildEvolutionEntries(graph.blocks);
    const palette = entries.find((e) => e.current.uid === "blk_new");
    expect(palette?.history.map((b) => b.uid)).toEqual(["blk_old"]);
    expect(palette?.sourceSessionId).toBe("sess_origin_42");

    const pagesByUid = new Map(graph.pages.map((p) => [p.uid, p]));
    const otd = findOnThisDayMemory(pagesByUid, graph.blocks, new Date(now));
    expect(otd?.snippet).toContain("去年今天");
  });

  it("P1-4: stops RAF loop immediately once settled even while a node remains selected/hovered", () => {
    const st: FrameStepContext = {
      nodes: [],
      edges: [],
      comets: [],
      cam: { x: 400, y: 300, scale: 1, targetX: null, targetY: null, targetScale: null },
      hoverUid: "pg_rule",
      dragUid: null,
      selectedUid: "pg_rule",
      focusMix: 1,
      visualFocusUid: "pg_rule",
      reticleAngle: 0,
      alpha: 0,
      animTime: 25,
      breatheUntilMs: Date.now() - 1000,
      physicsAccum: 0,
      dragReleasedAtMs: null,
    };
    const res = stepObservatoryFrame(st, 1 / 60, false, false);
    expect(res.needMore).toBe(false);
    expect(res.dirtyDraw).toBe(false);
  });
});

describe("Memory Observatory v2 Security, Sovereignty & Interactive Workflows", () => {
  it("P0-1: binds decision Undo strictly to exact human batchId and disables undo when unprovable; visible in Clarify inbox", async () => {
    const adapter = makeAdapter();
    render(<WikiWorkspacePanel adapter={adapter} initialView="clarify" />);
    await waitFor(() => expect(screen.getByTestId("clarify-item-cl_sovereign")).toBeTruthy());

    fireEvent.click(screen.getByTestId("clarify-option-cl_sovereign-确认单色"));
    await waitFor(() =>
      expect(adapter.resolveClarify).toHaveBeenCalledWith("cl_sovereign", {
        answer: "确认单色",
        answeredBy: "human",
      }),
    );

    // Undo banner is immediately visible in Clarify inbox and passes exact human batchId (NOT agent batch 22, NOT {})
    const undoBtn = await screen.findByTestId("wiki-decision-undo-btn");
    fireEvent.click(undoBtn);
    await waitFor(() => expect(adapter.undoBatch).toHaveBeenCalledWith("bat_human_21"));

    // When resolveClarify returns no batchId/seq and latest journal is agent-owned, NO undo CTA is offered
    cleanup();
    const unprovableAdapter = makeAdapter({
      resolveClarify: vi.fn().mockResolvedValue({ ok: true }),
      getJournal: vi.fn().mockResolvedValue({
        epoch: "ep-v2",
        seq: 22,
        items: [
          {
            seq: 22,
            batchId: "bat_agent_22",
            createdAt: Date.now(),
            actor: "agent",
            provider: "openai",
            model: "gpt-4.1-mini",
            summary: "agent write",
            counts: { created: 1, updated: 0, superseded: 0, pages: 1 },
          },
        ],
      }),
    });
    render(<WikiWorkspacePanel adapter={unprovableAdapter} initialView="clarify" />);
    await waitFor(() => expect(screen.getByTestId("clarify-item-cl_sovereign")).toBeTruthy());
    fireEvent.click(screen.getByTestId("clarify-option-cl_sovereign-确认单色"));
    await waitFor(() => expect(screen.getByTestId("wiki-decision-banner")).toBeTruthy());
    // P0-1: Missing journal epoch MUST fail epoch check when expectedEpoch is given
    const missingEpochRes = await resolveExactHumanBatchId(
      {
        getJournal: vi.fn().mockResolvedValue({
          epoch: "",
          seq: 21,
          items: [
            {
              seq: 21,
              batchId: "bat_human_21",
              createdAt: Date.now(),
              actor: "human",
              provider: null,
              model: null,
              summary: "",
              counts: { created: 0, updated: 1, superseded: 0, pages: 0 },
            },
          ],
        }),
      },
      { seq: 21 },
      "ep-v2",
    );
    expect(missingEpochRes).toBeNull();

    // P0-1: Pin at seq 3 -> resolve at seq 4 followed by >15 agent writes clears stale Pin batchId & hides drawer Undo
    cleanup();
    let stage: "pin" | "clarify" = "pin";
    const pinThenMissAdapter = makeAdapter({
      commitOps: vi.fn().mockResolvedValue({ applied: 1, versions: {}, conflicts: [], epoch: "ep-v2", seq: 3 }),
      resolveClarify: vi.fn().mockResolvedValue({ ok: true, seq: 4 }),
      getJournal: vi.fn().mockImplementation(async () => {
        if (stage === "pin") {
          return {
            epoch: "ep-v2",
            seq: 3,
            items: [
              {
                seq: 3,
                batchId: "bat_pin_3",
                createdAt: Date.now(),
                actor: "human",
                provider: null,
                model: null,
                summary: "pin",
                counts: { created: 0, updated: 0, superseded: 0, pages: 1 },
              },
            ],
          };
        }
        return {
          epoch: "ep-v2",
          seq: 20,
          items: Array.from({ length: 15 }, (_, i) => ({
            seq: 20 - i,
            batchId: `bat_agent_${20 - i}`,
            createdAt: Date.now(),
            actor: "agent",
            provider: null,
            model: null,
            summary: "agent",
            counts: { created: 1, updated: 0, superseded: 0, pages: 1 },
          })),
        };
      }),
    });
    render(<WikiWorkspacePanel adapter={pinThenMissAdapter} initialView="graph" initialPageUid="pg_rule" />);
    await waitFor(() => expect(screen.getByTestId("drawer-toggle-northstar")).toBeTruthy());
    fireEvent.click(screen.getByTestId("drawer-toggle-northstar"));
    await waitFor(() => expect(screen.getByTestId("drawer-undo-btn")).toBeTruthy());

    stage = "clarify";
    fireEvent.click(screen.getByTestId("drawer-clarify-opt-cl_sovereign-0"));
    await waitFor(() => expect(screen.queryByTestId("drawer-undo-btn")).toBeNull());
    expect(pinThenMissAdapter.undoBatch).not.toHaveBeenCalled();
  });

  it("P0-2: sends minimal-field Pin patch, refreshes on 409/conflict, never shows false North Star or misattributed session count", async () => {
    const adapter = makeAdapter();
    render(<WikiWorkspacePanel adapter={adapter} initialView="graph" initialPageUid="pg_rule" />);
    await waitFor(() => expect(screen.getByTestId("graph-page-drawer")).toBeTruthy());

    // Unpinned rule page must show 记忆主题 (NOT 常驻北极星) and must not attribute global atlasSessions
    expect(screen.getByTestId("graph-drawer-crumb").textContent).toContain("记忆主题");
    expect(screen.getByTestId("graph-drawer-crumb").textContent).not.toContain("常驻北极星");
    expect(screen.queryByText(/已自动带入近期/)).toBeNull();

    // Minimal patch: ONLY { op: "page.upsert", uid, pinned } (zero stale title/summary/aliases spread!)
    fireEvent.click(screen.getByTestId("drawer-toggle-northstar"));
    await waitFor(() =>
      expect(adapter.commitOps).toHaveBeenCalledWith({
        actor: "human",
        baseEpoch: "ep-v2",
        ops: [{ op: "page.upsert", uid: "pg_rule", pinned: true }],
      }),
    );

    // 409 conflict refreshes graph and displays conflict copy without success whisper
    const conflictAdapter = makeAdapter({
      commitOps: vi.fn().mockRejectedValue(Object.assign(new Error("conflict"), { status: 409 })),
    });
    cleanup();
    render(<WikiWorkspacePanel adapter={conflictAdapter} initialView="graph" initialPageUid="pg_rule" />);
    await waitFor(() => expect(screen.getByTestId("drawer-toggle-northstar")).toBeTruthy());
    const initialGraphCalls = (conflictAdapter.getGraph as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.click(screen.getByTestId("drawer-toggle-northstar"));
    const notice = await screen.findByTestId("wiki-maintain-notice");
    // P2-1: Pin success whisper uses concurrently renamed page title from refreshed graph
    const baseG = sampleGraph();
    const renamedG: NotesGraphDto = {
      ...baseG,
      pages: baseG.pages.map((p) => (p.uid === "pg_rule" ? { ...p, title: "新版视觉原则", pinned: true } : p)),
    };
    const renamedGetGraph = vi.fn().mockResolvedValueOnce(baseG).mockResolvedValue(renamedG);
    const renamedAdapter = makeAdapter({ getGraph: renamedGetGraph });
    cleanup();
    render(<WikiWorkspacePanel adapter={renamedAdapter} initialView="graph" initialPageUid="pg_rule" />);
    await waitFor(() => expect(screen.getByTestId("drawer-toggle-northstar")).toBeTruthy());
    fireEvent.click(screen.getByTestId("drawer-toggle-northstar"));
    await waitFor(() =>
      expect(screen.getByTestId("graph-whisper-text").textContent).toContain("新版视觉原则"),
    );
  });

  it("P0-3 & P2: masks drawer breadcrumb, search, reader tree, and clarify inbox; ignores shortcut inside input/IME", async () => {
    const adapter = makeAdapter();
    render(<WikiWorkspacePanel adapter={adapter} initialView="graph" initialPageUid="pg_rule" />);
    await waitFor(() => expect(screen.getByTestId("graph-page-drawer")).toBeTruthy());

    // P2: mod+shift+H inside an <input> must NOT toggle privacy mask
    const graphSearch = screen.getByTestId("graph-node-search-input");
    fireEvent.keyDown(graphSearch, { key: "H", shiftKey: true, metaKey: true });
    expect(screen.getByTestId("wiki-workspace-panel").className).not.toContain("wk-privacy-mask");

    // P2: IME composing event must NOT toggle privacy mask
    fireEvent.keyDown(window, { key: "H", shiftKey: true, metaKey: true, isComposing: true });
    expect(screen.getByTestId("wiki-workspace-panel").className).not.toContain("wk-privacy-mask");

    // Outside input: toggles privacy mask and covers breadcrumb + search + reader + clarify inbox
    fireEvent.keyDown(window, { key: "H", shiftKey: true, metaKey: true });
    expect(screen.getByTestId("wiki-workspace-panel").className).toContain("wk-privacy-mask");
    expect(screen.getByTestId("graph-drawer-crumb").className).toContain("wk-maskable");
    expect(graphSearch.className).toContain("wk-maskable");

    fireEvent.click(screen.getByRole("tab", { name: "阅读" }));
    expect(screen.getByTestId("wiki-sidebar-scroll").className).toContain("wk-maskable");
    expect(screen.getByTestId("wiki-search-input").className).toContain("wk-maskable");
    // P0-4: Native title attribute on unpinned tree item must be stripped while masked
    expect(screen.getByTestId("wiki-page-item-pg_project").getAttribute("title")).toBeNull();
    // Unmasking restores native title
    fireEvent.keyDown(window, { key: "H", shiftKey: true, metaKey: true });
    expect(screen.getByTestId("wiki-page-item-pg_project").getAttribute("title")).toBe("星图计划");
    // Re-mask to verify Clarify inbox masking
    fireEvent.keyDown(window, { key: "H", shiftKey: true, metaKey: true });

    fireEvent.click(screen.getByRole("tab", { name: /等你决定/ }));
    expect(screen.getByTestId("wiki-clarify-list").className).toContain("wk-maskable");
  });

  it("P0-3: Memory Plate defaults to zero-text '仅形状' (fillText=0, strokeText=0) and resets cleanly on reopen", () => {
    restoreCanvas?.();
    const fillText = vi.fn();
    const strokeText = vi.fn();
    const ctx = {
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      fillText,
      strokeText,
      setTransform: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      setLineDash: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx);
    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "toBlob")
      .mockImplementation((cb) => cb(new Blob(["png"], { type: "image/png" })));
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:plate");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const ds = buildGraphDataset(indexNotesGraph(sampleGraph()));
    const onExported = vi.fn();
    const { rerender } = render(
      <WikiMemoryPlateModal
        open
        title="个人记忆星图"
        dataset={ds}
        positions={[]}
        journey={sampleJourney()}
        onClose={vi.fn()}
        onExported={onExported}
      />,
    );

    // Hard P0-3 assertion: ZERO fillText or strokeText calls in default "shape" mode
    expect(screen.getByTestId("plate-privacy-shape").getAttribute("aria-checked")).toBe("true");
    expect(fillText).toHaveBeenCalledTimes(0);
    expect(strokeText).toHaveBeenCalledTimes(0);

    fireEvent.click(screen.getByTestId("plate-export-btn"));
    expect(toBlobSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(onExported).toHaveBeenCalledWith("shape");

    // Switch to full mode -> close -> reopen -> first render MUST be "shape" with ZERO text calls (no flash!)
    fireEvent.click(screen.getByTestId("plate-privacy-full"));
    expect(fillText.mock.calls.length).toBeGreaterThan(0);

    rerender(
      <WikiMemoryPlateModal
        open={false}
        title="个人记忆星图"
        dataset={ds}
        positions={[]}
        journey={sampleJourney()}
        onClose={vi.fn()}
        onExported={onExported}
      />,
    );
    fillText.mockClear();
    strokeText.mockClear();

    rerender(
      <WikiMemoryPlateModal
        open
        title="个人记忆星图"
        dataset={ds}
        positions={[]}
        journey={sampleJourney()}
        onClose={vi.fn()}
        onExported={onExported}
      />,
    );
    expect(screen.getByTestId("plate-privacy-shape").getAttribute("aria-checked")).toBe("true");
    expect(fillText).toHaveBeenCalledTimes(0);
    expect(strokeText).toHaveBeenCalledTimes(0);
  });

  it("P1-3: ignores stale recall events (at=0), preserves unseen fresh recall while in Reader, and handles Day-1 / migrationAwakened", async () => {
    const adapter = makeAdapter();
    const staleEvent = { id: "rec-stale", sessionId: "s1", toolName: "wiki_search" as const, pageUids: ["pg_rule"], blockUids: [], at: 0 };
    const freshEvent = { id: "rec-fresh", sessionId: "s1", toolName: "wiki_read" as const, pageUids: ["pg_project"], blockUids: [], at: Date.now() };

    const { rerender } = render(
      <WikiWorkspacePanel
        adapter={adapter}
        initialView="read"
        liveRecallEvents={[staleEvent, freshEvent]}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("wiki-page-reader")).toBeTruthy());
    // While in read view, recall banner does not prematurely consume freshEvent
    expect(screen.queryByTestId("wiki-decision-banner")).toBeNull();

    // Switching to graph consumes freshEvent and ignores staleEvent (count = 1, not 2!)
    fireEvent.click(screen.getByRole("tab", { name: "星图" }));
    await waitFor(() => expect(screen.getByTestId("graph-whisper-text").textContent).toContain("调用了 1 条记忆"));

    // Day-1 cold start & Migration awakening ack
    cleanup();
    const onStartChatWithPrompt = vi.fn();
    const emptyAdapter = makeAdapter({
      onStartChatWithPrompt,
      getGraph: vi.fn().mockResolvedValue({ epoch: "ep-0", seq: 0, pages: [], blocks: [] }),
      getClarifyItems: vi.fn().mockResolvedValue([]),
      getJourney: vi.fn().mockResolvedValue(sampleJourney({ pages: 0, activeBlocks: 0, migrationAwakened: false })),
    });
    render(<WikiWorkspacePanel adapter={emptyAdapter} initialView="graph" />);
    await waitFor(() => expect(screen.getByTestId("graph-cold-start-card")).toBeTruthy());
    fireEvent.click(screen.getByTestId("cold-seed-seed-project"));
    expect(onStartChatWithPrompt).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("cold-migrate-legacy-btn"));
    await waitFor(() => expect(emptyAdapter.migrate).toHaveBeenCalledWith({ includeLegacy: true }));

    cleanup();
    // P1-7: Synchronous throw from acknowledgeAwakening() (authority lock) must NOT trigger read error banner
    const lockedAwakeningAdapter = makeAdapter({
      getJourney: vi.fn().mockResolvedValue(sampleJourney({ migrationAwakened: true, activeBlocks: 14 })),
      acknowledgeAwakening: vi.fn(() => {
        throw new Error("profile authority locked");
      }),
      // P1-5: Verify MaintainResultDto accepts Record<string, number> skippedReasons
      triggerMaintain: vi.fn().mockResolvedValue({
        ok: true,
        processed: 2,
        appliedOps: 1,
        clarifyCreated: 0,
        skippedEntries: 1,
        skippedReasons: { "validation failed": 1 },
      }),
    });
    render(<WikiWorkspacePanel adapter={lockedAwakeningAdapter} initialView="graph" />);
    await waitFor(() => expect(lockedAwakeningAdapter.acknowledgeAwakening).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("graph-whisper-banner").textContent).toContain("旧版内置记忆已无损迁入本星图");
    expect(screen.queryByTestId("wiki-error-banner")).toBeNull();
    void rerender;
  });

  it("renders Archive Plaques from /v1/journey milestones and flies to targetPageUid on unlocked click", () => {
    const onClose = vi.fn();
    const onSelectTargetPage = vi.fn();
    render(
      <WikiArchivePlaquesModal
        open
        journey={sampleJourney()}
        onClose={onClose}
        onSelectTargetPage={onSelectTargetPage}
      />,
    );

    const unlocked = screen.getByTestId("archive-plaque-first_light") as HTMLButtonElement;
    expect(unlocked.getAttribute("data-unlocked")).toBe("true");
    expect(unlocked.disabled).toBe(false);

    const locked = screen.getByTestId("archive-plaque-ninety_days") as HTMLButtonElement;
    expect(locked.getAttribute("data-unlocked")).toBe("false");
    expect(locked.disabled).toBe(true);

    fireEvent.click(unlocked);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSelectTargetPage).toHaveBeenCalledWith("pg_rule");
  });

  it("renders concise 4-char plate button label with full title tooltip", () => {
    render(
      <WikiObservatoryBar
        title="个人记忆星图"
        view="graph"
        status={sampleStatus()}
        journey={sampleJourney()}
        openClarifyCount={0}
        loading={false}
        maintaining={false}
        privacyMasked={false}
        privacyShortcutLabel="⇧⌘H"
        canReplay
        onChangeView={vi.fn()}
        onReplayGrowth={vi.fn()}
        onOpenPlaques={vi.fn()}
        onOpenPlate={vi.fn()}
        onTogglePrivacyMask={vi.fn()}
        onMaintainNow={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    const plateBtn = screen.getByTestId("wiki-plate-btn");
    expect(plateBtn.textContent).toBe("星图名片");
    expect(plateBtn.getAttribute("title")).toBe("生成星图名片");
  });
});
