// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME_CONFIG, themeAtom } from "@hermes/shared-ui";
import { AppTopBar } from "@/components/app-shell/app-top-bar";
import { ShellFloatingToolbar } from "@/components/app-shell/shell-floating-toolbar";
import { ThemeSection } from "./theme-section";

vi.mock("@/components/command-palette", () => ({
  useCommandPalette: () => ({ openCommandPalette: vi.fn() }),
}));

vi.mock("@/components/sidebar/profile-selector", () => ({
  ProfileSelector: () => <div data-testid="profile-selector" />,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 } }),
}));

vi.mock("@/components/app-shell/help-menu", () => ({
  HelpMenu: ({ triggerClassName }: { triggerClassName?: string }) => (
    <button type="button" className={triggerClassName} aria-label="帮助与新手指南">
      ?
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("data-density");
  document.documentElement.removeAttribute("data-scale");
  localStorage.clear();
});

describe("ThemeSection — two community themes only", () => {
  it.each([
    ["MacIntel", "⌘- / ⌘+ / ⌘0", "Meta"], ["Win32", "Ctrl+- / Ctrl++ / Ctrl+0", "Control"],
  ])("labels interface scale and reset on %s", (platform, hint, modifier) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const store = createStore();
    render(<JotaiProvider store={store}><ThemeSection /></JotaiProvider>);
    const group = screen.getByRole("group", { name: "界面缩放" });
    expect(group.title).toBe(hint);
    expect(group.getAttribute("aria-keyshortcuts")).toContain(modifier + "+0");
    if (platform === "Win32") expect(document.body.innerHTML).not.toMatch(/[⌘⌥⌃⇧]/);
  });

  it("renders only 社区浅色 and 社区深色 with updated explanatory copy and no legacy freeze text", () => {
    const store = createStore();
    store.set(themeAtom, { ...DEFAULT_THEME_CONFIG });

    const { container } = render(
      <JotaiProvider store={store}>
        <ThemeSection />
      </JotaiProvider>,
    );

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios[0]?.textContent).toContain("社区浅色");
    expect(radios[1]?.textContent).toContain("社区深色");

    expect(screen.getByText("切换浅色或深色界面外观。")).toBeTruthy();
    expect(
      screen.getByText("提供「社区浅色」与「社区深色」两套主题。"),
    ).toBeTruthy();

    const text = container.textContent ?? "";
    expect(text).not.toContain("冻结维护");
    expect(text).not.toContain("其余 4 套");
    expect(text).not.toContain("其他主题也可以继续使用");
    expect(text).not.toContain("经典深色");
    expect(text).not.toContain("Dracula");
    expect(text).not.toContain("Catppuccin Mocha");

    fireEvent.click(radios[1]!);
    expect(store.get(themeAtom).theme).toBe("dark-modern");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark-modern");
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(radios[0]!);
    expect(store.get(themeAtom).theme).toBe("light-modern");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light-modern");
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
  });

  it("flips cleanly between 社区浅色 and 社区深色 from topbar and floating toolbar toggles", () => {
    const store = createStore();
    store.set(themeAtom, { ...DEFAULT_THEME_CONFIG, theme: "light-modern" });

    render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <AppTopBar />
          <ShellFloatingToolbar />
        </MemoryRouter>
      </JotaiProvider>,
    );

    const floatingToggle = screen.getByTestId("floating-theme-toggle");
    expect(floatingToggle.getAttribute("data-theme-mode")).toBe("light-modern");

    fireEvent.click(floatingToggle);
    expect(store.get(themeAtom).theme).toBe("dark-modern");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark-modern");
    expect(floatingToggle.getAttribute("data-theme-mode")).toBe("dark-modern");

    const topbarLightButtons = screen.getAllByRole("button", { name: "切换到浅色模式" });
    expect(topbarLightButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(topbarLightButtons[0]!);
    expect(store.get(themeAtom).theme).toBe("light-modern");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light-modern");
  });
});
