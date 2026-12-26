// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "./message-timeline";
import type { ChatMessage } from "./chat-types";

afterEach(cleanup);

const sampleMessages: ChatMessage[] = [
  { id: "u1", role: "user", createdAt: 1, text: "检查 Hermes 认证流程" },
  { id: "a1", role: "assistant", createdAt: 2, status: "complete", text: "Hermes 使用 session token 验证请求，hermes 网关同时支持 WS。" },
];

describe("MessageTimeline FindBar integration", () => {
  it("highlights matches, steps with Enter / Shift+Enter, and clears marks on Esc", () => {
    const onCloseFind = vi.fn();
    const { container, rerender } = render(
      <MemoryRouter>
        <MessageTimeline messages={sampleMessages} findOpen onCloseFind={onCloseFind} />
      </MemoryRouter>,
    );

    const input = screen.getByRole("textbox", { name: "查找当前对话内容" });
    fireEvent.change(input, { target: { value: "hermes" } });

    expect(screen.getByRole("status").textContent).toBe("第 1 / 共 3 处");
    const marks = container.querySelectorAll('mark[data-find-match="true"]');
    expect(marks).toHaveLength(3);
    expect(marks[0]?.getAttribute("data-find-active")).toBe("true");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("status").textContent).toBe("第 2 / 共 3 处");
    expect(marks[1]?.getAttribute("data-find-active")).toBe("true");

    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(screen.getByRole("status").textContent).toBe("第 1 / 共 3 处");
    expect(marks[0]?.getAttribute("data-find-active")).toBe("true");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(onCloseFind).toHaveBeenCalledTimes(1);

    rerender(
      <MemoryRouter>
        <MessageTimeline messages={sampleMessages} findOpen={false} onCloseFind={onCloseFind} />
      </MemoryRouter>,
    );
    expect(container.querySelectorAll('mark[data-find-match="true"]')).toHaveLength(0);
  });

  it("shows 0 / 0 and disables nav buttons when query has no matches", () => {
    render(
      <MemoryRouter>
        <MessageTimeline messages={sampleMessages} findOpen onCloseFind={vi.fn()} />
      </MemoryRouter>,
    );

    const input = screen.getByRole("textbox", { name: "查找当前对话内容" });
    fireEvent.change(input, { target: { value: "不存在的词" } });

    expect(screen.getByRole("status").textContent).toBe("0 / 0");
    expect((screen.getByRole("button", { name: "下一处匹配" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "上一处匹配" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
