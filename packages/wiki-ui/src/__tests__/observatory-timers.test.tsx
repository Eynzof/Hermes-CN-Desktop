// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WikiDataAdapter } from "../adapter";
import type { NotesGraphDto, WikiJourneyDto, WikiStatusDto } from "../notes";
import { WikiWorkspacePanel } from "../components/WikiWorkspacePanel";
import { installCanvas2DMock } from "./canvas-mock";

let restoreCanvas: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  restoreCanvas = installCanvas2DMock();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  restoreCanvas?.();
  restoreCanvas = undefined;
  vi.restoreAllMocks();
});

function baseStatus(pages = 2): WikiStatusDto {
  return {
    ok: true,
    version: "0.3.0",
    epoch: "ep-t",
    seq: pages,
    providerActive: true,
    builtinMemoryDisabled: true,
    counts: { pages, blocks: pages, aliases: 0, openClarify: 0, pendingIntake: 0 },
    maintenance: {
      taskKey: "wiki_maintain",
      autonomyMode: "balanced",
      lastRunAt: Date.now(),
      lastProvider: "openai",
      lastModel: "gpt-4.1-mini",
      lastStatus: "ok",
    },
  };
}

function baseJourney(overrides: Partial<WikiJourneyDto> = {}): WikiJourneyDto {
  return {
    epoch: "ep-t",
    seq: 2,
    firstAt: Date.now() - 86_400_000,
    firstAtExclMigration: Date.now() - 86_400_000,
    companionDays: 1,
    pages: 2,
    activeBlocks: 2,
    supersededBlocks: 0,
    humanDecisions: 0,
    humanOps: 0,
    openClarify: 0,
    atlasSessions: 1,
    links: 0,
    mentions: 0,
    migrationAwakened: false,
    optedOut: false,
    milestones: [],
    ...overrides,
  };
}

const twoNodeGraph: NotesGraphDto = {
  epoch: "ep-t",
  seq: 2,
  pages: [
    { uid: "pg_1", title: "第一星", createdAt: 1, updatedAt: 2, shortcut: null },
    { uid: "pg_2", title: "第二星", createdAt: 1, updatedAt: 2, shortcut: null },
  ],
  blocks: [
    { uid: "b1", pageUid: "pg_1", parentUid: "pg_1", order: 0, string: "内容", open: true, heading: 0, createdAt: 1, updatedAt: 2 },
  ],
};

