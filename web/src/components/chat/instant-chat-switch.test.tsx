// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessagesResponse, SessionMessage } from "@hermes/protocol";
import type { ChatMessage } from "./chat-types";
import { MessageTimeline } from "./message-timeline";
import { TimelinePool, evictTimelinePoolEntry } from "./timeline-pool";
import { TIMELINE_POOL_HIDDEN_TRIM_SIZE, TIMELINE_WINDOW_INITIAL_SIZE } from "./timeline/timeline-window";
import { extractImagePartsFromUnknown } from "@/lib/message-images";
import { attachTurnStatsMetadata, messagesResponseToHermesUIMessages } from "./message-adapter";
import {
  SESSION_MESSAGES_LRU_LIMIT,
  canLoadOlderSessionMessages,
  fetchOlderSessionMessagesPage,
  fetchSessionMessagesTail,
  mergeOlderMessagesPage,
  prefetchSessionMessages,
  reconcileRefetchedTail,
  resetSessionMessagesPrefetchStateForTests,
  touchSessionMessagesLru,
} from "@/hooks/use-sessions";
import * as transport from "@/lib/transport";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSessionMessagesPrefetchStateForTests();
});

beforeEach(() => {
  resetSessionMessagesPrefetchStateForTests();
});

function makeStoredRows(sessionId: string, startId: number, count: number): SessionMessage[] {
  const rows: SessionMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    const id = startId + i;
    rows.push({
      id,
      session_id: sessionId,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `${sessionId} row ${id}`,
      timestamp: 1_700_000_000 + id,
    });
  }
  return rows;
}

