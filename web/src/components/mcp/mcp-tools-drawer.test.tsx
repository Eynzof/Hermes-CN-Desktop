// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpRichServer } from "@/lib/mcp-tools";
import { McpToolsDrawer } from "./mcp-tools-drawer";

const transportMocks = vi.hoisted(() => ({
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
  putJSON: (...args: unknown[]) => transportMocks.putJSON(...args),
}));

const GITHUB_SERVER: McpRichServer = {
  name: "github",
  transport: "http",
  url: "https://api.githubcopilot.com/mcp/",
  args: [],
  env: {},
  auth: "oauth",
  enabled: true,
  tools: { exclude: ["delete_file"] },
};

const SAMPLE_TOOLS = [
  {
    name: "get_file_contents",
    description: "Read repository file contents",
    schema_chars: 1040,
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "create_issue",
    description: "Create a new GitHub issue",
    schema_chars: 1000,
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  {
    name: "delete_file",
    description: "Permanently delete a file",
    schema_chars: 640,
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];

beforeEach(() => {
  transportMocks.postJSON.mockReset();
  transportMocks.putJSON.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("McpToolsDrawer", () => {
  it("probes tools with schema_chars/annotations, filters, runs batch presets, and saves via PUT /api/mcp/servers/{name}/tools", async () => {
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      tools: SAMPLE_TOOLS,
    });
    transportMocks.putJSON.mockResolvedValueOnce({
      ok: true,
      name: "github",
      tools: { exclude: ["create_issue", "delete_file"] },
    });

    const onSaved = vi.fn();
    render(
      <McpToolsDrawer
        open
        server={GITHUB_SERVER}
        profile="work"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    expect(await screen.findByTestId("mcp-tool-row-get_file_contents")).toBeTruthy();
    expect(screen.getByTestId("mcp-drawer-enabled-ratio").textContent).toBe("2 / 3");
    expect(screen.getByTestId("mcp-drawer-saved-tokens").textContent).toContain("160 Token");

    // Role badges match Core annotations
    expect(screen.getByText("只读")).toBeTruthy();
    expect(screen.getByText("写入")).toBeTruthy();
    expect(screen.getByText("高危写入")).toBeTruthy();

    // Search filters by description/name
    const searchInput = screen.getByLabelText("搜索工具");
    fireEvent.change(searchInput, { target: { value: "issue" } });
    expect(screen.getByTestId("mcp-tool-row-create_issue")).toBeTruthy();
    expect(screen.queryByTestId("mcp-tool-row-get_file_contents")).toBeNull();
    fireEvent.click(screen.getByLabelText("清空工具搜索"));
    expect(screen.getByTestId("mcp-tool-row-get_file_contents")).toBeTruthy();

    // Filter segmented control: disabled shows only delete_file initially
    fireEvent.click(screen.getByRole("button", { name: "已屏蔽" }));
    expect(screen.getByTestId("mcp-tool-row-delete_file")).toBeTruthy();
    expect(screen.queryByTestId("mcp-tool-row-get_file_contents")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));

    // Batch preset: read-only only disables create_issue too
    fireEvent.click(screen.getByRole("button", { name: "仅保留只读工具" }));
    expect(screen.getByTestId("mcp-drawer-enabled-ratio").textContent).toBe("1 / 3");
    expect(screen.getByTestId("mcp-drawer-saved-tokens").textContent).toContain("410 Token");
    expect(screen.getByText("有 1 项未保存更改")).toBeTruthy();

    // Reset restores baseline, then re-apply read-only and save
    fireEvent.click(screen.getByRole("button", { name: "还原" }));
    expect(screen.getByTestId("mcp-drawer-enabled-ratio").textContent).toBe("2 / 3");
    fireEvent.click(screen.getByRole("button", { name: "仅保留只读工具" }));

    fireEvent.click(screen.getByRole("button", { name: "保存生效" }));
    await waitFor(() => {
      expect(transportMocks.putJSON).toHaveBeenCalledWith(
        "/api/mcp/servers/github/tools?profile=work",
        {
          include: null,
          exclude: ["create_issue", "delete_file"],
          profile: "work",
        },
        expect.anything(),
      );
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("sends include: [] on select-none and include/exclude: null on select-all, and handles 404 older Core gracefully", async () => {
    transportMocks.putJSON.mockResolvedValueOnce({
      ok: true,
      name: "github",
      tools: { include: [] },
    });

    render(
      <McpToolsDrawer
        open
        server={GITHUB_SERVER}
        profile="default"
        initialTools={SAMPLE_TOOLS}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "全部取消" }));
    expect(screen.getByTestId("mcp-drawer-enabled-ratio").textContent).toBe("0 / 3");
    fireEvent.click(screen.getByRole("button", { name: "保存生效" }));

    await waitFor(() => {
      expect(transportMocks.putJSON).toHaveBeenCalledWith(
        "/api/mcp/servers/github/tools",
        { include: [], exclude: null },
        expect.anything(),
      );
    });

    // Older Core 404 surfaces friendly error without crashing
    transportMocks.putJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    fireEvent.click(screen.getByRole("button", { name: "全选" }));
    fireEvent.click(screen.getByRole("button", { name: "保存生效" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("当前内核版本暂不支持按工具粒度保存过滤规则");
  });

  it("P1-2: preserves user dirty toggles during background metadata enrichment and surfaces refresh errors inline when tools exist", async () => {
    let resolveEnrich!: (val: unknown) => void;
    transportMocks.postJSON.mockImplementationOnce(
      () => new Promise((resolve) => { resolveEnrich = resolve; }),
    );

    // Initial tools lack schema_chars/annotations -> triggers silent background enrichment
    const minimalInitialTools = [
      { name: "get_file_contents", description: "Read repository file contents" },
      { name: "create_issue", description: "Create a new GitHub issue" },
      { name: "delete_file", description: "Permanently delete a file" },
    ];

    render(
      <McpToolsDrawer
        open
        server={GITHUB_SERVER}
        profile="work"
        initialTools={minimalInitialTools}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    // Before background probe resolves, user disables create_issue
    const createIssueSwitch = screen.getByRole("switch", { name: "切换工具 create_issue" });
    expect(createIssueSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(createIssueSwitch);
    expect(createIssueSwitch.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByTestId("mcp-drawer-enabled-ratio").textContent).toBe("1 / 3");

    // Background probe resolves with rich schema_chars & annotations
    await act(async () => {
      resolveEnrich({ ok: true, tools: SAMPLE_TOOLS });
      await Promise.resolve();
    });

    // User's toggle MUST survive enrichment AND token savings must update using real schema_chars (1000+640)/4 = 410
    await waitFor(() => {
      expect(screen.getByTestId("mcp-drawer-saved-tokens").textContent).toContain("410 Token");
    });
    expect(
      screen.getByRole("switch", { name: "切换工具 create_issue" }).getAttribute("aria-checked"),
    ).toBe("false");
    expect(screen.getByTestId("mcp-drawer-enabled-ratio").textContent).toBe("1 / 3");

    // Manual refresh failure when tools already exist MUST surface an inline alert without hiding rows
    transportMocks.postJSON.mockRejectedValueOnce(new Error("HTTP 502: Upstream unreachable"));
    fireEvent.click(screen.getByRole("button", { name: "刷新工具列表" }));
    const errAlert = await screen.findByRole("alert");
    expect(errAlert.textContent).toContain("刷新工具列表失败：服务暂时不可用");
    expect(errAlert.textContent).not.toContain("Upstream unreachable");
    expect(screen.getByTestId("mcp-tool-row-get_file_contents")).toBeTruthy();
  });

  it("P1-3: rejects ok:false save responses and ignores stale save completions after server switch or unmount", async () => {
    const onSaved = vi.fn();
    transportMocks.putJSON.mockResolvedValueOnce({
      ok: false,
      name: "github",
      tools: null,
    });

    const { rerender } = render(
      <McpToolsDrawer
        open
        server={GITHUB_SERVER}
        profile="default"
        initialTools={SAMPLE_TOOLS}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "保存生效" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("保存工具配置失败");
    expect(onSaved).not.toHaveBeenCalled();

    // Now test stale save response when target server switches mid-save
    let resolveSlowSave!: (val: unknown) => void;
    transportMocks.putJSON.mockImplementationOnce(
      () => new Promise((resolve) => { resolveSlowSave = resolve; }),
    );
    fireEvent.click(screen.getByRole("button", { name: "保存生效" }));

    const OTHER_SERVER: McpRichServer = {
      ...GITHUB_SERVER,
      name: "linear",
      tools: null,
    };
    rerender(
      <McpToolsDrawer
        open
        server={OTHER_SERVER}
        profile="default"
        initialTools={SAMPLE_TOOLS}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );

    await act(async () => {
      resolveSlowSave({ ok: true, name: "github", tools: null });
      await Promise.resolve();
    });
    expect(onSaved).not.toHaveBeenCalled();
  });
});
