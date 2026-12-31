// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { ChatMessage } from "../chat-types";
import { PendingRoutePills } from "../goose-composer-attachments";
import { ProgressBlock } from "./message-blocks";
import { MessageBubble } from "./message-bubble";
import { formatInterruptSwitchButtonLabel, formatShortSwitchModelName } from "./retry-model-switch-button";

afterEach(() => {
  cleanup();
});

const activeRetryWait = {
  attempt: 1,
  maxAttempts: 3,
  retryInS: 20,
  retryAtMs: Date.now() + 20_000,
  canRetryNow: true,
  reasonLabel: "模型响应异常",
};

describe("Retry model switch UI controls (H319)", () => {
  it("formats short model names and truncates overly long ids cleanly", () => {
    expect(formatShortSwitchModelName("openai/gpt-5.4")).toBe("gpt-5.4");
    expect(formatInterruptSwitchButtonLabel("openai/gpt-5.4")).toBe("中断并改用 gpt-5.4");
    expect(formatInterruptSwitchButtonLabel("")).toBe("中断并改用新模型");

    const longModel = "accounts/fireworks/models/deepseek-v3p1-terminus-super-long-variant-name";
    const short = formatShortSwitchModelName(longModel);
    expect(short.length).toBeLessThanOrEqual(19);
    expect(short.endsWith("…")).toBe(true);
  });

  it("renders interrupt-and-switch button beside 立即重试 during retryWait and hides during normal streaming", () => {
    const onRetryNow = vi.fn();
    const onInterruptAndSwitch = vi.fn();

    const { rerender } = render(
      <ProgressBlock
        turnStartedAt={Date.now() - 5000}
        retryWait={activeRetryWait}
        onRetryNow={onRetryNow}
        retryModelSwitch={{
          pendingModel: "openai/gpt-5.4",
          switching: false,
          onInterruptAndSwitch,
        }}
      />,
    );

    expect(screen.getByRole("button", { name: "立即重试" })).toBeTruthy();
    const switchBtn = screen.getByTestId("retry-interrupt-switch-model-btn") as HTMLButtonElement;
    expect(switchBtn.type).toBe("button");
    expect(switchBtn.textContent).toBe("中断并改用 gpt-5.4");
    expect(switchBtn.disabled).toBe(false);
    fireEvent.click(switchBtn);
    expect(onInterruptAndSwitch).toHaveBeenCalledTimes(1);

    // Switching in flight -> disabled + busy copy.
    rerender(
      <ProgressBlock
        turnStartedAt={Date.now() - 5000}
        retryWait={activeRetryWait}
        onRetryNow={onRetryNow}
        retryModelSwitch={{
          pendingModel: "openai/gpt-5.4",
          switching: true,
          onInterruptAndSwitch,
        }}
      />,
    );
    const busyBtn = screen.getByTestId("retry-interrupt-switch-model-btn") as HTMLButtonElement;
    expect(busyBtn.disabled).toBe(true);
    expect(busyBtn.textContent).toBe("正在中断并切换…");

    // Normal streaming (no retryWait, not switching) -> hidden.
    rerender(
      <ProgressBlock
        turnStartedAt={Date.now() - 5000}
        retryModelSwitch={{
          pendingModel: "openai/gpt-5.4",
          switching: false,
          onInterruptAndSwitch,
        }}
      />,
    );
    expect(screen.queryByTestId("retry-interrupt-switch-model-btn")).toBeNull();
  });

  it("renders executable action button inside deferred-switch system notice only while retryModelSwitch is active", () => {
    const onInterruptAndSwitch = vi.fn();
    const noticeMessage: ChatMessage = {
      id: "sys-1",
      role: "system",
      createdAt: Date.now(),
      text: "这次回复结束后，将改用 openai/gpt-5.4。",
      noticeAction: {
        kind: "interrupt_and_switch_model",
        label: "中断并改用 gpt-5.4",
        model: "openai/gpt-5.4",
      },
    };

    const { rerender } = render(
      <MemoryRouter>
        <MessageBubble
          message={noticeMessage}
          messageIndex={0}
          retryModelSwitch={{
            pendingModel: "openai/gpt-5.4",
            switching: false,
            onInterruptAndSwitch,
          }}
        />
      </MemoryRouter>,
    );

    const noticeBtn = screen.getByTestId("notice-interrupt-switch-model-btn") as HTMLButtonElement;
    expect(noticeBtn.type).toBe("button");
    expect(noticeBtn.textContent).toBe("中断并改用 gpt-5.4");
    fireEvent.click(noticeBtn);
    expect(onInterruptAndSwitch).toHaveBeenCalledTimes(1);

    // After retryWait ends -> stale historical notice hides its interrupt CTA.
    rerender(
      <MemoryRouter>
        <MessageBubble message={noticeMessage} messageIndex={0} retryModelSwitch={undefined} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("notice-interrupt-switch-model-btn")).toBeNull();

    // P2-1: Superseded notice for another model stays hidden even while switching is in flight.
    rerender(
      <MemoryRouter>
        <MessageBubble
          message={noticeMessage}
          messageIndex={0}
          retryModelSwitch={{
            pendingModel: "anthropic/claude-opus",
            switching: true,
            onInterruptAndSwitch,
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("notice-interrupt-switch-model-btn")).toBeNull();
  });

  it("offers inline interrupt trigger on Composer pending route pill during retryWait", () => {
    const onInterruptAndSwitch = vi.fn();
    render(
      <PendingRoutePills
        pendingRoute={{ model: "gpt-5.4", provider: "openai", token: "t2", state: "queued" }}
        retryModelSwitch={{
          pendingModel: "gpt-5.4",
          switching: false,
          onInterruptAndSwitch,
        }}
      />,
    );

    const pillBtn = screen.getByTestId("composer-pending-route-interrupt") as HTMLButtonElement;
    expect(pillBtn.type).toBe("button");
    expect(pillBtn.textContent).toBe("立即中断切换");
    fireEvent.click(pillBtn);
    expect(onInterruptAndSwitch).toHaveBeenCalledTimes(1);
  });
});
