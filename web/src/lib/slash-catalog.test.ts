import { describe, expect, it } from "vitest";
import type { CommandsCatalogResult } from "@hermes/protocol";
import {
  buildSlashCatalog,
  filterSlashCatalog,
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
});
