// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCapabilityOverview } from "@/hooks/use-capability-overview";
import { buildCapabilities } from "@/lib/capability-overview";
import { CapabilitiesRoute } from "./capabilities";
import { SectionShell } from "./section-shell";

vi.mock("@/hooks/use-capability-overview", () => ({ useCapabilityOverview: vi.fn() }));

afterEach(cleanup);

function Destination() {
  const { pathname, search, hash } = useLocation();
  return <SectionShell title="目标页面"><div>{pathname}{search}{hash}</div></SectionShell>;
}

describe("能力总览", () => {
  it("announces partial configuration without counting it as complete", () => {
    const nodes = buildCapabilities({
      supported: [],
      config: { memory: { memory_enabled: true, user_profile_enabled: true } },
      toolsets: [{ name: "web", enabled: true, configured: true, tools: [] }],
      web: {
        active_search_backend: "brave-free",
        active_extract_backend: "brave-free",
        providers: [{
          name: "Brave", web_backend: "brave-free", capabilities: ["search"], status: "ready", is_active: true,
        }],
      },
    });
    vi.mocked(useCapabilityOverview).mockReturnValue({
      profile: "default", model: "deepseek-chat", loading: false, refreshing: false, nodes, refresh: vi.fn(),
    });
    render(<MemoryRouter><CapabilitiesRoute /></MemoryRouter>);
    const progress = screen.getByRole("progressbar");
    expect(progress.getAttribute("aria-valuenow")).toBe("1");
    expect(progress.getAttribute("aria-valuetext")).toMatch(/部分配置\s*1\s*项/);
    expect(screen.getByRole("link", { name: /^联网检索.*部分配置.*缺正文/ })).toBeTruthy();
  });

  it("navigates to all five settings pages, with a way back and no drawer", () => {
    const refresh = vi.fn();
    const nodes = buildCapabilities({ supported: [], config: { memory: { memory_enabled: true, user_profile_enabled: true } } });
    vi.mocked(useCapabilityOverview).mockReturnValue({
      profile: "design", model: "example", loading: false, refreshing: false, nodes, refresh,
    });
    render(
      <MemoryRouter initialEntries={["/capabilities"]}>
        <Routes>
          <Route path="/capabilities" element={<CapabilitiesRoute />} />
          <Route path="*" element={<Destination />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(/当前档案 · design/)).toBeTruthy();
    const progress = screen.getByRole("progressbar");
    expect(progress.getAttribute("aria-valuenow")).toBe("1");
    expect(progress.getAttribute("aria-valuemax")).toBe("5");
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(refresh).toHaveBeenCalledOnce();
    for (const [name, path] of [
      ["联网检索", "/config?q=web."],
      ["浏览器自动化", "/config?q=browser."],
      ["图片理解", "/models#auxiliary-vision"],
      ["内置记忆", "/memory"],
      ["外置记忆", "/memconfig"],
    ]) {
      const map = within(screen.getByRole("navigation", { name: "核心能力配置" }));
      fireEvent.click(map.getByRole("link", { name: new RegExp(`^${name}`) }));
      expect(screen.getByText(path)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByRole("link", { name: "能力总览" }));
    }
  });
});
