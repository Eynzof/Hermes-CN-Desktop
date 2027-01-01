// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteMcpDirectoryEntry } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { McpRoute } from "@/routes/mcp";
import { McpDirectoryPanel } from "./mcp-directory-panel";

const mocks = vi.hoisted(() => ({
  openExternalUrl: vi.fn(),
  addMutate: vi.fn(),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mocks.openExternalUrl(...args),
}));

vi.mock("@/hooks/use-mcp", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/use-mcp")>("@/hooks/use-mcp");
  return {
    ...actual,
    useMcpServersFull: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
    useAddMcpServer: () => ({ mutate: mocks.addMutate, isPending: false }),
    useRemoveMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    useSetMcpEnabled: () => ({ mutate: vi.fn(), isPending: false }),
    useTestMcpServer: () => ({ mutate: vi.fn(), isPending: false }),
    reloadMcp: vi.fn().mockResolvedValue({ status: "reloaded" }),
  };
});

const SAFE_PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const ENTRIES: RemoteMcpDirectoryEntry[] = [
  {
    id: "amap-maps",
    name: "高德地图 MCP",
    summary: "国内高德地图地理编码、路线规划与周边 POI 检索服务。",
    category: "search",
    region: "cn",
    badge: "official",
    tags: ["地图", "出行"],
    docsUrl: "https://lbs.amap.com/api/mcp-server/summary",
    iconDataUri: SAFE_PNG_DATA_URI,
    kind: "remote",
    transport: "sse",
    url: "https://mcp.amap.com/sse",
    authHint: "请先在高德开放平台申请 Web 服务 Key。",
    headerName: "Authorization",
    envKeyHint: "AMAP_MAPS_API_KEY",
  },
  {
    id: "context7-docs",
    name: "Context7 文档查询",
    summary: "实时拉取开源库最新版 API 文档与代码示例。",
    category: "docs",
    region: "global",
    badge: "community_pick",
    tags: ["文档", "开发"],
    docsUrl: "https://context7.com/docs",
    kind: "recipe",
    recipe: {
      command: "npx",
      args: ["-y", "@upstash/context7-mcp@latest"],
      envTemplate: { CONTEXT7_API_KEY: "" },
      mirrorHint: "国内建议使用 npmmirror：npm config set registry https://registry.npmmirror.com",
    },
  },
];

function seedVerifiedDirectory(entries: RemoteMcpDirectoryEntry[] = ENTRIES) {
  __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: true });
  setRemoteConfigState((prev) => ({
    ...prev,
    extensions: {
      scopeKey: "test",
      revision: "2026.12.31.1",
      verified: true,
      errorHints: null,
      mcpDirectory: {
        schemaVersion: 1,
        version: "2026.12.31.1",
        updatedAt: "2026-12-31T00:00:00Z",
        entries,
      },
    },
  }));
}

beforeEach(() => {
  mocks.openExternalUrl.mockReset();
  mocks.addMutate.mockReset();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
});

