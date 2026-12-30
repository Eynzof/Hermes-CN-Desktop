// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  DiscoveredMcpServerPreview,
  ResolveDiscoveredMcpResult,
} from "@/lib/tauri-bridge-parts/mcp-discovery";
import { buildMcpCreatePayload } from "@/hooks/use-mcp";
import { McpDiscoveryBanner } from "./mcp-discovery-banner";
import { McpDiscoveryImportDialog } from "./mcp-discovery-dialog";

const mocks = vi.hoisted(() => ({
  createMcpServer: vi.fn(),
  invalidateMcpServers: vi.fn().mockResolvedValue(undefined),
  resolve: vi.fn<(ids: string[]) => Promise<ResolveDiscoveredMcpResult>>(),
}));

vi.mock("@/hooks/use-mcp", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/use-mcp")>("@/hooks/use-mcp");
  return {
    ...actual,
    createMcpServer: (...args: unknown[]) => mocks.createMcpServer(...args),
    useInvalidateMcpServers: () => mocks.invalidateMcpServers,
  };
});

const SAMPLE_CANDIDATES: DiscoveredMcpServerPreview[] = [
  {
    id: "claude-code:github",
    name: "github",
    sourceTool: "Claude Code",
    sourceTools: ["Claude Code", "Cursor"],
    sourcePath: "~/.claude.json",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    envKeys: [
      { key: "GITHUB_TOKEN", sensitive: true, preview: "已脱敏" },
      { key: "LOG_LEVEL", sensitive: false, preview: "info" },
    ],
    headerKeys: [],
  },
  {
    id: "codex:linear",
    name: "linear",
    sourceTool: "Codex",
    sourceTools: ["Codex"],
    sourcePath: "~/.codex/config.toml",
    transport: "http",
    args: [],
    url: "https://mcp.linear.app/sse",
    auth: "header",
    envKeys: [],
    headerKeys: [{ key: "Authorization", sensitive: true, preview: "已脱敏" }],
  },
  {
    id: "cursor:existing-srv",
    name: "existing-srv",
    sourceTool: "Cursor",
    sourceTools: ["Cursor"],
    sourcePath: "~/.cursor/mcp.json",
    transport: "stdio",
    command: "uvx",
    args: ["mcp-demo"],
    envKeys: [],
    headerKeys: [],
  },
];

beforeEach(() => {
  mocks.createMcpServer.mockReset().mockResolvedValue({
    name: "ok",
    transport: "stdio",
    args: [],
    env: {},
    enabled: true,
  });
  mocks.invalidateMcpServers.mockReset().mockResolvedValue(undefined);
  mocks.resolve.mockReset();
  Object.defineProperty(window, "hermesDesktop", {
    configurable: true,
    value: {
      windowType: "tauri",
      mcpDiscovery: {
        discover: vi.fn(),
        resolve: mocks.resolve,
      },
    },
  });
});

afterEach(() => {
  cleanup();
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  vi.clearAllMocks();
});

describe("buildMcpCreatePayload", () => {
  it("builds HTTP payload with bearer_token and omits env/args", () => {
    const body = buildMcpCreatePayload({
      id: "codex:linear",
      name: "linear",
      sourceTool: "Codex",
      transport: "http",
      url: "https://mcp.linear.app/sse",
      auth: "header",
      bearerToken: "lin_secret_token",
      args: ["should-not-pass"],
      env: { SHOULD_NOT: "pass" },
    });
    expect(body).toEqual({
      name: "linear",
      url: "https://mcp.linear.app/sse",
      auth: "header",
      bearer_token: "lin_secret_token",
    });
  });

  it("drops auth=header when bearerToken is missing or literal 'Bearer'", () => {
    expect(
      buildMcpCreatePayload({
        id: "codex:no-tok",
        name: "no-tok",
        sourceTool: "Codex",
        transport: "http",
        url: "https://mcp.example/sse",
        auth: "header",
      }),
    ).toEqual({
      name: "no-tok",
      url: "https://mcp.example/sse",
    });

    expect(
      buildMcpCreatePayload({
        id: "codex:lit-bearer",
        name: "lit-bearer",
        sourceTool: "Codex",
        transport: "http",
        url: "https://mcp.example/sse",
        auth: "header",
        bearerToken: "Bearer",
      }),
    ).toEqual({
      name: "lit-bearer",
      url: "https://mcp.example/sse",
    });
  });

  it("builds stdio payload with args and env and omits url/auth", () => {
    const body = buildMcpCreatePayload({
      id: "claude-code:github",
      name: "github",
      sourceTool: "Claude Code",
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "ghp_123" },
    });
    expect(body).toEqual({
      name: "github",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "ghp_123" },
    });
  });
});

