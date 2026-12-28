import { describe, expect, it } from "vitest";
import { BACKUP_ITEMS, CONFIG_ITEMS, EXTENSION_ITEMS } from "./capability-sidebar";
import {
  TOP_TABS,
  chatRailDestination,
  forgetRememberedChatSessions,
  rememberTopTabPath,
  resetRememberedChatPaths,
  resetTopTabMemoryForTests,
  topTabDestination,
} from "./use-active-top-tab";

function tabFor(path: string) {
  return TOP_TABS.find((tab) => tab.matches(path))?.id;
}

describe("TOP_TABS", () => {
  it("keeps config migration under the 02 config tab", () => {
    expect(tabFor("/config-migration")).toBe("skills");
    expect(tabFor("/config-migration/details")).toBe("skills");
  });

  it("keeps IM routes under the 02 config tab", () => {
    expect(tabFor("/im/feishu")).toBe("skills");
    expect(tabFor("/im/weixin")).toBe("skills");
    expect(tabFor("/im/dingtalk")).toBe("skills");
    expect(tabFor("/im/wecom")).toBe("skills");
    expect(tabFor("/im/qq")).toBe("skills");
    expect(EXTENSION_ITEMS.some((item) => item.label === "消息接入" && item.path === "/im/feishu")).toBe(true);
  });

  it("routes background service, security, console, and env-vars under the 03 advanced tab", () => {
    expect(tabFor("/background")).toBe("advanced");
    expect(tabFor("/background/status")).toBe("advanced");
    expect(tabFor("/backgroundx")).toBeUndefined();
    expect(tabFor("/security")).toBe("advanced");
    expect(tabFor("/console")).toBe("advanced");
    expect(tabFor("/env-vars")).toBe("advanced");
    expect(CONFIG_ITEMS.some((item) => item.path === "/background")).toBe(false);
  });

  it("keeps kanban under the 01 workbench tab", () => {
    expect(tabFor("/kanban")).toBe("workbench");
  });

  it("keeps artifacts library under the 01 workbench tab without adding extra top tabs", () => {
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

  it("keeps canonical advanced pages and updates under the advanced tab with /common as default home", () => {
    expect(TOP_TABS.find((t) => t.id === "advanced")?.href).toBe("/common");
    expect(tabFor("/common")).toBe("advanced");
    expect(tabFor("/theme")).toBe("advanced");
    expect(tabFor("/notifications")).toBe("advanced");
    expect(tabFor("/security")).toBe("advanced");
    expect(tabFor("/config")).toBe("advanced");
    expect(tabFor("/connection")).toBe("advanced");
    expect(tabFor("/background")).toBe("advanced");
    expect(tabFor("/kernel")).toBe("advanced");
    expect(tabFor("/env")).toBe("advanced");
    expect(tabFor("/about")).toBe("advanced");
    expect(tabFor("/updates")).toBe("advanced");
  });

  it("shows profiles/persona and backup/migration hubs under the 023 archive and data section", () => {
    expect(BACKUP_ITEMS.some((item) => item.label === "档案与人格" && item.path === "/profiles")).toBe(true);
    expect(BACKUP_ITEMS.some((item) => item.label === "备份与迁移" && item.path === "/backup")).toBe(true);
  });

  it("keeps backup restore and migration under the 02 config tab", () => {
    expect(tabFor("/backup")).toBe("skills");
    expect(tabFor("/config-migration")).toBe("skills");
  });

  it("keeps media routes (vision, image-gen, voice) under the 02 config tab and 图像与语音 hub", () => {
    expect(tabFor("/vision")).toBe("skills");
    expect(tabFor("/image-gen")).toBe("skills");
    expect(tabFor("/voice")).toBe("skills");
    expect(CONFIG_ITEMS.some((item) => item.label === "图像与语音" && item.path === "/vision")).toBe(true);
  });

  it("keeps soul under the 02 config tab and 档案与人格 hub", () => {
    expect(tabFor("/soul")).toBe("skills");
    expect(tabFor("/soul/edit")).toBe("skills");
    expect(BACKUP_ITEMS.some((item) => item.label === "档案与人格" && item.path === "/profiles")).toBe(true);
  });

  it("keeps built-in and external memory together under the 02 config tab", () => {
    expect(tabFor("/memory")).toBe("skills");
    expect(tabFor("/memconfig")).toBe("skills");
    expect(tabFor("/openviking")).toBe("skills");
    expect(tabFor("/hindsight")).toBe("skills");
    expect(CONFIG_ITEMS.some((item) => item.label === "记忆系统" && item.path === "/memory")).toBe(true);
  });

  it("keeps the hidden Wander feature out of the visible navigation", () => {
    expect(tabFor("/wander-memory")).toBeUndefined();
    expect(tabFor("/wander-memory/memories")).toBeUndefined();
  });

  it("exposes exactly 3 primary top tabs: 工作台 / 配置 / 高级", () => {
    expect(TOP_TABS.map((tab) => [tab.num, tab.label])).toEqual([
      ["01", "工作台"],
      ["02", "配置"],
      ["03", "高级"],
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

  it("remembers /background under the 03 advanced tab and defaults advanced to /common", () => {
    resetTopTabMemoryForTests();
    expect(topTabDestination("default", tab("advanced"), "/")).toBe("/common");
    rememberTopTabPath("default", "/background");
    expect(topTabDestination("default", tab("advanced"), "/")).toBe("/background");
    expect(topTabDestination("default", tab("skills"), "/")).toBe("/models");
  });

  it("keeps the last chat route intact when visiting other workbench rail pages (agents/groups/kanban/artifacts)", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/tasks/sess-1?profile=work");
    rememberTopTabPath("default", "/kanban");
    rememberTopTabPath("default", "/artifacts");
    rememberTopTabPath("default", "/agents");
    rememberTopTabPath("default", "/groups");

    expect(chatRailDestination("default", "/kanban")).toBe("/tasks/sess-1?profile=work");
    expect(chatRailDestination("default", "/agents")).toBe("/tasks/sess-1?profile=work");
    expect(chatRailDestination("default", "/models")).toBe("/tasks/sess-1?profile=work");
  });

  it("clears forgotten or profile-reset chat routes from both chat rail and workbench top tab", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/tasks/sess-1");
    forgetRememberedChatSessions(["sess-1"]);
    expect(chatRailDestination("default", "/models")).toBe("/");
    expect(topTabDestination("default", tab("workbench"), "/models")).toBe("/");

    rememberTopTabPath("default", "/tasks/sess-2");
    resetRememberedChatPaths();
    expect(chatRailDestination("default", "/models")).toBe("/");
    expect(topTabDestination("default", tab("workbench"), "/models")).toBe("/");
  });
});

