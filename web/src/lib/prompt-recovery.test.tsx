// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "@/components/chat/message-timeline";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { promptNoticeKey, promptNoticesAtom, type SessionPromptNotice } from "@/stores/prompt-recovery";
import {
  classifyPromptNotice,
  dismissPromptNotice,
  isRejectedPromptReason,
  pullPromptNoticeToComposer,
} from "./prompt-recovery";

afterEach(cleanup);

function makeNotice(overrides: Partial<SessionPromptNotice> = {}): SessionPromptNotice {
  return {
    status: "unsent",
    reason: "连接已断开",
    messageId: "live-user-100",
    text: "请帮我重构登录流程",
    sessionId: "sess-1",
    profile: "default",
    check: vi.fn(),
    resend: vi.fn(),
    dismiss: vi.fn(),
    refreshAfterTurn: vi.fn(async () => {}),
    ...overrides,
  };
}

describe("prompt-recovery semantics", () => {
  it("distinguishes uncertain, rejected, failed, and busy notices", () => {
    const uncertain = classifyPromptNotice({ status: "uncertain", reason: "网络中断" });
    expect(uncertain).toMatchObject({
      semantics: "uncertain",
      showCheck: true,
      showResend: true,
      showEdit: false,
      showDismiss: false,
    });

    const rejected = classifyPromptNotice({ status: "unsent", reason: "文件不存在，无法附加" });
    expect(rejected).toMatchObject({
      semantics: "rejected",
      showCheck: false,
      showResend: false,
      showEdit: true,
      showDismiss: true,
    });

    const failed = classifyPromptNotice({ status: "unsent", reason: "网关超时" });
    expect(failed).toMatchObject({
      semantics: "failed",
      showCheck: false,
      showResend: true,
      resendLabel: "重试",
      showEdit: true,
      showDismiss: true,
    });

    const busy = classifyPromptNotice({ status: "checking", reason: "" });
    expect(busy.semantics).toBe("busy");
    expect(busy.busy).toBe(true);
  });

  it("detects non-retryable rejection reasons accurately", () => {
    expect(isRejectedPromptReason("参数无效 (-32602)")).toBe(true);
    expect(isRejectedPromptReason("当前会话已归档，只读不可发送")).toBe(true);
    expect(isRejectedPromptReason("权限不足: permission_denied")).toBe(true);
    expect(isRejectedPromptReason("连接已断开，请重试")).toBe(false);
    expect(isRejectedPromptReason("")).toBe(false);
  });

  it("dismissPromptNotice removes notice and unsent optimistic message bubbles", () => {
    const store = createStore();
    const notice = makeNotice({ messageId: "live-user-42" });
    store.set(promptNoticesAtom, {
      [promptNoticeKey("default", "sess-1", "live-user-42")]: notice,
    });
    store.set(chatRuntimeBySessionAtom, {
      "sess-1": {
        ...createEmptyChatRuntime(),
        streamStatus: "error",
        activeAssistantId: "live-assistant-42",
        messages: [
          { id: "live-user-42", sessionId: "sess-1", role: "user", status: "complete", createdAt: 1, parts: [{ type: "text", text: notice.text }] },
          { id: "live-assistant-42", sessionId: "sess-1", role: "assistant", status: "error", createdAt: 2, parts: [] },
        ],
      },
    });

    dismissPromptNotice(store, notice);
    expect(notice.dismiss).toHaveBeenCalledOnce();
    expect(Object.keys(store.get(promptNoticesAtom))).toHaveLength(0);
    expect(store.get(chatRuntimeBySessionAtom)["sess-1"]?.messages).toEqual([]);
    expect(store.get(chatRuntimeBySessionAtom)["sess-1"]?.streamStatus).toBe("idle");
  });

  it("pullPromptNoticeToComposer restores prompt text back to composer and clears the notice", () => {
    const store = createStore();
    const notice = makeNotice({ text: "把失败的消息拉回输入框" });
    store.set(promptNoticesAtom, {
      [promptNoticeKey("default", "sess-1", notice.messageId)]: notice,
    });
    const onPrefill = vi.fn();

    pullPromptNoticeToComposer(store, notice, onPrefill);
    expect(onPrefill).toHaveBeenCalledWith("把失败的消息拉回输入框");
    expect(Object.keys(store.get(promptNoticesAtom))).toHaveLength(0);
  });
});

describe("MessageTimeline PromptActions semantics", () => {
  it("shows only 检查状态 / 重新发送 for uncertain notices (hides edit & remove)", () => {
    const notice = makeNotice({ status: "uncertain", reason: "连接中断" });
    render(
      <MessageTimeline
        messages={[{ id: notice.messageId, role: "user", text: notice.text, createdAt: Date.now() }]}
        deliveryNotices={[notice]}
        onEditDeliveryNotice={vi.fn()}
        onDismissDeliveryNotice={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "检查状态" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "重新发送" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑修改" })).toBeNull();
    expect(screen.queryByRole("button", { name: "移除" })).toBeNull();
  });

  it("shows only 编辑修改 / 移除 for rejected notices (hides futile retry)", () => {
    const notice = makeNotice({ status: "unsent", reason: "参数无效：文件不存在" });
    const onEdit = vi.fn();
    const onDismiss = vi.fn();
    render(
      <MessageTimeline
        messages={[{ id: notice.messageId, role: "user", text: notice.text, createdAt: Date.now() }]}
        deliveryNotices={[notice]}
        onEditDeliveryNotice={onEdit}
        onDismissDeliveryNotice={onDismiss}
      />,
    );

    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重新发送" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑修改" }));
    expect(onEdit).toHaveBeenCalledWith(notice);
    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    expect(onDismiss).toHaveBeenCalledWith(notice);
  });

  it("shows 重试 / 编辑修改 / 移除 for transient failed notices", () => {
    const notice = makeNotice({ status: "unsent", reason: "网络超时" });
    const onEdit = vi.fn();
    render(
      <MessageTimeline
        messages={[{ id: notice.messageId, role: "user", text: notice.text, createdAt: Date.now() }]}
        deliveryNotices={[notice]}
        onEditDeliveryNotice={onEdit}
        onDismissDeliveryNotice={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(notice.resend).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "编辑修改" }));
    expect(onEdit).toHaveBeenCalledWith(notice);
    expect(screen.getByRole("button", { name: "移除" })).toBeTruthy();
  });
});
