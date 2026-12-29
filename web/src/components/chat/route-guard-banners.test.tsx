// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RouteMismatchBanner } from "./route-guard-banners";

afterEach(cleanup);

describe("RouteMismatchBanner provider disambiguation", () => {
  const baseRoute = {
    model: "qwen",
    source: "session_pick" as const,
    revision: 2,
    token: "rt1:dddddddddddddddddddddddddddddddd",
    pending: null,
    conflict: null,
  };

  it("does not show switch-back or provider mismatch copy for equivalent bare and custom: ids", () => {
    render(
      <RouteMismatchBanner
        mismatch={{
          profile: "default",
          sessionId: "sess-1",
          expectedModel: "qwen",
          expectedProvider: "strata",
          actualRoute: { ...baseRoute, provider: "custom:strata" },
          draft: { text: "hello", attachments: [] },
          actionKind: "send",
          createdAt: 1,
        }}
        onSwitchAndSend={vi.fn()}
        onUseActualAndSend={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("route-mismatch-switch-btn")).toBeNull();
    expect(screen.getByTestId("route-mismatch-banner").textContent).not.toContain("custom:strata");
    expect(screen.getByTestId("route-mismatch-banner").textContent).not.toContain("(strata)");
  });

  it("keeps provider disambiguation and switch-back for built-in vs custom:<builtin>", () => {
    render(
      <RouteMismatchBanner
        mismatch={{
          profile: "default",
          sessionId: "sess-2",
          expectedModel: "qwen",
          expectedProvider: "stepfun",
          actualRoute: { ...baseRoute, provider: "custom:stepfun" },
          draft: { text: "hello", attachments: [] },
          actionKind: "send",
          createdAt: 2,
        }}
        onSwitchAndSend={vi.fn()}
        onUseActualAndSend={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "切换为 qwen (stepfun) 并发送" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "改用 qwen (custom:stepfun) 发送" })).toBeTruthy();
  });
});
