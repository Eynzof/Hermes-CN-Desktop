// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useSessionPreviewPanel } from "./use-session-preview-panel";

afterEach(cleanup);
function mount(entry: string, id: string) {
  function Router({ children }: PropsWithChildren) {
    return <MemoryRouter initialEntries={[entry]}>{children}</MemoryRouter>;
  }
  return renderHook(({ profile, session }) => ({
    ...useSessionPreviewPanel(profile, session),
    url: useLocation().search,
    navigate: useNavigate(),
  }), { wrapper: Router, initialProps: { profile: "default", session: id } });
}

describe("conversation preview panel", () => {
  it("closes across reload and reentry, preserves other parameters and accepts a new explicit link", () => {
    const first = mount("/?tag=keep&panel=logs", "close-A");
    expect(first.result.current.panel).toBe("logs");
    act(() => first.result.current.select(null));
    expect(first.result.current.url).toBe("?tag=keep");
    expect(first.result.current.panel).toBeNull();
    first.unmount();
    const next = mount("/?tag=keep", "close-A");
    expect(next.result.current.panel).toBeNull();
    next.rerender({ profile: "default", session: "open-B" });
    act(() => next.result.current.select("review"));
    act(() => next.result.current.navigate("/"));
    next.rerender({ profile: "default", session: "close-A" });
    expect(next.result.current.panel).toBeNull();
    next.rerender({ profile: "default", session: "open-B" });
    expect(next.result.current.panel).toBe("review");
    act(() => next.result.current.navigate("/?panel=terminal"));
    expect(next.result.current.panel).toBe("terminal");
  });

  it("isolates the same session id between profiles and connections", () => {
    const view = mount("/?panel=files", "shared-id");
    act(() => view.result.current.navigate("/"));
    view.rerender({ profile: "other", session: "shared-id" });
    expect(view.result.current.panel).toBeNull();
    const original = window.__HERMES_RUNTIME__;
    try {
      window.__HERMES_RUNTIME__ = { ...original, connectionMode: "remote", dashboardApiBaseUrl: "https://example.test/path" };
      view.rerender({ profile: "default", session: "shared-id" });
      expect(view.result.current.panel).toBeNull();
    } finally {
      window.__HERMES_RUNTIME__ = original;
    }
    view.rerender({ profile: "default", session: "shared-id" });
    expect(view.result.current.panel).toBe("files");
  });
});
