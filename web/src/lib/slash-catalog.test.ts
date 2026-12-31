import { describe, expect, it } from "vitest";
import type { CommandsCatalogResult } from "@hermes/protocol";
import {
  buildSlashCatalog,
  filterSlashCatalog,
  isReservedSwarmSlashCommand,
  parseSlashExecution,
} from "./slash-catalog";

const sampleRemoteCatalog: CommandsCatalogResult = {
  pairs: [
    ["/new", "Start a new session"],
    ["/compress", "Compress conversation context"],
    ["/status", "Show session status"],
    ["/clear", "Clear terminal screen"],
    ["/topic", "Telegram topic"],
    ["/deploy", "Custom quick command"],
  ],
  sub: {},
  canon: {
    "/compact": "/compress",
    "/reset": "/new",
  },
  commands: {
    "/new": { desktop: null, slash_exec: true },
    "/compress": { desktop: null, slash_exec: true },
    "/status": { desktop: null, slash_exec: true },
    "/clear": { desktop: "terminal", slash_exec: false },
    "/topic": { desktop: "messaging", slash_exec: false },
  },
  categories: [
    {
      name: "Session",
      commands: [
        ["/new", "Start a new session"],
        ["/compress", "Compress conversation context"],
        ["/clear", "Clear terminal screen"],
        ["/topic", "Telegram topic"],
      ],
    },
    {
      name: "Info",
      commands: [["/status", "Show session status"]],
    },
    {
      name: "User commands",
      commands: [["/deploy", "Trigger staging deploy"]],
    },
  ],
  skills: {},
  skill_count: 0,
  warning: "",
  plugin_discovery_error: "",
  plugin_commands: {
    audit: "Run security audit plugin",
  },
  plugin_busy_commands: [],
  retired: {},
};

