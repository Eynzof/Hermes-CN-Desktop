// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { __resetRailNavOrderForTests } from "@/lib/rail-nav-order";
import { BACKUP_ITEMS, CONFIG_ITEMS, CORE_MODEL_ITEMS, EXTENSION_ITEMS } from "./capability-sidebar";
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
  afterEach(() => {
    __resetRailNavOrderForTests();
    resetTopTabMemoryForTests();
  });

  it("keeps config migration and plugins under the 02 config tab", () => {
    expect(tabFor("/config-migration")).toBe("skills");
    expect(tabFor("/config-migration/details")).toBe("skills");
    expect(tabFor("/plugins")).toBe("skills");
    expect(tabFor("/plugins/details")).toBe("skills");
    expect(tabFor("/pluginsx")).toBeUndefined();
    expect(EXTENSION_ITEMS.some((item) => item.label === "插件" && item.path === "/plugins")).toBe(true);
  });

  it("keeps IM and mobile-access routes under the 02 config tab", () => {
    expect(tabFor("/im/feishu")).toBe("skills");
    expect(tabFor("/im/weixin")).toBe("skills");
    expect(tabFor("/im/dingtalk")).toBe("skills");
    expect(tabFor("/im/wecom")).toBe("skills");
    expect(tabFor("/im/qq")).toBe("skills");
    expect(tabFor("/mobile-access")).toBe("skills");
    expect(tabFor("/mobile-access/guide")).toBe("skills");
    expect(tabFor("/mobile-accessx")).toBeUndefined();
    expect(EXTENSION_ITEMS.some((item) => item.label === "消息接入" && item.path === "/im/feishu")).toBe(true);
    const imIdx = EXTENSION_ITEMS.findIndex((item) => item.path === "/im/feishu");
    expect(EXTENSION_ITEMS[imIdx + 1]).toMatchObject({
      label: "手机访问",
      path: "/mobile-access",
      shortcutId: "mobile-access",
    });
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

  it("keeps kanban, artifacts, groups, and agents under the 01 workbench tab", () => {
    expect(tabFor("/kanban")).toBe("workbench");
    expect(tabFor("/artifacts")).toBe("workbench");
    expect(tabFor("/artifacts/demo")).toBe("workbench");
    expect(tabFor("/artifactsx")).toBeUndefined();
    expect(tabFor("/groups")).toBe("workbench");
    expect(tabFor("/groups/room-123")).toBe("workbench");
    expect(tabFor("/groupsx")).toBeUndefined();
    expect(tabFor("/agents")).toBe("workbench");
    expect(tabFor("/agentsx")).toBeUndefined();
  });

  it("uses /capabilities as default home for 02 config and /common for 03 advanced", () => {
    expect(TOP_TABS.find((t) => t.id === "skills")?.href).toBe("/capabilities");
    expect(TOP_TABS.find((t) => t.id === "advanced")?.href).toBe("/common");
    for (const p of [
      "/common",
      "/theme",
      "/notifications",
      "/security",
      "/config",
      "/connection",
      "/webapp-access",
      "/background",
      "/kernel",
      "/env",
      "/about",
      "/updates",
    ]) {
      expect(tabFor(p)).toBe("advanced");
    }
  });

  it("exposes split profiles, soul, backup, and migration items under archive & data section", () => {
    expect(BACKUP_ITEMS.map((item) => [item.label, item.path])).toEqual([
      ["档案管理", "/profiles"],
      ["人格与 SOUL", "/soul"],
      ["备份恢复", "/backup"],
      ["配置迁移", "/config-migration"],
    ]);
  });

  it("keeps split media and computer-use routes under the 02 config tab", () => {
    expect(tabFor("/computer-use")).toBe("skills");
    expect(tabFor("/vision")).toBe("skills");
    expect(tabFor("/image-gen")).toBe("skills");
    expect(tabFor("/voice")).toBe("skills");
    expect(CONFIG_ITEMS.some((item) => item.label === "电脑操控" && item.path === "/computer-use")).toBe(true);
    expect(CONFIG_ITEMS.some((item) => item.label === "图片理解" && item.path === "/vision")).toBe(true);
    expect(CONFIG_ITEMS.some((item) => item.label === "图片生成" && item.path === "/image-gen")).toBe(true);
    expect(CONFIG_ITEMS.some((item) => item.label === "语音" && item.path === "/voice")).toBe(true);
  });

  it("keeps built-in and external memory together under the 02 config tab and promotes /wiki to Level-2", () => {
    expect(tabFor("/memory")).toBe("skills");
    expect(tabFor("/memory/bridge")).toBe("skills");
    expect(tabFor("/memconfig")).toBe("skills");
    expect(tabFor("/openviking")).toBe("skills");
    expect(tabFor("/hindsight")).toBe("skills");
    expect(tabFor("/wiki")).toBe("skills");
    expect(tabFor("/wiki/page-1")).toBe("skills");
    expect(tabFor("/wikix")).toBeUndefined();
    expect(tabFor("/knowledge")).toBeUndefined();
    expect(CONFIG_ITEMS.some((item) => item.label === "记忆系统" && item.path === "/memory")).toBe(true);
    const memIdx = CORE_MODEL_ITEMS.findIndex((item) => item.path === "/memory");
    expect(CORE_MODEL_ITEMS[memIdx + 1]).toMatchObject({
      label: "记忆星图",
      path: "/wiki",
    });
    expect(CORE_MODEL_ITEMS[memIdx + 1]?.shortcutId).toBeUndefined();
  });

  it("keeps the hidden Wander feature out of visible navigation and exposes 3 primary top tabs", () => {
    expect(tabFor("/wander-memory")).toBeUndefined();
    expect(tabFor("/wander-memory/memories")).toBeUndefined();
    expect(TOP_TABS.map((tab) => [tab.num, tab.label])).toEqual([
      ["01", "工作台"],
      ["02", "配置"],
      ["03", "高级"],
    ]);
  });
});