describe("McpDiscoveryBanner", () => {
  it("shows unimported count, source tool pills, and triggers open/dismiss callbacks", () => {
    const onOpen = vi.fn();
    const onDismiss = vi.fn();
    render(
      <McpDiscoveryBanner
        candidates={SAMPLE_CANDIDATES.slice(0, 2)}
        onOpenDialog={onOpen}
        onDismiss={onDismiss}
      />,
    );

    expect(screen.getByText("在本机发现 2 个可导入的 MCP 服务")).toBeTruthy();
    expect(screen.getByText("Claude Code")).toBeTruthy();
    expect(screen.getByText("Cursor")).toBeTruthy();
    expect(screen.getByText("Codex")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "选择导入…" }));
    expect(onOpen).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "暂不导入" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("McpDiscoveryImportDialog", () => {
  it("keeps the import list scrollable within the viewport, reserving room for the actions", () => {
    const css = readFileSync(resolve(__dirname, "mcp.module.css"), "utf8");
    const dialog = css.match(/\.discoveryDialog\s*\{([^}]+)\}/)?.[1];
    const list = css.match(/\.discoveryList\s*\{([^}]+)\}/)?.[1];
    expect(dialog).toContain("width: min(760px, calc(100vw - 48px))");
    expect(dialog).toContain("max-height: min(800px, calc(100vh - 72px))");
    expect(list).toContain("max-height: min(580px, calc(100vh - 280px))");
    expect(list).toContain("overflow-y: auto");
  });

  it("renders masked env badges, disables conflicting servers, skips unchecked items, and imports only selected servers", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onImported = vi.fn();
    const onClose = vi.fn();

    mocks.resolve.mockResolvedValue({
      servers: [
        {
          id: "codex:linear",
          name: "linear",
          sourceTool: "Codex",
          transport: "http",
          url: "https://mcp.linear.app/sse",
          auth: "header",
          bearerToken: "lin_real_token",
        },
      ],
      missingIds: [],
    });

    render(
      <QueryClientProvider client={qc}>
        <McpDiscoveryImportDialog
          candidates={SAMPLE_CANDIDATES}
          existingNames={["existing-srv"]}
          profile="default"
          isScopeActive={() => true}
          onClose={onClose}
          onImported={onImported}
        />
      </QueryClientProvider>,
    );

    // Masked sensitive badge shown; non-sensitive value shown cleanly.
    expect(screen.getByText("GITHUB_TOKEN · 已脱敏")).toBeTruthy();
    expect(screen.getByText("Authorization · 已脱敏")).toBeTruthy();

    // Conflicting server is disabled & marked clearly.
    expect(screen.getByText("与当前配置同名，将跳过")).toBeTruthy();
    const existingCb = screen.getByRole("checkbox", { name: /existing-srv/ }) as HTMLInputElement;
    expect(existingCb.disabled).toBe(true);
    expect(existingCb.checked).toBe(false);

    // Non-conflicting servers are checked by default -> button reads 2.
    const githubCb = screen.getByRole("checkbox", { name: /github/ }) as HTMLInputElement;
    const linearCb = screen.getByRole("checkbox", { name: /linear/ }) as HTMLInputElement;
    expect(githubCb.checked).toBe(true);
    expect(linearCb.checked).toBe(true);
    expect(screen.getByRole("button", { name: "导入所选（2 个）" })).toBeTruthy();

    // Uncheck github -> only linear stays selected.
    fireEvent.click(githubCb);
    expect(githubCb.checked).toBe(false);
    const importBtn = screen.getByRole("button", { name: "导入所选（1 个）" });

    fireEvent.click(importBtn);

    await waitFor(() => {
      expect(mocks.resolve).toHaveBeenCalledWith(["codex:linear"]);
    });
    await waitFor(() => {
      expect(mocks.createMcpServer).toHaveBeenCalledTimes(1);
    });
    expect(mocks.createMcpServer).toHaveBeenCalledWith(
      {
        name: "linear",
        url: "https://mcp.linear.app/sse",
        auth: "header",
        bearer_token: "lin_real_token",
      },
      "default",
    );
    expect(mocks.invalidateMcpServers).toHaveBeenCalledTimes(1);
    expect(onImported).toHaveBeenCalledWith({
      succeeded: ["linear"],
      failed: [],
      warnings: [],
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports select-all / deselect-all toggle and enforces single selection among same-name variants", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const variants: DiscoveredMcpServerPreview[] = [
      {
        id: "claude-code:github",
        name: "github",
        sourceTool: "Claude Code",
        sourceTools: ["Claude Code"],
        sourcePath: "~/.claude.json",
        transport: "stdio",
        command: "npx",
        args: ["-y", "gh-stdio"],
        envKeys: [],
        headerKeys: [],
      },
      {
        id: "codex:github",
        name: "github",
        sourceTool: "Codex",
        sourceTools: ["Codex"],
        sourcePath: "~/.codex/config.toml",
        transport: "http",
        args: [],
        url: "https://api.githubcopilot.com/mcp/",
        envKeys: [],
        headerKeys: [],
      },
    ];

    render(
      <QueryClientProvider client={qc}>
        <McpDiscoveryImportDialog
          candidates={variants}
          existingNames={[]}
          profile="default"
          isScopeActive={() => true}
          onClose={vi.fn()}
          onImported={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(2);
    // First variant checked by default, second unchecked to avoid duplicate name collision.
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);

    // Checking the second variant switches selection cleanly from first to second.
    fireEvent.click(checkboxes[1]);
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);

    // Deselect all -> import button disabled with 0.
    fireEvent.click(screen.getByRole("button", { name: "取消全选" }));
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(false);
    expect((screen.getByRole("button", { name: "导入所选（0 个）" }) as HTMLButtonElement).disabled).toBe(true);

    // Select all -> checks one candidate per unique server name.
    fireEvent.click(screen.getByRole("button", { name: "全选可导入" }));
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
  });

  it("filters out stale selected IDs when existingNames updates while dialog is open", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onImported = vi.fn();
    mocks.resolve.mockResolvedValue({
      servers: [
        {
          id: "codex:linear",
          name: "linear",
          sourceTool: "Codex",
          transport: "http",
          url: "https://mcp.linear.app/sse",
        },
      ],
      missingIds: [],
    });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <McpDiscoveryImportDialog
          candidates={SAMPLE_CANDIDATES}
          existingNames={["existing-srv"]}
          profile="default"
          isScopeActive={() => true}
          onClose={vi.fn()}
          onImported={onImported}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("button", { name: "导入所选（2 个）" })).toBeTruthy();

    // Background refetch discovers that "github" now exists on the active profile.
    rerender(
      <QueryClientProvider client={qc}>
        <McpDiscoveryImportDialog
          candidates={SAMPLE_CANDIDATES}
          existingNames={["existing-srv", "github"]}
          profile="default"
          isScopeActive={() => true}
          onClose={vi.fn()}
          onImported={onImported}
        />
      </QueryClientProvider>,
    );

    // Count must drop immediately from 2 to 1, and submitting must NEVER include github.
    const importBtn = screen.getByRole("button", { name: "导入所选（1 个）" });
    fireEvent.click(importBtn);

    await waitFor(() => {
      expect(mocks.resolve).toHaveBeenCalledWith(["codex:linear"]);
    });
  });
});
