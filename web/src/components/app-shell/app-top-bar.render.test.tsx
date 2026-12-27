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

const pendingMemoryState = vi.hoisted(() => ({ pendingCount: 0 }));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: pendingMemoryState.pendingCount } }),
}));

describe("AppTopBar", () => {
  afterEach(cleanup);
  beforeEach(() => {
    hostOs.current = "macos";
    pendingMemoryState.pendingCount = 0;
  });

  it("在左上角品牌区恢复展示 中文社区桌面版 与社区官网地址 hermesagent.org.cn", () => {
    render(
      <MemoryRouter>
        <AppTopBar />
      </MemoryRouter>,
    );

    const brandLink = screen.getByRole("link", { name: "打开 Hermes Agent 中文社区官网" });
    expect(brandLink.getAttribute("href")).toContain("https://hermesagent.org.cn");
    expect(brandLink.textContent).toContain("Hermes Agent");
    expect(brandLink.textContent).toContain("中文社区桌面版");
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

  it("顶栏主导航压缩为 3 项（工作台 / 配置 / 高级）并各自渲染专属 @hermes/icons 图标", () => {
    const { container } = render(
      <MemoryRouter initialEntries={["/"]}>
        <AppTopBar />
      </MemoryRouter>,
    );

    const links = container.querySelectorAll("a[data-top-tab]");
    expect(links).toHaveLength(3);

    const expected: Array<[string, string, string]> = [
      ["workbench", "工作台", "nav-workbench"],
      ["skills", "配置", "ui-sliders"],
      ["advanced", "高级", "ui-settings"],
    ];

    for (const [tabId, label, iconId] of expected) {
      const link = container.querySelector(`a[data-top-tab="${tabId}"]`);
      expect(link).not.toBeNull();
      expect(link?.textContent).toContain(label);
      expect(link?.querySelector(`svg[data-hermes-icon="${iconId}"]`)).not.toBeNull();
    }
  });

  it.each(["/im/feishu", "/im/weixin", "/memory", "/memconfig", "/openviking"])(
    "访问 %s 时顶栏激活 配置 并在存在待审记忆时显示提醒角标",
    (path) => {
      pendingMemoryState.pendingCount = 3;
      const { container } = render(
        <MemoryRouter initialEntries={[path]}>
          <AppTopBar />
        </MemoryRouter>,
      );

      const configLink = container.querySelector('a[data-top-tab="skills"]');
      const advancedLink = container.querySelector('a[data-top-tab="advanced"]');
      expect(configLink?.getAttribute("data-active")).toBe("true");
      expect(advancedLink?.getAttribute("data-active")).toBeNull();
      expect(screen.getByTestId("nav-memory-pending-badge").textContent).toBe("3");
    },
  );

  it.each(["/common", "/security", "/background", "/connection", "/debug"])(
    "访问 %s 时顶栏激活 高级",
    (path) => {
      const { container } = render(
        <MemoryRouter initialEntries={[path]}>
          <AppTopBar />
        </MemoryRouter>,
      );

      const configLink = container.querySelector('a[data-top-tab="skills"]');
      const advancedLink = container.querySelector('a[data-top-tab="advanced"]');
      expect(advancedLink?.getAttribute("data-active")).toBe("true");
      expect(configLink?.getAttribute("data-active")).toBeNull();
    },
  );
});
