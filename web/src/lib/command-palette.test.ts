import { describe, expect, it } from "vitest";
import type { FsEntry, SessionSummary, SkillInfo } from "@hermes/protocol";
import {
  buildCommandPaletteItems,
  buildFileItems,
  COMMAND_PALETTE_COMMANDS,
  filterCommandPaletteGroups,
  shouldLoadCommandPaletteFiles,
} from "./command-palette";
import {
  buildFtsSessionItems,
  mergeGroupsWithFtsHits,
  stripHighlightTags,
  tokenizeHighlightedSnippet,
} from "./command-palette-fts";
import { __resetSessionProfilesForTests, rememberSessionProfiles } from "./session-profile";
import type { WorkspaceProject } from "./workspaces";

function session(id: string, title: string, preview = ""): SessionSummary {
  return {
    id,
    model: "gpt-test",
    title,
    preview,
    started_at: 100,
    ended_at: 200,
    message_count: 1,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

function project(path: string, name: string): WorkspaceProject {
  return { id: path, path, name, folders: [path], createdAt: 1, updatedAt: 2 };
}

function skill(name: string, description: string, enabled = true): SkillInfo {
  return { name, description, category: "software-development", enabled, origin: "builtin" };
}

function groupLabels(query: string, items = buildCommandPaletteItems({})): string[] {
  return filterCommandPaletteGroups(items, query, { maxPerGroup: 20 })
    .flatMap((group) => group.items.map((item) => item.label));
}

describe("command palette item building and filtering", () => {
  it("matches fixed commands by Chinese and English keywords", () => {
    expect(groupLabels("健康")).toContain("健康检查");
    expect(groupLabels("provider")).toContain("主模型");
    for (const query of ["新手", "引导", "怎么用", "guide", "onboarding"]) {
      expect(groupLabels(query)).toContain("新手指南");
    }
    expect(COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-guide")?.action)
      .toEqual({ type: "navigate", to: "/guide?replay=1" });
  });

  it("opens the theme page from interface zoom, font size, appearance, and blob motion searches", () => {
    for (const query of ["字体大小", "字号", "缩放", "放大", "缩小", "小团子动效", "外观", "font size", "zoom", "scale", "bigger", "smaller", "motion"]) {
      expect(groupLabels(query)).toContain("外观");
    }
    expect(COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-interface-scale")?.action)
      .toEqual({ type: "navigate", to: "/theme" });
  });

  it("exposes direct commands for every advanced hub sub-tab with Chinese and English aliases", () => {
    const expectedEntries: Array<[string, string, string[]]> = [
      ["command-settings", "/common", ["常规", "preferences"]],
      ["command-interface-scale", "/theme", ["外观", "appearance"]],
      ["command-notifications", "/notifications", ["通知", "notifications"]],
      ["command-security", "/security", ["安全与隐私", "approval", "yolo"]],
      ["command-artifact-sandbox-offline", "/security#artifact-sandbox", ["纯离线", "sandbox"]],
      ["command-connection", "/connection", ["连接与访问", "远程网页访问", "connection"]],
      ["command-background", "/background", ["后台服务", "autostart"]],
      ["command-kernel", "/kernel", ["内核管理", "kernel"]],
      ["command-config-yaml", "/config", ["高级参数", "config.yaml"]],
      ["command-analytics", "/analytics", ["数据分析", "analytics"]],
      ["command-health", "/health", ["健康检查", "health"]],
      ["command-env", "/env", ["本机环境", "environment"]],
      ["command-logs", "/logs", ["运行日志", "logs"]],
      ["command-debug", "/debug", ["调试与排障", "debug", "诊断包"]],
      ["command-updates", "/updates", ["软件更新", "updates"]],
      ["command-about", "/about", ["关于", "about"]],
    ];

    for (const [id, expectedTo, queries] of expectedEntries) {
      const cmd = COMMAND_PALETTE_COMMANDS.find((item) => item.id === id);
      expect(cmd?.action).toEqual({ type: "navigate", to: expectedTo });
      for (const query of queries) {
        expect(groupLabels(query)).toContain(cmd!.label);
      }
    }
  });

  it("includes a Kanban command that navigates to the desktop guide route", () => {
    const command = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-kanban");
    const projects = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-projects");
    expect(command?.label).toBe("看板");
    expect(command?.icon).toBe("kanban");
    expect(projects?.icon).toBe("project");
    expect(command?.icon).not.toBe(projects?.icon);
    expect(command?.action).toEqual({ type: "navigate", to: "/kanban" });
    expect(groupLabels("kanban")).toContain("看板");
    expect(groupLabels("看板")).toContain("看板");
  });

  it("includes a group chat command", () => {
    const command = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-groups");
    expect(command?.action).toEqual({ type: "navigate", to: "/groups" });
    expect(groupLabels("群聊")).toContain("群聊");
    expect(groupLabels("group chat")).toContain("群聊");
  });

  it("lists coding agents in delegation order", () => {
    const command = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-coding-agents");
    expect(command?.subtitle).toContain("DSH、Codex、Antigravity CLI (AGY)、Claude Code");
  });

  it("includes /agents, /voice, /coding-agents, and /config-migration routes with Chinese and English search aliases", () => {
    const expected: Array<[string, string[]]> = [
      ["/agents", ["智能体", "agents"]],
      ["/voice", ["语音", "voice", "tts"]],
      ["/coding-agents", ["编程 Agent", "coding-agents", "dsh", "codex", "antigravity", "agy", "claude code"]],
      ["/config-migration", ["配置迁移", "config-migration", "wsl"]],
    ];

    for (const [route, queries] of expected) {
      const cmd = COMMAND_PALETTE_COMMANDS.find(
        (item) => item.action.type === "navigate" && item.action.to === route,
      );
      expect(cmd, `missing command palette entry for ${route}`).toBeDefined();
      for (const query of queries) {
        expect(groupLabels(query)).toContain(cmd!.label);
      }
    }
  });

  it("includes artifacts library command, sandbox offline command, and direct artifact entries", () => {
    const command = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-artifacts");
    expect(command?.action).toEqual({ type: "navigate", to: "/artifacts" });
    expect(groupLabels("产物库")).toContain("产物库");
    expect(groupLabels("纯离线")).toContain("HTML 预览禁止联网");

    const items = buildCommandPaletteItems({
      artifacts: [
        {
          slug: "q4-slides",
          title: "Q4 汇报幻灯片",
          kind: "slides",
          source: "published",
          icon: "slides",
          summary: "季度复盘",
          project: "hermes",
          session_id: "s1",
          session_title: "复盘会话",
          profile: "default",
          entry_file: "slides.md",
          file_path: null,
          url: null,
          language: null,
          current_version: 2,
          version_count: 2,
          size_bytes: 512,
          file_count: 1,
          created_at: "2026-12-26T10:00:00Z",
          updated_at: "2026-12-26T12:00:00Z",
        },
      ],
    });
    const matched = filterCommandPaletteGroups(items, "Q4 汇报").flatMap((g) => g.items);
    expect(matched.some((item) => item.action.type === "navigate" && item.action.to === "/artifacts?slug=q4-slides")).toBe(true);
  });

  it("provides separate built-in and external memory commands", () => {
    const builtIn = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-memory");
    const external = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-external-memory");

    expect(builtIn).toMatchObject({
      label: "内置记忆",
      action: { type: "navigate", to: "/memory" },
    });
    expect(external).toMatchObject({
      label: "外置记忆",
      action: { type: "navigate", to: "/memconfig" },
    });
    expect(groupLabels("OpenViking")).toContain("外置记忆");
    expect(groupLabels("USER.md")).toContain("内置记忆");
  });

  it("matches sessions by title, preview and id", () => {
    const items = buildCommandPaletteItems({
      sessions: [session("session-abc123", "修复登录问题", "检查 token 刷新")],
    });

    expect(groupLabels("登录", items)).toContain("修复登录问题");
    expect(groupLabels("abc123", items)).toContain("修复登录问题");
    expect(groupLabels("token", items)).toContain("修复登录问题");
  });

  it("keeps colliding session IDs distinct across profiles and indexes profile, channel, and mobile origin", () => {
    const items = buildCommandPaletteItems({
      activeProfile: "default",
      resolveProfileLabel: (slug) => (slug === "work" ? "工作档案" : slug),
      sessions: [
        { ...session("dup-9", "默认本地会话", "本地内容"), profile: "default", source: "web" },
        {
          ...session("dup-9", "跨档手机飞书会话", "远程告警"),
          profile: "work",
          source: "feishu",
          initiated_client_kind: "mobile",
        },
      ],
    });

    const sessionItems = items.filter((item) => item.group === "sessions");
    expect(sessionItems).toHaveLength(2);
    expect(new Set(sessionItems.map((item) => item.id)).size).toBe(2);

    const workItem = sessionItems.find((item) => item.label === "跨档手机飞书会话");
    expect(workItem?.action).toEqual({ type: "navigate", to: "/tasks/dup-9?profile=work" });
    expect(workItem?.subtitle).toContain("工作档案");
    expect(workItem?.subtitle).toContain("飞书");
    expect(workItem?.subtitle).toContain("手机端");
    expect(groupLabels("工作档案", items)).toContain("跨档手机飞书会话");
    expect(groupLabels("手机端", items)).toContain("跨档手机飞书会话");
    expect(groupLabels("飞书", items)).toContain("跨档手机飞书会话");
  });

  it("matches projects by display name and absolute path", () => {
    const items = buildCommandPaletteItems({
      projects: [project("/Users/enzo/work/Hermes-CN-Desktop", "Hermes Desktop")],
    });

    expect(groupLabels("Desktop", items)).toContain("Hermes Desktop");
    expect(groupLabels("/Users/enzo/work", items)).toContain("Hermes Desktop");
  });

  it("matches virtual folders by name and optional defaultCwd", () => {
    const items = buildCommandPaletteItems({
      folders: [
        {
          id: "fld_research1",
          name: "产品研究与竞品",
          icon: "spark",
          color: "violet",
          defaultCwd: "/Users/demo/research",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
    });

    expect(groupLabels("竞品", items)).toContain("产品研究与竞品");
    const matched = filterCommandPaletteGroups(items, "产品研究").flatMap((g) => g.items);
    expect(matched[0]?.action).toEqual({
      type: "navigate",
      to: `/?folder=fld_research1&workspace=${encodeURIComponent("/Users/demo/research")}`,
    });
  });

  it("matches Skills by raw name and translated Chinese label", () => {
    const items = buildCommandPaletteItems({
      skills: [skill("codex", "Use Codex CLI to implement features")],
    });

    expect(groupLabels("/codex", items)).toContain("Codex 代写");
    expect(groupLabels("代写", items)).toContain("Codex 代写");
  });

  it("keeps empty query focused on fixed commands and recent dynamic entities", () => {
    const items = buildCommandPaletteItems({
      sessions: [session("s1", "最近会话")],
      projects: [project("/Users/enzo/project", "最近项目")],
      skills: [skill("codex", "Use Codex CLI")],
    });
    const labels = groupLabels("", items);

    expect(labels).toContain("新建对话");
    expect(labels).toContain("最近会话");
    expect(labels).toContain("最近项目");
    expect(labels).not.toContain("Codex 代写");
  });

  it("builds file open actions from bounded fs/list entries", () => {
    const entry: FsEntry = { name: "README.md", path: "/Users/enzo/project/README.md", is_dir: false };
    const [item] = buildFileItems([{ entry, projectPath: "/Users/enzo/project", projectName: "project" }]);

    expect(item).toMatchObject({
      label: "README.md",
      group: "files",
      action: { type: "open-path", path: "/Users/enzo/project/README.md" },
    });
  });

  it("does not load file search until the query has at least two characters", () => {
    expect(shouldLoadCommandPaletteFiles("")).toBe(false);
    expect(shouldLoadCommandPaletteFiles("a")).toBe(false);
    expect(shouldLoadCommandPaletteFiles("中文")).toBe(true);
    expect(shouldLoadCommandPaletteFiles("ab")).toBe(true);
  });

  it("covers all H243 added routes/actions without bare route prefixes in subtitles", () => {
    const requiredRoutes: Array<[string, string]> = [
      ["/mobile-access", "手机"],
      ["/webapp-access", "远程网页"],
      ["/models/auxiliary", "辅助模型"],
      ["/models/context", "上下文"],
      ["/models/moa", "多模型协作"],
      ["/skills?tab=official", "官方技能库"],
      ["/skills?tab=market", "技能市场"],
      ["/skills?tab=stats", "技能使用统计"],
      ["/plugins", "插件"],
      ["/wiki", "记忆星图"],
      ["/memory/bridge", "跨工具记忆"],
      ["/openviking", "OpenViking"],
      ["/hindsight", "Hindsight"],
      ["/profiles/new", "新建档案"],
      ["/im/weixin", "微信"],
      ["/im/dingtalk", "钉钉"],
      ["/im/wecom", "企业微信"],
      ["/im/qq", "QQ"],
      ["/im/telegram", "Telegram"],
    ];

    for (const [route, query] of requiredRoutes) {
      const cmd = COMMAND_PALETTE_COMMANDS.find(
        (item) => item.action.type === "navigate" && item.action.to === route,
      );
      expect(cmd, `missing route ${route}`).toBeDefined();
      expect(groupLabels(query)).toContain(cmd!.label);
    }

    const wikiCmd = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-wiki");
    expect(wikiCmd?.subtitle).toContain("配置 ·");
    expect(wikiCmd?.action).toEqual({ type: "navigate", to: "/wiki" });
    expect(groupLabels("记忆星图")).toContain("记忆星图");

    const mobileCmd = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-mobile-access");
    expect(mobileCmd?.subtitle).toContain("配置 ·");
    expect(mobileCmd?.subtitle).not.toContain("引擎与连接");
    expect(groupLabels("手机访问")).toContain("手机 App 与移动访问");

    const restartCmd = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-restart-gateway");
    expect(restartCmd?.action).toEqual({ type: "action", actionId: "restart-gateway" });
    expect(groupLabels("重启网关")).toContain("重启网关");

    const telegramCmd = COMMAND_PALETTE_COMMANDS.find((item) => item.id === "command-im-telegram");
    expect(telegramCmd?.label).not.toMatch(/\bIM\b/);
    expect(telegramCmd?.subtitle ?? "").not.toMatch(/\bIM\b/);
    for (const query of ["/im/telegram", "telegram", "电报", "tg"]) {
      expect(groupLabels(query)).toContain("消息接入 · Telegram");
    }
    const imTop8Labels = filterCommandPaletteGroups(buildCommandPaletteItems({}), "im", { maxPerGroup: 8 })
      .flatMap((group) => group.items.map((item) => item.label));
    expect(imTop8Labels).toContain("消息接入 · Telegram");

    for (const cmd of COMMAND_PALETTE_COMMANDS) {
      expect(cmd.subtitle ?? "").not.toMatch(/^\/[a-z0-9/_-]+(?:\?[a-z0-9=&_-]+)?\s*·/i);
    }
  });

  it("parses and strips Hermes-CN-Core FTS5 >>>...<<< delimiters alongside <mark>/<b> tags", () => {
    expect(tokenizeHighlightedSnippet("前缀 >>>连接池<<< 中间 >>>超时<<< 后缀", "连接池")).toEqual([
      { text: "前缀 ", hit: false },
      { text: "连接池", hit: true },
      { text: " 中间 ", hit: false },
      { text: "超时", hit: true },
      { text: " 后缀", hit: false },
    ]);
    expect(tokenizeHighlightedSnippet("混合 <mark>alpha</mark> 与 <b>beta</b>", "alpha")).toEqual([
      { text: "混合 ", hit: false },
      { text: "alpha", hit: true },
      { text: " 与 ", hit: false },
      { text: "beta", hit: true },
    ]);
    expect(stripHighlightTags("... >>>关键错误<<< 与 <mark>详情</mark> ...")).toBe(
      "... 关键错误 与 详情 ...",
    );
  });

  it("isolates cross-profile same-ID sessions during FTS5 item build and merge, falling back to activeProfile", () => {
    __resetSessionProfilesForTests();
    rememberSessionProfiles([
      ["dup-1", "work"],
      ["dup-1", "default"],
    ]);

    const workSession: SessionSummary = {
      ...session("dup-1", "工作档案对话", "含 postgres 关键词"),
      profile: "work",
    };
    const localItems = buildCommandPaletteItems({
      sessions: [workSession],
      activeProfile: "default",
    });
    const localGroups = filterCommandPaletteGroups(localItems, "postgres");
    const ftsItems = buildFtsSessionItems({
      results: [
        {
          session_id: "dup-1",
          snippet: "默认档案 >>>postgres<<< 片段",
          role: "assistant",
          source: "web",
          model: "gpt-6.3-astra",
          session_started: 100,
        },
      ],
      query: "postgres",
      localSessions: [workSession],
      activeProfile: "default",
    });

    // FTS item must belong to activeProfile ("default"), never adopt workSession's title or route
    expect(ftsItems).toHaveLength(1);
    expect(ftsItems[0]?.sessionProfile).toBe("default");
    expect(ftsItems[0]?.label).not.toContain("工作档案对话");
    expect(ftsItems[0]?.label).not.toContain(">>>");
    expect(ftsItems[0]?.action).toEqual({
      type: "navigate",
      to: "/tasks/dup-1?profile=default&find=postgres",
    });

    // Merging must keep the work session untouched alongside the default FTS5 hit
    const merged = mergeGroupsWithFtsHits(localGroups, ftsItems, 8);
    const sessionGroup = merged.find((g) => g.id === "sessions")!;
    expect(sessionGroup.items).toHaveLength(2);
    expect(sessionGroup.items[0]).toMatchObject({
      label: "工作档案对话",
      sessionProfile: "work",
      action: { type: "navigate", to: "/tasks/dup-1?profile=work" },
    });
    expect(sessionGroup.items[1]).toMatchObject({
      sessionProfile: "default",
      isFtsHit: true,
      action: { type: "navigate", to: "/tasks/dup-1?profile=default&find=postgres" },
    });

    __resetSessionProfilesForTests();
  });

  it("switches command-demo-mode between enter and exit states based on demoActive", () => {
    const inactiveItems = buildCommandPaletteItems({});
    const inactiveCmd = inactiveItems.find((item) => item.id === "command-demo-mode");
    expect(inactiveCmd).toMatchObject({
      id: "command-demo-mode",
      group: "commands",
      label: "进入演示模式",
      subtitle: "在独立内存沙箱中体验研发、办公与多智能体完整场景",
      keywords: ["demo", "sandbox", "preview", "演示", "演示模式", "体验", "沙箱", "示例", "样例"],
      action: { type: "action", actionId: "enter-demo-mode" },
    });
    expect(groupLabels("演示", inactiveItems)).toContain("进入演示模式");
    expect(groupLabels("沙箱", inactiveItems)).toContain("进入演示模式");
    expect(groupLabels("demo", inactiveItems)).toContain("进入演示模式");

    const activeItems = buildCommandPaletteItems({ demoActive: true });
    expect(activeItems.filter((item) => item.id === "command-demo-mode")).toHaveLength(1);
    const activeCmd = activeItems.find((item) => item.id === "command-demo-mode");
    expect(activeCmd).toMatchObject({
      id: "command-demo-mode",
      group: "commands",
      label: "退出演示模式",
      subtitle: "退出当前内存沙箱并返回真实工作台",
      keywords: ["demo", "sandbox", "exit", "演示", "退出演示", "退出沙箱"],
      action: { type: "action", actionId: "exit-demo-mode" },
    });
    expect(groupLabels("演示", activeItems)).toContain("退出演示模式");
    expect(groupLabels("演示", activeItems)).not.toContain("进入演示模式");
    expect(groupLabels("sandbox", activeItems)).toContain("退出演示模式");
    expect(groupLabels("退出沙箱", activeItems)).toContain("退出演示模式");
  });
});
