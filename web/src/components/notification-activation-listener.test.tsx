// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useParams } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationActivationPayload } from "@/lib/runtime";
import { NotificationActivationListener, notificationTarget } from "./notification-activation-listener";

function TaskPage() {
  const { id } = useParams();
  return <h1>会话 {id}</h1>;
}

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
});

describe("notificationTarget", () => {
  it("routes to the notified session", () => {
    expect(notificationTarget({ kind: "approval", sessionId: "20261206_101500_ab" })).toBe("/tasks/20261206_101500_ab");
    expect(notificationTarget({ kind: "complete", sessionId: "a/b c" })).toBe("/tasks/a%2Fb%20c");
  });

  it("opens the scheduled task its notification is about", () => {
    expect(notificationTarget({ kind: "cron", cronJob: "default:a7fe92254b68" })).toBe("/cron?job=default%3Aa7fe92254b68");
  });

  it("stays put without a session", () => {
    expect(notificationTarget({ kind: "test" })).toBeNull();
    expect(notificationTarget({ kind: "complete", sessionId: "  " })).toBeNull();
    expect(notificationTarget(null)).toBeNull();
  });
});

describe("NotificationActivationListener", () => {
  it("opens the session when its notification is clicked and unsubscribes on unmount", () => {
    let emit: ((payload: NotificationActivationPayload) => void) | undefined;
    const unlisten = vi.fn();
    window.hermesDesktop = {
      onNotificationActivated: vi.fn((handler: (payload: NotificationActivationPayload) => void) => {
        emit = handler;
        return unlisten;
      }),
    } as unknown as typeof window.hermesDesktop;

    const view = render(
      <MemoryRouter initialEntries={["/"]}>
        <NotificationActivationListener />
        <Routes>
          <Route path="/" element={<h1>首页</h1>} />
          <Route path="/tasks/:id" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByRole("heading").textContent).toBe("首页");

    act(() => emit?.({ kind: "test" }));
    expect(screen.getByRole("heading").textContent).toBe("首页");

    act(() => emit?.({ kind: "approval", sessionId: "s-42" }));
    expect(screen.getByRole("heading").textContent).toBe("会话 s-42");

    expect(window.hermesDesktop?.onNotificationActivated).toHaveBeenCalledOnce();
    view.unmount();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("does nothing outside the desktop shell", () => {
    expect(() =>
      render(
        <MemoryRouter>
          <NotificationActivationListener />
        </MemoryRouter>,
      ),
    ).not.toThrow();
  });
});
