// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLED_ABOUT_CONFIG, type AboutConfig } from "@/lib/about-config";
import type { DemoModeSnapshot } from "@/demo/flag";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => undefined),
  openCommandPalette: vi.fn(),
  enterDemoMode: vi.fn(async (_options?: unknown) => undefined),
  exitDemoMode: vi.fn(async (_options?: unknown) => undefined),
  demoActive: false,
  demoEntering: false,
  aboutConfig: null as AboutConfig | null,
}));

vi.mock("@/demo/flag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/demo/flag")>();
  return {
    ...actual,
    isDemoMode: () => mocks.demoActive,
    useDemoModeSnapshot: (): DemoModeSnapshot => ({
      active: mocks.demoActive,
      entering: mocks.demoEntering,
      exitingTargetPath: null,
      resetEpoch: 0,
      entryContext: null,
      tourOpen: true,
      activeProfile: "default",
      notice: null,
    }),
    enterDemoMode: (options?: unknown) => mocks.enterDemoMode(options),
    exitDemoMode: (options?: unknown) => mocks.exitDemoMode(options),
  };
});

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (url: string) => mocks.openExternalUrl(url),
}));

vi.mock("@/components/command-palette", () => ({
  useCommandPalette: () => ({ openCommandPalette: mocks.openCommandPalette }),
}));

vi.mock("@/hooks/use-about-config", () => ({
  useAboutConfig: () => mocks.aboutConfig ?? BUNDLED_ABOUT_CONFIG,
}));

vi.mock("@/hooks/use-community-feed", () => ({
  useCommunityFeed: () => ({
    groupsPageUrl: "https://hermesagent.org.cn/groups",
    channels: [],
  }),
}));

import { HelpMenu } from "./help-menu";

function openMenu() {
  const trigger = screen.getByTestId("topbar-help-trigger");
  fireEvent.keyDown(trigger, { key: "Enter" });
}

describe("HelpMenu (H241 cleanups & 问题反馈 slot)", () => {
  beforeEach(() => {
    mocks.aboutConfig = null;
    mocks.demoActive = false;
    mocks.demoEntering = false;
    mocks.openExternalUrl.mockClear();
    mocks.openCommandPalette.mockClear();
    mocks.enterDemoMode.mockClear();
    mocks.exitDemoMode.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it.each([["Win32", "Ctrl+/"], ["MacIntel", "⌘/"]])("opens keyboard help from the menu on %s", (platform, hint) => {
    const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    try {
      render(<MemoryRouter><HelpMenu /></MemoryRouter>);
      openMenu();
      const entry = screen.getByRole("menuitem", { name: /快捷键速查表/ });
      expect(entry.textContent).toContain(hint);
      if (platform === "Win32") expect(document.body.textContent).not.toMatch(/[⌘⌥⌃⇧]/);
      fireEvent.click(entry);
      expect(getDefaultStore().get(shortcutCheatsheetOpenAtom)).toBe(true);
    } finally {
      getDefaultStore().set(shortcutCheatsheetOpenAtom, false);
      spy.mockRestore();
    }
  });

  it("removes 老用户零打扰 pill and renders 问题反馈 falling back cleanly to feedbackLinks[0]", () => {
    render(
      <MemoryRouter>
        <HelpMenu />
      </MemoryRouter>,
    );

    const trigger = screen.getByTestId("topbar-help-trigger");
    expect(trigger.getAttribute("title")).toBeNull();
    expect(trigger.getAttribute("aria-label")).toBe("帮助与新手指南");

    openMenu();
    const menu = screen.getByTestId("topbar-help-menu");
    expect(menu.textContent).not.toContain("老用户零打扰");
    expect(menu.textContent).toContain("问题反馈");
    expect(menu.textContent).toContain("高级 → 关于");

    fireEvent.click(screen.getByTestId("help-menu-bug-feedback"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://github.com/Eynzof/Hermes-CN-Desktop/issues",
    );
  });

  it("routes 问题反馈 to cloud/bundled community.bugFeedbackUrl when configured", () => {
    mocks.aboutConfig = {
      ...BUNDLED_ABOUT_CONFIG,
      community: {
        ...BUNDLED_ABOUT_CONFIG.community,
        bugFeedbackUrl: "https://hermes.feishu.cn/share/base/form/shrcnTest",
      },
    };

    render(
      <MemoryRouter>
        <HelpMenu />
      </MemoryRouter>,
    );

    const trigger = screen.getByTestId("topbar-help-trigger");
    expect(trigger.getAttribute("title")).toBeNull();
    expect(trigger.getAttribute("aria-label")).toBe("帮助与新手指南");

    openMenu();
    fireEvent.click(screen.getByTestId("help-menu-bug-feedback"));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith(
      "https://hermes.feishu.cn/share/base/form/shrcnTest",
    );
  });

  it("renders 体验演示模式 right after 重温 3 步新手指南 when inactive and passes normalized returnPath + navigate", () => {
    render(
      <MemoryRouter initialEntries={["/projects?demo=1&tab=all#top"]}>
        <HelpMenu />
      </MemoryRouter>,
    );

    openMenu();
    const enterItem = screen.getByTestId("help-menu-enter-demo");
    expect(enterItem.textContent).toContain("体验演示模式");
    expect(screen.queryByTestId("help-menu-exit-demo")).toBeNull();

    const items = Array.from(screen.getByTestId("topbar-help-menu").querySelectorAll('[role="menuitem"]'));
    const guideIndex = items.findIndex((el) => el.textContent?.includes("重温 3 步新手指南"));
    expect(guideIndex).toBeGreaterThanOrEqual(0);
    expect(items[guideIndex + 1]).toBe(enterItem);

    fireEvent.click(enterItem);
    expect(mocks.enterDemoMode).toHaveBeenCalledTimes(1);
    expect(mocks.enterDemoMode).toHaveBeenCalledWith({
      returnPath: "/projects?tab=all#top",
      navigate: expect.any(Function),
    });
  });

  it("disables 体验演示模式 and blocks re-entry while demoSnapshot.entering is true", () => {
    mocks.demoEntering = true;
    render(
      <MemoryRouter initialEntries={["/projects"]}>
        <HelpMenu />
      </MemoryRouter>,
    );

    openMenu();
    const enterItem = screen.getByTestId("help-menu-enter-demo");
    expect(enterItem.getAttribute("aria-disabled")).toBe("true");
    expect(enterItem.hasAttribute("data-disabled")).toBe(true);
    expect(enterItem.textContent).toContain("正在进入演示模式…");

    fireEvent.click(enterItem);
    expect(mocks.enterDemoMode).not.toHaveBeenCalled();
  });

  it("renders 退出演示模式 when active and calls exitDemoMode with navigate", () => {
    mocks.demoActive = true;
    render(
      <MemoryRouter initialEntries={["/tasks/demo-dev-feature?panel=artifacts"]}>
        <HelpMenu />
      </MemoryRouter>,
    );

    openMenu();
    const exitItem = screen.getByTestId("help-menu-exit-demo");
    expect(exitItem.textContent).toContain("退出演示模式");
    expect(screen.queryByTestId("help-menu-enter-demo")).toBeNull();

    fireEvent.click(exitItem);
    expect(mocks.exitDemoMode).toHaveBeenCalledTimes(1);
    expect(mocks.exitDemoMode).toHaveBeenCalledWith({
      navigate: expect.any(Function),
    });
  });
});