describe("top tab return path (#162 + H241 pinned shortcut isolation)", () => {
  const tab = (id: string) => TOP_TABS.find((def) => def.id === id)!;

  afterEach(() => {
    __resetRailNavOrderForTests();
    resetTopTabMemoryForTests();
  });

  it("returns to the task that was open before leaving the workbench", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/tasks/abc");
    rememberTopTabPath("default", "/models");
    expect(topTabDestination("default", tab("workbench"), "/models")).toBe("/tasks/abc");
  });

  it("skips pinned shortcut routes (/models, /skills, /im, /profiles, /mcp) when recording 02 config tab memory", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/web");
    rememberTopTabPath("default", "/models");
    rememberTopTabPath("default", "/skills");
    rememberTopTabPath("default", "/im/feishu");
    rememberTopTabPath("default", "/profiles");
    rememberTopTabPath("default", "/mcp");
    // Config tab still returns to last unpinned config page (/web) rather than default pinned shortcuts
    expect(topTabDestination("default", tab("skills"), "/")).toBe("/web");
    // Even while standing on /models (owned by pinned shortcut), clicking 配置 goes to /web
    expect(topTabDestination("default", tab("skills"), "/models")).toBe("/web");
  });

  it("defaults 02 config to /capabilities and 03 advanced to /common", () => {
    resetTopTabMemoryForTests();
    expect(topTabDestination("default", tab("skills"), "/")).toBe("/capabilities");
    expect(topTabDestination("default", tab("advanced"), "/")).toBe("/common");
    rememberTopTabPath("default", "/background");
    expect(topTabDestination("default", tab("advanced"), "/")).toBe("/background");
  });

  it("keeps the last chat route intact when visiting agents/groups/kanban/artifacts or agent persistent chats", () => {
    resetTopTabMemoryForTests();
    rememberTopTabPath("default", "/tasks/sess-1?profile=work");
    rememberTopTabPath("default", "/tasks/bot-memo-2?profile=memo", { isAgentChat: true });
    rememberTopTabPath("default", "/kanban");
    rememberTopTabPath("default", "/artifacts");
    rememberTopTabPath("default", "/agents");
    rememberTopTabPath("default", "/groups");

    expect(chatRailDestination("default", "/kanban")).toBe("/tasks/sess-1?profile=work");
    expect(chatRailDestination("default", "/agents")).toBe("/tasks/sess-1?profile=work");
    expect(chatRailDestination("default", "/models")).toBe("/tasks/sess-1?profile=work");
  });

  it("clears forgotten or profile-reset chat routes cleanly", () => {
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