describe("buildSlashCatalog", () => {
  it("merges Core commands.catalog with Chinese labels, keeps quick/plugin commands, and drops terminal/messaging commands", () => {
    const catalog = buildSlashCatalog(sampleRemoteCatalog, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    const tokens = catalog.map((item) => item.token);

    expect(tokens).toContain("skill");
    expect(tokens).toContain("compress");
    expect(tokens).toContain("new");
    expect(tokens).toContain("status");
    expect(tokens).toContain("deploy");
    expect(tokens).toContain("audit");
    expect(tokens).not.toContain("clear");
    expect(tokens).not.toContain("topic");

    expect(catalog.find((c) => c.token === "compress")).toMatchObject({
      displayName: "压缩上下文",
      category: "对话",
    });
    expect(catalog.find((c) => c.token === "deploy")).toMatchObject({
      kind: "quick",
      category: "快捷命令",
      description: "Trigger staging deploy",
    });
    expect(catalog.find((c) => c.token === "audit")).toMatchObject({
      kind: "plugin",
      category: "插件命令",
      description: "Run security audit plugin",
    });
  });

  it("falls back to full Core v1.0-stable desktop commands when remote catalog is unavailable", () => {
    const catalog = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: true });
    const tokens = catalog.map((item) => item.token);

    expect(tokens.length).toBeGreaterThan(15);
    expect(tokens).toEqual(
      expect.arrayContaining([
        "skill",
        "compress",
        "new",
        "branch",
        "undo",
        "retry",
        "status",
        "usage",
        "diff",
        "model",
        "reasoning",
        "memory",
        "swarm",
        "zerg",
        "help",
      ]),
    );
    expect(catalog.find((c) => c.token === "swarm")).toMatchObject({
      displayName: "蜂群模式",
      category: "对话",
      kind: "backend",
      argsHint: "[on|off|zerg|<任务>]",
      aliases: expect.arrayContaining(["swarm", "sw"]),
    });
    expect(catalog.find((c) => c.token === "zerg")).toMatchObject({
      displayName: "狂暴蜂群",
      category: "对话",
      kind: "backend",
      argsHint: "[on|off|<任务>]",
    });
  });

  it("hides session-only commands in new-chat composers", () => {
    const catalog = buildSlashCatalog(null, { skillsAvailable: true, includeSessionCommands: false });
    const tokens = catalog.map((item) => item.token);

    expect(tokens).toContain("skill");
    expect(tokens).toContain("new");
    expect(tokens).toContain("model");
    expect(tokens).toContain("help");
    expect(tokens).not.toContain("compress");
    expect(tokens).not.toContain("undo");
    expect(tokens).not.toContain("retry");
    expect(tokens).not.toContain("branch");
  });

  it("parses real Core commands.catalog `categories[].pairs` wire shape so /swarm, /sw, and /zerg never vanish", () => {
    const realCoreCatalog: CommandsCatalogResult = {
      pairs: [
        ["/new", "Start a new session"],
        ["/swarm", "Show swarm status, set parallel dispatch, or run a single task"],
        ["/zerg", "Show swarm status or coordinate parallel waves"],
        ["/clear", "Clear screen"],
        ["/swarm-it", "Swarm orchestration skill"],
      ],
      sub: {
        "/swarm": ["on", "off", "swarm", "zerg", "status"],
        "/zerg": ["on", "off", "status"],
      },
      canon: {
        "/sw": "/swarm",
        "/swarm": "/swarm",
        "/zerg": "/zerg",
      },
      commands: {
        "/swarm": { argument_mode: "mixed", desktop: null },
        "/sw": { argument_mode: "mixed", desktop: null },
        "/zerg": { argument_mode: "mixed", desktop: null },
        "/clear": { argument_mode: null, desktop: "terminal" },
      },
      categories: [
        {
          name: "Session",
          pairs: [
            ["/new", "Start a new session"],
            ["/swarm", "Show swarm status, set parallel dispatch, or run a single task"],
            ["/zerg", "Show swarm status or coordinate parallel waves"],
            ["/clear", "Clear screen"],
          ],
        },
      ],
      skills: {
        "/swarm-it": { usage: 0, origin: "bundled" },
      },
      skill_count: 1,
      warning: "",
      plugin_discovery_error: "",
      plugin_commands: {},
      plugin_busy_commands: [],
      retired: {},
    };

    const catalog = buildSlashCatalog(realCoreCatalog, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    const tokens = catalog.map((item) => item.token);

    expect(tokens).toContain("swarm");
    expect(tokens).toContain("zerg");
    expect(tokens).not.toContain("clear");
    expect(tokens).not.toContain("swarm-it");
    expect(catalog.find((c) => c.token === "swarm")).toMatchObject({
      displayName: "蜂群模式",
      aliases: expect.arrayContaining(["swarm", "sw"]),
    });
    expect(catalog.find((c) => c.token === "zerg")).toMatchObject({
      displayName: "狂暴蜂群",
    });

    expect(filterSlashCatalog(catalog, "sw")[0]?.token).toBe("swarm");
    expect(filterSlashCatalog(catalog, "zerg")[0]?.token).toBe("zerg");

    expect(parseSlashExecution("/zerg off", catalog)).toEqual({
      mode: "backend",
      command: "/zerg off",
      name: "zerg",
      arg: "off",
    });
    expect(parseSlashExecution("/sw on", catalog)).toEqual({
      mode: "backend",
      command: "/swarm on",
      name: "swarm",
      arg: "on",
    });
    expect(parseSlashExecution("/swarm 并行核对三个模块", catalog)).toEqual({
      mode: "backend",
      command: "/swarm 并行核对三个模块",
      name: "swarm",
      arg: "并行核对三个模块",
    });
    expect(parseSlashExecution("/zerg 多波次扫描仓库", catalog)).toEqual({
      mode: "backend",
      command: "/zerg 多波次扫描仓库",
      name: "zerg",
      arg: "多波次扫描仓库",
    });
  });

  it("falls back to built-in desktop commands if remote categories carry no usable pairs", () => {
    const emptyCategoriesCatalog: CommandsCatalogResult = {
      pairs: [],
      sub: {},
      canon: {},
      commands: {},
      categories: [{ name: "Session", pairs: [] }],
      skills: {},
      skill_count: 0,
      warning: "",
      plugin_discovery_error: "",
      plugin_commands: {},
      plugin_busy_commands: [],
      retired: {},
    };

    const catalog = buildSlashCatalog(emptyCategoriesCatalog, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    expect(catalog.map((c) => c.token)).toEqual(expect.arrayContaining(["swarm", "zerg", "status"]));
  });
});

describe("filterSlashCatalog", () => {
  const catalog = buildSlashCatalog(sampleRemoteCatalog, {
    skillsAvailable: true,
    includeSessionCommands: true,
  });

  it("matches by token prefix, alias, and Chinese title/description", () => {
    expect(filterSlashCatalog(catalog, "compact")[0]?.token).toBe("compress");
    expect(filterSlashCatalog(catalog, "reset")[0]?.token).toBe("new");
    expect(filterSlashCatalog(catalog, "压缩")[0]?.token).toBe("compress");
    expect(filterSlashCatalog(catalog, "分叉")[0]?.token).toBe("branch");
    expect(filterSlashCatalog(catalog, "audit")[0]?.token).toBe("audit");
  });
});

describe("parseSlashExecution", () => {
  const catalog = buildSlashCatalog(sampleRemoteCatalog, {
    skillsAvailable: true,
    includeSessionCommands: true,
  });

  it("routes client-native and backend slash commands while ignoring /skill and file paths", () => {
    expect(parseSlashExecution("/compress 保留鉴权", catalog)).toEqual({
      mode: "client",
      action: "compress",
      arg: "保留鉴权",
    });
    expect(parseSlashExecution("/undo 2", catalog)).toEqual({
      mode: "client",
      action: "undo",
      arg: "2",
    });
    expect(parseSlashExecution("/retry", catalog)).toEqual({
      mode: "client",
      action: "retry",
      arg: "",
    });
    expect(parseSlashExecution("/rollback", catalog)).toEqual({
      mode: "client",
      action: "rollback",
      arg: "",
    });
    expect(parseSlashExecution("/rollback diff 2", catalog)).toEqual({
      mode: "client",
      action: "rollback",
      arg: "diff 2",
    });
    expect(parseSlashExecution("/rollback 1 src/app.ts --all", catalog)).toEqual({
      mode: "client",
      action: "rollback",
      arg: "1 src/app.ts --all",
    });
    expect(parseSlashExecution("/status", catalog)).toEqual({
      mode: "backend",
      command: "/status",
      name: "status",
      arg: "",
    });
    expect(parseSlashExecution("/audit --strict", catalog)).toEqual({
      mode: "backend",
      command: "/audit --strict",
      name: "audit",
      arg: "--strict",
    });
    expect(parseSlashExecution("/memory pending", catalog)).toEqual({
      mode: "client",
      action: "memory_pending",
      arg: "",
    });
    expect(parseSlashExecution("/memory   PENDING", catalog)).toEqual({
      mode: "client",
      action: "memory_pending",
      arg: "",
    });
    // Skill namespace and filesystem paths must NOT be hijacked.
    expect(parseSlashExecution("/skill deep-research", catalog)).toBeNull();
    expect(parseSlashExecution("/Users/enzo/project", catalog)).toBeNull();
    expect(parseSlashExecution("normal message", catalog)).toBeNull();
  });

  it("H270d RC3-MED-01: returns client unsupported_swarm for /swarm, /zerg, /sw on old kernels without hijacking similar tokens or new kernels", () => {
    // `catalog` is built from sampleRemoteCatalog (old kernel cn.17 without swarm/zerg).
    expect(parseSlashExecution("/swarm", catalog)).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "",
    });
    expect(parseSlashExecution("/swarm on", catalog)).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "on",
    });
    expect(parseSlashExecution("/zerg off", catalog)).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "off",
    });
    expect(parseSlashExecution("/sw", catalog)).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "",
    });
    expect(parseSlashExecution("/SW on", catalog)).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "on",
    });

    // Word boundary protection: must NOT hijack /swarm-it, /swap, or /sw/path.
    expect(parseSlashExecution("/swarm-it", catalog)).toBeNull();
    expect(parseSlashExecution("/swap 1 2", catalog)).toBeNull();
    expect(parseSlashExecution("/sw/path/file.ts", catalog)).toBeNull();

    // New kernel catalog exposing swarm/zerg must still take the backend route untouched.
    const newKernelCatalog = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    expect(parseSlashExecution("/swarm on", newKernelCatalog)).toEqual({
      mode: "backend",
      command: "/swarm on",
      name: "swarm",
      arg: "on",
    });
    expect(parseSlashExecution("/sw on", newKernelCatalog)).toEqual({
      mode: "backend",
      command: "/swarm on",
      name: "swarm",
      arg: "on",
    });
    expect(parseSlashExecution("/zerg off", newKernelCatalog)).toEqual({
      mode: "backend",
      command: "/zerg off",
      name: "zerg",
      arg: "off",
    });
  });

  it("H278: enforces strict word boundaries for swarm reserved commands and conservatively blocks when remote catalog is not loaded", () => {
    // Exact reserved tokens (case-insensitive, with or without args/leading space)
    for (const input of [
      "/swarm",
      "/swarm on",
      "  /SWARM\toff",
      "/zerg",
      "/zerg off",
      "/sw",
      "/sw on",
      "/SW 并行扫描",
    ]) {
      expect(isReservedSwarmSlashCommand(input)).toBe(true);
    }

    // Strict word-boundary negative controls: must NEVER match similar words or paths
    for (const input of [
      "/swap",
      "/swap 1 2",
      "/switch",
      "/switch dark",
      "/swift",
      "/swift build",
      "/swagger",
      "/swagger ui",
      "/swarm-it",
      "/sw/path/file.ts",
      "/zergling",
      "hello /swarm on",
      "",
    ]) {
      expect(isReservedSwarmSlashCommand(input)).toBe(false);
    }

    // Static fallback catalog contains swarm/zerg, yet before remote sync confirms
    // support (`remoteCatalogLoaded: false`) swarm tokens must conservatively resolve
    // to client `unsupported_swarm` without touching negative controls.
    const staticFallbackCatalog = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: false,
    });
    expect(
      parseSlashExecution("/swarm on", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "on",
    });
    expect(
      parseSlashExecution("/zerg off", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "off",
    });
    expect(
      parseSlashExecution("/sw on", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toEqual({
      mode: "client",
      action: "unsupported_swarm",
      arg: "on",
    });
    expect(
      parseSlashExecution("/swap 1 2", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toBeNull();
    expect(
      parseSlashExecution("/switch dark", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toBeNull();
    expect(
      parseSlashExecution("/swift build", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toBeNull();
    expect(
      parseSlashExecution("/swagger ui", staticFallbackCatalog, { remoteCatalogLoaded: false }),
    ).toBeNull();
  });

  it("H302-web: surfaces /goal and /loop at the top of slash catalog with quick templates and backend execution", () => {
    const catalog = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: true,
    });
    const tokens = catalog.map((item) => item.token);
    expect(tokens.slice(0, 2)).toEqual(["goal", "loop"]);

    const goal = catalog.find((item) => item.token === "goal");
    const loop = catalog.find((item) => item.token === "loop");
    expect(goal).toMatchObject({
      command: "/goal",
      displayName: "长期目标",
      category: "自动化",
      group: "目标与循环",
    });
    expect(goal?.templates?.length).toBeGreaterThanOrEqual(2);
    expect(loop).toMatchObject({
      command: "/loop",
      displayName: "会话循环",
      category: "自动化",
      group: "目标与循环",
    });
    expect(loop?.templates?.length).toBeGreaterThanOrEqual(2);

    expect(filterSlashCatalog(catalog, "长期目标")[0]?.token).toBe("goal");
    expect(filterSlashCatalog(catalog, "循环")[0]?.token).toBe("loop");

    expect(parseSlashExecution("/goal 完成网关单测改造", catalog)).toEqual({
      mode: "backend",
      command: "/goal 完成网关单测改造",
      name: "goal",
      arg: "完成网关单测改造",
    });
    expect(parseSlashExecution("/loop 5m 巡检构建日志 --until 全部绿灯", catalog)).toEqual({
      mode: "backend",
      command: "/loop 5m 巡检构建日志 --until 全部绿灯",
      name: "loop",
      arg: "5m 巡检构建日志 --until 全部绿灯",
    });

    // P2: /goal and /loop require an existing session and stay hidden in new-chat composers.
    const newChatCatalog = buildSlashCatalog(null, {
      skillsAvailable: true,
      includeSessionCommands: false,
    });
    const newChatTokens = newChatCatalog.map((item) => item.token);
    expect(newChatTokens).not.toContain("goal");
    expect(newChatTokens).not.toContain("loop");
  });
});
