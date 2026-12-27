// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { ShellBrandHeader } from "./shell-brand-header";

const updateMock = vi.hoisted(() => ({
  supported: true,
  state: null as SoftwareUpdateState | null,
}));

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({
    state: updateMock.state ?? INITIAL_UPDATE_STATE,
    supported: updateMock.supported,
  }),
}));

function LocationEcho() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function renderHeader(
  phase: SoftwareUpdateState["phase"] = "idle",
  extra: Partial<SoftwareUpdateState> = {},
) {
  updateMock.state = {
    ...INITIAL_UPDATE_STATE,
    currentVersion: "1.0.6",
    phase,
    ...extra,
  };
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <ShellBrandHeader />
      <Routes>
        <Route path="*" element={<LocationEcho />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("ShellBrandHeader", () => {
  afterEach(cleanup);
  beforeEach(() => {
    updateMock.supported = true;
    updateMock.state = null;
  });

  it("renders single-line brand lockup with site URL in tooltip, UI-only version pill linking to /updates, and no pin button", () => {
    renderHeader("idle");

    const brand = screen.getByRole("link", { name: "打开 Hermes Agent 中文社区官网" });
    expect(brand.textContent).toContain("Hermes Agent");
    expect(brand.textContent).toContain("中文社区桌面版");
    expect(brand.textContent).not.toContain("hermesagent.org.cn");
    expect(brand.getAttribute("title")).toContain("hermesagent.org.cn");
    expect(screen.queryByTestId("sidebar-pin-toggle")).toBeNull();

    const versionPill = screen.getByTestId("shell-version-pill");
    expect(versionPill.textContent).toBe("v1.0.6");
    expect(versionPill.textContent).not.toContain("内核");
    expect(screen.queryByTestId("shell-update-widget")).toBeNull();

    fireEvent.click(versionPill);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("renders dynamic upgrade widget when update is available, downloading, or ready", () => {
    renderHeader("available", {
      targets: [
        {
          kind: "app",
          version: "1.0.8",
          currentVersion: "1.0.6",
          notes: null,
          publishedAt: null,
          size: null,
        },
      ],
    });
    const availWidget = screen.getByTestId("shell-update-widget");
    expect(availWidget.textContent).toContain("↑ v1.0.8");
    expect(availWidget.getAttribute("data-attention")).toBe("true");

    cleanup();
    renderHeader("downloading", { progress: 64.8 });
    expect(screen.getByTestId("shell-update-widget").textContent).toContain("↓ 64%");

    cleanup();
    renderHeader("ready");
    const readyWidget = screen.getByTestId("shell-update-widget");
    expect(readyWidget.textContent).toContain("重启升级");
    fireEvent.click(readyWidget);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("hides upgrade widget on completed or unsupported environments", () => {
    renderHeader("completed");
    expect(screen.queryByTestId("shell-update-widget")).toBeNull();

    cleanup();
    updateMock.supported = false;
    renderHeader("available");
    expect(screen.queryByTestId("shell-update-widget")).toBeNull();
    expect(screen.getByTestId("shell-version-pill")).toBeTruthy();
  });
});
