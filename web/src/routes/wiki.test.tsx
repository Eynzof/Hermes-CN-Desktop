// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  wikiEnabled: false,
  openExternalUrl: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-wiki-memory", () => ({
  useWikiMemoryAvailability: () => ({
    enabled: mocks.wikiEnabled,
    providerActive: mocks.wikiEnabled,
    wikiPluginEnabled: mocks.wikiEnabled,
    wikiPluginInstalled: mocks.wikiEnabled,
    enabledPlugins: mocks.wikiEnabled ? ["wander_wiki"] : [],
  }),
}));

vi.mock("@/lib/wiki-http-adapter", () => ({
  createWikiHttpAdapter: () => ({}),
}));

vi.mock("@hermes/wiki-ui", () => ({
  WikiWorkspacePanel: ({
    title,
    initialPageUid,
    initialView,
  }: {
    title?: string;
    initialPageUid?: string | null;
    initialView?: string;
  }) => (
    <div
      data-testid="mock-wiki-workspace-panel"
      data-initial-page={initialPageUid ?? ""}
      data-initial-view={initialView ?? ""}
    >
      {title}
    </div>
  ),
}));

import { WikiRoute } from "./wiki";

const WIKI_MODULE_CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "wiki.module.css",
);
const WIKI_UI_CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/wiki-ui/src/styles/wiki-ui.css",
);
const WIKI_GRAPH_CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../packages/wiki-ui/src/styles/wiki-graph.css",
);

