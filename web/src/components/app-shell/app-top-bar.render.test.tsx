// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostOS } from "@/lib/runtime";
import { AppTopBar } from "./app-top-bar";

const hostOs = vi.hoisted(() => ({ current: "macos" as HostOS }));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  return {
    ...actual,
    detectHostOS: () => hostOs.current,
  };
});

vi.mock("@hermes/shared-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@hermes/shared-ui")>();
  return {
    ...actual,
    useTheme: () => ({
      config: { theme: "light-modern", density: "comfortable", scale: "md" },
      update: vi.fn(),
    }),
  };
});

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

describe("AppTopBar", () => {
  afterEach(cleanup);
  beforeEach(() => {
    hostOs.current = "macos";
  });

  it("在左上角品牌区恢复展示社区官网地址 hermesagent.org.cn", () => {
    render(
      <MemoryRouter>
        <AppTopBar />
      </MemoryRouter>,
    );

    const brandLink = screen.getByRole("link", { name: "打开 Hermes Agent 中文社区官网" });
    expect(brandLink.getAttribute("href")).toContain("https://hermesagent.org.cn");
    expect(brandLink.textContent).toContain("中文社区版");
    expect(brandLink.textContent).toContain("hermesagent.org.cn");
  });

  it.each<[HostOS, string]>([
    ["macos", "⌘ K"],
    ["windows", "Ctrl K"],
    ["linux", "Ctrl K"],
  ])("在 %s 平台下搜索快捷键提示显示为 %s", (os, expectedLabel) => {
    hostOs.current = os;
    render(
      <MemoryRouter>
        <AppTopBar />
      </MemoryRouter>,
    );

    expect(screen.getByText(expectedLabel)).toBeTruthy();
  });

  it("在顶栏右侧主题切换按钮旁展示克制的帮助菜单按钮", () => {
    render(
      <MemoryRouter>
        <AppTopBar />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "帮助与新手指南" })).toBeTruthy();
  });

  it("为顶栏 5 大中文主菜单各自渲染专属 @hermes/icons 双色调图标", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/"]}>
        <AppTopBar />
      </MemoryRouter>,
    );

    const expected: Array<[string, string, string]> = [
      ["workbench", "工作台", "nav-workbench"],
      ["skills", "配置", "ui-sliders"],
      ["gateway", "消息接入", "im-chat-multi"],
      ["hermesMemory", "记忆系统", "ai-memory"],
      ["advanced", "高级", "ui-settings"],
    ];

    for (const [tabId, label, iconId] of expected) {
      const link = container.querySelector(`a[data-top-tab="${tabId}"]`);
      expect(link).not.toBeNull();
      expect(link?.textContent).toContain(label);
      expect(link?.querySelector(`svg[data-hermes-icon="${iconId}"]`)).not.toBeNull();
    }
  });
});
