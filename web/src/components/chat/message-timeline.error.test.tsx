// @vitest-environment jsdom
import ReactDOMServer from "react-dom/server";
import { cleanup, fireEvent, render as rtlRender, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "jotai";

import { MessageTimeline } from "./message-timeline";
import type { ChatMessage } from "./chat-types";
import { __resetReadAnchorsForTests, writeSessionReadAnchor } from "@/lib/read-anchor";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime, setSessionErrorAtom } from "@/stores/chat";

afterEach(() => {
  cleanup();
  __resetReadAnchorsForTests();
  __resetUiStoreForTests();
  vi.restoreAllMocks();
});

const renderHtml = (messages: ChatMessage[], onRetryError?: () => void) =>
  ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter>
      <MessageTimeline messages={messages} onRetryError={onRetryError} />
    </MemoryRouter>,
  );

const errorNotice = (id: string, text: string, createdAt = 2_000): ChatMessage =>
  ({ id, role: "system", createdAt, text, error: true, status: "error" });

describe("P0-3 error card & H252 timeline error wiring", () => {
  it("shows an actionable Chinese summary and folds the original text under Collapsible 详情 (no native details)", () => {
    const messages: ChatMessage[] = [
      { id: "u1", role: "user", createdAt: 1_000, text: "你好" },
      errorNotice("e1", "Error code: 429 - Too Many Requests"),
    ];
    const html = renderHtml(messages, () => {});
    expect(html).toContain("请求太频繁，被模型服务限流了");
    expect(html).not.toContain("<details");
    expect(html).toContain("详情");
    expect(html).toMatch(/aria-expanded="false"/);
    expect(html).toMatch(/重试<\/button>/);

    // Interactive toggle expands Monoid <Collapsible> and reveals the raw detail text
    rtlRender(
      <MemoryRouter>
        <MessageTimeline messages={messages} onRetryError={vi.fn()} />
      </MemoryRouter>,
    );
    const detailBtn = screen.getByRole("button", { name: "详情" });
    expect(detailBtn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Error code: 429 - Too Many Requests")).toBeNull();
    fireEvent.click(detailBtn);
    expect(detailBtn.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Error code: 429 - Too Many Requests")).toBeTruthy();
    expect(document.querySelector('[data-collapsible="true"]')).toBeTruthy();
  });

  it("offers 重试 only on the latest error and settles historical non-retry CTAs", () => {
    const html = renderHtml([
      errorNotice("e1", "timeout", 1_000),
      { id: "u2", role: "user", createdAt: 1_500, text: "再来" },
      { id: "a2", role: "assistant", createdAt: 1_600, status: "complete", text: "好" },
    ], () => {});
    expect(html).not.toMatch(/重试<\/button>/);

    // Historical 401 before newer turns settles ALL actions (including 检查 API Key / 账号订阅)
    rtlRender(
      <MemoryRouter>
        <MessageTimeline
          messages={[
            errorNotice("e-old", "401 invalid_api_key", 1_000),
            { id: "u2", role: "user", createdAt: 1_500, text: "再来" },
            { id: "a2", role: "assistant", createdAt: 1_600, status: "complete", text: "好" },
          ]}
          onRetryError={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("模型服务拒绝了 API Key")).toBeTruthy();
    expect(screen.queryByTestId("error-notice-actions")).toBeNull();
    expect(screen.queryByRole("button", { name: "检查 API Key" })).toBeNull();
  });

  it("does not offer 重试 for configuration errors while keeping latest non-retry CTA visible", () => {
    const html = renderHtml([errorNotice("e1", "401 invalid_api_key")], () => {});
    expect(html).toContain("模型服务拒绝了 API Key");
    expect(html).not.toMatch(/重试<\/button>/);
    expect(html).toContain("检查 API Key");
  });

  it("folds consecutive identical errors into ×N, settles earlier distinct errors, and wires /compress", () => {
    const onRetryError = vi.fn();
    const onCompress = vi.fn();
    const day1 = new Date("2026-12-28T10:00:00Z").getTime();

    const { rerender } = rtlRender(
      <MemoryRouter>
        <MessageTimeline
          messages={[
            { id: "u1", role: "user", createdAt: day1, text: "跑一下" },
            errorNotice("e1", "429 Too Many Requests", day1 + 1_000),
            errorNotice("e2", "rate_limit exceeded", day1 + 2_000),
            errorNotice("e3", "429 quota exceeded", day1 + 3_000),
          ]}
          onRetryError={onRetryError}
          onCompress={onCompress}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("error-repeat-badge").textContent).toBe("×3");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetryError).toHaveBeenCalledTimes(1);

    // Appending a different tail error (context length) settles the previous ×3 run and wires onCompress on the tail
    rerender(
      <MemoryRouter>
        <MessageTimeline
          messages={[
            { id: "u1", role: "user", createdAt: day1, text: "跑一下" },
            errorNotice("e1", "429 Too Many Requests", day1 + 1_000),
            errorNotice("e2", "rate_limit exceeded", day1 + 2_000),
            errorNotice("e3", "429 quota exceeded", day1 + 3_000),
            errorNotice("e4", "This model's maximum context length is 128000 tokens", day1 + 4_000),
          ]}
          onRetryError={onRetryError}
          onCompress={onCompress}
        />
      </MemoryRouter>,
    );

    expect(screen.getByTestId("error-repeat-badge").textContent).toBe("×3");
    // Only the latest error keeps active action buttons
    expect(screen.getAllByTestId("error-notice-actions")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "压缩上下文 (/compress)" }));
    expect(onCompress).toHaveBeenCalledTimes(1);
  });

  it("coexists cleanly with NoticeGroup, UnreadDivider, dateSeparator, and PromptActions boundaries", () => {
    const day1 = new Date("2026-12-27T10:00:00Z").getTime();
    const day2 = new Date("2026-12-28T10:00:00Z").getTime();

    rtlRender(
      <MemoryRouter>
        <MessageTimeline
          unreadDividerMessageId="e-unread"
          messages={[
            { id: "n1", role: "system", createdAt: day1, text: "系统提示 1", status: "complete" },
            { id: "n2", role: "system", createdAt: day1 + 100, text: "系统提示 2", status: "complete" },
            { id: "n3", role: "system", createdAt: day1 + 200, text: "系统提示 3", status: "complete" },
            { id: "n4", role: "system", createdAt: day1 + 300, text: "系统提示 4", status: "complete" },
            errorNotice("e-day1", "429 Too Many Requests", day1 + 400),
            errorNotice("e-day2-a", "429 Too Many Requests", day2),
            errorNotice("e-unread", "429 Too Many Requests", day2 + 100),
            errorNotice("e-unread-2", "429 rate limit", day2 + 200),
          ]}
          onRetryError={vi.fn()}
        />
      </MemoryRouter>,
    );

    // Routine notices still group cleanly into H250 NoticeGroup
    expect(screen.getByTestId("notice-group")).toBeTruthy();
    // Day boundary separated e-day1 from e-day2-a; UnreadDivider separated e-day2-a from [e-unread, e-unread-2]
    expect(screen.getByTestId("unread-divider")).toBeTruthy();
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(3);
    // Only the post-unread pair folded into ×2 and kept the Retry action
    expect(screen.getByTestId("error-repeat-badge").textContent).toBe("×2");
    expect(screen.getAllByTestId("error-notice-actions")).toHaveLength(1);
  });

  it("P2-2: restores saved read anchor even when the anchored error ID was folded into a newer identical error", () => {
    __resetUiStoreForTests({});
    const day1 = new Date("2026-12-28T10:00:00Z").getTime();
    writeSessionReadAnchor(
      "default:s-anchor",
      {
        messageId: "e-folded-old",
        offsetPx: 0,
        wasAtBottom: false,
        lastReadMessageId: "e-folded-latest",
      },
      { immediate: true },
    );

    const protoGetRect = HTMLElement.prototype.getBoundingClientRect;
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.dataset?.part === "timeline-scroll") {
        return { top: 0, bottom: 400, left: 0, right: 600, width: 600, height: 400, x: 0, y: 0, toJSON() {} } as DOMRect;
      }
      if (this.dataset?.messageId === "e-folded-latest") {
        return { top: 320, bottom: 380, left: 0, right: 600, width: 600, height: 60, x: 0, y: 320, toJSON() {} } as DOMRect;
      }
      return protoGetRect.call(this);
    });
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset?.part === "timeline-scroll" ? 1200 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).dataset?.part === "timeline-scroll" ? 400 : 0;
      },
    });

    try {
      const { container } = rtlRender(
        <MemoryRouter>
          <MessageTimeline
            sessionId="s-anchor"
            profile="default"
            messages={[
              { id: "u1", role: "user", createdAt: day1, text: "首问" },
              errorNotice("e-folded-old", "429 Too Many Requests", day1 + 1_000),
              errorNotice("e-folded-latest", "429 rate limit", day1 + 2_000),
            ]}
          />
        </MemoryRouter>,
      );

      const foldedItem = container.querySelector<HTMLElement>('[data-message-id="e-folded-latest"]')!;
      expect(foldedItem.dataset.foldedIds).toBe("e-folded-old\0e-folded-latest");
      expect(screen.getByTestId("error-repeat-badge").textContent).toBe("×2");

      // Saved anchor targeting folded ID `e-folded-old` restores scrollTop to 320 (not stranded at 0!)
      const scrollEl = container.querySelector<HTMLElement>('[data-part="timeline-scroll"]')!;
      expect(scrollEl.scrollTop).toBe(320);
    } finally {
      if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    }
  });

  it("records a session error once, as a timeline card", () => {
    const store = createStore();
    store.set(chatRuntimeBySessionAtom, { s1: createEmptyChatRuntime(0) });
    store.set(setSessionErrorAtom, { sessionId: "s1", message: "boom" });
    const runtime = store.get(chatRuntimeBySessionAtom).s1!;
    expect(runtime.messages.filter((m) => m.role === "system" && m.status === "error")).toHaveLength(1);
    // 某次发送的失败由那条消息下的「未发送」呈现，不再追加错误卡。
    store.set(setSessionErrorAtom, { sessionId: "s1", message: "send failed", since: 5 });
    expect(store.get(chatRuntimeBySessionAtom).s1!.messages.filter((m) => m.role === "system")).toHaveLength(1);
  });
});
