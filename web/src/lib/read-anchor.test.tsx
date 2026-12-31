// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import { MessageTimeline } from "@/components/chat/message-timeline";
import { rememberSessionAlias } from "@/lib/session-map";
import { __resetDemoFlagForTests, setDemoModeSnapshotInternal } from "@/demo/flag";
import { __resetUiStoreForTests, flushDebouncedUiWrites } from "@/lib/ui-store";
import {
  __resetReadAnchorsForTests,
  buildReadAnchorKey,
  captureViewportReadAnchor,
  readSessionReadAnchor,
  recordUnreadVisit,
  resolveOpenPlacement,
  writeSessionReadAnchor,
} from "./read-anchor";

function makeMsg(
  id: string,
  role: ChatMessage["role"],
  createdAt: number,
  text = `message ${id}`,
): ChatMessage {
  return { id, role, createdAt, text, status: "complete" };
}

afterEach(() => {
  cleanup();
  __resetDemoFlagForTests();
  __resetReadAnchorsForTests();
  __resetUiStoreForTests();
  vi.restoreAllMocks();
});

describe("read-anchor persistence and open placement priority", () => {
  it("persists and restores per-session read anchors via ui-store across reloads", () => {
    const key = buildReadAnchorKey("work", "sess-1");
    expect(key).toBe("work:sess-1");

    const ok = writeSessionReadAnchor(key, {
      messageId: "m2",
      offsetPx: -36,
      wasAtBottom: false,
      lastReadMessageId: "m5",
    });
    expect(ok).toBe(true);
    flushDebouncedUiWrites();

    const loaded = readSessionReadAnchor(key);
    expect(loaded).toMatchObject({
      messageId: "m2",
      offsetPx: -36,
      wasAtBottom: false,
      lastReadMessageId: "m5",
    });
    expect(typeof loaded?.updatedAt).toBe("number");
  });

  it("prioritizes unread divider -> saved reading anchor -> bottom", () => {
    const messages = [
      makeMsg("m1", "user", 1_000),
      makeMsg("m2", "assistant", 2_000),
      makeMsg("m3", "user", 3_000),
      makeMsg("m4", "assistant", 4_000),
    ];

    // 1. Unread divider beats saved reading anchor when newer messages arrived after lastReadMessageId.
    const withUnread = resolveOpenPlacement(
      messages,
      {
        messageId: "m1",
        offsetPx: 10,
        wasAtBottom: false,
        lastReadMessageId: "m2",
        updatedAt: 2_500,
      },
      null,
    );
    expect(withUnread).toEqual({ kind: "unread-divider", messageId: "m3", index: 2 });

    // 2. When no unread messages exist (lastReadMessageId is latest), saved non-bottom anchor wins.
    const withSavedAnchor = resolveOpenPlacement(
      messages,
      {
        messageId: "m2",
        offsetPx: -24,
        wasAtBottom: false,
        lastReadMessageId: "m4",
        updatedAt: 4_500,
      },
      null,
    );
    expect(withSavedAnchor).toEqual({ kind: "anchor", messageId: "m2", offsetPx: -24, index: 1 });

    // 3. When user was at bottom with no new messages, land at bottom.
    const atBottom = resolveOpenPlacement(
      messages,
      {
        messageId: "m4",
        offsetPx: 0,
        wasAtBottom: true,
        lastReadMessageId: "m4",
        updatedAt: 4_500,
      },
      null,
    );
    expect(atBottom).toEqual({ kind: "bottom" });

    // 4. Unread visit with server last_read_at (even without local anchor) locates first unread message.
    const fromVisit = resolveOpenPlacement(messages, null, {
      lastReadAt: 2, // Unix seconds -> 2_000 ms
      recordedAt: 5_000,
    });
    expect(fromVisit).toEqual({ kind: "unread-divider", messageId: "m3", index: 2 });
  });

  it("keeps lastReadMessageId monotonic when scrolling back up to re-read older messages", () => {
    const messages = [
      makeMsg("m1", "user", 1_000),
      makeMsg("m2", "assistant", 2_000),
      makeMsg("m3", "user", 3_000),
      makeMsg("m4", "assistant", 4_000),
    ];

    const viewport = document.createElement("div");
    const content = document.createElement("div");
    viewport.appendChild(content);
    Object.defineProperty(viewport, "scrollHeight", { value: 2000 });
    Object.defineProperty(viewport, "clientHeight", { value: 500 });
    Object.defineProperty(viewport, "scrollTop", { value: 100 });
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 500,
      left: 0,
      right: 400,
      width: 400,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    messages.forEach((m, idx) => {
      const item = document.createElement("div");
      item.dataset.part = "timeline-item";
      item.dataset.messageId = m.id;
      vi.spyOn(item, "getBoundingClientRect").mockReturnValue({
        top: idx * 400 - 100,
        bottom: (idx + 1) * 400 - 100,
        left: 0,
        right: 400,
        width: 400,
        height: 400,
        x: 0,
        y: idx * 400 - 100,
        toJSON: () => ({}),
      } as DOMRect);
      content.appendChild(item);
    });

    // Previously already read through m4, now scrolled back up to m1.
    const captured = captureViewportReadAnchor(viewport, content, messages, "m4");
    expect(captured?.messageId).toBe("m1");
    expect(captured?.wasAtBottom).toBe(false);
    expect(captured?.lastReadMessageId).toBe("m4");
  });

  it("BLK-04 defense-in-depth: never persists demo-* session keys or anchors while Demo Mode is active/exiting", () => {
    const sampleAnchor = {
      messageId: "m1",
      offsetPx: 0,
      wasAtBottom: false,
      lastReadMessageId: "m2",
    };

    // 1. Even outside Demo Mode, a `demo-*` session key is refused.
    expect(writeSessionReadAnchor("default:demo-dev-feature", sampleAnchor, { immediate: true })).toBe(false);
    expect(readSessionReadAnchor("default:demo-dev-feature")).toBeNull();

    // 2. While Demo Mode is active, writes are refused.
    setDemoModeSnapshotInternal({ active: true });
    expect(writeSessionReadAnchor("default:live-session", sampleAnchor, { immediate: true })).toBe(false);
    expect(readSessionReadAnchor("default:live-session")).toBeNull();

    // 3. While Demo Mode is exiting (exiting=true or exitingTargetPath!=null), writes are refused.
    setDemoModeSnapshotInternal({ active: false, exiting: true, exitingTargetPath: "/" });
    expect(writeSessionReadAnchor("default:live-session", sampleAnchor, { immediate: true })).toBe(false);
    setDemoModeSnapshotInternal({ active: false, exiting: false, exitingTargetPath: "/" });
    expect(writeSessionReadAnchor("default:live-session", sampleAnchor, { immediate: true })).toBe(false);

    // 4. Once fully back in live mode, real session anchors persist normally.
    setDemoModeSnapshotInternal({ active: false, exiting: false, exitingTargetPath: null });
    expect(writeSessionReadAnchor("default:live-session", sampleAnchor, { immediate: true })).toBe(true);
    expect(readSessionReadAnchor("default:live-session")?.messageId).toBe("m1");
  });
});

