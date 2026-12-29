// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageTimeline } from "@/components/chat/message-timeline";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime } from "@/stores/chat";
import { promptNoticeKey, promptNoticesAtom, type SessionPromptNotice } from "@/stores/prompt-recovery";
import { GatewayRpcError } from "./gateway-client";
import { submitRecoverablePrompt, type PromptNotice } from "./prompt-delivery";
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

  it("P1-2: treats ECONNREFUSED / connection refused as retryable failed and honors structured rejected flag", () => {
    expect(isRejectedPromptReason("参数无效 (-32602)")).toBe(true);
    expect(isRejectedPromptReason("当前会话已归档，只读不可发送")).toBe(true);
    expect(isRejectedPromptReason("权限不足: permission_denied")).toBe(true);
    expect(isRejectedPromptReason("连接已断开，请重试")).toBe(false);
    expect(isRejectedPromptReason("connect ECONNREFUSED 127.0.0.1:8765")).toBe(false);
    expect(isRejectedPromptReason("connection refused")).toBe(false);
    expect(isRejectedPromptReason("连接被拒绝，网关可能正在重启")).toBe(false);
    expect(isRejectedPromptReason("")).toBe(false);

    expect(classifyPromptNotice({ status: "unsent", reason: "连接被拒绝" })).toMatchObject({
      semantics: "failed",
      showResend: true,
    });
    expect(classifyPromptNotice({ status: "unsent", reason: "任意文案", rejected: true })).toMatchObject({
      semantics: "rejected",
      showResend: false,
      showEdit: true,
    });
    expect(classifyPromptNotice({ status: "unsent", reason: "参数无效", rejected: false })).toMatchObject({
      semantics: "failed",
      showResend: true,
    });
  });

  it("P1-2: submitRecoverablePrompt propagates structured rejected=true on RPC -32602 and rejected=false on ECONNREFUSED", async () => {
    const notices: Array<PromptNotice | null> = [];
    submitRecoverablePrompt({
      send: async () => { throw new GatewayRpcError(-32602, "invalid params"); },
      wasDelivered: async () => false,
      show: (n) => notices.push(n),
      failed: vi.fn(),
      recovered: vi.fn(),
    });
    await vi.waitFor(() => expect(notices.at(-1)?.status).toBe("unsent"));
    expect(notices.at(-1)?.rejected).toBe(true);
    expect(classifyPromptNotice(notices.at(-1)!).semantics).toBe("rejected");

    const netNotices: Array<PromptNotice | null> = [];
    submitRecoverablePrompt({
      send: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:8765"); },
      wasDelivered: async () => false,
      show: (n) => netNotices.push(n),
      failed: vi.fn(),
      recovered: vi.fn(),
    });
    await vi.waitFor(() => expect(netNotices.at(-1)?.status).toBe("unsent"));
    expect(netNotices.at(-1)?.rejected).toBe(false);
    expect(classifyPromptNotice(netNotices.at(-1)!).semantics).toBe("failed");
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

  it("P1-3: pullPromptNoticeToComposer restores prompt text and merges with any non-empty live draft instead of overwriting", () => {
    const store = createStore();
    const notice = makeNotice({ text: "把失败的消息拉回输入框" });
    store.set(promptNoticesAtom, {
      [promptNoticeKey("default", "sess-1", notice.messageId)]: notice,
    });
    const onPrefill = vi.fn();

    pullPromptNoticeToComposer(store, notice, onPrefill, () => "我刚写的新草稿");
    expect(onPrefill).toHaveBeenCalledWith("我刚写的新草稿\n\n把失败的消息拉回输入框");
    expect(Object.keys(store.get(promptNoticesAtom))).toHaveLength(0);

    // Identical or empty draft does not duplicate text
    const notice2 = makeNotice({ messageId: "live-user-101", text: "相同草稿" });
    store.set(promptNoticesAtom, { [promptNoticeKey("default", "sess-1", notice2.messageId)]: notice2 });
    const onPrefill2 = vi.fn();
    pullPromptNoticeToComposer(store, notice2, onPrefill2, () => "相同草稿");
    expect(onPrefill2).toHaveBeenCalledWith("相同草稿");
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
