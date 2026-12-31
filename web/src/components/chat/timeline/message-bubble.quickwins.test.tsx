// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_MESSAGE_ACTION_CAPABILITIES, planTimelineMessageActions } from "@/lib/message-actions";
import type { ChatMessage } from "../chat-types";
import { MessageBubble } from "./message-bubble";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("MessageBubble P1-A quick wins", () => {
  it("clamps user bubbles exceeding 16 lines or 1,600 chars, stops event propagation on expand/collapse, and never breaks editing", () => {
    const parentClick = vi.fn();
    const parentDblClick = vi.fn();
    const longLines = Array.from({ length: 20 }, (_, i) => `用户日志第 ${i + 1} 行`).join("\n");
    const msg: ChatMessage = {
      id: "u-long",
      rowId: 1,
      role: "user",
      createdAt: 1,
      text: longLines,
    };

    const { container, rerender } = render(
      <MemoryRouter>
        <div onClick={parentClick} onDoubleClick={parentDblClick}>
          <MessageBubble message={msg} messageIndex={0} />
        </div>
      </MemoryRouter>,
    );

    expect(container.querySelector('[data-clamped="true"]')).not.toBeNull();
    const toggle = screen.getByTestId("user-bubble-clamp-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("展开全部");

    fireEvent.click(toggle);
    fireEvent.doubleClick(toggle);
    expect(parentClick).not.toHaveBeenCalled();
    expect(parentDblClick).not.toHaveBeenCalled();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("收起");
    expect(container.querySelector('[data-clamped="true"]')).toBeNull();

    // Entering inline edit replaces clamped view cleanly without losing text
    const plan = planTimelineMessageActions([msg], DEFAULT_MESSAGE_ACTION_CAPABILITIES).get(msg.id);
    rerender(
      <MemoryRouter>
        <MessageBubble
          message={msg}
          messageIndex={0}
          editing
          actionPlan={plan}
          actions={{
            capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
            onEditResend: vi.fn().mockResolvedValue(true),
          }}
        />
      </MemoryRouter>,
    );
    const editor = screen.getByRole("textbox", { name: "编辑消息内容" }) as HTMLTextAreaElement;
    expect(editor.value).toBe(longLines);
    expect(screen.queryByTestId("user-bubble-clamp-toggle")).toBeNull();
  });

  it("does not clamp short user bubbles (<= 16 lines and <= 1,600 chars)", () => {
    const msg: ChatMessage = {
      id: "u-short",
      role: "user",
      createdAt: 1,
      text: Array.from({ length: 16 }, (_, i) => `第 ${i + 1} 行`).join("\n"),
    };
    render(
      <MemoryRouter>
        <MessageBubble message={msg} messageIndex={0} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("user-bubble-clamp-toggle")).toBeNull();
  });

  it("protects dirty InlineUserEditBox drafts with 2.5s double-Esc and ignores IME Esc", () => {
    vi.useFakeTimers();
    const onCancelEdit = vi.fn();
    const msg: ChatMessage = { id: "u-edit", rowId: 2, role: "user", createdAt: 1, text: "原始提问" };
    const plan = planTimelineMessageActions([msg], DEFAULT_MESSAGE_ACTION_CAPABILITIES).get(msg.id);

    render(
      <MemoryRouter>
        <MessageBubble
          message={msg}
          messageIndex={0}
          editing
          actionPlan={plan}
          onCancelEdit={onCancelEdit}
          actions={{
            capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
            onEditResend: vi.fn().mockResolvedValue(true),
          }}
        />
      </MemoryRouter>,
    );

    const editor = screen.getByRole("textbox", { name: "编辑消息内容" }) as HTMLTextAreaElement;

    // Modify draft -> dirty
    fireEvent.change(editor, { target: { value: "改了一半的草稿" } });

    // IME composition Esc must be ignored
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: "Escape", keyCode: 229 });
    fireEvent.compositionEnd(editor);
    expect(onCancelEdit).not.toHaveBeenCalled();
    expect(screen.queryByTestId("inline-edit-esc-hint")).toBeNull();

    // 1st real Esc shows inline warning
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(onCancelEdit).not.toHaveBeenCalled();
    expect(screen.getByTestId("inline-edit-esc-hint").textContent).toBe("再次按 Esc 放弃修改");

    // 2nd Esc within 2.5s discards
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(onCancelEdit).toHaveBeenCalledWith("u-edit");
  });

  it("exits InlineUserEditBox immediately on first Esc when draft is unmodified", () => {
    const onCancelEdit = vi.fn();
    const msg: ChatMessage = { id: "u-clean", rowId: 3, role: "user", createdAt: 1, text: "未修改提问" };
    const plan = planTimelineMessageActions([msg], DEFAULT_MESSAGE_ACTION_CAPABILITIES).get(msg.id);

    render(
      <MemoryRouter>
        <MessageBubble
          message={msg}
          messageIndex={0}
          editing
          actionPlan={plan}
          onCancelEdit={onCancelEdit}
          actions={{
            capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES,
            onEditResend: vi.fn().mockResolvedValue(true),
          }}
        />
      </MemoryRouter>,
    );

    const editor = screen.getByRole("textbox", { name: "编辑消息内容" });
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(onCancelEdit).toHaveBeenCalledWith("u-clean");
  });

  it("renders rich-copy button for completed assistant messages, copies pure prose HTML with full-width spaces, and degrades cleanly on permission error", async () => {
    const written: Array<Record<string, Blob>> = [];
    const write = vi.fn(async (items: Array<{ data: Record<string, Blob> }>) => {
      for (const item of items) written.push(item.data);
    });
    class FakeClipboardItem {
      data: Record<string, Blob>;
      constructor(data: Record<string, Blob>) {
        this.data = data;
      }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { write },
    });

    const assistantDone: ChatMessage = {
      id: "a-done",
      role: "assistant",
      createdAt: 2,
      status: "complete",
      blocks: [
        { type: "reasoning", text: "内部思考不进富文本" },
        { type: "text", text: "　　公众号排版正文" },
      ],
    };
    const { rerender } = render(
      <MemoryRouter>
        <MessageBubble message={assistantDone} messageIndex={0} />
      </MemoryRouter>,
    );
    const richBtn = screen.getByTestId("message-rich-copy-btn");
    await act(async () => {
      fireEvent.click(richBtn);
      await Promise.resolve();
    });
    expect(write).toHaveBeenCalledTimes(1);
    const htmlBlob = await Promise.resolve(written[0]!["text/html"]!);
    const htmlText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ""));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(htmlBlob);
    });
    expect(htmlText).toContain("　　公众号排版正文");
    expect(htmlText).not.toContain("内部思考不进富文本");
    expect(richBtn.textContent).toBe("已复制富文本");

    // Permission denied degrades gracefully with visible hint
    write.mockRejectedValueOnce(Object.assign(new Error("denied"), { name: "NotAllowedError" }));
    await act(async () => {
      fireEvent.click(richBtn);
      await Promise.resolve();
    });
    expect(richBtn.textContent).toBe("富文本不可用");
    expect(screen.getByRole("status").textContent).toContain("权限");

    rerender(
      <MemoryRouter>
        <MessageBubble message={{ ...assistantDone, status: "streaming" }} messageIndex={0} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("message-rich-copy-btn")).toBeNull();

    rerender(
      <MemoryRouter>
        <MessageBubble message={{ id: "u1", role: "user", createdAt: 1, text: "用户消息" }} messageIndex={0} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("message-rich-copy-btn")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("P1-3 & P1-7: shows missingImages warning on RichCopyButton and clears Esc warning when saving a dirty edit fails", async () => {
    const write = vi.fn(async () => {});
    class FakeClipboardItem {
      data: Record<string, unknown>;
      constructor(data: Record<string, unknown>) { this.data = data; }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    const assistantWithBadImg: ChatMessage = {
      id: "a-missing-img",
      role: "assistant",
      createdAt: 2,
      status: "complete",
      blocks: [
        { type: "text", text: "　　正文保留" },
        { type: "image", image: { url: "data:image/svg+xml,<svg/>", alt: "矢量图" } },
      ],
    };
    const { unmount } = render(
      <MemoryRouter>
        <MessageBubble message={assistantWithBadImg} messageIndex={0} />
      </MemoryRouter>,
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("message-rich-copy-btn"));
      await Promise.resolve();
    });
    expect(screen.getByText("1 张图片未能内联")).toBeTruthy();
    unmount();

    const onEditResend = vi.fn().mockResolvedValue(false);
    const onCancelEdit = vi.fn();
    const userMsg: ChatMessage = { id: "u-save-fail", rowId: 4, role: "user", createdAt: 1, text: "旧提问" };
    const plan = planTimelineMessageActions([userMsg], DEFAULT_MESSAGE_ACTION_CAPABILITIES).get(userMsg.id);
    render(
      <MemoryRouter>
        <MessageBubble
          message={userMsg}
          messageIndex={0}
          editing
          actionPlan={plan}
          onCancelEdit={onCancelEdit}
          actions={{ capabilities: DEFAULT_MESSAGE_ACTION_CAPABILITIES, onEditResend }}
        />
      </MemoryRouter>,
    );
    const editor = screen.getByRole("textbox", { name: "编辑消息内容" });
    fireEvent.change(editor, { target: { value: "修改后待保存" } });
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.getByTestId("inline-edit-esc-hint").textContent).toBe("再次按 Esc 放弃修改");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存并重发" }));
      await Promise.resolve();
    });
    expect(onEditResend).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("inline-edit-esc-hint")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("collapses rich-copy inside .copyCluster by default, reveals on active/feedback states, keeps image-only always visible, and enforces CSS hover/touch/reduced-motion rules", async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => {});
    class FakeClipboardItem {
      data: Record<string, unknown>;
      constructor(data: Record<string, unknown>) { this.data = data; }
    }
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });

    const assistantTextMsg: ChatMessage = {
      id: "a-cluster",
      role: "assistant",
      createdAt: 2,
      status: "complete",
      blocks: [{ type: "text", text: "普通可复制的回复正文" }],
    };

    const { rerender } = render(
      <MemoryRouter>
        <MessageBubble message={assistantTextMsg} messageIndex={0} />
      </MemoryRouter>,
    );

    const cluster = screen.getByTestId("message-copy-cluster");
    const reveal = screen.getByTestId("message-rich-copy-reveal");
    const richBtn = screen.getByTestId("message-rich-copy-btn");
    expect(cluster.contains(reveal)).toBe(true);
    expect(reveal.contains(richBtn)).toBe(true);
    expect(reveal.getAttribute("data-active")).toBeNull();

    // 点击复制富文本后，反馈态期间保持 data-active="true"
    await act(async () => {
      fireEvent.click(richBtn);
      await Promise.resolve();
    });
    expect(richBtn.textContent).toBe("已复制富文本");
    expect(reveal.getAttribute("data-active")).toBe("true");

    // 反馈超时回落 idle 后，收起回默认态
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(richBtn.textContent).toBe("复制富文本");
    expect(reveal.getAttribute("data-active")).toBeNull();

    // 纯图片回复（无纯文本可复制）直接常显，不包裹在折叠容器中
    const imageOnlyMsg: ChatMessage = {
      id: "a-image-only",
      role: "assistant",
      createdAt: 3,
      status: "complete",
      blocks: [{ type: "image", image: { url: "data:image/png;base64,iVBORw0KGgo=", alt: "示例图" } }],
    };
    rerender(
      <MemoryRouter>
        <MessageBubble message={imageOnlyMsg} messageIndex={0} />
      </MemoryRouter>,
    );
    expect(screen.getByTestId("message-rich-copy-btn")).toBeTruthy();
    expect(screen.queryByTestId("message-copy-cluster")).toBeNull();
    expect(screen.queryByTestId("message-rich-copy-reveal")).toBeNull();

    // CSS 契约：默认收起零占位、悬停/聚焦/反馈态展开、无死区、触屏兜底与减动效尊重
    const css = fs.readFileSync(path.resolve(import.meta.dirname, "message-bubble.module.css"), "utf8");
    const clusterBlock = css.match(/\.copyCluster\s*\{[^}]*\}/)?.[0] ?? "";
    const revealBlock = css.match(/(?:^|\n)\.richCopyReveal\s*\{[^}]*\}/)?.[0] ?? "";
    expect(clusterBlock).toContain("display: inline-flex;");
    expect(clusterBlock).toContain("align-items: center;");
    expect(revealBlock).toContain("max-width: 0;");
    expect(revealBlock).toContain("padding-left: 0;");
    expect(revealBlock).toContain("opacity: 0;");
    expect(revealBlock).toContain("pointer-events: none;");
    expect(revealBlock).toContain("overflow: hidden;");
    expect(css).toContain(".copyCluster:hover .richCopyReveal");
    expect(css).toContain(".copyCluster:focus-within .richCopyReveal");
    expect(css).toContain('.richCopyReveal[data-active="true"]');
    // Specificity guard (P1-2): [data-active="true"] under hover/focus-within and @media (hover: none)
    // must outrank the 120px hover/focus rule so status notices ("2 张图片未能内联" / error) are never clipped.
    const hoverRuleIndex = css.indexOf(".copyCluster:hover .richCopyReveal,");
    const activeHoverIndex = css.indexOf('.copyCluster:hover .richCopyReveal[data-active="true"]');
    const activeFocusIndex = css.indexOf('.copyCluster:focus-within .richCopyReveal[data-active="true"]');
    expect(hoverRuleIndex).toBeGreaterThan(-1);
    expect(activeHoverIndex).toBeGreaterThan(hoverRuleIndex);
    expect(activeFocusIndex).toBeGreaterThan(hoverRuleIndex);
    const activeRuleBlock = css.slice(activeHoverIndex).match(/\{[^}]*\}/)?.[0] ?? "";
    expect(activeRuleBlock).toContain("max-width: 400px;");

    const touchBlock = css.match(/@media\s*\(hover:\s*none\)\s*\{[\s\S]*?\n\}/)?.[0] ?? "";
    expect(touchBlock).toContain(".copyCluster:hover .richCopyReveal");
    expect(touchBlock).toContain(".copyCluster:focus-within .richCopyReveal");
    expect(touchBlock).toContain("max-width: 400px;");
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.richCopyReveal/);
    vi.unstubAllGlobals();
  });
});
