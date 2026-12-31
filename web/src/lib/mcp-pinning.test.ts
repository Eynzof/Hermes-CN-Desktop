// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpRichToolInfo } from "./mcp-tools";
import {
  applyPinningPatchToConfig,
  buildDrawerPinningPatch,
  buildInitialPinnedDraftMap,
  buildServerDirectPinPatch,
  computePinnedToolsStats,
  countDirtyDrawerChanges,
  countServerPinnedTools,
  EMPTY_TOOL_SEARCH_PINNING_CONFIG,
  isServerPinnedDirect,
  mcpPrefixedToolName,
  patchMcpPinningConfig,
  readToolSearchPinningConfig,
  sanitizeMcpNameComponent,
  sha256HexSync,
} from "./mcp-pinning";

const transportMocks = vi.hoisted(() => ({
  putJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  putJSON: (...args: unknown[]) => transportMocks.putJSON(...args),
}));

beforeEach(() => {
  transportMocks.putJSON.mockReset();
});

describe("sha256HexSync & mcpPrefixedToolName parity with Core tools/mcp/schema.py", () => {
  it("matches standard FIPS 180-4 SHA-256 test vectors synchronously", () => {
    expect(sha256HexSync("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256HexSync("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(
      sha256HexSync("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    expect(sha256HexSync("中文UTF8测试")).toBe(
      "16fe7c51dcd7b25da26d116827927849375fe66157209597f2104cceed1a1ffc",
    );
  });

  it("matches Python tools/mcp/schema.py mcp_prefixed_tool_name vectors byte-for-byte", () => {
    expect(sanitizeMcpNameComponent("my-server.v1")).toBe("my_server_v1");
    expect(sanitizeMcpNameComponent("🚀tool")).toBe("_tool");

    // Normal short name
    expect(mcpPrefixedToolName("github", "get_file_contents")).toBe(
      "mcp__github__get_file_contents",
    );
    // Hyphens, dots, slashes, spaces sanitized to "_"
    expect(mcpPrefixedToolName("my-server.v1", "read/file name")).toBe(
      "mcp__my_server_v1__read_file_name",
    );
    expect(mcpPrefixedToolName("srv.with.dots", "tool.with.dots")).toBe(
      "mcp__srv_with_dots__tool_with_dots",
    );
    // CJK characters sanitized per Unicode codepoint
    expect(mcpPrefixedToolName("中文服务", "读取-文件/内容")).toBe(
      "mcp________________",
    );
    // Exact 64-character boundary: must NOT be truncated or hashed
    const exact64 = mcpPrefixedToolName("a".repeat(30), "b".repeat(27));
    expect(exact64).toBe(`mcp__${"a".repeat(30)}__${"b".repeat(27)}`);
    expect(exact64.length).toBe(64);

    // 65-character name: clamped to 55 + "_" + sha256[:8] (verified against Python hashlib.sha256)
    const clamped65 = mcpPrefixedToolName("a".repeat(30), "b".repeat(28));
    expect(clamped65).toBe(
      "mcp__aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa__bbbbbbbbbbbbbbbbbb_e9bf167b",
    );
    expect(clamped65.length).toBe(64);

    // Long portable plugin server & tool names (verified against Python hashlib.sha256)
    expect(
      mcpPrefixedToolName(
        "portable-plugin-server-with-long-name",
        "very_long_tool_name_exceeding_sixty_four_chars_limit",
      ),
    ).toBe("mcp__portable_plugin_server_with_long_name__very_long_t_48e98311");
    expect(
      mcpPrefixedToolName(
        "plugin.org/very-long-mcp-server-identifier-2026",
        "execute_database_migration_and_verify_checksum_v2",
      ),
    ).toBe("mcp__plugin_org_very_long_mcp_server_identifier_2026__e_e6f2f09f");
  });
});

describe("ToolSearchPinningConfig reading, server summaries, and sparse config patches", () => {
  const githubTools: McpRichToolInfo[] = [
    { name: "get_file_contents", description: "Read file", schema_chars: 1000 },
    { name: "create_issue", description: "Create issue", schema_chars: 800 },
    { name: "delete_file", description: "Delete file", schema_chars: 600 },
  ];

  it("parses tools.tool_search exposure and always_load, respecting mcp-<server> precedence and ignoring null clears", () => {
    const cfg = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: {
            github: "direct",
            "srv.v2": null,
            linear: "deferred",
            "mcp-linear": "direct",
            ignored: "invalid_mode",
          },
          always_load: [
            "todo_list",
            "mcp__github__get_file_contents",
            "mcp__github__get_file_contents",
            " ",
          ],
        },
      },
    });

    expect(isServerPinnedDirect("github", cfg)).toBe(true);
    expect(isServerPinnedDirect("srv.v2", cfg)).toBe(false);
    // Core checks `mcp-<server>` before `<server>`
    expect(isServerPinnedDirect("linear", cfg)).toBe(true);
    expect(cfg.alwaysLoad).toEqual(["todo_list", "mcp__github__get_file_contents"]);
  });

  it("counts pinned tools accurately both before and after probing without cross-server prefix collisions", () => {
    const cfg = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: { docs: "direct" },
          always_load: [
            "todo_list",
            "mcp__foo__read",
            "mcp__foo_bar__write",
            "mcp__github__get_file_contents",
            "mcp__github__delete_file",
          ],
        },
      },
    });

    // Unprobed counts isolate `foo` from `foo_bar` and built-in `todo_list`
    const fooSummary = countServerPinnedTools("foo", cfg, {
      allServerNames: ["foo", "foo_bar", "github", "docs"],
    });
    expect(fooSummary.serverDirect).toBe(false);
    expect(fooSummary.pinnedCount).toBe(1);

    const fooBarSummary = countServerPinnedTools("foo_bar", cfg, {
      allServerNames: ["foo", "foo_bar", "github", "docs"],
    });
    expect(fooBarSummary.pinnedCount).toBe(1);

    // Probed count respects active tool filter (delete_file is excluded)
    const githubSummary = countServerPinnedTools("github", cfg, {
      tools: githubTools,
      filter: { mode: "exclude", include: [], exclude: ["delete_file"] },
    });
    expect(githubSummary.serverDirect).toBe(false);
    expect(githubSummary.pinnedCount).toBe(1);
    expect(githubSummary.pinnedTokens).toBe(250);

    // Whole-server direct
    const docsSummary = countServerPinnedTools("docs", cfg);
    expect(docsSummary.serverDirect).toBe(true);
  });

  it("builds whole-server direct toggle patches without touching other servers or always_load, clearing with null (safe for dotted names & Core always_load)", () => {
    const baseCfg = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: {
            other: "direct",
            "mcp-srv.v1": "deferred",
          },
          always_load: ["todo_list", "mcp__srv_v1__ping"],
        },
      },
    });

    // Turn ON for dotted server name: sets "direct" and clears conflicting `mcp-<name>`
    const enablePatch = buildServerDirectPinPatch("srv.v1", true, baseCfg);
    expect(enablePatch).toEqual({
      tools: {
        tool_search: {
          exposure: {
            "srv.v1": "direct",
            "mcp-srv.v1": null,
          },
        },
      },
    });

    // Apply patch optimistically and verify other entries & always_load stay intact
    const afterEnableRaw = applyPinningPatchToConfig(
      {
        model: { default: "gpt-test" },
        tools: {
          tool_search: {
            exposure: { other: "direct", "mcp-srv.v1": "deferred" },
            always_load: ["todo_list", "mcp__srv_v1__ping"],
          },
        },
      },
      enablePatch!,
    );
    const afterEnableCfg = readToolSearchPinningConfig(afterEnableRaw);
    expect(isServerPinnedDirect("srv.v1", afterEnableCfg)).toBe(true);
    expect(isServerPinnedDirect("other", afterEnableCfg)).toBe(true);
    expect(afterEnableCfg.alwaysLoad).toEqual(["todo_list", "mcp__srv_v1__ping"]);

    // Turn OFF: uses `null` (NOT "deferred" which would shadow always_load, and NOT unset which Core rejects with 422)
    const disablePatch = buildServerDirectPinPatch("srv.v1", false, afterEnableCfg);
    expect(disablePatch).toEqual({
      tools: {
        tool_search: {
          exposure: {
            "srv.v1": null,
          },
        },
      },
    });

    // Turning OFF when already OFF is a no-op
    const afterDisableRaw = applyPinningPatchToConfig(afterEnableRaw, disablePatch!);
    const afterDisableCfg = readToolSearchPinningConfig(afterDisableRaw);
    expect(isServerPinnedDirect("srv.v1", afterDisableCfg)).toBe(false);
    expect(isServerPinnedDirect("other", afterDisableCfg)).toBe(true);
    expect(afterDisableCfg.alwaysLoad).toEqual(["todo_list", "mcp__srv_v1__ping"]);
    expect(buildServerDirectPinPatch("srv.v1", false, afterDisableCfg)).toBeNull();
  });

  it("builds drawer pinning patch preserving unrelated always_load entries, handling >64-char tool names, and cleaning up pins of disabled tools", () => {
    const longToolName = "very_long_tool_name_exceeding_sixty_four_chars_limit";
    const longServer = "portable-plugin-server-with-long-name";
    const longTools: McpRichToolInfo[] = [
      { name: longToolName, description: "Long tool", schema_chars: 1200 },
      { name: "short_tool", description: "Short tool", schema_chars: 400 },
    ];
    const expectedLongWire =
      "mcp__portable_plugin_server_with_long_name__very_long_t_48e98311";

    const currentPinning = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: { other_srv: "direct" },
          always_load: [
            "todo_list",
            "mcp__linear__list_issues",
            `mcp__portable_plugin_server_with_long_name__short_tool`,
          ],
        },
      },
    });

    const initialPins = buildInitialPinnedDraftMap(longServer, longTools, currentPinning);
    expect(initialPins).toEqual({
      [longToolName]: false,
      short_tool: true,
    });

    // Pin longToolName and disable short_tool (which was pinned) -> cleans short_tool, adds clamped long wire name, keeps todo_list & linear!
    const patch = buildDrawerPinningPatch({
      serverName: longServer,
      tools: longTools,
      enabledDraftMap: { [longToolName]: true, short_tool: false },
      pinnedDraftMap: { [longToolName]: true, short_tool: true },
      serverDirectDraft: false,
      currentPinning,
    });
    expect(patch).toEqual({
      tools: {
        tool_search: {
          always_load: [
            "todo_list",
            "mcp__linear__list_issues",
            expectedLongWire,
          ],
        },
      },
    });

    // No pinning changes -> returns null (no redundant PUT /api/config)
    const noopPatch = buildDrawerPinningPatch({
      serverName: longServer,
      tools: longTools,
      enabledDraftMap: { [longToolName]: true, short_tool: true },
      pinnedDraftMap: initialPins,
      serverDirectDraft: false,
      currentPinning,
    });
    expect(noopPatch).toBeNull();
  });

  it("clears stale server-level deferred exposure when pinning single tools so Core always_load takes effect", () => {
    const currentPinning = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: { github: "deferred" },
          always_load: ["todo_list"],
        },
      },
    });

    const patch = buildDrawerPinningPatch({
      serverName: "github",
      tools: githubTools,
      enabledDraftMap: { get_file_contents: true, create_issue: true, delete_file: false },
      pinnedDraftMap: { get_file_contents: true, create_issue: false, delete_file: false },
      serverDirectDraft: false,
      currentPinning,
    });
    expect(patch).toEqual({
      tools: {
        tool_search: {
          exposure: { github: null },
          always_load: ["todo_list", "mcp__github__get_file_contents"],
        },
      },
    });
  });

  it("computes drawer pinned stats accurately for single-tool pinning and whole-server direct mode", () => {
    const enabled = { get_file_contents: true, create_issue: true, delete_file: false };
    const pinned = { get_file_contents: true, create_issue: false, delete_file: true };

    const singleStats = computePinnedToolsStats(githubTools, enabled, pinned, false);
    expect(singleStats).toEqual({
      pinnedCount: 1,
      pinnedTokens: 250,
    });

    // Whole-server direct covers all enabled tools (get_file_contents=250 + create_issue=200)
    const directStats = computePinnedToolsStats(githubTools, enabled, pinned, true);
    expect(directStats).toEqual({
      pinnedCount: 2,
      pinnedTokens: 450,
    });
  });

  it("sends sparse PUT /api/config with profile query parameter via patchMcpPinningConfig", async () => {
    transportMocks.putJSON.mockResolvedValueOnce({ ok: true });
    const res = await patchMcpPinningConfig(
      { tools: { tool_search: { exposure: { github: "direct" } } } },
      "work",
    );
    expect(res.ok).toBe(true);
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/config?profile=work",
      {
        config: { tools: { tool_search: { exposure: { github: "direct" } } } },
      },
      expect.anything(),
    );

    expect(EMPTY_TOOL_SEARCH_PINNING_CONFIG).toEqual({
      exposure: {},
      rawExposure: {},
      alwaysLoad: [],
    });
  });

  it("P1-1: keeps dirty count >= 1 and builds cleanup patch when a disabled tool still awaits always_load removal after partial failure", () => {
    // Already disabled on open with untouched stale always_load -> 0 dirty
    expect(
      countDirtyDrawerChanges(
        githubTools,
        { get_file_contents: true, create_issue: true, delete_file: false },
        { get_file_contents: true, create_issue: true, delete_file: false },
        { get_file_contents: false, create_issue: false, delete_file: true },
        { get_file_contents: false, create_issue: false, delete_file: true },
        false,
        false,
      ),
    ).toBe(0);

    // Filter already committed disabled, pinnedDraftMap explicitly cleared to false while pinnedBaselineMap is still true
    expect(
      countDirtyDrawerChanges(
        githubTools,
        { get_file_contents: false, create_issue: true, delete_file: false },
        { get_file_contents: false, create_issue: true, delete_file: false },
        { get_file_contents: true, create_issue: false, delete_file: false },
        { get_file_contents: false, create_issue: false, delete_file: false },
        false,
        false,
      ),
    ).toBe(1);

    const retryPatch = buildDrawerPinningPatch({
      serverName: "github",
      tools: githubTools,
      baselineEnabledMap: { get_file_contents: false, create_issue: true, delete_file: false },
      enabledDraftMap: { get_file_contents: false, create_issue: true, delete_file: false },
      pinnedDraftMap: { get_file_contents: false, create_issue: false, delete_file: false },
      serverDirectDraft: false,
      currentPinning: readToolSearchPinningConfig({
        tools: {
          tool_search: {
            always_load: ["todo_list", "mcp__github__get_file_contents"],
          },
        },
      }),
    });
    expect(retryPatch).toEqual({
      tools: {
        tool_search: {
          always_load: ["todo_list"],
        },
      },
    });
  });

  it("P1-2: counts unprobed 49-56 char server names, prevents my-app/my_app double-counting, respects claimedWireNames and known filters", () => {
    // 50-char server name -> prefix length is 57 (> 55), short tool stays <= 64 (unclamped), long tool clamps to 64
    const srv50 = "s".repeat(50);
    const shortWire = mcpPrefixedToolName(srv50, "ping");
    const longWire = mcpPrefixedToolName(srv50, "execute_long_operation_name");
    expect(shortWire.length).toBe(61);
    expect(longWire.length).toBe(64);

    const cfg50 = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          always_load: ["todo_list", shortWire, longWire],
        },
      },
    });
    expect(countServerPinnedTools(srv50, cfg50).pinnedCount).toBe(2);

    // Same-sanitized siblings (`my-app` vs `my_app`, and `my-app` vs `my.app`) must never double-count
    const siblingCfg = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          always_load: ["mcp__my_app__ping"],
        },
      },
    });
    const hyphenCount = countServerPinnedTools("my-app", siblingCfg, {
      allServerNames: ["my-app", "my_app"],
    }).pinnedCount;
    const underscoreCount = countServerPinnedTools("my_app", siblingCfg, {
      allServerNames: ["my-app", "my_app"],
    }).pinnedCount;
    expect(hyphenCount + underscoreCount).toBe(1);
    expect(underscoreCount).toBe(1);

    const hyphenVsDot =
      countServerPinnedTools("my-app", siblingCfg, {
        allServerNames: ["my-app", "my.app"],
      }).pinnedCount +
      countServerPinnedTools("my.app", siblingCfg, {
        allServerNames: ["my-app", "my.app"],
      }).pinnedCount;
    expect(hyphenVsDot).toBe(1);

    // Wire name claimed by a probed sibling is excluded from unprobed server count
    expect(
      countServerPinnedTools("my_app", siblingCfg, {
        allServerNames: ["my_app"],
        claimedWireNames: new Set(["mcp__my_app__ping"]),
      }).pinnedCount,
    ).toBe(0);

    // Unprobed filter awareness: include intersects exact wire names, exclude drops excluded wire names
    const filterCfg = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          always_load: [
            "mcp__github__get_file_contents",
            "mcp__github__create_issue",
            "mcp__github__delete_file",
          ],
        },
      },
    });
    expect(
      countServerPinnedTools("github", filterCfg, {
        filter: { mode: "include", include: ["get_file_contents"], exclude: [] },
      }).pinnedCount,
    ).toBe(1);
    expect(
      countServerPinnedTools("github", filterCfg, {
        filter: { mode: "include", include: [], exclude: [] },
      }).pinnedCount,
    ).toBe(0);
    expect(
      countServerPinnedTools("github", filterCfg, {
        filter: { mode: "exclude", include: [], exclude: ["delete_file", "create_issue"] },
      }).pinnedCount,
    ).toBe(1);
  });

  it("P1-3: clears shadowed deferred/codemode exposure on both mcp-<server> and <server> when mixed hand-written exposure keys coexist", () => {
    // Turning off whole-server direct when `mcp-github: direct` AND `github: deferred` coexist + single tool pinned
    const mixedDirectAndDeferred = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: {
            "mcp-github": "direct",
            github: "deferred",
            other: "direct",
          },
          always_load: ["mcp__github__get_file_contents"],
        },
      },
    });
    const turnOffPatch = buildDrawerPinningPatch({
      serverName: "github",
      tools: githubTools,
      enabledDraftMap: { get_file_contents: true, create_issue: true, delete_file: false },
      pinnedDraftMap: { get_file_contents: true, create_issue: false, delete_file: false },
      serverDirectDraft: false,
      currentPinning: mixedDirectAndDeferred,
    });
    expect(turnOffPatch).toEqual({
      tools: {
        tool_search: {
          exposure: {
            "mcp-github": null,
            github: null,
          },
        },
      },
    });

    // Pinning single tool when `mcp-github: deferred` AND `github: codemode` both exist
    const mixedDeferredAndCodemode = readToolSearchPinningConfig({
      tools: {
        tool_search: {
          exposure: {
            "mcp-github": "deferred",
            github: "codemode",
          },
          always_load: [],
        },
      },
    });
    const pinSinglePatch = buildDrawerPinningPatch({
      serverName: "github",
      tools: githubTools,
      enabledDraftMap: { get_file_contents: true, create_issue: true, delete_file: false },
      pinnedDraftMap: { get_file_contents: true, create_issue: false, delete_file: false },
      serverDirectDraft: false,
      currentPinning: mixedDeferredAndCodemode,
    });
    expect(pinSinglePatch).toEqual({
      tools: {
        tool_search: {
          exposure: {
            "mcp-github": null,
            github: null,
          },
          always_load: ["mcp__github__get_file_contents"],
        },
      },
    });
  });
});