describe("McpDirectoryPanel", () => {
  it("renders nothing when unverified or on Enterprise/Pure builds", () => {
    const store = createStore();
    const { rerender } = render(
      <JotaiProvider store={store}>
        <McpDirectoryPanel onPrefillRemote={vi.fn()} />
      </JotaiProvider>,
    );
    expect(screen.queryByTestId("mcp-directory-panel")).toBeNull();

    seedVerifiedDirectory();
    rerender(
      <JotaiProvider store={store}>
        <McpDirectoryPanel onPrefillRemote={vi.fn()} />
      </JotaiProvider>,
    );
    expect(screen.getByTestId("mcp-directory-panel")).toBeTruthy();

    __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
    rerender(
      <JotaiProvider store={createStore()}>
        <McpDirectoryPanel onPrefillRemote={vi.fn()} />
      </JotaiProvider>,
    );
    expect(screen.queryByTestId("mcp-directory-panel")).toBeNull();
  });

  it("filters by category, region, and keyword search", () => {
    seedVerifiedDirectory();
    render(
      <JotaiProvider store={createStore()}>
        <McpDirectoryPanel onPrefillRemote={vi.fn()} />
      </JotaiProvider>,
    );

    expect(screen.getByTestId("mcp-directory-card-amap-maps")).toBeTruthy();
    expect(screen.getByTestId("mcp-directory-card-context7-docs")).toBeTruthy();

    // Region filter: 国内优先
    fireEvent.click(screen.getByRole("button", { name: "国内优先" }));
    expect(screen.getByTestId("mcp-directory-card-amap-maps")).toBeTruthy();
    expect(screen.queryByTestId("mcp-directory-card-context7-docs")).toBeNull();

    // Reset to 全球
    fireEvent.click(screen.getByRole("button", { name: "全球" }));
    expect(screen.queryByTestId("mcp-directory-card-amap-maps")).toBeNull();
    expect(screen.getByTestId("mcp-directory-card-context7-docs")).toBeTruthy();

    // Category filter: 搜索 -> no global search entries -> shows empty state + reset
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(screen.getByText("没有符合筛选条件的推荐 MCP 服务。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
    expect(screen.getByTestId("mcp-directory-card-amap-maps")).toBeTruthy();
    expect(screen.getByTestId("mcp-directory-card-context7-docs")).toBeTruthy();

    // Keyword search
    fireEvent.change(screen.getByLabelText("搜索推荐 MCP 目录"), { target: { value: "Context7" } });
    expect(screen.queryByTestId("mcp-directory-card-amap-maps")).toBeNull();
    expect(screen.getByTestId("mcp-directory-card-context7-docs")).toBeTruthy();
  });

  it("prefills Add MCP form on remote entry without auto-saving, and keeps recipe cards copy-only with zero execution/save", () => {
    seedVerifiedDirectory();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <JotaiProvider store={createStore()}>
        <QueryClientProvider client={qc}>
          <MemoryRouter>
            <ConfirmProvider>
              <McpRoute />
            </ConfirmProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );

    // Recipe card: displays command, envTemplate, mirrorHint, copy buttons ONLY; zero 填入表单 button!
    const recipeCard = screen.getByTestId("mcp-directory-card-context7-docs");
    expect(recipeCard.textContent).toContain("npx -y @upstash/context7-mcp@latest");
    expect(recipeCard.textContent).toContain("CONTEXT7_API_KEY");
    expect(recipeCard.textContent).toContain("npmmirror");
    expect(recipeCard.textContent).toContain("复制命令");
    expect(recipeCard.textContent).toContain("复制配置");
    expect(recipeCard.textContent).not.toContain("填入表单");

    // Remote card: external docsUrl opens via openExternalUrl, and 「填入表单」 opens prefilled McpAddDialog without auto-saving!
    const remoteCard = screen.getByTestId("mcp-directory-card-amap-maps");
    expect(remoteCard.querySelector("img")?.getAttribute("src")).toBe(SAFE_PNG_DATA_URI);

    fireEvent.click(within(remoteCard).getByRole("button", { name: "查看文档" }));
    expect(mocks.openExternalUrl).toHaveBeenCalledWith("https://lbs.amap.com/api/mcp-server/summary");

    fireEvent.click(within(remoteCard).getByRole("button", { name: "填入表单" }));
    expect(mocks.addMutate).not.toHaveBeenCalled();

    const dialog = screen.getByRole("dialog");
    const nameInput = within(dialog).getByPlaceholderText("例如 filesystem") as HTMLInputElement;
    const urlInput = within(dialog).getByPlaceholderText("https://example.com/mcp") as HTMLInputElement;
    expect(nameInput.value).toBe("amap-maps");
    expect(urlInput.value).toBe("https://mcp.amap.com/sse");
    expect(within(dialog).getByText(/请先在高德开放平台申请 Web 服务 Key/)).toBeTruthy();

    // Only explicit user click on 「添加」 submits the form.
    fireEvent.click(within(dialog).getByRole("button", { name: "添加" }));
    expect(mocks.addMutate).toHaveBeenCalledTimes(1);
    expect(mocks.addMutate.mock.calls[0]?.[0]).toEqual({
      name: "amap-maps",
      url: "https://mcp.amap.com/sse",
    });
  });

  it("blocks remote image URLs and unsafe SVG data URIs on iconDataUri", () => {
    const unsafeSvg = `data:image/svg+xml;base64,${btoa("<svg><script>alert(1)</script></svg>")}`;
    seedVerifiedDirectory([
      {
        ...ENTRIES[0]!,
        id: "remote-img-blocked",
        iconDataUri: "https://evil.example.com/icon.png",
      },
      {
        ...ENTRIES[0]!,
        id: "unsafe-svg-blocked",
        iconDataUri: unsafeSvg,
      },
    ]);

    render(
      <JotaiProvider store={createStore()}>
        <McpDirectoryPanel onPrefillRemote={vi.fn()} />
      </JotaiProvider>,
    );

    expect(screen.getByTestId("mcp-directory-card-remote-img-blocked").querySelector("img")).toBeNull();
    expect(screen.getByTestId("mcp-directory-card-unsafe-svg-blocked").querySelector("img")).toBeNull();
  });

  it("H364: guards grid tracks, card/meta containment, long-token wrapping, and container-query collapse", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(
      resolve(dir, "mcp-directory-panel.module.css"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    const sectionShellCss = readFileSync(
      resolve(dir, "../../routes/section-shell.module.css"),
      "utf8",
    );

    const ruleBody = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
      expect(match, `missing CSS rule for ${selector}`).not.toBeNull();
      return match![1]!;
    };

    expect(sectionShellCss).toMatch(/container:\s*section-body\s*\/\s*inline-size\s*;/);

    const grid = ruleBody(".grid");
    expect(grid).toMatch(/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)\s*;/);
    expect(grid).toMatch(/min-width:\s*0\s*;/);
    expect(grid).toMatch(/max-width:\s*100%\s*;/);

    for (const selector of [".section", ".card", ".cardHead", ".cardIdentity", ".cardTitleWrap", ".cardTitleRow", ".metaBox", ".codeBlock"]) {
      const body = ruleBody(selector);
      expect(body, `${selector} min-width`).toMatch(/min-width:\s*0\s*;/);
      expect(body, `${selector} max-width`).toMatch(/max-width:\s*100%\s*;/);
    }

    for (const selector of [".mirrorTip", ".hintLine", ".hintLine code", ".summary", ".cardTitle"]) {
      const body = ruleBody(selector);
      expect(body, `${selector} min-width`).toMatch(/min-width:\s*0\s*;/);
      expect(body, `${selector} max-width`).toMatch(/max-width:\s*100%\s*;/);
      expect(body, `${selector} overflow-wrap`).toMatch(/overflow-wrap:\s*anywhere\s*;/);
      expect(body, `${selector} word-break`).toMatch(/word-break:\s*break-word\s*;/);
    }

    expect(css).toMatch(
      /@container\s+section-body\s+\(max-width:\s*760px\)\s*\{\s*\.grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/s,
    );
    expect(css).toMatch(
      /@media\s+\(max-width:\s*960px\)\s*\{\s*\.grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;/s,
    );
  });
});
