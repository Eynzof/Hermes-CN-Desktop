import { describe, expect, it } from "vitest";
import { BACKUP_ITEMS, CONFIG_ITEMS } from "./capability-sidebar";
import { TOP_TABS, rememberTopTabPath, resetTopTabMemoryForTests, topTabDestination } from "./use-active-top-tab";

function tabFor(path: string) {
  return TOP_TABS.find((tab) => tab.matches(path))?.id;
}

describe("TOP_TABS", () => {
  it("keeps config migration under the 02 config tab", () => {
    expect(tabFor("/config-migration")).toBe("skills");
    expect(tabFor("/config-migration/details")).toBe("skills");
  });

  it("keeps IM routes under the 03 message gateway tab", () => {
    expect(tabFor("/im/feishu")).toBe("gateway");
    expect(tabFor("/im/weixin")).toBe("gateway");
  });

  it("keeps kanban under the 01 workbench tab", () => {
    expect(tabFor("/kanban")).toBe("workbench");
  });

  it("keeps artifacts library under the 01 workbench tab without adding a 6th top tab", () => {
    expect(tabFor("/artifacts")).toBe("workbench");
    expect(tabFor("/artifacts/demo")).toBe("workbench");
    expect(tabFor("/artifactsx")).toBeUndefined();
  });

  it("keeps group chat under the 01 workbench tab", () => {
    expect(tabFor("/groups")).toBe("workbench");
    expect(tabFor("/groups/room-123")).toBe("workbench");
    expect(tabFor("/groupsx")).toBeUndefined();
    expect(tabFor("/agents")).toBe("workbench");
    expect(tabFor("/agentsx")).toBeUndefined();
  });

  it("keeps canonical advanced pages and updates under the advanced tab", () => {
    expect(tabFor("/common")).toBe("advanced");
    expect(tabFor("/notifications")).toBe("advanced");
    expect(tabFor("/config")).toBe("advanced");
    expect(tabFor("/connection")).toBe("advanced");
    expect(tabFor("/kernel")).toBe("advanced");
    expect(tabFor("/background")).toBe("advanced");
    expect(tabFor("/env")).toBe("advanced");
    expect(tabFor("/about")).toBe("advanced");
    expect(tabFor("/updates")).toBe("advanced");
  });

  it("shows config migration in the 023 backup and restore sidebar section", () => {
    expect(BACKUP_ITEMS.some((item) => item.label === "配置迁移" && item.path === "/config-migration")).toBe(true);
  });

  it("keeps backup restore under the 02 config tab and backup sidebar section", () => {
    expect(tabFor("/backup")).toBe("skills");
    expect(BACKUP_ITEMS.some((item) => item.label === "备份恢复" && item.path === "/backup")).toBe(true);
  });

  it("keeps voice setup under the 02 config tab and sidebar section", () => {
    expect(tabFor("/voice")).toBe("skills");
    expect(CONFIG_ITEMS.some((item) => item.label === "语音" && item.path === "/voice")).toBe(true);
  });

  it("keeps soul under the 02 config tab and sidebar section", () => {
    expect(tabFor("/soul")).toBe("skills");
    expect(tabFor("/soul/edit")).toBe("skills");
    expect(CONFIG_ITEMS.some((item) => item.label === "人格" && item.path === "/soul")).toBe(true);
  });

  it("keeps built-in and external memory together under hermes memory", () => {
    expect(tabFor("/memory")).toBe("hermesMemory");
    expect(tabFor("/memconfig")).toBe("hermesMemory");
    expect(tabFor("/openviking")).toBe("hermesMemory");
    expect(tabFor("/hindsight")).toBe("hermesMemory");
    expect(CONFIG_ITEMS.some((item) => item.path === "/memory")).toBe(false);
    expect(CONFIG_ITEMS.some((item) => item.label === "外置记忆")).toBe(false);
  });

  it("keeps the hidden Wander feature out of the visible navigation", () => {
    expect(tabFor("/wander-memory")).toBeUndefined();
    expect(tabFor("/wander-memory/memories")).toBeUndefined();
  });

  it("places Hermes memory between message access and advanced", () => {
    expect(TOP_TABS.map((tab) => [tab.num, tab.label])).toEqual([
      ["01", "工作台"],
      ["02", "配置"],
      ["03", "消息接入"],
      ["04", "记忆系统"],
      ["05", "高级"],
    ]);
  });
});

describe("top tab return path (#162)", () => {
  const tab = (id: string) => TOP_TABS.find((def) => def.id === id)!;

  it("returns to the task that was open before leaving the workbench", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/tasks/abc");
    rememberTopTabPath("default", "/models");
    expect(topTabDestination("default", tab("workbench"), "/models")).toBe("/tasks/abc");
  });

  it("goes to the tab home when the tab is already active", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/tasks/abc");
    expect(topTabDestination("default", tab("workbench"), "/tasks/abc")).toBe("/");
  });

  it("never reopens a task from another profile", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("work", "/tasks/abc");
    expect(topTabDestination("default", tab("workbench"), "/models")).toBe("/");
  });
});