describe("WikiRoute intro hero, standalone mode, and CSS layout guards", () => {
  beforeEach(() => {
    mocks.wikiEnabled = false;
    mocks.openExternalUrl.mockClear();
  });

  afterEach(cleanup);

  it("renders compact SettingsHero, WanderMemoryIntroCard with official URL CTA, and links setup alert to wander_memory_core config", () => {
    render(
      <MemoryRouter initialEntries={["/wiki"]}>
        <WikiRoute />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByTestId("wiki-route").getAttribute("data-standalone")).toBeNull();
    expect(screen.getByText("本地个人记忆星图")).toBeTruthy();
    expect(
      screen.getByText(
        "仅保存在本机的个人长期记忆观测台。对话中的关键事实与规则会自动沉淀为星图与演进脉络，规则冲突由你亲自拍板。",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "记忆星图（Wander Memory）" })).toBeTruthy();
    expect(screen.getByTestId("wander-memory-intro-card")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看功能与性能评测" }));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://hermesagent.org.cn/wander-memory");
    const setupLink = screen.getByRole("link", { name: "前往记忆插件配置" });
    expect(setupLink.getAttribute("href")).toBe("/memory/providers/wander_memory_core");
    expect(setupLink.className).toBeTruthy();
    const panel = screen.getByTestId("mock-wiki-workspace-panel");
    expect(panel.getAttribute("data-initial-view")).toBe("graph");
    expect(panel.textContent).toBe("个人记忆星图（Wander Memory）");
  });

  it("hides setup notice when graph memory is enabled, keeps intro card in standalone mode, and forwards ?focus= deep-link", () => {
    mocks.wikiEnabled = true;
    render(
      <MemoryRouter initialEntries={["/knowledge?focus=pg_star_1"]}>
        <WikiRoute standalone />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByTestId("wiki-route").getAttribute("data-standalone")).toBe("true");
    expect(screen.getByTestId("wander-memory-intro-card")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "前往记忆插件配置" })).toBeNull();
    const panel = screen.getByTestId("mock-wiki-workspace-panel");
    expect(panel).toBeTruthy();
    expect(panel.getAttribute("data-initial-page")).toBe("pg_star_1");
  });

  it("keeps wiki buttons single-line and clarify inputs flexible without wrapping 提交答复", () => {
    const wikiUiCss = fs.readFileSync(WIKI_UI_CSS_PATH, "utf8");
    const wkBtnBlock = wikiUiCss.match(/\.wk-btn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(wkBtnBlock).toContain("white-space: nowrap;");
    expect(wkBtnBlock).toContain("flex-shrink: 0;");
    const wkFilterPillBlock = wikiUiCss.match(/\.wk-filter-pill\s*\{[^}]*\}/)?.[0] ?? "";
    expect(wkFilterPillBlock).toContain("white-space: nowrap;");
    expect(wkFilterPillBlock).toContain("flex-shrink: 0;");
    const wkWorkspaceBlock = wikiUiCss.match(/\.wk-workspace\s*\{[^}]*\}/)?.[0] ?? "";
    expect(wkWorkspaceBlock).toContain("container-type: inline-size;");
    expect(wikiUiCss).toContain("@container (max-width: 640px)");
    expect(wikiUiCss).toContain("grid-template-columns: 180px minmax(0, 1fr);");
    expect(wikiUiCss).toContain("padding: 16px;");
    const supersededTagBlock =
      wikiUiCss.match(/\.wk-note-superseded-tag\s*\{[^}]*\}/)?.[0] ?? "";
    expect(supersededTagBlock).toContain("margin-left: 0;");

    const wikiGraphCss = fs.readFileSync(WIKI_GRAPH_CSS_PATH, "utf8");
    const stageBlock = wikiGraphCss.match(/\.wk-graph-stage\s*\{[^}]*\}/)?.[0] ?? "";
    expect(stageBlock).toContain("container-type: inline-size;");
    expect(wikiGraphCss).toContain("@container (max-width: 720px)");
    expect(wikiGraphCss).toContain("right: 12px;");
    const clarifyInputBlock =
      wikiGraphCss.match(/\.wk-clarify-form\s+\.wk-input\s*\{[^}]*\}/)?.[0] ?? "";
    expect(clarifyInputBlock).toContain("flex: 1 1 auto;");
    expect(clarifyInputBlock).toContain("min-width: 0;");

    const clarifyOptionBtnBlock =
      wikiGraphCss.match(/\.wk-clarify-options\s+\.wk-btn\s*\{[^}]*\}/)?.[0] ?? "";
    expect(clarifyOptionBtnBlock).toContain("max-width: 100%;");
    expect(clarifyOptionBtnBlock).toContain("white-space: normal;");
    expect(clarifyOptionBtnBlock).toContain("overflow-wrap: anywhere;");
    expect(clarifyOptionBtnBlock).toContain("min-height: var(--h-button-height-xs);");
    expect(clarifyOptionBtnBlock).toContain("padding: 4px 8px;");

    for (const selector of [".wk-graph-pane", ".wk-graph-shell", ".wk-graph-stage"]) {
      const escaped = selector.replace(".", "\\.");
      const block = wikiGraphCss.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`))?.[0] ?? "";
      expect(block, selector).toContain("min-height: 0;");
      expect(block, selector).not.toContain("min-height: 480px;");
    }

    const wikiModuleCss = fs.readFileSync(WIKI_MODULE_CSS_PATH, "utf8");
    const setupLinkBlock = wikiModuleCss.match(/\.setupLink\s*\{[^}]*\}/)?.[0] ?? "";
    expect(setupLinkBlock).toContain("color: var(--h-info);");
    expect(setupLinkBlock).toContain("text-decoration: underline;");
    const workspaceFrameBlock =
      wikiModuleCss.match(/\.workspaceFrame\s*\{[^}]*\}/)?.[0] ?? "";
    expect(workspaceFrameBlock).toContain("display: flex;");
    expect(workspaceFrameBlock).toContain("flex-direction: column;");
    expect(workspaceFrameBlock).toContain("min-height: 0;");
    expect(workspaceFrameBlock).not.toContain("min-height: 480px;");
    expect(wikiModuleCss).toContain("@container section-body (max-width: 720px)");
    expect(wikiModuleCss).toContain("height: 520px;");
    expect(wikiModuleCss).toContain("min-height: 480px;");
  });
});
