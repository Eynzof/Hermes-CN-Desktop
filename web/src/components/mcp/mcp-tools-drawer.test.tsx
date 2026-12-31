// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
});
