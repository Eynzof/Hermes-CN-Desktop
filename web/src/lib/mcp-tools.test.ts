// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildInitialToolDraftMap,
  buildMcpToolsUpdatePayload,
  classifyMcpToolRole,
  computeMcpToolsStats,
  countDirtyTools,
  estimateToolTokens,
  fetchMcpServersRich,
  isMcpToolsSchemaError,
  isToolEnabledByFilter,
  normalizeMcpToolFilter,
  probeMcpServerTools,
  saveMcpServerToolsFilter,
  type McpRichToolInfo,
} from "./mcp-tools";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
  putJSON: (...args: unknown[]) => transportMocks.putJSON(...args),
}));

beforeEach(() => {
  transportMocks.fetchJSON.mockReset();
  transportMocks.postJSON.mockReset();
  transportMocks.putJSON.mockReset();
});

describe("mcp-tools pure filter, role & token helpers", () => {
  const sampleTools: McpRichToolInfo[] = [
    {
      name: "get_file_contents",
      description: "Read file contents",
      schema_chars: 1040,
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    {
      name: "create_issue",
      description: "Create an issue",
      schema_chars: 1000,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    {
      name: "delete_file",
      description: "Delete a file permanently",
      schema_chars: 640,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    {
      name: "list_commits",
      description: "List repository commits",
    },
  ];

  it("normalizes null, legacy array, include/exclude dict, and disabled_tools shapes", () => {
    expect(normalizeMcpToolFilter({ tools: null })).toEqual({
      mode: "all",
      include: [],
      exclude: [],
    });
    expect(normalizeMcpToolFilter({ tools: ["get_file_contents"] })).toEqual({
      mode: "include",
      include: ["get_file_contents"],
      exclude: [],
    });
    expect(normalizeMcpToolFilter({ tools: { include: [], exclude: ["a"] } })).toEqual({
      mode: "include",
      include: [],
      exclude: [],
    });
    expect(normalizeMcpToolFilter({ tools: { exclude: ["delete_file", "create_issue"] } })).toEqual({
      mode: "exclude",
      include: [],
      exclude: ["delete_file", "create_issue"],
    });
    expect(normalizeMcpToolFilter({ disabled_tools: ["delete_file"] })).toEqual({
      mode: "exclude",
      include: [],
      exclude: ["delete_file"],
    });
  });

  it("evaluates enabled state per tool and builds initial draft map accurately", () => {
    const excludeFilter = normalizeMcpToolFilter({ tools: { exclude: ["delete_file"] } });
    expect(isToolEnabledByFilter("get_file_contents", excludeFilter)).toBe(true);
    expect(isToolEnabledByFilter("delete_file", excludeFilter)).toBe(false);

    const includeEmpty = normalizeMcpToolFilter({ tools: { include: [] } });
    expect(isToolEnabledByFilter("get_file_contents", includeEmpty)).toBe(false);

    expect(buildInitialToolDraftMap(sampleTools, excludeFilter)).toEqual({
      get_file_contents: true,
      create_issue: true,
      delete_file: false,
      list_commits: true,
    });
  });

  it("classifies tool roles from Core annotations first and falls back to verb heuristic", () => {
    expect(classifyMcpToolRole(sampleTools[0]!)).toBe("readonly");
    expect(classifyMcpToolRole(sampleTools[1]!)).toBe("write");
    expect(classifyMcpToolRole(sampleTools[2]!)).toBe("destructive");
    expect(classifyMcpToolRole(sampleTools[3]!)).toBe("readonly");
    expect(classifyMcpToolRole({ name: "drop_table", description: "Drop SQL table" })).toBe("destructive");
    expect(classifyMcpToolRole({ name: "custom_action", description: "Mutates remote state" })).toBe("write");
  });

  it("estimates tokens from real schema_chars (chars / 4) and computes live savings stats", () => {
    expect(estimateToolTokens(sampleTools[0]!)).toBe(260);
    expect(estimateToolTokens(sampleTools[1]!)).toBe(250);
    expect(estimateToolTokens(sampleTools[2]!)).toBe(160);
    expect(estimateToolTokens(sampleTools[3]!)).toBeGreaterThan(24);

    const draft = {
      get_file_contents: true,
      create_issue: false,
      delete_file: false,
      list_commits: true,
    };
    const stats = computeMcpToolsStats(sampleTools, draft);
    expect(stats.total).toBe(4);
    expect(stats.enabledCount).toBe(2);
    expect(stats.disabledCount).toBe(2);
    expect(stats.readonlyEnabled).toBe(2);
    expect(stats.writeEnabled).toBe(0);
    expect(stats.savedTokens).toBe(410);
    expect(stats.activeTokens + stats.savedTokens).toBe(stats.totalTokens);
  });

  it("builds Core-compatible PUT /api/mcp/servers/{name}/tools payloads for all/none/partial selections", () => {
    const allOn = {
      get_file_contents: true,
      create_issue: true,
      delete_file: true,
      list_commits: true,
    };
    expect(buildMcpToolsUpdatePayload(sampleTools, allOn, "work")).toEqual({
      include: null,
      exclude: null,
      profile: "work",
    });

    const allOff = {
      get_file_contents: false,
      create_issue: false,
      delete_file: false,
      list_commits: false,
    };
    expect(buildMcpToolsUpdatePayload(sampleTools, allOff, "default")).toEqual({
      include: [],
      exclude: null,
    });

    const partial = {
      get_file_contents: true,
      create_issue: false,
      delete_file: false,
      list_commits: true,
    };
    expect(buildMcpToolsUpdatePayload(sampleTools, partial, "work")).toEqual({
      include: null,
      exclude: ["create_issue", "delete_file"],
      profile: "work",
    });

    expect(countDirtyTools(sampleTools, allOn, partial)).toBe(2);
  });

  it("detects Zod tools-schema mismatch errors for graceful rich fallback", () => {
    const zodErr = new Error("Expected array, received object at tools");
    zodErr.name = "ZodError";
    expect(isMcpToolsSchemaError(zodErr)).toBe(true);
    expect(isMcpToolsSchemaError(new Error("HTTP 502: Bad Gateway"))).toBe(false);
  });
});

describe("mcp-tools transport integration", () => {
  it("calls POST /api/mcp/servers/{name}/test preserving schema_chars and annotations", async () => {
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      tools: [
        {
          name: "get_file_contents",
          description: "Read file",
          schema_chars: 1040,
          annotations: { readOnlyHint: true },
        },
      ],
    });

    const res = await probeMcpServerTools("github", "work", { refresh: true });
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/mcp/servers/github/test?refresh=true&profile=work",
      {},
      expect.anything(),
    );
    expect(res.tools[0]?.schema_chars).toBe(1040);
    expect(res.tools[0]?.annotations?.readOnlyHint).toBe(true);
  });

  it("calls PUT /api/mcp/servers/{name}/tools with profile scoping", async () => {
    transportMocks.putJSON.mockResolvedValueOnce({
      ok: true,
      name: "github",
      tools: { exclude: ["delete_file"] },
    });

    const res = await saveMcpServerToolsFilter(
      "github",
      { include: null, exclude: ["delete_file"], profile: "work" },
      "work",
    );
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/mcp/servers/github/tools?profile=work",
      { include: null, exclude: ["delete_file"], profile: "work" },
      expect.anything(),
    );
    expect(res.ok).toBe(true);
  });

  it("fetches rich server summaries accepting dict tools filters", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      servers: [
        {
          name: "github",
          transport: "http",
          url: "https://api.githubcopilot.com/mcp/",
          args: [],
          env: {},
          enabled: true,
          tools: { exclude: ["delete_file"] },
        },
      ],
    });

    const list = await fetchMcpServersRich("work");
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/mcp/servers?profile=work",
      { signal: undefined },
      expect.anything(),
    );
    expect(list).toHaveLength(1);
    expect(list[0]?.tools).toEqual({ exclude: ["delete_file"] });
  });
});
