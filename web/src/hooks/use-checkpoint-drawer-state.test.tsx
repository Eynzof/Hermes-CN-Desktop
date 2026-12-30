// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCheckpointDrawerState } from "./use-checkpoint-drawer-state";

function makeWrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { wrapper, invalidateSpy };
}

afterEach(cleanup);

describe("useCheckpointDrawerState.recycleGatewaySession", () => {
  it("closes stale idle gateway session and resumes persistent session to pick up checkpoints config", async () => {
    const closeSession = vi.fn().mockResolvedValue(undefined);
    const resumeSession = vi.fn().mockResolvedValue("gw-fresh");
    const { wrapper, invalidateSpy } = makeWrapper();

    const { result } = renderHook(
      () =>
        useCheckpointDrawerState({
          taskId: "20261227_000001_abc",
          restSessionId: "20261227_000001_abc",
          ownerProfile: "default",
          busy: false,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-stale"),
          closeSession,
          resumeSession,
        }),
      { wrapper },
    );

    const nextId = await result.current.recycleGatewaySession("gw-stale");
    expect(nextId).toBe("gw-fresh");
    expect(closeSession).toHaveBeenCalledWith("gw-stale");
    expect(resumeSession).toHaveBeenCalledWith("20261227_000001_abc", "default");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["session-messages"] });
  });

  it("returns null without closing when session is busy or lacks persistent id", async () => {
    const closeSession = vi.fn().mockResolvedValue(undefined);
    const resumeSession = vi.fn().mockResolvedValue("gw-fresh");
    const { wrapper } = makeWrapper();

    const { result } = renderHook(
      () =>
        useCheckpointDrawerState({
          taskId: "gw-stale",
          restSessionId: "20261227_000001_abc",
          ownerProfile: "default",
          busy: true,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-stale"),
          closeSession,
          resumeSession,
        }),
      { wrapper },
    );

    expect(await result.current.recycleGatewaySession("gw-stale")).toBeNull();
    expect(closeSession).not.toHaveBeenCalled();
    expect(resumeSession).not.toHaveBeenCalled();
  });

  it("H282b: invokes onBeforeOpen when opening or toggling open so PreviewRail and CheckpointDrawer stay mutually exclusive", () => {
    const onBeforeOpen = vi.fn();
    const { wrapper } = makeWrapper();

    const { result } = renderHook(
      () =>
        useCheckpointDrawerState({
          taskId: "20261227_000001_abc",
          restSessionId: "20261227_000001_abc",
          ownerProfile: "default",
          busy: false,
          ensureGatewaySession: vi.fn().mockResolvedValue("gw-1"),
          onBeforeOpen,
        }),
      { wrapper },
    );

    act(() => {
      result.current.toggle();
    });
    expect(result.current.isOpen).toBe(true);
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);

    // Toggling closed must NOT invoke onBeforeOpen
    act(() => {
      result.current.toggle();
    });
    expect(result.current.isOpen).toBe(false);
    expect(onBeforeOpen).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.open({ focusHash: "abc123" });
    });
    expect(result.current.isOpen).toBe(true);
    expect(onBeforeOpen).toHaveBeenCalledTimes(2);
  });
});
