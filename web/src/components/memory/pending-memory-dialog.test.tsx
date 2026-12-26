// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchJSON, postJSON } from "@/lib/transport";
import {
  PendingMemoryBanner,
  PendingMemoryDialog,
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

describe("splitHighlightedRange / splitHighlightedSpan", () => {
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
    expect(within(first).getAllByText("MEMORY.md").length).toBeGreaterThan(0);
    expect(within(first).getAllByText("修改").length).toBeGreaterThan(0);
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
    expect(within(second).getAllByText("USER.md").length).toBeGreaterThan(0);
    expect(within(second).getAllByText("新增").length).toBeGreaterThan(0);
    expect(within(second).getByText("对话写入")).toBeTruthy();
    expect(within(second).getByTestId("pending-memory-stale-deadbeef")).toBeTruthy();
    expect(within(second).getByTestId("pending-memory-unpinned-deadbeef")).toBeTruthy();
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
        "/api/memory/pending/a1b2c3d4/approve",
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
        "/api/memory/pending/deadbeef/discard",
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
        "/api/memory/pending/all/discard",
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
