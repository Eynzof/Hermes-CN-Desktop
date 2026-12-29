// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImSurfaceDock } from "./im-surface-dock";

afterEach(() => cleanup());

describe("ImSurfaceDock (live_im / detached / read_only surface modes)", () => {
  it("renders locked live_im mirror dock with Stop (when busy) and Fork-to-Desktop CTA", () => {
    const onStop = vi.fn();
    const onFork = vi.fn();
    render(
      <ImSurfaceDock
        mode="live_im"
        busy
        stopping={false}
        forking={false}
        forkUnsupported={false}
        forkError={null}
        onStop={onStop}
        onFork={onFork}
      />,
    );

    expect(screen.getByTestId("im-live-mirror-dock")).toBeTruthy();
    const stopBtn = screen.getByTestId("im-mirror-stop-btn");
    fireEvent.click(stopBtn);
    expect(onStop).toHaveBeenCalledTimes(1);

    const forkBtn = screen.getByTestId("im-fork-local-btn");
    fireEvent.click(forkBtn);
    expect(onFork).toHaveBeenCalledTimes(1);
  });

  it("hides fork CTA and shows upgrade hint when Core cn.16 does not support session.fork_local", () => {
    render(
      <ImSurfaceDock
        mode="live_im"
        busy={false}
        stopping={false}
        forking={false}
        forkUnsupported
        forkError={null}
        onStop={vi.fn()}
        onFork={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("im-fork-local-btn")).toBeNull();
    expect(screen.getByTestId("im-fork-unsupported-hint")).toBeTruthy();
  });

  it("renders unlocked detached banner and read_only banner", () => {
    const { rerender } = render(
      <ImSurfaceDock
        mode="detached"
        busy={false}
        stopping={false}
        forking={false}
        forkUnsupported={false}
        forkError={null}
        onStop={vi.fn()}
        onFork={vi.fn()}
      />,
    );
    expect(screen.getByTestId("im-detached-banner")).toBeTruthy();
    expect(screen.getByTestId("im-fork-local-btn")).toBeTruthy();

    rerender(
      <ImSurfaceDock
        mode="read_only"
        busy={false}
        stopping={false}
        forking={false}
        forkUnsupported={false}
        forkError={null}
        onStop={vi.fn()}
        onFork={vi.fn()}
      />,
    );
    expect(screen.getByTestId("im-readonly-dock")).toBeTruthy();
    expect(screen.queryByTestId("im-fork-local-btn")).toBeNull();
  });
});