describe("P1-3 timer isolation (replay vs comet) and post-commit empty-graph migration sweep", () => {
  it("preserves recall comet timers when migrationAwakened sweep runs on first mount", async () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");

    const adapter: WikiDataAdapter = {
      getStatus: vi.fn().mockResolvedValue(baseStatus(2)),
      getGraph: vi.fn().mockResolvedValue(twoNodeGraph),
      getJourney: vi.fn().mockResolvedValue(baseJourney({ migrationAwakened: true })),
      getClarifyItems: vi.fn().mockResolvedValue([]),
      search: vi.fn().mockResolvedValue([]),
      resolveClarify: vi.fn().mockResolvedValue({ ok: true }),
      triggerMaintain: vi.fn().mockResolvedValue({ ok: true }),
      acknowledgeAwakening: vi.fn().mockResolvedValue({ ok: true }),
    };

    const freshRecall = {
      id: "rec-comet-1",
      sessionId: "s1",
      toolName: "wiki_search" as const,
      pageUids: ["pg_1", "pg_2"],
      blockUids: ["b1"],
      at: Date.now(),
    };

    render(
      <WikiWorkspacePanel
        adapter={adapter}
        initialView="graph"
        liveRecallEvents={[freshRecall]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("wiki-knowledge-graph")).toBeTruthy();
      const cometCalls = setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 120);
      const sweepCalls = setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 90);
      expect(cometCalls.length).toBeGreaterThanOrEqual(1);
      expect(sweepCalls.length).toBeGreaterThanOrEqual(1);
    });

    // Ensure the comet's 120ms timer ID was NEVER passed to clearTimeout during awakening sweep
    const cometTimerIdx = setTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 120);
    const cometTimerId = setTimeoutSpy.mock.results[cometTimerIdx]?.value;
    const clearedIds = clearTimeoutSpy.mock.calls.map(([id]) => id);
    expect(clearedIds).not.toContain(cometTimerId);
  });

  it("queues empty-graph 1-click legacy migration sweep until the newly migrated graph commits to Canvas", async () => {
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    let migrated = false;

    const adapter: WikiDataAdapter = {
      getStatus: vi.fn().mockImplementation(async () => baseStatus(migrated ? 2 : 0)),
      getGraph: vi.fn().mockImplementation(async () =>
        migrated ? twoNodeGraph : { epoch: "ep-0", seq: 0, pages: [], blocks: [] },
      ),
      getJourney: vi.fn().mockImplementation(async () =>
        baseJourney({ pages: migrated ? 2 : 0, activeBlocks: migrated ? 2 : 0 }),
      ),
      getClarifyItems: vi.fn().mockResolvedValue([]),
      search: vi.fn().mockResolvedValue([]),
      resolveClarify: vi.fn().mockResolvedValue({ ok: true }),
      triggerMaintain: vi.fn().mockResolvedValue({ ok: true }),
      migrate: vi.fn().mockImplementation(async () => {
        migrated = true;
        return { ok: true, importedPages: 2, importedBlocks: 2 };
      }),
    };

    render(<WikiWorkspacePanel adapter={adapter} initialView="graph" />);
    await waitFor(() => expect(screen.getByTestId("cold-migrate-legacy-btn")).toBeTruthy());
    setTimeoutSpy.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByTestId("cold-migrate-legacy-btn"));
    });

    await waitFor(() => expect(screen.queryByTestId("graph-cold-start-card")).toBeNull());
    // Sweep timers (idx * 90ms -> 90ms for 2nd node) MUST have been scheduled on the committed 2-node graph!
    await waitFor(() => {
      const sweep90 = setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 90);
      expect(sweep90.length).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("inline decision shortcut", () => {
  it("expires after four seconds without expiring the drawer or a later recall", async () => {
    const adapter: WikiDataAdapter = {
      getStatus: async () => baseStatus(),
      getGraph: async () => twoNodeGraph,
      search: async () => [],
      getClarifyItems: async () => [{
        uid: "ask", pageUid: "pg_1", blockUid: "b1", status: "open", question: "选哪天？",
        options: ["明天"], evidence: [], answer: null, answeredBy: null, createdAt: 1, updatedAt: 1,
      }],
      resolveClarify: async () => ({ ok: true, batchId: "answer" }),
      undoBatch: vi.fn().mockResolvedValue({ ok: true }),
      triggerMaintain: async () => ({ ok: true }),
    };
    const ui = (recall = false) => (
      <WikiWorkspacePanel adapter={adapter} initialPageUid="pg_1"
        liveRecallEvents={recall ? [{
          id: "one", sessionId: "s", pageUids: [], blockUids: ["b1"], toolName: "wiki_read", at: Date.now(),
        }] : undefined} />
    );
    const view = render(ui());
    await screen.findByTestId("drawer-clarify-opt-ask-0");
    vi.useFakeTimers();
    const resolve = async () => {
      await act(async () => { fireEvent.click(screen.getByTestId("drawer-clarify-opt-ask-0")); });
    };
    await resolve();
    act(() => { vi.advanceTimersByTime(3999); });
    expect(screen.getByTestId("graph-whisper-cta")).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByTestId("graph-whisper-banner")).toBeNull();
    expect(screen.getByTestId("drawer-undo-btn")).toBeTruthy();
    await resolve();
    view.rerender(ui(true));
    act(() => { vi.advanceTimersByTime(4001); });
    expect(screen.getByTestId("graph-whisper-text").textContent).toContain("调用了 1 条记忆");
    await act(async () => { fireEvent.click(screen.getByTestId("drawer-undo-btn")); });
    expect(adapter.undoBatch).toHaveBeenCalledWith("answer");
  });
});