function makeChatMessages(prefix: string, count: number): ChatMessage[] {
  const list: ChatMessage[] = [];
  for (let i = 0; i < count; i += 1) {
    list.push({
      id: `${prefix}-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      text: `${prefix} body ${i}`,
      createdAt: 1_700_000_000_000 + i * 1_000,
      status: "complete",
    });
  }
  return list;
}

describe("H124/H160 tail pagination, old-Core fallback, and prewarm", () => {
  it("requests tail-window parameters and merges older pages with zero duplicates", async () => {
    const page2 = makeStoredRows("s-long", 81, 40);
    const page1 = makeStoredRows("s-long", 41, 40);
    const page0 = makeStoredRows("s-long", 1, 40);

    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path.includes("before_cursor=cur-81")) {
        return {
          session_id: "s-long",
          messages: page1,
          pagination: {
            order: "latest",
            has_more: true,
            next_cursor: null,
            oldest_id: 41,
            total_count: 120,
          },
        } as MessagesResponse;
      }
      if (path.includes("before_id=41")) {
        return {
          session_id: "s-long",
          messages: page0,
          pagination: {
            order: "latest",
            has_more: false,
            next_cursor: null,
            oldest_id: 1,
            total_count: 120,
          },
        } as MessagesResponse;
      }
      return {
        session_id: "s-long",
        messages: page2,
        pagination: {
          order: "latest",
          has_more: true,
          next_cursor: "cur-81",
          oldest_id: 81,
          total_count: 120,
          turn_aligned: true,
        },
      } as MessagesResponse;
    });

    const tail = await fetchSessionMessagesTail("s-long", { profile: "default" });
    expect(fetchSpy.mock.calls[0]?.[0]).toContain("order=latest&tail=1&limit=40");
    expect(tail.messages).toHaveLength(40);
    expect(canLoadOlderSessionMessages(tail)).toBe(true);

    // Load older page via before_cursor.
    const afterPage1 = await fetchOlderSessionMessagesPage("s-long", tail, { profile: "default" });
    expect(afterPage1.messages).toHaveLength(80);
    expect(afterPage1.messages[0]?.id).toBe(41);
    expect(afterPage1.messages[79]?.id).toBe(120);
    expect(canLoadOlderSessionMessages(afterPage1)).toBe(true);

    // Load oldest page via before_id fallback when next_cursor is null.
    const afterPage0 = await fetchOlderSessionMessagesPage("s-long", afterPage1, { profile: "default" });
    expect(afterPage0.messages).toHaveLength(120);
    expect(afterPage0.messages.map((m) => m.id)).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
    expect(canLoadOlderSessionMessages(afterPage0)).toBe(false);

    // Deduplicates overlapping rows safely.
    const dupMerge = mergeOlderMessagesPage(afterPage0, {
      session_id: "s-long",
      messages: page0,
      pagination: { order: "latest", has_more: true, oldest_id: 1 },
    });
    expect(dupMerge.messages).toHaveLength(120);
    expect(dupMerge.pagination?.has_more).toBe(false);
  });

  it("preserves already-loaded older history when background tail refetch overlaps", () => {
    const existing: MessagesResponse = {
      session_id: "s-bg",
      messages: makeStoredRows("s-bg", 41, 80),
      pagination: { order: "latest", has_more: true, next_cursor: "cur-41", oldest_id: 41, total_count: 120 },
    };
    const freshTail: MessagesResponse = {
      session_id: "s-bg",
      messages: makeStoredRows("s-bg", 85, 40),
      pagination: { order: "latest", has_more: true, next_cursor: "cur-85", oldest_id: 85, total_count: 124 },
    };

    const reconciled = reconcileRefetchedTail(existing, freshTail);
    expect(reconciled.messages).toHaveLength(84);
    expect(reconciled.messages[0]?.id).toBe(41);
    expect(reconciled.messages[83]?.id).toBe(124);
    expect(reconciled.pagination?.next_cursor).toBe("cur-41");
    expect(reconciled.pagination?.oldest_id).toBe(41);

    // Also preserves older ui_messages prefix alongside raw messages when both carry ui_messages.
    const makeUi = (start: number, count: number) =>
      Array.from({ length: count }, (_, idx) => {
        const id = start + idx;
        return {
          id: `ui-${id}`,
          sessionId: "s-bg",
          role: (id % 2 === 0 ? "assistant" : "user") as "user" | "assistant",
          createdAt: 1_700_000_000 + id,
          status: "complete" as const,
          parts: [{ type: "text" as const, text: `ui body ${id}` }],
        };
      });
    const reconciledWithUi = reconcileRefetchedTail(
      { ...existing, ui_messages: makeUi(41, 80) },
      { ...freshTail, ui_messages: makeUi(85, 40) },
    );
    expect(reconciledWithUi.ui_messages).toHaveLength(84);
    expect(reconciledWithUi.ui_messages?.[0]?.id).toBe("ui-41");
    expect(reconciledWithUi.ui_messages?.[83]?.id).toBe("ui-124");
  });

  it("falls back safely on old Core full responses without pagination metadata", () => {
    const legacyFull: MessagesResponse = {
      session_id: "s-old-core",
      messages: makeStoredRows("s-old-core", 1, 120),
    };
    expect(canLoadOlderSessionMessages(legacyFull)).toBe(false);

    // Frontend still mounts only the trailing window (24 messages) initially.
    const chatMessages = makeChatMessages("legacy", 120);
    const { container, getByRole } = render(
      <MemoryRouter>
        <MessageTimeline messages={chatMessages} sessionKey="default:s-old-core" />
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(TIMELINE_WINDOW_INITIAL_SIZE);
    expect(getByRole("button", { name: /加载更早消息/ })).toBeTruthy();
  });

  it("throttles repeated hovers, supports immediate pointerDown prewarm, and enforces LRU cache eviction", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetchSpy = vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path.includes("/messages")) {
        return { session_id: "s-hover", messages: makeStoredRows("s-hover", 1, 4) } as MessagesResponse;
      }
      return { id: "s-hover", title: "Hover Chat" };
    });

    prefetchSessionMessages(qc, "default", "s-hover");
    // Second hover immediately within cooldown is throttled.
    prefetchSessionMessages(qc, "default", "s-hover");
    await waitFor(() => expect(qc.getQueryData(["session-messages", "default", "s-hover"])).toBeTruthy());
    const messageFetches = fetchSpy.mock.calls.filter((call) => String(call[0]).includes("/messages"));
    expect(messageFetches).toHaveLength(1);

    // Immediate pointerDown prewarm for a new session bypasses hover throttle.
    prefetchSessionMessages(qc, "work", "s-hover", { immediate: true });
    await waitFor(() => expect(qc.getQueryData(["session-messages", "work", "s-hover"])).toBeTruthy());

    // LRU evicts inactive entries beyond SESSION_MESSAGES_LRU_LIMIT.
    for (let i = 0; i < SESSION_MESSAGES_LRU_LIMIT + 4; i += 1) {
      const id = `lru-${i}`;
      qc.setQueryData(["session-messages", "default", id], { session_id: id, messages: [] });
      touchSessionMessagesLru(qc, "default", id);
    }
    expect(qc.getQueryData(["session-messages", "default", "lru-0"])).toBeUndefined();
    expect(qc.getQueryData(["session-messages", "default", `lru-${SESSION_MESSAGES_LRU_LIMIT + 3}`])).toBeTruthy();
  });
});

describe("H124/H160 Keep-Alive TimelinePool and server upward loading", () => {
  it("isolates equal session IDs across profiles, trims hidden panes, and caps pool size", () => {
    const defaultMsgs = makeChatMessages("default-s1", 30);
    const workMsgs = makeChatMessages("work-s1", 30);

    const { container, rerender } = render(
      <MemoryRouter>
        <TimelinePool
          activeKey="default:shared-id"
          layoutKey="standard"
          activeProps={{ messages: defaultMsgs }}
        />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="timeline-pool-slot"]')).toHaveLength(1);
    const defaultSlotBefore = container.querySelector('[data-pool-key="default:shared-id"]')!;
    expect(defaultSlotBefore.getAttribute("data-pool-active")).toBe("true");
    expect(defaultSlotBefore.querySelectorAll('[data-part="message-row"]').length).toBe(TIMELINE_WINDOW_INITIAL_SIZE);

    // Switch to same session ID in profile "work": zero cross-profile bleed.
    rerender(
      <MemoryRouter>
        <TimelinePool
          activeKey="work:shared-id"
          layoutKey="standard"
          activeProps={{ messages: workMsgs }}
        />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="timeline-pool-slot"]')).toHaveLength(2);
    const hiddenDefaultSlot = container.querySelector('[data-pool-key="default:shared-id"]')!;
    const activeWorkSlot = container.querySelector('[data-pool-key="work:shared-id"]')!;
    expect(hiddenDefaultSlot.getAttribute("data-pool-active")).toBe("false");
    expect(hiddenDefaultSlot.getAttribute("aria-hidden")).toBe("true");
    // Hidden pooled pane retains tail window without exceeding TIMELINE_POOL_HIDDEN_TRIM_SIZE.
    expect(hiddenDefaultSlot.querySelectorAll('[data-part="message-row"]').length).toBeLessThanOrEqual(
      TIMELINE_POOL_HIDDEN_TRIM_SIZE,
    );
    expect(activeWorkSlot.getAttribute("data-pool-active")).toBe("true");
    expect(activeWorkSlot.textContent).toContain("work-s1 body 29");
    expect(activeWorkSlot.textContent).not.toContain("default-s1 body 29");

    // Fill beyond maxEntries=4 and verify oldest inactive entry is evicted.
    for (const key of ["default:s2", "default:s3", "default:s4"]) {
      rerender(
        <MemoryRouter>
          <TimelinePool
            activeKey={key}
            layoutKey="standard"
            activeProps={{ messages: makeChatMessages(key, 6) }}
          />
        </MemoryRouter>,
      );
    }
    expect(container.querySelectorAll('[data-part="timeline-pool-slot"]')).toHaveLength(4);
    expect(container.querySelector('[data-pool-key="default:shared-id"]')).toBeNull();

    // Imperative eviction drops inactive slot immediately.
    evictTimelinePoolEntry("work:shared-id");
    rerender(
      <MemoryRouter>
        <TimelinePool
          activeKey="default:s4"
          layoutKey="standard"
          activeProps={{ messages: makeChatMessages("default:s4", 6) }}
        />
      </MemoryRouter>,
    );
    expect(container.querySelector('[data-pool-key="work:shared-id"]')).toBeNull();
  });

  it("locks inactive pooled slot width to last active pixel width and unlocks on reactivation", () => {
    const msgsA = makeChatMessages("lock-a", 4);
    const msgsB = makeChatMessages("lock-b", 4);
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("data-part") === "timeline-pool-slot") {
        return {
          x: 0,
          y: 0,
          left: 0,
          top: 0,
          right: 760,
          bottom: 600,
          width: 760,
          height: 600,
          toJSON: () => ({}),
        };
      }
      return { x: 0, y: 0, left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
    });

    try {
      const { container, rerender } = render(
        <MemoryRouter>
          <TimelinePool activeKey="default:lock-a" layoutKey="standard" activeProps={{ messages: msgsA }} />
        </MemoryRouter>,
      );

      const slotA = container.querySelector('[data-pool-key="default:lock-a"]') as HTMLElement;
      expect(slotA.style.width).toBe("");

      // Switch to B: A becomes inactive and locks to 760px
      rerender(
        <MemoryRouter>
          <TimelinePool activeKey="default:lock-b" layoutKey="standard" activeProps={{ messages: msgsB }} />
        </MemoryRouter>,
      );
      expect(slotA.getAttribute("data-pool-active")).toBe("false");
      expect(slotA.style.width).toBe("760px");

      // Switch back to A: A unlocks width to resume fluid resizing
      rerender(
        <MemoryRouter>
          <TimelinePool activeKey="default:lock-a" layoutKey="standard" activeProps={{ messages: msgsA }} />
        </MemoryRouter>,
      );
      expect(slotA.getAttribute("data-pool-active")).toBe("true");
      expect(slotA.style.width).toBe("");
    } finally {
      rectSpy.mockRestore();
    }
  });

  it("anchors to trailing window when cold session transitions from empty loading state to 120 messages", () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <MessageTimeline messages={[]} sessionKey="default:cold-120" loading />
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(0);

    // Cold fetch resolves with 120 messages (old Core full response).
    rerender(
      <MemoryRouter>
        <MessageTimeline messages={makeChatMessages("cold", 120)} sessionKey="default:cold-120" loading={false} />
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(TIMELINE_WINDOW_INITIAL_SIZE);
    expect(container.textContent).toContain("cold body 119");
    expect(container.textContent).not.toContain("cold body 0");
  });

  it("uses the shared pill token, enabled hover and visible keyboard focus for earlier history", () => {
    const timelineCss = readFileSync(join(__dirname, "message-timeline.module.css"), "utf8");
    expect(timelineCss).toMatch(/\.loadEarlierButton\s*\{[^}]*border-radius:\s*var\(--h-radius-pill\)/);
    expect(timelineCss).toMatch(/\.loadEarlierButton:disabled\s*\{[^}]*cursor:\s*default/);
    expect(timelineCss).toContain(".loadEarlierButton:hover:not(:disabled)");
    expect(timelineCss).toMatch(/\.loadEarlierButton:focus-visible\s*\{[^}]*box-shadow:/);
  });

  it("disables earlier history during loading and offers an explicit retry after failure", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(false).mockResolvedValue(true);
    const messages = makeChatMessages("older", 5);
    const timeline = (loading: boolean) => (
      <MemoryRouter>
        <MessageTimeline messages={messages} sessionKey="default:older" hasMoreOlderFromServer
          isLoadingOlderFromServer={loading} onLoadOlderFromServer={load} />
      </MemoryRouter>
    );
    const { getByRole, getByText, queryByText, rerender } = render(timeline(true));
    const disabled = getByRole("button", { name: /正在加载更早历史/ }) as HTMLButtonElement;
    expect(disabled.disabled).toBe(true);
    fireEvent.click(disabled);
    expect(load).not.toHaveBeenCalled();
    rerender(timeline(false));
    fireEvent.click(getByRole("button", { name: "加载更早历史" }));
    await waitFor(() => expect(getByText("更早历史加载失败")).toBeTruthy());
    fireEvent.click(getByRole("button", { name: "重试加载更早历史" }));
    await waitFor(() => expect(getByText("更早历史加载失败")).toBeTruthy());
    fireEvent.click(getByRole("button", { name: "重试加载更早历史" }));
    await waitFor(() => expect(queryByText("更早历史加载失败")).toBeNull());
    expect(load).toHaveBeenCalledTimes(3);
  });

  it("loads older server pages cleanly when local window reaches start without resetting window", async () => {
    const initial = makeChatMessages("srv", 10);
    const onLoadOlder = vi.fn().mockResolvedValue(true);

    const { container, getByRole, rerender } = render(
      <MemoryRouter>
        <MessageTimeline
          messages={initial}
          sessionKey="default:srv"
          windowInitialSize={24}
          hasMoreOlderFromServer
          onLoadOlderFromServer={onLoadOlder}
        />
      </MemoryRouter>,
    );

    const btn = getByRole("button", { name: "加载更早历史" });
    fireEvent.click(btn);
    expect(onLoadOlder).toHaveBeenCalledTimes(1);

    // Prepend 10 older messages from server while keeping same sessionKey.
    const prepended = [...makeChatMessages("srv-old", 10), ...initial];
    rerender(
      <MemoryRouter>
        <MessageTimeline
          messages={prepended}
          sessionKey="default:srv"
          windowInitialSize={24}
          hasMoreOlderFromServer={false}
          onLoadOlderFromServer={onLoadOlder}
        />
      </MemoryRouter>,
    );

    expect(container.querySelectorAll('[data-part="message-row"]').length).toBe(20);
    expect(container.textContent).toContain("srv-old body 0");
    expect(container.textContent).toContain("srv body 9");
  });
});

describe("H124/H160 linear-time image extraction and adapter memoization", () => {
  it("avoids quadratic regex backtracking on 12,000-char unbroken strings while preserving image extraction", () => {
    const unbroken = "A".repeat(12_000);
    const t0 = performance.now();
    expect(extractImagePartsFromUnknown(unbroken)).toEqual([]);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(25);

    const mixed = "Check https://example.com/chart.png and ![shot](/Users/demo/screen.png)";
    const extracted = extractImagePartsFromUnknown(mixed);
    expect(extracted.map((p) => p.url)).toContain("https://example.com/chart.png");
    expect(extracted.map((p) => p.url)).toContain("/Users/demo/screen.png");
  });

  it("memoizes messagesResponseToHermesUIMessages and attachTurnStatsMetadata by reference", () => {
    const resp: MessagesResponse = {
      session_id: "s-memo",
      messages: makeStoredRows("s-memo", 1, 10),
    };
    const first = messagesResponseToHermesUIMessages(resp);
    const second = messagesResponseToHermesUIMessages(resp);
    expect(second).toBe(first);

    const stats = [
      {
        id: "stat-1",
        sessionId: "s-memo",
        turnIndex: 1,
        ttftMs: 120,
        durationMs: 450,
        tokensInput: 100,
        tokensOutput: 50,
      },
    ];
    const attached1 = attachTurnStatsMetadata(first, stats);
    const attached2 = attachTurnStatsMetadata(first, stats);
    expect(attached2).toBe(attached1);
  });
});
