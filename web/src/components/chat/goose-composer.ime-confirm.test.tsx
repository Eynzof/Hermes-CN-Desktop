// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GooseComposer } from "./goose-composer";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function openComposer() {
  const onSend = vi.fn();
  const view = render(<MemoryRouter><GooseComposer initial="今天天气" onSend={onSend} /></MemoryRouter>);
  const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "输入消息" });
  return { ...view, onSend, input, pressEnter: () => fireEvent.keyDown(input, { key: "Enter", keyCode: 13 }) };
}

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("输入法确认候选词的回车", () => {
  it("组字结束后同一轮里的普通回车不发送，下一轮的回车正常发送", async () => {
    const { input, onSend, pressEnter } = openComposer();
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input, { data: "天气" });
    pressEnter();
    await nextTask();
    expect(onSend).not.toHaveBeenCalled();
    expect(input.value).toBe("今天天气");

    pressEnter();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
  });

  it("结束后马上又开始组字时，上一次的延迟不会提前放行回车", async () => {
    const { input, onSend, pressEnter } = openComposer();
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    fireEvent.compositionStart(input);
    await nextTask();
    pressEnter();
    await nextTask();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("组件卸载时清掉还没到点的定时器", () => {
    const { input, unmount } = openComposer();
    const schedule = vi.spyOn(window, "setTimeout");
    const cancel = vi.spyOn(window, "clearTimeout");
    fireEvent.compositionStart(input);
    fireEvent.compositionEnd(input);
    const timer = schedule.mock.results.at(-1)?.value;
    expect(timer).toBeDefined();
    unmount();
    expect(cancel).toHaveBeenCalledWith(timer);
  });
});
