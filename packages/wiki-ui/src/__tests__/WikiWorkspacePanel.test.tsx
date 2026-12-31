// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WikiDataAdapter } from "../adapter";
import { WikiWorkspacePanel } from "../components/WikiWorkspacePanel";
import { installCanvas2DMock } from "./canvas-mock";

let restoreCanvas: (() => void) | undefined;
beforeEach(() => {
  restoreCanvas = installCanvas2DMock();
});
afterEach(() => {
  cleanup();
  restoreCanvas?.();
  restoreCanvas = undefined;
});

function makeAdapter(overrides: Partial<WikiDataAdapter> = {}): WikiDataAdapter {
  return {
    getStatus: vi.fn().mockResolvedValue({
      ok: true,
      version: "0.2.0",
      epoch: "ep-1",
      seq: 12,
      providerActive: true,
      builtinMemoryDisabled: true,
      counts: { pages: 2, blocks: 3, aliases: 1, openClarify: 1, pendingIntake: 2 },
      maintenance: {
        taskKey: "wiki_maintain",
        autonomyMode: "balanced",
        lastRunAt: Date.now(),
        lastProvider: "openai",
        lastModel: "gpt-4.1-mini",
        lastStatus: "ok",
      },
    }),
    getGraph: vi.fn().mockResolvedValue({
      epoch: "ep-1",
      seq: 12,
      pages: [
        {
          uid: "pg_rule",
          title: "研发约定",
          createdAt: 1000,
          updatedAt: 2000,
          shortcut: 0,
          kind: "rule",
          pinned: true,
          summary: "团队协作与代码规范",
          aliases: ["Dev Rules"],
        },
        {
          uid: "pg_deploy",
          title: "发布流程",
          createdAt: 1100,
          updatedAt: 2100,
          shortcut: null,
          parentUid: "pg_rule",
        },
      ],
      blocks: [
        {
          uid: "blk_type",
          pageUid: "pg_rule",
          parentUid: "pg_rule",
          order: 0,
          string: "类型:: 约束性规则",
          open: true,
          heading: 0,
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          uid: "blk_old",
          pageUid: "pg_rule",
          parentUid: "blk_type",
          order: 0,
          string: "旧规：允许跳过测试",
          open: true,
          heading: 0,
          createdAt: 1000,
          updatedAt: 1000,
          props: { status: "superseded", superseded_by: "blk_type" },
        },
        {
          uid: "blk_link",
          pageUid: "pg_deploy",
          parentUid: "pg_deploy",
          order: 0,
          string: "发布前必须核对 [[研发约定]]",
          open: true,
          heading: 0,
          createdAt: 1100,
          updatedAt: 1100,
        },
      ],
    }),
    search: vi.fn().mockResolvedValue([
      { pageUid: "pg_deploy", pageTitle: "发布流程", blockUid: "blk_link", snippet: "发布前必须核对研发约定", score: 0.9, status: "active" },
    ]),
    getClarifyItems: vi.fn().mockResolvedValue([
      {
        uid: "cl_1",
        pageUid: "pg_rule",
        blockUid: "blk_type",
        question: "是否保留旧的发布审批规则？",
        options: ["保留", "废止"],
        evidence: ["会话 s1 提到希望简化审批"],
        answer: null,
        answeredBy: null,
        status: "open",
        createdAt: 1000,
        updatedAt: 1000,
      },
    ]),
    resolveClarify: vi.fn().mockResolvedValue({ ok: true }),
    triggerMaintain: vi.fn().mockResolvedValue({
      ok: true,
      processed: 2,
      appliedOps: 3,
      clarifyCreated: 0,
      provider: "openai",
      model: "gpt-4.1-mini",
    }),
    ...overrides,
  };
}

