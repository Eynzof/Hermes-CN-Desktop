// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJSON, postJSON } from "@/lib/transport";
import {
  PendingMemoryBanner,
  PendingMemoryDialog,
  shouldHideOperationHead,
  shouldShowItemSummary,
  splitDiffEntries,
  splitHighlightedRange,
  splitHighlightedSpan,
} from "./pending-memory-dialog";

vi.mock("@/lib/transport", async (original) => ({
  ...(await original<typeof import("@/lib/transport")>()),
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

const mockFetchJSON = vi.mocked(fetchJSON);
const mockPostJSON = vi.mocked(postJSON);

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

const SAMPLE_ITEMS = [
  {
    id: "a1b2c3d4",
    origin: "background_review",
    target: "memory",
    action: "patch",
    created_at: Math.floor(Date.now() / 1000) - 120,
    summary: "更新饮品偏好",
    stale: false,
    unpinned: false,
    operations: [
      {
        action: "patch" as const,
        target: "memory" as const,
        before: "Tea: whole milk; Coffee: whole milk",
        after: "Tea: whole milk; Coffee: oat milk",
        old_text: "whole milk",
        new_text: "oat milk",
        pinned: true,
        stale: false,
      },
    ],
  },
  {
    id: "deadbeef",
    origin: "foreground",
    target: "user",
    action: "add",
    created_at: Math.floor(Date.now() / 1000) - 30,
    summary: "记录编辑器偏好",
    stale: true,
    unpinned: true,
    operations: [
      {
        action: "add" as const,
        target: "user" as const,
        before: null,
        after: "偏好使用 TypeScript 并在提交前跑 typecheck。",
        old_text: null,
        new_text: null,
        pinned: false,
        stale: true,
      },
    ],
  },
];

describe("splitHighlightedRange / splitHighlightedSpan / splitDiffEntries", () => {
  it("highlights exact byte range without dropping surrounding text", () => {
    expect(splitHighlightedRange("Tea: whole milk; Coffee: whole milk", 25, 10)).toEqual([
      { match: false, text: "Tea: whole milk; Coffee: " },
      { match: true, text: "whole milk" },
    ]);
    expect(splitHighlightedSpan("hello world", "world")).toEqual([
      { match: false, text: "hello " },
      { match: true, text: "world" },
    ]);
    expect(splitHighlightedSpan("hello world", "missing")).toEqual([
      { match: false, text: "hello world" },
    ]);
  });

  it("splits §-delimited entries without leaking § or shifting patch highlights", () => {
    expect(splitDiffEntries("用户偏好中文。§默认使用 TypeScript。")).toEqual([
      [{ match: false, text: "用户偏好中文。" }],
      [{ match: false, text: "默认使用 TypeScript。" }],
    ]);

    const source = "条目一：whole milk\n§\n条目二：Tea: whole milk; Coffee: whole milk\n§\n条目三";
    const start = source.lastIndexOf("whole milk");
    const entries = splitDiffEntries(source, { start, length: "whole milk".length });
    expect(entries).toHaveLength(3);
    expect(entries.flat().map((s) => s.text).join("")).not.toContain("§");
    expect(entries[0]).toEqual([{ match: false, text: "条目一：whole milk" }]);
    expect(entries[1]).toEqual([
      { match: false, text: "条目二：Tea: whole milk; Coffee: " },
      { match: true, text: "whole milk" },
    ]);
    expect(entries[2]).toEqual([{ match: false, text: "条目三" }]);
  });

  it("deduplicates single-operation heads and suppresses auto English summaries only when appropriate", () => {
    expect(shouldHideOperationHead(SAMPLE_ITEMS[0]!, SAMPLE_ITEMS[0]!.operations[0]!)).toBe(true);
    expect(shouldHideOperationHead(SAMPLE_ITEMS[1]!, SAMPLE_ITEMS[1]!.operations[0]!)).toBe(false);

    const autoAdd = {
      ...SAMPLE_ITEMS[0]!,
      action: "add",
      summary: "add to memory: 用户偏好简洁中文",
      operations: [{ ...SAMPLE_ITEMS[0]!.operations[0]!, action: "add" as const }],
    };
    const autoRemoveUser = {
      ...autoAdd,
      target: "user",
      action: "remove",
      summary: "remove from user profile: 旧设置",
    };
    const autoPatchIn = {
      ...autoAdd,
      action: "patch",
      summary: "patch in memory: entry matching: foo",
    };
    const autoReplace = {
      ...autoAdd,
      action: "replace",
      summary: "replace in user profile: foo",
    };
    const batchItem = {
      ...autoAdd,
      action: "batch",
      summary: "add to memory: batch",
      operations: [autoAdd.operations[0]!, autoAdd.operations[0]!],
    };

    expect(shouldShowItemSummary(autoAdd)).toBe(false);
    expect(shouldShowItemSummary(autoRemoveUser)).toBe(false);
    expect(shouldShowItemSummary(autoPatchIn)).toBe(false);
    expect(shouldShowItemSummary(autoReplace)).toBe(false);
    expect(shouldShowItemSummary(SAMPLE_ITEMS[0]!)).toBe(true);
    expect(shouldShowItemSummary(batchItem)).toBe(true);
  });
});

describe("PendingMemoryDialog", () => {
  beforeEach(() => {
    mockFetchJSON.mockReset();
    mockPostJSON.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders diff previews, target/action/origin/stale/unpinned badges", async () => {
    mockFetchJSON.mockResolvedValue({
      write_approval: true,
      items: SAMPLE_ITEMS,
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <PendingMemoryDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    const first = await screen.findByTestId("pending-memory-item-a1b2c3d4");
    // Single clean operation matching card target/action hides redundant inner operationHead.
    expect(within(first).getAllByText("MEMORY.md")).toHaveLength(1);
    expect(within(first).getAllByText("修改")).toHaveLength(1);
    expect(within(first).queryByTestId("pending-memory-operation-head")).toBeNull();
    expect(within(first).getByText("后台记忆整理")).toBeTruthy();
    expect(within(first).getByTestId("pending-memory-diff-remove").textContent).toContain(
      "Tea: whole milk; Coffee: whole milk",
    );
    expect(within(first).getByTestId("pending-memory-diff-add").textContent).toContain(
      "Tea: whole milk; Coffee: oat milk",
    );
    // Highlighted marks exist in both remove and add diff blocks.
    expect(within(first).getByTestId("pending-memory-diff-remove").querySelector("mark")?.textContent).toBe(
      "whole milk",
    );
    expect(within(first).getByTestId("pending-memory-diff-add").querySelector("mark")?.textContent).toBe(
      "oat milk",
    );

    const second = screen.getByTestId("pending-memory-item-deadbeef");
    // Single stale operation retains inner operationHead to surface operation-level warning.
    expect(within(second).getByTestId("pending-memory-operation-head")).toBeTruthy();
    expect(within(second).getAllByText("USER.md").length).toBeGreaterThan(0);
    expect(within(second).getAllByText("新增").length).toBeGreaterThan(0);
    expect(within(second).getByText("对话写入")).toBeTruthy();
    expect(within(second).getByTestId("pending-memory-stale-deadbeef")).toBeTruthy();
    expect(within(second).getByTestId("pending-memory-unpinned-deadbeef")).toBeTruthy();
  });

  it("hides auto-generated English summaries, keeps multi-op headers, and splits § entries cleanly", async () => {
    mockFetchJSON.mockResolvedValue({
      write_approval: true,
      items: [
        {
          id: "single-del",
          origin: "foreground",
          target: "memory",
          action: "remove",
          created_at: Math.floor(Date.now() / 1000) - 10,
          summary: "remove from memory: 用户偏好简体中文。§默认使用 TypeScript。",
          stale: false,
          unpinned: false,
          operations: [
            {
              action: "remove" as const,
              target: "memory" as const,
              before: "用户偏好简体中文。§默认使用 TypeScript。",
              after: null,
              old_text: null,
              new_text: null,
              pinned: true,
              stale: false,
            },
          ],
        },
        {
          id: "multi-batch",
          origin: "background_review",
          target: "memory",
          action: "batch",
          created_at: Math.floor(Date.now() / 1000) - 5,
          summary: "批量整理 2 条记忆",
          stale: false,
          unpinned: false,
          operations: [
            {
              action: "add" as const,
              target: "memory" as const,
              before: null,
              after: "第一条新增记忆",
              old_text: null,
              new_text: null,
              pinned: true,
              stale: false,
            },
            {
              action: "patch" as const,
              target: "user" as const,
              before: "条目甲\n§\n默认编辑器：Vim",
              after: "条目甲\n§\n默认编辑器：Neovim",
              old_text: "Vim",
              new_text: "Neovim",
              pinned: true,
              stale: false,
            },
          ],
        },
      ],
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <PendingMemoryDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    const singleCard = await screen.findByTestId("pending-memory-item-single-del");
    expect(within(singleCard).queryByTestId("pending-memory-summary-single-del")).toBeNull();
    expect(within(singleCard).queryByTestId("pending-memory-operation-head")).toBeNull();
    expect(within(singleCard).getAllByText("MEMORY.md")).toHaveLength(1);
    expect(within(singleCard).getAllByText("删除")).toHaveLength(1);

    const removeEntries = within(singleCard).getByTestId("pending-memory-diff-entries-remove");
    const listItems = within(removeEntries).getAllByRole("listitem");
    expect(listItems).toHaveLength(2);
    expect(listItems[0]?.textContent).toBe("用户偏好简体中文。");
    expect(listItems[1]?.textContent).toBe("默认使用 TypeScript。");
    expect(singleCard.textContent).not.toContain("§");

    const batchCard = screen.getByTestId("pending-memory-item-multi-batch");
    expect(within(batchCard).getByTestId("pending-memory-summary-multi-batch").textContent).toBe(
      "批量整理 2 条记忆",
    );
    expect(within(batchCard).getAllByTestId("pending-memory-operation-head")).toHaveLength(2);
    const batchOps = within(batchCard).getAllByTestId("pending-memory-operation");
    expect(within(batchOps[1]!).getByTestId("pending-memory-diff-remove").querySelector("mark")?.textContent).toBe(
      "Vim",
    );
    expect(within(batchOps[1]!).getByTestId("pending-memory-diff-add").querySelector("mark")?.textContent).toBe(
      "Neovim",
    );
    expect(batchCard.textContent).not.toContain("§");
  });

  it("approves and discards individual pending entries and refreshes queries", async () => {
    mockFetchJSON
      .mockResolvedValueOnce({ write_approval: true, items: SAMPLE_ITEMS })
      .mockResolvedValueOnce({ write_approval: true, items: [SAMPLE_ITEMS[1]] })
      .mockResolvedValueOnce({ write_approval: true, items: [] });

    mockPostJSON
      .mockResolvedValueOnce({
        ok: true,
        applied: 1,
        failed: [],
        warnings: [],
        remaining: 1,
      })
      .mockResolvedValueOnce({
        ok: true,
        discarded: 1,
        failed: [],
        warnings: [],
        remaining: 0,
      });

    const qc = createQueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    render(
      <QueryClientProvider client={qc}>
        <PendingMemoryDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    const first = await screen.findByTestId("pending-memory-item-a1b2c3d4");
    fireEvent.click(within(first).getByRole("button", { name: "批准写入" }));

    await waitFor(() => {
      expect(mockPostJSON).toHaveBeenCalledWith(
        "/api/memory/pending/a1b2c3d4/approve?profile=default",
        {},
        expect.anything(),
      );
    });
    expect(await screen.findByTestId("pending-memory-feedback")).toBeTruthy();
    expect(screen.getByTestId("pending-memory-feedback").textContent).toContain("已批准写入 1 条");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["memory"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["memory-pending-summary"] });

    // Second item remains; discard it now.
    const second = await screen.findByTestId("pending-memory-item-deadbeef");
    fireEvent.click(within(second).getByRole("button", { name: "丢弃" }));

    await waitFor(() => {
      expect(mockPostJSON).toHaveBeenCalledWith(
        "/api/memory/pending/deadbeef/discard?profile=default",
        {},
        expect.anything(),
      );
    });
    expect(await screen.findByTestId("pending-memory-empty")).toBeTruthy();
  });

  it("scopes batch approve/discard to current snapshot ids and displays partial stale failures & warnings", async () => {
    mockFetchJSON
      .mockResolvedValueOnce({ write_approval: true, items: SAMPLE_ITEMS })
      // After partial failure, stale item deadbeef remains preserved in the queue.
      .mockResolvedValueOnce({ write_approval: true, items: [SAMPLE_ITEMS[1]] });

    mockPostJSON.mockResolvedValueOnce({
      ok: false,
      applied: 1,
      failed: [{ id: "deadbeef", error: "Original entry changed on disk (stale)" }],
      warnings: ["a1b2c3d4: cron_warning: sync delayed"],
      remaining: 1,
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <PendingMemoryDialog open onOpenChange={() => {}} profile="work" />
      </QueryClientProvider>,
    );

    await screen.findByTestId("pending-memory-item-a1b2c3d4");
    fireEvent.click(screen.getByRole("button", { name: "全部批准（当前 2 条）" }));

    await waitFor(() => {
      expect(mockPostJSON).toHaveBeenCalledWith(
        "/api/memory/pending/all/approve?profile=work",
        { ids: ["a1b2c3d4", "deadbeef"] },
        expect.anything(),
      );
    });

    const failedList = await screen.findByTestId("pending-memory-failed-list");
    expect(failedList.textContent).toContain("#deadbeef");
    expect(failedList.textContent).toContain("Original entry changed on disk (stale)");

    const warningsList = screen.getByTestId("pending-memory-warnings-list");
    expect(warningsList.textContent).toContain("cron_warning: sync delayed");

    // Failed stale item stays visible in queue so it is not lost.
    expect(screen.getByTestId("pending-memory-item-deadbeef")).toBeTruthy();
  });

  it("scopes batch discard to snapshot ids", async () => {
    mockFetchJSON
      .mockResolvedValueOnce({ write_approval: true, items: SAMPLE_ITEMS })
      .mockResolvedValueOnce({ write_approval: true, items: [] });

    mockPostJSON.mockResolvedValueOnce({
      ok: true,
      discarded: 2,
      failed: [],
      warnings: [],
      remaining: 0,
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <PendingMemoryDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    await screen.findByTestId("pending-memory-item-a1b2c3d4");
    fireEvent.click(screen.getByRole("button", { name: "全部丢弃" }));

    await waitFor(() => {
      expect(mockPostJSON).toHaveBeenCalledWith(
        "/api/memory/pending/all/discard?profile=default",
        { ids: ["a1b2c3d4", "deadbeef"] },
        expect.anything(),
      );
    });
    expect(await screen.findByTestId("pending-memory-empty")).toBeTruthy();
  });

  it("degrades gracefully when older kernel (cn.13) returns HTTP 404", async () => {
    mockFetchJSON.mockRejectedValue(new Error("HTTP 404: Not Found"));

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <PendingMemoryDialog open onOpenChange={() => {}} />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("pending-memory-unsupported")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("PendingMemoryBanner", () => {
  afterEach(() => cleanup());

  it("hides silently when pendingCount is 0 and opens dialog when clicked", () => {
    const onOpen = vi.fn();
    const { rerender } = render(<PendingMemoryBanner pendingCount={0} onOpen={onOpen} />);
    expect(screen.queryByTestId("pending-memory-banner")).toBeNull();

    rerender(<PendingMemoryBanner pendingCount={3} onOpen={onOpen} />);
    expect(screen.getByTestId("pending-memory-banner").textContent).toContain("有 3 条记忆变更等待审批");
    fireEvent.click(screen.getByRole("button", { name: "待审记忆 (3)" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
