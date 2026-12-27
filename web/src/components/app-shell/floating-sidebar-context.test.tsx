// @vitest-environment jsdom
import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appSidebarVisibleAtom } from "@/stores/ui";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  FLOATING_SIDEBAR_CLOSE_DELAY_MS,
  FloatingSidebarProvider,
  useFloatingSidebar,
  useFloatingSidebarLock,
} from "./floating-sidebar-context";

function Harness({ lockActive = false }: { lockActive?: boolean }) {
  const zoneRef = useRef<HTMLDivElement | null>(null);
  return (
    <FloatingSidebarProvider zoneRef={zoneRef}>
      <HarnessInner zoneRef={zoneRef} lockActive={lockActive} />
    </FloatingSidebarProvider>
  );
}

function HarnessInner({
  zoneRef,
  lockActive,
}: {
  zoneRef: React.RefObject<HTMLDivElement | null>;
  lockActive: boolean;
}) {
  const {
    pinned,
    floatingOpen,
    paneVisible,
    togglePinned,
    handleZoneMouseEnter,
    handleZoneMouseLeave,
  } = useFloatingSidebar();

  useFloatingSidebarLock("test-popover", lockActive);

  return (
    <div
      ref={zoneRef}
      data-testid="zone"
      data-pinned={String(pinned)}
      data-floating-open={String(floatingOpen)}
      data-pane-visible={String(paneVisible)}
      onMouseEnter={handleZoneMouseEnter}
      onMouseLeave={handleZoneMouseLeave}
    >
      <button
        type="button"
        data-testid="toggle-pin"
        onClick={() => togglePinned({ keepOpenOnUnpin: true })}
      >
        Toggle
      </button>
    </div>
  );
}

describe("FloatingSidebarProvider", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetUiStoreForTests();
    getDefaultStore().set(appSidebarVisibleAtom, true);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __resetUiStoreForTests();
    getDefaultStore().set(appSidebarVisibleAtom, true);
  });

  it("toggles between docked and floating card mode and collapses 200ms after mouse leave", () => {
    render(<Harness />);
    const zone = screen.getByTestId("zone");

    expect(zone.getAttribute("data-pinned")).toBe("true");
    expect(zone.getAttribute("data-pane-visible")).toBe("true");

    // Hover in, then click toggle to unpin -> becomes floating card while cursor stays inside.
    fireEvent.mouseEnter(zone);
    fireEvent.click(screen.getByTestId("toggle-pin"));
    expect(zone.getAttribute("data-pinned")).toBe("false");
    expect(zone.getAttribute("data-floating-open")).toBe("true");

    // Leave zone -> stays open before debounce expires, collapses after 200ms.
    fireEvent.mouseLeave(zone);
    act(() => {
      vi.advanceTimersByTime(FLOATING_SIDEBAR_CLOSE_DELAY_MS - 50);
    });
    expect(zone.getAttribute("data-floating-open")).toBe("true");

    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(zone.getAttribute("data-floating-open")).toBe("false");
    expect(zone.getAttribute("data-pane-visible")).toBe("false");

    // Re-enter zone -> floating card pops back open immediately.
    fireEvent.mouseEnter(zone);
    expect(zone.getAttribute("data-floating-open")).toBe("true");

    // Click toggle again -> re-pins into docked mode.
    fireEvent.click(screen.getByTestId("toggle-pin"));
    expect(zone.getAttribute("data-pinned")).toBe("true");
    expect(zone.getAttribute("data-floating-open")).toBe("false");
  });

  it("blocks auto-collapse while an interactive lock is active and collapses after unlock", () => {
    const { rerender } = render(<Harness lockActive={true} />);
    const zone = screen.getByTestId("zone");

    fireEvent.mouseEnter(zone);
    fireEvent.click(screen.getByTestId("toggle-pin"));
    expect(zone.getAttribute("data-floating-open")).toBe("true");

    // Mouse leaves while popover/drag lock is active -> MUST stay open!
    fireEvent.mouseLeave(zone);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(zone.getAttribute("data-floating-open")).toBe("true");

    // Releasing the lock schedules auto-collapse since pointer is outside.
    rerender(<Harness lockActive={false} />);
    act(() => {
      vi.advanceTimersByTime(FLOATING_SIDEBAR_CLOSE_DELAY_MS + 20);
    });
    expect(zone.getAttribute("data-floating-open")).toBe("false");
  });

  it("supports Cmd+\\ / Ctrl+\\ shortcut to toggle docked mode", () => {
    render(<Harness />);
    const zone = screen.getByTestId("zone");
    expect(zone.getAttribute("data-pinned")).toBe("true");

    fireEvent.keyDown(window, { key: "\\", metaKey: true });
    expect(zone.getAttribute("data-pinned")).toBe("false");
    expect(zone.getAttribute("data-floating-open")).toBe("false");

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true });
    expect(zone.getAttribute("data-pinned")).toBe("true");
  });
});
