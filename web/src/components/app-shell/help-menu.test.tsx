// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUNDLED_ABOUT_CONFIG, type AboutConfig } from "@/lib/about-config";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(async (_url: string) => undefined),
  openCommandPalette: vi.fn(),
  aboutConfig: null as AboutConfig | null,
}));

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
    mocks.openExternalUrl.mockClear();
    mocks.openCommandPalette.mockClear();
  });

  afterEach(() => {
    cleanup();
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
      "https://github.com/Eynzof/hermes-agent-cn-desktop/issues",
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
});
