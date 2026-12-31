// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatRuntimeBySessionAtom } from "@/stores/chat";
import { __resetSessionRouteStoreForTests } from "@/stores/session-route";
import { useRouteMismatchRecovery } from "./use-route-mismatch-recovery";

afterEach(() => {
  __resetSessionRouteStoreForTests();
});

function createBaseArgs(overrides: Partial<Parameters<typeof useRouteMismatchRecovery>[0]> = {}) {
  return {
    ownerProfile: "default",
    taskId: "sess-1",
    restSessionId: "sess-1",
    runtimeSessionId: "gw-1",
    queueKey: null,
    enabledSkillNames: [],
    ensureGatewaySession: vi.fn(async () => "gw-1"),
    setSessionModel: vi.fn(async () => ({
      key: "model",
      value: "gpt-5.4",
      deferred: true,
      status: "deferred",
    })),
    confirmModel: vi.fn(async () => true),
    submitPayload: vi.fn(async () => {}),
    editSessionMessage: vi.fn(async () => ({})),
    regenerateSessionMessage: vi.fn(async () => ({})),
    getSessionUsage: vi.fn(async () => ({ context_used: 0, context_max: 128_000 }) as never),
    setSessionUsage: vi.fn(),
    onRestoreDraft: vi.fn(),
    onClearDraft: vi.fn(),
    ...overrides,
  };
}

describe("useRouteMismatchRecovery deferred model switch copy & retryWait action (H319)", () => {
  it("reports next-message wording instead of mid-reply wording when idle session returns deferred=true", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const args = createBaseArgs({ runtimeIsBusy: false, retryWaitActive: false });
    const { result } = renderHook(() => useRouteMismatchRecovery(args), { wrapper });

    await act(async () => {
      await result.current.onModelSelect({ model: "gpt-5.4", provider: "openai" });
    });

    const notice = store.get(chatRuntimeBySessionAtom)["gw-1"]?.messages.at(-1);
    const part = notice?.parts[0];
    expect(part).toMatchObject({
      type: "notice",
      level: "info",
      text: "已切换为 gpt-5.4，下一条消息生效。",
    });
    expect(notice?.metadata?.clientNoticeAction).toBeUndefined();
  });

  it("keeps end-of-reply wording without interrupt action during normal streaming", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const args = createBaseArgs({ runtimeIsBusy: true, retryWaitActive: false });
    const { result } = renderHook(() => useRouteMismatchRecovery(args), { wrapper });

    await act(async () => {
      await result.current.onModelSelect({ model: "gpt-5.4", provider: "openai" });
    });

    const notice = store.get(chatRuntimeBySessionAtom)["gw-1"]?.messages.at(-1);
    expect(notice?.parts[0]).toMatchObject({
      type: "notice",
      level: "info",
      text: "这次回复结束后，将改用 gpt-5.4。",
    });
    expect(notice?.metadata?.clientNoticeAction).toBeUndefined();
  });

  it("attaches interrupt_and_switch_model action when switching model during active retryWait", async () => {
    const store = createStore();
    const wrapper = ({ children }: { children: ReactNode }) => <Provider store={store}>{children}</Provider>;
    const args = createBaseArgs({ runtimeIsBusy: true, retryWaitActive: true });
    const { result } = renderHook(() => useRouteMismatchRecovery(args), { wrapper });

    await act(async () => {
      await result.current.onModelSelect({ model: "openai/gpt-5.4", provider: "openai" });
    });

    const notice = store.get(chatRuntimeBySessionAtom)["gw-1"]?.messages.at(-1);
    expect(notice?.parts[0]).toMatchObject({
      type: "notice",
      level: "info",
      text: "这次回复结束后，将改用 openai/gpt-5.4。",
    });
    expect(notice?.metadata?.clientNoticeAction).toMatchObject({
      kind: "interrupt_and_switch_model",
      model: "openai/gpt-5.4",
      label: expect.stringContaining("中断并改用"),
    });
  });
});
