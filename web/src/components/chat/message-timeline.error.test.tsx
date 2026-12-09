import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { createStore } from "jotai";

import { MessageTimeline } from "./message-timeline";
import type { ChatMessage } from "./chat-types";
import { chatRuntimeBySessionAtom, createEmptyChatRuntime, setSessionErrorAtom } from "@/stores/chat";

const render = (messages: ChatMessage[], onRetryError?: () => void) =>
  ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter>
      <MessageTimeline messages={messages} onRetryError={onRetryError} />
    </MemoryRouter>,
  );

const errorNotice = (id: string, text: string, createdAt = 2_000): ChatMessage =>
  ({ id, role: "system", createdAt, text, error: true, status: "error" });

describe("P0-3 error card", () => {
  it("shows an actionable Chinese summary and folds the original text under 详情", () => {
    const html = render([
      { id: "u1", role: "user", createdAt: 1_000, text: "你好" },
      errorNotice("e1", "Error code: 429 - Too Many Requests"),
    ], () => {});
    expect(html).toContain("请求太频繁，被模型服务限流了");
    expect(html).toMatch(/<details[^>]*><summary>详情<\/summary><pre>Error code: 429 - Too Many Requests<\/pre><\/details>/);
    expect(html).toMatch(/重试<\/button>/);
  });

  it("offers 重试 only on the latest error", () => {
    const html = render([
      errorNotice("e1", "timeout", 1_000),
      { id: "u2", role: "user", createdAt: 1_500, text: "再来" },
      { id: "a2", role: "assistant", createdAt: 1_600, status: "complete", text: "好" },
    ], () => {});
    expect(html).not.toMatch(/重试<\/button>/);
  });

  it("does not offer 重试 for configuration errors", () => {
    const html = render([errorNotice("e1", "401 invalid_api_key")], () => {});
    expect(html).toContain("模型服务拒绝了 API Key");
    expect(html).not.toMatch(/重试<\/button>/);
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
