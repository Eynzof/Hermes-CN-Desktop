// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
  BackupMigrationHubTabs,
  MediaHubTabs,
  ModelsHubTabs,
  ProfilesPersonaHubTabs,
  WebBrowserHubTabs,
} from "./config-hub-tabs";
import {
  ConnectionAccessTabs,
  DiagnosticsTabs,
  EngineTabs,
  PreferencesTabs,
  UpdatesAboutTabs,
} from "./advanced-hub-tabs";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="hub-loc">{`${loc.pathname}${loc.search}`}</div>;
}

describe("Hub tabs compatibility wrappers (cross-PR end action strip)", () => {
  afterEach(() => {
    cleanup();
  });

  it("wraps non-empty end actions in a right-aligned action strip instead of a bare fragment", () => {
    const { container } = render(
      <ProfilesPersonaHubTabs
        active="soul"
        end={<button type="button">刷新人格</button>}
      />,
    );

    const strip = screen.getByTestId("hub-end-action-strip");
    expect(strip).toBeTruthy();
    expect(strip.contains(screen.getByRole("button", { name: "刷新人格" }))).toBe(true);
    // Must not render the button as a direct child of the flex-column host.
    expect(container.firstElementChild).toBe(strip);
    expect(strip.firstElementChild?.contains(screen.getByRole("button", { name: "刷新人格" }))).toBe(true);
  });

  it("also wraps non-empty end actions in advanced-hub-tabs and renders nothing when end is absent", () => {
    const empty = render(<EngineTabs active="kernel" />);
    expect(empty.container.innerHTML).toBe("");
    cleanup();

    render(<EngineTabs active="kernel" end={<button type="button">刷新</button>} />);
    const strip = screen.getByTestId("hub-end-action-strip");
    expect(strip.contains(screen.getByRole("button", { name: "刷新" }))).toBe(true);
  });

  it("uses design tokens and 4px-grid alignment in hub-end-strip.module.css", () => {
    const cssPath = path.resolve(
      process.cwd(),
      "src/components/app-shell/hub-end-strip.module.css",
    );
    const css = fs.readFileSync(cssPath, "utf8");
    expect(css).toContain("border-bottom: 1px solid var(--h-line-soft)");
    expect(css).toContain("justify-content: flex-end");
    expect(css).toContain("var(--h-page-content-max-width)");
  });

  it("renders full PageTabs with independent icons, end action support, and route navigation inside a Router", () => {
    const cases = [
      {
        name: "ModelsHubTabs",
        el: <ModelsHubTabs active="main" />,
        labels: ["主模型", "账号订阅", "辅助模型", "上下文", "多模型协作"],
        clickLabel: "多模型协作",
        expectedPath: "/models/moa",
      },
      {
        name: "WebBrowserHubTabs",
        el: <WebBrowserHubTabs active="web" />,
        labels: ["联网检索", "浏览器自动化"],
        clickLabel: "浏览器自动化",
        expectedPath: "/browser",
      },
      {
        name: "MediaHubTabs",
        el: <MediaHubTabs active="vision" />,
        labels: ["图片理解", "图片生成", "语音"],
        clickLabel: "语音",
        expectedPath: "/voice",
      },
      {
        name: "ProfilesPersonaHubTabs",
        el: <ProfilesPersonaHubTabs active="soul" end={<button type="button">刷新人格</button>} />,
        labels: ["档案管理", "人格与 SOUL"],
        clickLabel: "档案管理",
        expectedPath: "/profiles",
        hasEnd: "刷新人格",
      },
      {
        name: "BackupMigrationHubTabs",
        el: <BackupMigrationHubTabs active="backup" />,
        labels: ["备份恢复", "配置迁移"],
        clickLabel: "配置迁移",
        expectedPath: "/config-migration",
      },
      {
        name: "PreferencesTabs",
        el: <PreferencesTabs active="common" />,
        labels: ["常规", "外观", "通知", "安全与隐私"],
        clickLabel: "安全与隐私",
        expectedPath: "/security",
      },
      {
        name: "ConnectionAccessTabs",
        el: <ConnectionAccessTabs active="connection" />,
        labels: ["连接目标", "远程网页访问", "外部工具接入"],
        clickLabel: "外部工具接入",
        expectedPath: "/external-access",
      },
      {
        name: "EngineTabs",
        el: <EngineTabs active="kernel" />,
        labels: ["连接与访问", "后台服务", "内核管理", "高级参数", "密钥与环境变量"],
        clickLabel: "后台服务",
        expectedPath: "/background",
      },
      {
        name: "DiagnosticsTabs",
        el: <DiagnosticsTabs active="logs" />,
        labels: ["健康检查", "本机环境", "运行日志", "调试与排障", "命令行"],
        clickLabel: "调试与排障",
        expectedPath: "/debug",
      },
      {
        name: "UpdatesAboutTabs",
        el: <UpdatesAboutTabs active="updates" />,
        labels: ["软件更新", "关于"],
        clickLabel: "关于",
        expectedPath: "/about",
      },
    ];

    for (const c of cases) {
      cleanup();
      render(
        <MemoryRouter initialEntries={["/initial"]}>
          {c.el}
          <LocationEcho />
        </MemoryRouter>,
      );
      const tabs = screen.getAllByRole("tab");
      expect(tabs.map((t) => t.textContent?.trim()), c.name).toEqual(c.labels);
      const iconIds = tabs.map((t) => t.querySelector("svg")?.getAttribute("data-hermes-icon"));
      for (const iconId of iconIds) {
        expect(iconId, `${c.name} tab icon`).toBeTruthy();
      }
      expect(new Set(iconIds).size, `${c.name} independent icons`).toBe(c.labels.length);
      if (c.hasEnd) {
        expect(screen.getByRole("button", { name: c.hasEnd })).toBeTruthy();
      }
      fireEvent.click(screen.getByRole("tab", { name: c.clickLabel }));
      expect(screen.getByTestId("hub-loc").textContent, c.name).toBe(c.expectedPath);
    }
  });
});
