import { describe, expect, it } from "vitest";
import { RAIL_ITEMS, railItemFor, type RailId } from "./rail-items";
import { TOP_TABS, navDestination, rememberNavPath, resetTopTabMemoryForTests } from "./use-active-top-tab";

const item = (id: RailId) => RAIL_ITEMS.find((candidate) => candidate.id === id)!;

describe("RAIL_ITEMS", () => {
  it("lists the sections in order, with settings at the bottom", () => {
    expect(RAIL_ITEMS.filter((i) => i.placement === "main").map((i) => i.label)).toEqual([
      "对话",
      "项目",
      "看板",
      "配置",
      "定时任务",
      "消息接入",
      "记忆系统",
    ]);
    expect(RAIL_ITEMS.filter((i) => i.placement === "footer").map((i) => i.label)).toEqual(["设置"]);
  });

  it.each([
    ["/", "chat"],
    ["/tasks/abc", "chat"],
    ["/history", "chat"],
    ["/kanban", "kanban"],
    ["/projects", "projects"],
    ["/projects/p1", "projects"],
    ["/models", "config"],
    ["/skills", "config"],
    ["/soul/edit", "config"],
    ["/cron", "cron"],
    ["/cron/job-1", "cron"],
    ["/im/feishu", "gateway"],
    ["/memory", "memory"],
    ["/hindsight", "memory"],
    ["/common", "settings"],
    ["/health", "settings"],
    ["/logs", "settings"],
  ] as const)("highlights exactly one item for %s", (path, id) => {
    expect(RAIL_ITEMS.filter((candidate) => candidate.matches(path)).map((candidate) => candidate.id)).toEqual([id]);
    expect(railItemFor(path)?.id).toBe(id);
  });

  it("has no item for the hidden Wander pages", () => {
    expect(railItemFor("/wander-memory/memories")).toBeUndefined();
  });

  it("keeps every route the top tabs knew about reachable from the rail", () => {
    for (const tab of TOP_TABS) {
      expect(RAIL_ITEMS.some((candidate) => candidate.tab === tab.id)).toBe(true);
    }
  });

  it("sends each item to a page it owns", () => {
    for (const candidate of RAIL_ITEMS) expect(candidate.matches(candidate.href)).toBe(true);
  });
});

describe("rail return path (#162)", () => {
  it("returns to the task that was open before leaving the conversation section", () => {
    resetTopTabMemoryForTests();
    rememberNavPath("default", "/tasks/abc", RAIL_ITEMS);
    rememberNavPath("default", "/models", RAIL_ITEMS);
    expect(navDestination("default", item("chat"), "/models")).toBe("/tasks/abc");
  });

  it("does not send 对话 to a project page", () => {
    resetTopTabMemoryForTests();
    rememberNavPath("default", "/tasks/abc", RAIL_ITEMS);
    rememberNavPath("default", "/projects/p1", RAIL_ITEMS);
    expect(navDestination("default", item("chat"), "/models")).toBe("/tasks/abc");
    expect(navDestination("default", item("projects"), "/models")).toBe("/projects/p1");
  });

  it("goes to the item's home when it is already active", () => {
    resetTopTabMemoryForTests();
    rememberNavPath("default", "/tasks/abc", RAIL_ITEMS);
    expect(navDestination("default", item("chat"), "/tasks/abc")).toBe("/");
  });

  it("never reopens a task from another profile", () => {
    resetTopTabMemoryForTests();
    rememberNavPath("work", "/tasks/abc", RAIL_ITEMS);
    expect(navDestination("default", item("chat"), "/models")).toBe("/");
  });
});