describe("WikiWorkspacePanel", () => {
  it("renders read-only page tree, aliases, superseded child marker, backlinks, and triggers maintenance from diagnostics popover", async () => {
    const adapter = makeAdapter();
    const onConfigureMaintenanceModel = vi.fn();

    render(
      <WikiWorkspacePanel
        adapter={adapter}
        initialView="read"
        onConfigureMaintenanceModel={onConfigureMaintenanceModel}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("wiki-page-reader")).toBeTruthy());
    expect(screen.getByTestId("wiki-status-counts").textContent).toContain("2 主题 · 3 条记录");
    expect(screen.getByTestId("wiki-alias-Dev Rules")).toBeTruthy();
    expect(screen.getByTestId("note-block-blk_old").getAttribute("data-block-status")).toBe("superseded");
    expect(screen.getByTestId("wiki-backlinks-section").textContent).toContain("发布流程");

    fireEvent.click(screen.getByTestId("wiki-diagnostics-trigger"));
    expect(screen.getByTestId("wiki-diagnostics-popover")).toBeTruthy();

    fireEvent.click(screen.getByTestId("wiki-maintain-model-link"));
    expect(onConfigureMaintenanceModel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("wiki-diagnostics-trigger"));
    fireEvent.click(screen.getByTestId("wiki-maintain-now-btn"));
    await waitFor(() => expect(adapter.triggerMaintain).toHaveBeenCalledWith({ maxItems: 10 }));
    expect(await screen.findByTestId("wiki-maintain-notice")).toBeTruthy();
  });

  it("submits human resolution from Clarify inbox and switches to star-map view", async () => {
    const adapter = makeAdapter();
    render(<WikiWorkspacePanel adapter={adapter} initialView="read" />);
    await waitFor(() => expect(screen.getByTestId("wiki-page-reader")).toBeTruthy());

    fireEvent.click(screen.getByRole("tab", { name: /等你决定/ }));
    expect(screen.getByTestId("clarify-item-cl_1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("clarify-option-cl_1-废止"));
    await waitFor(() =>
      expect(adapter.resolveClarify).toHaveBeenCalledWith("cl_1", {
        answer: "废止",
        answeredBy: "human",
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "星图" }));
    expect(screen.getByTestId("wiki-knowledge-graph")).toBeTruthy();
  });

  it("runs debounced search through adapter.search", async () => {
    const adapter = makeAdapter();
    render(<WikiWorkspacePanel adapter={adapter} initialView="read" />);
    await waitFor(() => expect(screen.getByTestId("wiki-page-reader")).toBeTruthy());

    fireEvent.change(screen.getByTestId("wiki-search-input"), { target: { value: "发布" } });
    await waitFor(() => expect(adapter.search).toHaveBeenCalledWith("发布", expect.objectContaining({ limit: 20 })));
    expect(await screen.findByTestId("wiki-search-hit-pg_deploy")).toBeTruthy();
  });

  it("drops stale loadAll responses and shows 0 open clarify items after resolving the last one", async () => {
    let resolveFirstGraph!: (v: Awaited<ReturnType<WikiDataAdapter["getGraph"]>>) => void;
    const getGraph = vi.fn()
      .mockImplementationOnce(
        () => new Promise((resolve) => { resolveFirstGraph = resolve; }),
      )
      .mockResolvedValueOnce({
        epoch: "ep-new",
        seq: 99,
        pages: [{ uid: "pg_fresh", title: "最新页面", createdAt: 2, updatedAt: 2, shortcut: null }],
        blocks: [],
      });
    let openClarify = [
      {
        uid: "cl_last",
        pageUid: null,
        blockUid: null,
        question: "最后一条？",
        options: ["确定"],
        evidence: [],
        answer: null,
        answeredBy: null,
        status: "open" as const,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const getClarifyItems = vi.fn().mockImplementation(async () => openClarify);
    const resolveClarify = vi.fn().mockImplementation(async (uid: string) => {
      openClarify = openClarify.filter((item) => item.uid !== uid);
      return { ok: true };
    });

    const adapter = makeAdapter({
      getGraph,
      getClarifyItems,
      resolveClarify,
      getStatus: vi.fn().mockResolvedValue({
        ok: true,
        version: "0.2.0",
        epoch: "ep-1",
        seq: 12,
        providerActive: true,
        builtinMemoryDisabled: true,
        // Intentionally stale openClarify=1 to prove clarifyLoaded=true overrides it after resolve.
        counts: { pages: 1, blocks: 0, aliases: 0, openClarify: 1, pendingIntake: 0 },
        maintenance: {
          taskKey: "wiki_maintain",
          autonomyMode: "balanced",
          lastRunAt: null,
          lastProvider: null,
          lastModel: null,
          lastStatus: null,
        },
      }),
    });

    render(<WikiWorkspacePanel adapter={adapter} initialView="read" />);
    fireEvent.click(screen.getByTestId("wiki-diagnostics-trigger"));
    fireEvent.click(screen.getByTestId("wiki-refresh-btn"));
    await waitFor(() => expect(screen.getByTestId("wiki-page-reader").textContent).toContain("最新页面"));

    resolveFirstGraph({
      epoch: "ep-old",
      seq: 1,
      pages: [{ uid: "pg_stale", title: "过期页面", createdAt: 1, updatedAt: 1, shortcut: null }],
      blocks: [],
    });
    await Promise.resolve();
    expect(screen.getByTestId("wiki-page-reader").textContent).toContain("最新页面");
    expect(screen.getByTestId("wiki-page-reader").textContent).not.toContain("过期页面");

    // Resolve the last clarify item and verify the badge drops to zero (no "(1)").
    getGraph.mockResolvedValue({
      epoch: "ep-new",
      seq: 100,
      pages: [{ uid: "pg_fresh", title: "最新页面", createdAt: 2, updatedAt: 2, shortcut: null }],
      blocks: [],
    });
    fireEvent.click(screen.getByRole("tab", { name: /等你决定/ }));
    await waitFor(() => expect(screen.getByTestId("clarify-item-cl_last")).toBeTruthy());
    fireEvent.click(screen.getByTestId("clarify-option-cl_last-确定"));
    await waitFor(() =>
      expect(adapter.resolveClarify).toHaveBeenCalledWith("cl_last", {
        answer: "确定",
        answeredBy: "human",
      }),
    );
    await waitFor(() => expect(screen.getByRole("tab", { name: "等你决定" })).toBeTruthy());
  });

  it("BLK-04: shows dedicated error retry state instead of empty state when initial load fails", async () => {
    const base = makeAdapter();
    const getGraph = vi
      .fn()
      .mockRejectedValueOnce(new Error("HTTP 404: Not Found"))
      .mockImplementation(base.getGraph);
    const adapter = makeAdapter({ getGraph });

    render(<WikiWorkspacePanel adapter={adapter} />);

    await waitFor(() => expect(screen.getByTestId("wiki-error-banner")).toBeTruthy());
    // Must not expose raw error text
    expect(screen.getByTestId("wiki-error-banner").textContent).not.toContain("HTTP 404");
    expect(screen.getByTestId("wiki-graph-error-state")).toBeTruthy();
    expect(screen.queryByTestId("wiki-empty-state")).toBeNull();

    // Read view error state also hides empty hint and offers retry.
    fireEvent.click(screen.getByRole("tab", { name: "阅读" }));
    expect(screen.getByTestId("wiki-error-state")).toBeTruthy();

    // Clarify view error state also offers retry instead of empty inbox.
    fireEvent.click(screen.getByRole("tab", { name: /等你决定/ }));
    expect(screen.getByTestId("wiki-clarify-error-state")).toBeTruthy();

    fireEvent.click(screen.getByTestId("wiki-error-retry-btn"));
    fireEvent.click(screen.getByRole("tab", { name: "阅读" }));
    await waitFor(() => expect(screen.getByTestId("wiki-page-reader")).toBeTruthy());
    expect(screen.queryByTestId("wiki-error-state")).toBeNull();
    expect(screen.queryByTestId("wiki-clarify-error-state")).toBeNull();
  });
});
