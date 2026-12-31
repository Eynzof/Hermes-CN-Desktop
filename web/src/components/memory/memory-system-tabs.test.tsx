// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemorySystemTabs } from "./memory-system-tabs";

const mocks = vi.hoisted(() => ({
  supported: ["openviking", "hindsight"] as Array<"openviking" | "hindsight">,
  pendingCount: 0,
}));

vi.mock("@/lib/runtime", () => ({ runtime: { platform: "tauri" } }));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => mocks.supported,
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: mocks.pendingCount } }),
}));

function LocationEcho() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

describe("MemorySystemTabs", () => {
  beforeEach(() => {
    mocks.supported = ["openviking", "hindsight"];
    mocks.pendingCount = 0;
  });

  afterEach(cleanup);

  it("渲染横向记忆系统 Tab 并在切换时跳转到对应路由", () => {
    mocks.pendingCount = 2;
    render(
      <MemoryRouter initialEntries={["/memory"]}>
        <MemorySystemTabs active="memory" />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getAllByRole("tab")[2].textContent).toContain("跨工具记忆");
    fireEvent.click(screen.getByRole("tab", { name: "跨工具记忆" }));
    expect(screen.getByTestId("location").textContent).toBe("/memory/bridge");

    const builtinTab = screen.getByRole("tab", { name: /内置记忆/ });
    expect(builtinTab.getAttribute("aria-selected")).toBe("true");
    expect(builtinTab.textContent).toContain("2");

    fireEvent.click(screen.getByRole("tab", { name: "外置记忆" }));
    expect(screen.getByTestId("location").textContent).toBe("/memconfig");

    fireEvent.click(screen.getByRole("tab", { name: "OpenViking" }));
    expect(screen.getByTestId("location").textContent).toBe("/openviking");

    fireEvent.click(screen.getByRole("tab", { name: "Hindsight" }));
    expect(screen.getByTestId("location").textContent).toBe("/hindsight");
  });

  it("按内核支持列表门控隐藏不支持的外置记忆后端 Tab", () => {
    mocks.supported = ["openviking"];
    render(
      <MemoryRouter initialEntries={["/memconfig"]}>
        <MemorySystemTabs active="config" />
      </MemoryRouter>,
    );

    expect(screen.getByRole("tab", { name: "内置记忆" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "外置记忆" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "OpenViking" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Hindsight" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "记忆星图" })).toBeNull();
  });

  it("支持通过 end 槽位在 Tab 行右端承载操作按钮", () => {
    render(
      <MemoryRouter initialEntries={["/memory"]}>
        <MemorySystemTabs active="memory" end={<button type="button">刷新</button>} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy();
  });
});
