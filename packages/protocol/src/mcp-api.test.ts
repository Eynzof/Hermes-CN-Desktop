import { describe, expect, it } from "vitest";
import {
  ConfigUpdateRequest,
  McpEnabledResponse,
  McpServer,
  McpServerCreate,
  McpServersFullResponse,
  McpTestResult,
} from "./hermes-api";

// 这些 payload 对齐 Hermes-CN-Core/hermes_cli/web_server.py 里 /api/mcp/* 各
// handler 的真实输出（_mcp_server_summary / test），用于
// 锁定桌面版与官方上游接口之间的契约。

describe("McpServersFullResponse (GET /api/mcp/servers)", () => {
  it("parses http + stdio servers as returned by _mcp_server_summary", () => {
    const payload = {
      servers: [
        {
          name: "remote-api",
          transport: "http",
          url: "https://example.com/mcp",
          command: null,
          args: [],
          env: {},
          auth: "oauth",
          enabled: true,
          tools: null,
        },
        {
          name: "smoke-fs",
          transport: "stdio",
          url: null,
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"],
          // 后端会脱敏 env 值，这里仍是字符串。
          env: { SAMPLE_KEY: "sk-***redacted***" },
          auth: null,
          enabled: false,
          tools: ["read_file", "write_file"],
        },
      ],
    };
    const parsed = McpServersFullResponse.parse(payload);
    expect(parsed.servers).toHaveLength(2);
    expect(parsed.servers[0].transport).toBe("http");
    expect(parsed.servers[1].args).toContain("/tmp");
    expect(parsed.servers[1].enabled).toBe(false);
  });

  it("single McpServer matches the POST /api/mcp/servers response", () => {
    const added = McpServer.parse({
      name: "added",
      transport: "stdio",
      command: "uvx",
      args: ["some-server"],
      env: {},
      enabled: true,
      tools: null,
    });
    expect(added.command).toBe("uvx");
  });

  it("preserves plugin source metadata from Core _mcp_server_summary", () => {
    const parsed = McpServersFullResponse.parse({
      servers: [
        {
          name: "plugin-mcp",
          transport: "stdio",
          command: "npx",
          enabled: true,
          source: "plugin",
          plugin: "acme-tools",
        },
      ],
    });
    expect(parsed.servers[0].source).toBe("plugin");
    expect(parsed.servers[0].plugin).toBe("acme-tools");
  });

  it("accepts Core tool filter dict shapes ({ include }, { exclude }, {}), legacy string[], null, and omitted tools (P2-03)", () => {
    const parsed = McpServersFullResponse.parse({
      servers: [
        {
          name: "include-srv",
          transport: "http",
          url: "https://example.com/include",
          enabled: true,
          tools: { include: ["read_file", "list_dir"] },
        },
        {
          name: "exclude-srv",
          transport: "http",
          url: "https://example.com/exclude",
          enabled: true,
          tools: { include: null, exclude: ["delete_file"] },
        },
        {
          name: "empty-dict-srv",
          transport: "stdio",
          command: "npx",
          enabled: true,
          tools: {},
        },
        {
          name: "legacy-array-srv",
          transport: "stdio",
          command: "uvx",
          enabled: true,
          tools: ["search"],
        },
        {
          name: "null-tools-srv",
          transport: "stdio",
          command: "uvx",
          enabled: true,
          tools: null,
        },
        {
          name: "omitted-tools-srv",
          transport: "stdio",
          command: "uvx",
          enabled: true,
        },
      ],
    });
    expect(parsed.servers).toHaveLength(6);
    expect(parsed.servers[0].tools).toEqual({ include: ["read_file", "list_dir"] });
    expect(parsed.servers[1].tools).toEqual({ include: null, exclude: ["delete_file"] });
    expect(parsed.servers[2].tools).toEqual({});
    expect(parsed.servers[3].tools).toEqual(["search"]);
    expect(parsed.servers[4].tools).toBeNull();
    expect(parsed.servers[5].tools).toBeUndefined();
  });
});

describe("McpTestResult (POST /api/mcp/servers/{name}/test)", () => {
  it("parses a successful probe (no error key)", () => {
    const ok = McpTestResult.parse({
      ok: true,
      tools: [
        { name: "read_file", description: "Read a file" },
        { name: "noop", description: null },
      ],
    });
    expect(ok.ok).toBe(true);
    expect(ok.tools).toHaveLength(2);
    // null description 归一为空串。
    expect(ok.tools[1].description).toBe("");
  });

  it("parses a failed probe", () => {
    const fail = McpTestResult.parse({ ok: false, error: "connection refused", tools: [] });
    expect(fail.ok).toBe(false);
    expect(fail.error).toBe("connection refused");
  });
});

describe("McpEnabledResponse (PUT /api/mcp/servers/{name}/enabled)", () => {
  it("parses the toggle response", () => {
    expect(McpEnabledResponse.parse({ ok: true, name: "smoke-fs", enabled: true }).enabled).toBe(true);
  });
});

describe("McpServerCreate (request body)", () => {
  it("accepts stdio with env + auth and http url", () => {
    expect(() =>
      McpServerCreate.parse({
        name: "fs",
        command: "npx",
        args: ["-y", "server"],
        env: { API_KEY: "secret" },
        auth: "oauth",
      }),
    ).not.toThrow();
    expect(() => McpServerCreate.parse({ name: "remote", url: "https://x/mcp" })).not.toThrow();
  });
});

describe("ConfigUpdateRequest (PUT /api/config)", () => {
  it("accepts config with optional unset path segments matching Core web_models.ConfigUpdate", () => {
    expect(ConfigUpdateRequest.parse({ config: { auxiliary: {} } })).toEqual({
      config: { auxiliary: {} },
    });
    expect(
      ConfigUpdateRequest.parse({
        config: {},
        unset: [["personalities", "poet"]],
      }),
    ).toEqual({
      config: {},
      unset: [["personalities", "poet"]],
    });
  });
});
