// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpServer } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import { McpAddDialog } from "./mcp-add-dialog";
import { McpServerCard } from "./mcp-server-card";

const mocks = vi.hoisted(() => ({
  addMutate: vi.fn(),
  oauthAuthorize: vi.fn().mockResolvedValue(false),
}));

vi.mock("@/hooks/use-mcp", () => ({
  useAddMcpServer: () => ({ mutate: mocks.addMutate, isPending: false }),
}));

vi.mock("@/hooks/use-mcp-oauth", () => ({
  useMcpOAuth: () => ({
    busy: false,
    authorizing: false,
    message: "",
    authorize: mocks.oauthAuthorize,
    cancel: vi.fn(),
    logout: vi.fn(),
  }),
}));

beforeEach(() => {
  mocks.addMutate.mockReset();
  mocks.oauthAuthorize.mockReset().mockResolvedValue(false);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("McpAddDialog transport-aware env handling (T1-7)", () => {
  it("hides env input in HTTP/SSE mode and never submits env (preventing Core 400)", () => {
    render(<McpAddDialog existingNames={[]} onClose={vi.fn()} onSaved={vi.fn()} />);

    // Default transport is HTTP/SSE: env textarea must NOT be rendered.
    expect(screen.queryByPlaceholderText(/API_KEY=secret/)).toBeNull();

    // Switch to stdio, type env, then switch back to HTTP/SSE.
    fireEvent.change(screen.getByLabelText("传输方式"), { target: { value: "stdio" } });
    const envArea = screen.getByPlaceholderText(/API_KEY=secret/);
    fireEvent.change(envArea, { target: { value: "API_KEY=secret" } });

    fireEvent.change(screen.getByLabelText("传输方式"), { target: { value: "http" } });
    expect(screen.queryByPlaceholderText(/API_KEY=secret/)).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("例如 filesystem"), { target: { value: "remote-mcp" } });
    fireEvent.change(screen.getByPlaceholderText("https://example.com/mcp"), {
      target: { value: "https://example.com/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(mocks.addMutate).toHaveBeenCalledTimes(1);
    const body = mocks.addMutate.mock.calls[0][0];
    expect(body).toEqual({ name: "remote-mcp", url: "https://example.com/mcp" });
    expect(body.env).toBeUndefined();
  });

  it("renders and submits env in stdio mode", () => {
    render(<McpAddDialog existingNames={[]} onClose={vi.fn()} onSaved={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("传输方式"), { target: { value: "stdio" } });
    fireEvent.change(screen.getByPlaceholderText("例如 filesystem"), { target: { value: "local-fs" } });
    fireEvent.change(screen.getByPlaceholderText("npx"), { target: { value: "npx" } });
    fireEvent.change(screen.getByPlaceholderText(/API_KEY=secret/), {
      target: { value: "TOKEN=abc123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(mocks.addMutate).toHaveBeenCalledTimes(1);
    expect(mocks.addMutate.mock.calls[0][0]).toEqual({
      name: "local-fs",
      command: "npx",
      env: { TOKEN: "abc123" },
    });
  });
});

describe("McpServerCard plugin-sourced MCP guard (T1-7 / P1-8 / R3-P2)", () => {
  it("disables only delete and hides OAuth logout for plugin MCP while keeping OAuth authorize and enable/disable toggle operational", () => {
    const onDelete = vi.fn();
    const onToggle = vi.fn();
    const onTest = vi.fn();
    const pluginServer: McpServer = {
      name: "bundled-http-tools",
      transport: "http",
      url: "https://plugin.example/mcp",
      args: [],
      env: {},
      auth: "oauth",
      enabled: true,
      source: "plugin",
      plugin: "acme-plugin",
    };

    render(
      <ConfirmProvider>
        <McpServerCard
          server={pluginServer}
          testing={false}
          reloading={false}
          toggling={false}
          onTest={onTest}
          onToggle={onToggle}
          onDelete={onDelete}
        />
      </ConfirmProvider>,
    );

    expect(screen.getByText("插件 · acme-plugin")).toBeTruthy();
    expect(screen.getByText(/由插件「acme-plugin」提供/)).toBeTruthy();

    // Only Delete is disabled (Core returns 409 for plugin-sourced MCP delete).
    const deleteBtn = screen.getByRole("button", { name: /无法删除/ }) as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(true);
    fireEvent.click(deleteBtn);
    expect(onDelete).not.toHaveBeenCalled();

    // Core returns 404 on OAuth logout for plugin-sourced servers, so logout button must be hidden.
    expect(screen.queryByRole("button", { name: "退出登录" })).toBeNull();

    // Core natively supports HTTP OAuth authorization and enabled toggle for plugin MCP servers.
    const oauthBtn = screen.getByRole("button", { name: "重新授权" }) as HTMLButtonElement;
    expect(oauthBtn.disabled).toBe(false);
    fireEvent.click(oauthBtn);
    expect(mocks.oauthAuthorize).toHaveBeenCalledTimes(1);

    const toggleBtn = screen.getByRole("button", { name: "停用" }) as HTMLButtonElement;
    expect(toggleBtn.disabled).toBe(false);
    fireEvent.click(toggleBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);

    // Test button remains clickable for plugin-managed servers.
    const testBtn = screen.getByRole("button", { name: "测试连接" }) as HTMLButtonElement;
    expect(testBtn.disabled).toBe(false);
    fireEvent.click(testBtn);
    expect(onTest).toHaveBeenCalledTimes(1);

    // Non-plugin OAuth server still shows logout button.
    cleanup();
    const userServer: McpServer = {
      name: "user-http-tools",
      transport: "http",
      url: "https://user.example/mcp",
      args: [],
      env: {},
      auth: "oauth",
      enabled: true,
    };
    render(
      <ConfirmProvider>
        <McpServerCard
          server={userServer}
          testing={false}
          reloading={false}
          toggling={false}
          onTest={onTest}
          onToggle={onToggle}
          onDelete={onDelete}
        />
      </ConfirmProvider>,
    );
    expect(screen.getByRole("button", { name: "退出登录" })).toBeTruthy();
  });
});
