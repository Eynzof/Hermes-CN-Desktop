import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContextInventoryResult } from "@hermes/protocol";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/lib/gateway-client", async (original) => ({
  ...(await original<typeof import("@/lib/gateway-client")>()),
  getGatewayClient: () => ({ request }),
}));

import { GatewayRpcError } from "@/lib/gateway-client";
import {
  configurableToolset,
  contextItemRoute,
  contextLayout,
  fetchContextInventory,
  fetchContextItemText,
  orderedGroups,
  percentText,
  relativeTime,
  thresholdChoices,
} from "./context-inventory";

const missing = () => new GatewayRpcError(-32601, "unknown method");
const inventory = (extra: object = {}) => ContextInventoryResult.parse({
  status: "ready",
  context_max: 200_000,
  context_used: 13_000,
  compression: { enabled: true, threshold_tokens: 150_000, min_threshold_percent: 75, count: 0, last_at: null },
  ...extra,
});

beforeEach(() => request.mockReset());

describe("fetchContextInventory", () => {
  it("returns the itemised window from a current kernel", async () => {
    request.mockResolvedValueOnce({ status: "ready", groups: [{ id: "tools", tokens: 5, items: [] }] });
    expect(await fetchContextInventory("s1")).toMatchObject({ status: "ready", detailed: true, sessionId: "s1" });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("falls back to category totals on a kernel without the itemised call", async () => {
    request.mockRejectedValueOnce(missing()).mockResolvedValueOnce({
      categories: [
        { id: "tool_definitions", tokens: 10 },
        { id: "subagent_definitions", tokens: 5 },
        { id: "rules", tokens: 3 },
        { id: "memory", tokens: 4 },
      ],
      context_max: 100,
      context_used: 22,
    });
    const state = await fetchContextInventory("s1");
    if (state.status !== "ready") throw new Error(state.status);
    expect(state.detailed).toBe(false);
    expect(state.data.groups.map((group) => [group.id, group.tokens])).toEqual([["tools", 15], ["memory", 7]]);
  });

  it("says unsupported when the kernel has neither, and does not hide other errors", async () => {
    request.mockRejectedValueOnce(missing()).mockRejectedValueOnce(missing());
    expect(await fetchContextInventory("s1")).toEqual({ status: "unsupported" });
    request.mockRejectedValueOnce(new Error("socket closed"));
    await expect(fetchContextInventory("s1")).rejects.toThrow("socket closed");
  });

  it("passes building and empty through", async () => {
    request.mockResolvedValueOnce({ status: "building" }).mockResolvedValueOnce({ status: "empty" });
    expect(await fetchContextInventory("s1")).toEqual({ status: "building", sessionId: "s1" });
    expect(await fetchContextInventory("s1")).toEqual({ status: "empty" });
  });

  it("asks for one item's text by id", async () => {
    request.mockResolvedValueOnce({ status: "ready", item: { id: "soul", text: "x", masked: true } });
    expect(await fetchContextItemText("s1", "soul")).toMatchObject({ text: "x", masked: true });
    expect(request).toHaveBeenCalledWith("session.context_inventory", { session_id: "s1", item: "soul" });
  });
});

describe("contextLayout", () => {
  it("splits the window into used, free and the part kept for compaction", () => {
    const layout = contextLayout(inventory());
    expect(layout).toMatchObject({ used: 13_000, reserve: 50_000, free: 137_000, untilCompaction: 137_000 });
    expect(layout.used + layout.reserve + layout.free).toBe(layout.max);
  });

  it("stays consistent past the trigger, and with compaction off", () => {
    expect(contextLayout(inventory({ context_used: 180_000 })))
      .toMatchObject({ reserve: 20_000, free: 0, untilCompaction: 0 });
    expect(contextLayout(inventory({ compression: null })))
      .toMatchObject({ reserve: 0, free: 187_000, untilCompaction: null });
  });
});

describe("where an item is managed", () => {
  it("links to the page that owns it", () => {
    expect(contextItemRoute({ kind: "skill", name: "pdf" })).toBe("/skills?skill=pdf");
    expect(contextItemRoute({ kind: "mcp_server", name: "my server" })).toBe("/mcp?server=my%20server");
    expect(contextItemRoute({ kind: "user", name: "" })).toBe("/memory?tab=profile");
    expect(contextItemRoute({ kind: "soul", name: "" })).toBe("/soul?tab=custom");
    expect(contextItemRoute({ kind: "toolset", name: "file" })).toBeNull();
  });

  it("only links to another profile where that page can open it", () => {
    expect(contextItemRoute({ kind: "skill", name: "pdf" }, "work")).toBe("/skills?skill=pdf&profile=work");
    expect(contextItemRoute({ kind: "memory", name: "" }, "work")).toBeNull();
  });

  it("matches a toolset by name, then by the tools it holds", () => {
    const row = { name: "browser", enabled: true, tools: ["browser_exec", "browser_click"] };
    const item = { kind: "toolset", name: "browser-use", tools: [{ id: "tool:browser_exec", name: "browser_exec", tokens: 1 }] };
    expect(configurableToolset(item, [row])).toBe(row);
    expect(configurableToolset({ ...item, tools: [] }, [row])).toBeUndefined();
  });
});

describe("display helpers", () => {
  it("keeps a fixed order, drops empty groups but always shows the conversation", () => {
    const group = (id: string, tokens: number) => ({ id, tokens, items: [] });
    const groups = [group("skills", 1), group("mcp", 0), group("conversation", 0)];
    expect(orderedGroups({ groups, deferred: [] }).map((row) => row.id)).toEqual(["conversation", "skills"]);
  });

  it("keeps an MCP row while every MCP tool loads on use", () => {
    const deferred = [{ id: "deferred:mcp_server:notes", kind: "mcp_server", name: "notes", tokens: 9, has_text: true }];
    expect(orderedGroups({ groups: [], deferred })).toEqual([
      { id: "mcp", label: "MCP 工具", tokens: 0, items: [], hint: "用到才加载" },
    ]);
  });

  it("offers only thresholds the kernel would honour", () => {
    expect(thresholdChoices(75)).toEqual([75, 80, 85, 90]);
    expect(thresholdChoices(0)[0]).toBe(50);
  });

  it("formats shares and times", () => {
    expect(percentText(100, 200_000)).toBe("<0.1%");
    expect(percentText(13_000, 200_000)).toBe("6.5%");
    expect(relativeTime(1_000, 1_000_000 + 125_000)).toBe("2 分钟前");
  });
});
