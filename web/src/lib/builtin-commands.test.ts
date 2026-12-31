import { describe, expect, it } from "vitest";
import {
  filterComposerCommands,
  isBuiltinComposerCommandToken,
  parseBuiltinComposerCommand,
  resolveComposerSlashCandidates,
} from "./builtin-commands";

describe("parseBuiltinComposerCommand", () => {
  it("matches /compress with no argument", () => {
    expect(parseBuiltinComposerCommand("/compress")).toEqual({ name: "compress", arg: "" });
  });

  it("captures a focus topic argument", () => {
    expect(parseBuiltinComposerCommand("/compress keep the auth thread")).toEqual({
      name: "compress",
      arg: "keep the auth thread",
    });
  });

  it("treats /compact as an alias for compress", () => {
    expect(parseBuiltinComposerCommand("/compact")).toEqual({ name: "compress", arg: "" });
  });

  it("is case-insensitive and tolerates leading whitespace", () => {
    expect(parseBuiltinComposerCommand("  /COMPRESS  ")).toEqual({ name: "compress", arg: "" });
  });

  it("ignores commands that only share a prefix", () => {
    expect(parseBuiltinComposerCommand("/compressed now")).toBeNull();
  });

  it("ignores slashes that are not at the start", () => {
    expect(parseBuiltinComposerCommand("please run /compress")).toBeNull();
  });

  it("parses /btw with and without a question argument", () => {
    expect(parseBuiltinComposerCommand("/btw")).toEqual({ name: "btw", arg: "" });
    expect(parseBuiltinComposerCommand("/btw 这个报错什么意思")).toEqual({
      name: "btw",
      arg: "这个报错什么意思",
    });
    expect(parseBuiltinComposerCommand("  /BTW  why?")).toEqual({
      name: "btw",
      arg: "why?",
    });
  });

  it("ignores unknown commands and plain text", () => {
    expect(parseBuiltinComposerCommand("/status")).toBeNull();
    expect(parseBuiltinComposerCommand("hello world")).toBeNull();
  });
});

describe("isBuiltinComposerCommandToken", () => {
  it("recognises exact built-in tokens with or without the slash", () => {
    expect(isBuiltinComposerCommandToken("/compress")).toBe(true);
    expect(isBuiltinComposerCommandToken("compress")).toBe(true);
    expect(isBuiltinComposerCommandToken("/compact")).toBe(true);
    expect(isBuiltinComposerCommandToken("/btw")).toBe(true);
    expect(isBuiltinComposerCommandToken("btw")).toBe(true);
  });

  it("does not recognise partial input or other commands", () => {
    expect(isBuiltinComposerCommandToken("/comp")).toBe(false);
    expect(isBuiltinComposerCommandToken("/bt")).toBe(false);
    expect(isBuiltinComposerCommandToken("/status")).toBe(false);
  });

  it("does not treat the /skill namespace opener as a built-in command", () => {
    // else the palette would close when "/skill" is fully typed.
    expect(isBuiltinComposerCommandToken("/skill")).toBe(false);
    expect(isBuiltinComposerCommandToken("skill")).toBe(false);
  });
});

describe("filterComposerCommands", () => {
  it("lists /compress and /btw when no skill picker is available", () => {
    expect(filterComposerCommands("").map((c) => c.command)).toEqual(["/compress", "/btw"]);
  });

  it("includes the /skill namespace command when skills are available", () => {
    const all = filterComposerCommands("", { skillsAvailable: true });
    expect(all.map((c) => c.command)).toEqual(["/skill", "/compress", "/btw"]);
    expect(all.find((c) => c.command === "/skill")).toMatchObject({
      token: "skill",
      kind: "namespace",
    });
  });

  it("can hide session-scoped builtins (/compress, /btw) in new-task composers", () => {
    expect(filterComposerCommands("", { skillsAvailable: true, includeCompress: false })
      .map((c) => c.command)).toEqual(["/skill"]);
    expect(filterComposerCommands("comp", { includeCompress: false })).toEqual([]);
    expect(filterComposerCommands("btw", { includeCompress: false })).toEqual([]);
  });

  it("surfaces /btw even while loading via resolveComposerSlashCandidates", () => {
    const busyMatches = resolveComposerSlashCandidates({
      query: "bt",
      loading: true,
      showCompressCommand: true,
      skillsAvailable: true,
    });
    expect(busyMatches.map((c) => c.command)).toEqual(["/btw"]);

    const busyOther = resolveComposerSlashCandidates({
      query: "comp",
      loading: true,
      showCompressCommand: true,
      skillsAvailable: true,
    });
    expect(busyOther).toEqual([]);
  });

  it("matches a partial prefix of the command name", () => {
    expect(filterComposerCommands("comp").map((c) => c.token)).toEqual(["compress"]);
    expect(filterComposerCommands("sk", { skillsAvailable: true }).map((c) => c.token)).toEqual([
      "skill",
    ]);
  });

  it("matches /compress via the /compact alias prefix", () => {
    expect(filterComposerCommands("compact").map((c) => c.token)).toEqual(["compress"]);
  });

  it("returns nothing for an unrelated query", () => {
    expect(filterComposerCommands("deploy", { skillsAvailable: true })).toEqual([]);
  });

  it("P2: places /btw after /goal and /loop even when base catalog only contains goal and loop", () => {
    const goalAndLoop = [
      {
        token: "goal",
        command: "/goal",
        displayName: "长期目标",
        description: "设定跨轮次目标",
        category: "自动化",
        kind: "backend" as const,
        aliases: ["goal"],
      },
      {
        token: "loop",
        command: "/loop",
        displayName: "会话循环",
        description: "按固定间隔循环执行",
        category: "自动化",
        kind: "backend" as const,
        aliases: ["loop"],
      },
    ];
    const merged = resolveComposerSlashCandidates({
      query: "",
      loading: false,
      showCompressCommand: true,
      skillsAvailable: false,
      catalogCommands: goalAndLoop,
      filterCatalog: (cmds) => [...cmds],
    });
    expect(merged.map((c) => c.token)).toEqual(["goal", "loop", "btw"]);
  });
});
