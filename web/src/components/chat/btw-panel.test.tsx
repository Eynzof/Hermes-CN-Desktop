// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetBtwStoreForTests,
  bindBtwTaskIdAtom,
  btwBySessionKeyAtom,
  completeBtwQuestionAtom,
  parseBtwCompletionPayload,
  readBtwSessionState,
  startBtwQuestionAtom,
  type BtwItem,
} from "@/stores/btw";
import { BtwPanel } from "./btw-panel";
import { GooseComposer } from "./goose-composer";
import { useBtwSession } from "./btw-session";

const mockRequest = vi.fn();
const listeners = new Map<string, Set<(ev: { type: string; session_id?: string; payload?: unknown }) => void>>();

vi.mock("@/lib/gateway-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/gateway-client")>();
  return {
    ...actual,
    getGatewayClient: () => ({
      request: mockRequest,
      on: (type: string, cb: (ev: { type: string; session_id?: string; payload?: unknown }) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(cb);
        return () => listeners.get(type)?.delete(cb);
      },
    }),
  };
});

afterEach(() => {
  cleanup();
  mockRequest.mockReset();
  listeners.clear();
  __resetBtwStoreForTests();
});

describe("btw store & completion parsing", () => {
  it("parses error: prefix from Core btw.complete payloads into error state", () => {
    expect(parseBtwCompletionPayload("error: provider timeout")).toEqual({
      status: "error",
      answer: "",
      error: "provider timeout",
    });
    expect(parseBtwCompletionPayload("这是侧边回答")).toEqual({
      status: "complete",
      answer: "这是侧边回答",
    });
  });

  it("handles concurrent questions and early btw.complete arriving before task_id bind", () => {
    const store = createStore();
    store.set(startBtwQuestionAtom, { profile: "default", sessionId: "s1", id: "q1", question: "问题一" });
    store.set(startBtwQuestionAtom, { profile: "default", sessionId: "s1", id: "q2", question: "问题二" });

    // Early completion arrives before prompt.btw resolves task_id for q1.
    store.set(completeBtwQuestionAtom, { taskId: "btw_fast", text: "快速答案", question: "问题一" });
    store.set(bindBtwTaskIdAtom, { profile: "default", sessionId: "s1", id: "q1", taskId: "btw_fast" });
    store.set(bindBtwTaskIdAtom, { profile: "default", sessionId: "s1", id: "q2", taskId: "btw_slow" });

    const state = readBtwSessionState(store.get(btwBySessionKeyAtom), "default", ["s1"]);
    expect(state.items).toHaveLength(2);
    expect(state.items.find((i) => i.id === "q1")).toMatchObject({ status: "complete", answer: "快速答案" });
    expect(state.items.find((i) => i.id === "q2")).toMatchObject({ status: "loading" });

    store.set(completeBtwQuestionAtom, { taskId: "btw_slow", text: "慢速答案", question: "问题二" });
    const updated = readBtwSessionState(store.get(btwBySessionKeyAtom), "default", ["s1"]);
    expect(updated.items.find((i) => i.id === "q2")).toMatchObject({ status: "complete", answer: "慢速答案" });
  });
});

describe("useBtwSession & BtwPanel", () => {
  it("dispatches prompt.btw and updates from btw.complete events", async () => {
    const store = createStore();
    mockRequest.mockResolvedValueOnce({ task_id: "btw_abc123" });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MemoryRouter>
        <Provider store={store}>{children}</Provider>
      </MemoryRouter>
    );

    const { result } = renderHook(
      () =>
        useBtwSession({
          ownerProfile: "default",
          taskId: "sess-1",
          restSessionId: "sess-1",
          runtimeSessionId: "gw-1",
          chatMessages: [],
          ensureGatewaySession: async () => "gw-1",
          branchLiveSession: vi.fn(),
          createBranchSession: vi.fn(),
        }),
      { wrapper },
    );

    await act(async () => {
      await result.current.ask("这个锁为什么不会死锁？");
    });

    expect(mockRequest).toHaveBeenCalledWith("prompt.btw", {
      session_id: "gw-1",
      text: "这个锁为什么不会死锁？",
    });
    expect(result.current.items[0]).toMatchObject({
      taskId: "btw_abc123",
      status: "loading",
    });

    act(() => {
      for (const cb of listeners.get("btw.complete") ?? []) {
        cb({
          type: "btw.complete",
          session_id: "gw-1",
          payload: { task_id: "btw_abc123", text: "因为锁按固定顺序获取。", question: "这个锁为什么不会死锁？" },
        });
      }
    });

    expect(result.current.items[0]).toMatchObject({
      status: "complete",
      answer: "因为锁按固定顺序获取。",
    });
  });

  it("renders Copy, Dismiss, and 转为分叉对话 actions without stealing focus", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    const onDismiss = vi.fn();
    const onFork = vi.fn(async () => {});
    const item: BtwItem = {
      id: "item-1",
      taskId: "btw_1",
      question: "解释一下幂等键",
      answer: "幂等键确保**重发不重复执行**。",
      status: "complete",
      createdAt: Date.now(),
    };

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();

    render(
      <BtwPanel
        items={[item]}
        open
        onSetOpen={vi.fn()}
        onDismiss={onDismiss}
        onFork={onFork}
      />,
    );

    expect(document.activeElement).toBe(input);
    expect(screen.getByText("解释一下幂等键")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(item.answer));

    fireEvent.click(screen.getByRole("button", { name: "转为分叉对话" }));
    await waitFor(() => expect(onFork).toHaveBeenCalledWith(item));

    fireEvent.click(screen.getByRole("button", { name: "关闭此条侧边提问" }));
    expect(onDismiss).toHaveBeenCalledWith("item-1");
    input.remove();
  });

  it("exempts /btw <question> from loading slash block in GooseComposer", async () => {
    const onSend = vi.fn(async (_payload: unknown) => {});
    render(
      <MemoryRouter>
        <GooseComposer
          loading
          busySubmitMode="queue"
          submitShortcut="enter"
          onSend={onSend}
        />
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    // Plain /status is still blocked during loading
    fireEvent.change(textarea, { target: { value: "/status" } });
    expect(screen.getByText("请等这次回复结束后再发送这个指令。")).toBeTruthy();

    // /btw <question> is allowed during loading!
    fireEvent.change(textarea, { target: { value: "/btw 当前分支是什么" } });
    expect(screen.queryByText("请等这次回复结束后再发送这个指令。")).toBeNull();
    const submitBtn = screen.getByRole("button", { name: "侧边提问" }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(false);

    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    expect(onSend.mock.calls[0]?.[0]).toMatchObject({ text: "/btw 当前分支是什么" });
  });
});