describe("MessageTimeline unread divider and read anchor integration", () => {
  it("renders '以下为新消息' divider on reopen and dismisses it only when user scrolls to bottom or sends a message", () => {
    const key = buildReadAnchorKey("default", "s-unread");
    writeSessionReadAnchor(
      key,
      { messageId: "m2", offsetPx: 0, wasAtBottom: true, lastReadMessageId: "m2" },
      { immediate: true },
    );
    recordUnreadVisit(key, { lastReadAt: 2, activityStamp: 4 });

    const messages = [
      makeMsg("m1", "user", 1_000, "旧问题"),
      makeMsg("m2", "assistant", 2_000, "旧回答"),
      makeMsg("m3", "assistant", 4_000, "离线期间到达的新回答"),
    ];

    const { rerender } = render(
      <MemoryRouter>
        <MessageTimeline sessionId="s-unread" profile="default" messages={messages} />
      </MemoryRouter>,
    );

    const divider = screen.getByTestId("unread-divider");
    expect(divider.textContent).toContain("以下为新消息");

    // Divider stays visible during the visit even if re-rendered with same messages.
    rerender(
      <MemoryRouter>
        <MessageTimeline sessionId="s-unread" profile="default" messages={[...messages]} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("unread-divider")).toBeTruthy();

    // Explicitly sending a new user message clears the in-visit unread divider.
    rerender(
      <MemoryRouter>
        <MessageTimeline
          sessionId="s-unread"
          profile="default"
          messages={[...messages, makeMsg("m4", "user", 5_000, "继续追问")]}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("unread-divider")).toBeNull();
  });

  it("restores saved reading anchor position on reopen instead of jumping to bottom", () => {
    const key = buildReadAnchorKey("default", "s-anchor");
    writeSessionReadAnchor(
      key,
      { messageId: "m2", offsetPx: 20, wasAtBottom: false, lastReadMessageId: "m4" },
      { immediate: true },
    );

    const messages = [
      makeMsg("m1", "user", 1_000, "第 1 条"),
      makeMsg("m2", "assistant", 2_000, "第 2 条锚点消息"),
      makeMsg("m3", "user", 3_000, "第 3 条"),
      makeMsg("m4", "assistant", 4_000, "第 4 条"),
    ];

    const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        const id = this.dataset?.messageId;
        if (id === "m1") return 0;
        if (id === "m2") return 520;
        if (id === "m3") return 1040;
        if (id === "m4") return 1560;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 2000 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 600 : 0;
      },
    });

    try {
      const { container } = render(
        <MemoryRouter>
          <MessageTimeline sessionId="s-anchor" profile="default" messages={messages} />
        </MemoryRouter>,
      );
      const scroller = container.querySelector<HTMLElement>('[data-part="timeline-scroll"]')!;
      // Restored to m2.offsetTop (520) - offsetPx (20) = 500, NOT bottom (1400)!
      expect(scroller.scrollTop).toBe(500);
      expect(screen.queryByTestId("unread-divider")).toBeNull();

      // Scrolling down to bottom updates persisted anchor to wasAtBottom: true.
      scroller.scrollTop = 1400;
      act(() => {
        fireEvent.scroll(scroller);
      });
      flushDebouncedUiWrites();
      expect(readSessionReadAnchor(key)?.wasAtBottom).toBe(true);
    } finally {
      if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", origOffsetTop);
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    }
  });

  it("P0-2: preserves unread divider when native scroll fires right after programmatic placement clamped to maxTop", () => {
    const key = buildReadAnchorKey("default", "s-short-unread");
    writeSessionReadAnchor(
      key,
      { messageId: "m2", offsetPx: 0, wasAtBottom: true, lastReadMessageId: "m2" },
      { immediate: true },
    );
    recordUnreadVisit(key, { lastReadAt: 2, activityStamp: 4 });

    const messages = [
      makeMsg("m1", "user", 1_000, "旧问题"),
      makeMsg("m2", "assistant", 2_000, "旧回答"),
      makeMsg("m3", "assistant", 4_000, "一条短未读回复"),
    ];

    const origOffsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");

    Object.defineProperty(HTMLElement.prototype, "offsetTop", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "unread-divider" ? 420 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 900 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 600 : 0;
      },
    });

    try {
      const { container } = render(
        <MemoryRouter>
          <MessageTimeline sessionId="s-short-unread" profile="default" messages={messages} />
        </MemoryRouter>,
      );

      const scroller = container.querySelector<HTMLElement>('[data-part="timeline-scroll"]')!;
      // desiredTop = 420 - 48 = 372 clamped to maxTop = 300.
      expect(scroller.scrollTop).toBe(300);
      expect(screen.getByTestId("unread-divider")).toBeTruthy();

      // Browser dispatches async native `scroll` right after programmatic `el.scrollTop = 300`.
      act(() => {
        fireEvent.scroll(scroller);
      });
      // Unread divider MUST survive the programmatic placement scroll!
      expect(screen.getByTestId("unread-divider")).toBeTruthy();

      // Real user interaction (wheel + scroll at bottom) dismisses the divider.
      act(() => {
        fireEvent.wheel(scroller, { deltaY: 40 });
        fireEvent.scroll(scroller);
      });
      expect(screen.queryByTestId("unread-divider")).toBeNull();
    } finally {
      if (origOffsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", origOffsetTop);
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    }
  });

  it("P0-4: does not overwrite saved mid-history anchor with tail messages when TimelinePool deactivates", () => {
    const key = buildReadAnchorKey("default", "s-pool-trim");
    const messages = Array.from({ length: 36 }, (_, idx) =>
      makeMsg(`m${idx + 1}`, idx % 2 === 0 ? "user" : "assistant", (idx + 1) * 1_000, `消息 ${idx + 1}`),
    );
    // Start with saved anchor at m5 so the window expands to include m5.
    writeSessionReadAnchor(
      key,
      { messageId: "m5", offsetPx: 12, wasAtBottom: false, lastReadMessageId: "m36" },
      { immediate: true },
    );

    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 4000 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 600 : 0;
      },
    });

    try {
      const { rerender } = render(
        <MemoryRouter>
          <MessageTimeline sessionId="s-pool-trim" profile="default" messages={messages} windowInitialSize={10} active />
        </MemoryRouter>,
      );

      // Deactivating trims the DOM window to the tail on the same render; saved m5 anchor MUST NOT be clobbered!
      rerender(
        <MemoryRouter>
          <MessageTimeline sessionId="s-pool-trim" profile="default" messages={messages} windowInitialSize={10} active={false} />
        </MemoryRouter>,
      );
      flushDebouncedUiWrites();

      const savedAfterDeactivate = readSessionReadAnchor(key);
      expect(savedAfterDeactivate?.messageId).toBe("m5");
      expect(savedAfterDeactivate?.wasAtBottom).toBe(false);
    } finally {
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    }
  });

  it("P1-1 & P1-6: lands at bottom when stale saved anchor falls back, and normalizes gateway IDs to persistent session IDs", () => {
    rememberSessionAlias("gw-live-9", "sess-persist-9");
    expect(buildReadAnchorKey("work", "gw-live-9")).toBe("work:sess-persist-9");
    expect(buildReadAnchorKey("work", undefined, "work:gw-live-9")).toBe("work:sess-persist-9");

    const key = buildReadAnchorKey("default", "s-stale-anchor");
    // Saved anchor references a deleted message -> skipInitialPin is true, resolveOpenPlacement falls back to bottom.
    writeSessionReadAnchor(
      key,
      { messageId: "m-deleted", offsetPx: 0, wasAtBottom: false, lastReadMessageId: "m2" },
      { immediate: true },
    );

    const messages = [makeMsg("m1", "user", 1_000, "你好"), makeMsg("m2", "assistant", 2_000, "在的")];
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 1200 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset?.part === "timeline-scroll" ? 500 : 0;
      },
    });

    try {
      const { container } = render(
        <MemoryRouter>
          <MessageTimeline sessionId="s-stale-anchor" profile="default" messages={messages} />
        </MemoryRouter>,
      );
      const scroller = container.querySelector<HTMLElement>('[data-part="timeline-scroll"]')!;
      // Must explicitly land at bottom (700), NOT trapped at scrollTop = 0.
      expect(scroller.scrollTop).toBe(700);
    } finally {
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    }
  });

  it("defers scroll-anchor DOM scans during active scroll frames and avoids global ui-store broadcasts", async () => {
    const { subscribeUiStore } = await import("@/lib/ui-store");
    const key = buildReadAnchorKey("default", "s-hot-scroll");
    const messages = Array.from({ length: 40 }, (_, i) =>
      makeMsg(`m${i + 1}`, i % 2 === 0 ? "user" : "assistant", (i + 1) * 1_000, `消息 ${i + 1}`),
    );

    let globalNotifies = 0;
    const unsubGlobal = subscribeUiStore(() => {
      globalNotifies += 1;
    });

    const { container } = render(
      <MemoryRouter>
        <MessageTimeline sessionId="s-hot-scroll" profile="default" messages={messages} windowInitialSize={40} />
      </MemoryRouter>,
    );
    const scroller = container.querySelector<HTMLElement>('[data-part="timeline-scroll"]')!;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 4000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 600 });

    const gbcrSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    gbcrSpy.mockClear();
    globalNotifies = 0;

    // 20 rapid scroll ticks must NOT trigger per-frame full-DOM gBCR scans or global ui-store broadcasts.
    for (let i = 0; i < 20; i += 1) {
      scroller.scrollTop = 1200 - i * 40;
      act(() => {
        fireEvent.scroll(scroller);
      });
    }
    expect(gbcrSpy).not.toHaveBeenCalled();
    expect(globalNotifies).toBe(0);

    // Flushing persists the latest anchor without waking unrelated global subscribers.
    flushDebouncedUiWrites();
    expect(readSessionReadAnchor(key)).not.toBeNull();
    expect(globalNotifies).toBe(0);
    unsubGlobal();
  });
});
