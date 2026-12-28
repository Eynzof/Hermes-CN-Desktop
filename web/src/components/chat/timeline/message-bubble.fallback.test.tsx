// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { hermesUIMessagesToChatMessages } from "@/components/chat/message-adapter";
import { reduceGatewayEvent } from "@/stores/chat-runtime/reducer";
import { createEmptyChatRuntime } from "@/stores/chat-runtime/types";
import { MessageBubble } from "./message-bubble";

afterEach(cleanup);

describe("H192 executed_route and fallback_from assistant bubble visibility", () => {
  it("propagates executed_route & fallback_from from message.start/complete through adapter into bubble badge and stats without altering primary route", () => {
    const primaryRoute = {
      model: "claude-sonnet-4-6",
      provider: "anthropic",
      source: "session_pick" as const,
      revision: 3,
      token: "rt1:11111111111111111111111111111111",
      pending: null,
      conflict: null,
    };

    let runtime = createEmptyChatRuntime(1000);
    runtime = reduceGatewayEvent(runtime, {
      type: "session.info",
      session_id: "s1",
      payload: { model: primaryRoute.model, provider: primaryRoute.provider, route: primaryRoute },
    }, 1001);
    runtime = reduceGatewayEvent(runtime, {
      type: "message.start",
      session_id: "s1",
      payload: {
        turn_id: "t1",
        executed_route: { model: "gpt-4o-mini", provider: "openrouter" },
        fallback_from: { model: "claude-sonnet-4-6", provider: "anthropic" },
      },
    }, 1002);
    runtime = reduceGatewayEvent(runtime, {
      type: "message.complete",
      session_id: "s1",
      payload: {
        turn_id: "t1",
        text: "Fallback answer delivered.",
        model: "gpt-4o-mini",
        executed_route: { model: "gpt-4o-mini", provider: "openrouter" },
        fallback_from: { model: "claude-sonnet-4-6", provider: "anthropic" },
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
      },
    }, 1003);

    // Primary session route stays on claude-sonnet-4-6 (fallback MUST NOT mutate Composer primary route).
    expect(runtime.route?.model).toBe("claude-sonnet-4-6");
    expect(runtime.route?.provider).toBe("anthropic");

    const chatMessages = hermesUIMessagesToChatMessages(runtime.messages);
    const assistant = chatMessages.find((m) => m.role === "assistant")!;
    expect(assistant.executedRoute).toEqual({ model: "gpt-4o-mini", provider: "openrouter" });
    expect(assistant.fallbackFrom).toEqual({ model: "claude-sonnet-4-6", provider: "anthropic" });

    render(
      <MemoryRouter>
        <MessageBubble message={assistant} messageIndex={0} />
      </MemoryRouter>,
    );

    // Fallback badge clearly identifies both executed model and fallback source.
    const badge = screen.getByTestId("message-fallback-badge");
    expect(badge.textContent).toContain("gpt-4o-mini");
    expect(badge.textContent).toContain("claude-sonnet-4-6");

    // Clicking stats trigger exposes actual executed route & primary fallback source rows.
    const statsTrigger = screen.getByRole("button", { name: "查看详细统计" });
    fireEvent.click(statsTrigger);
    expect(screen.getByText("实际执行")).toBeTruthy();
    expect(screen.getByText("降级来源")).toBeTruthy();
  });

  it("omits fallback badge when fallback_from is null or absent", () => {
    render(
      <MemoryRouter>
        <MessageBubble
          messageIndex={0}
          message={{
            id: "a-normal",
            role: "assistant",
            text: "Primary answer",
            status: "complete",
            createdAt: Date.now(),
            executedRoute: { model: "claude-sonnet-4-6", provider: "anthropic" },
            fallbackFrom: null,
          }}
        />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId("message-fallback-badge")).toBeNull();
  });
});
