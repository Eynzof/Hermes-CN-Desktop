import { beforeEach, describe, expect, it } from "vitest";
import {
  SoulStore,
  createFallbackBackend,
  createMemoryBackend,
  hashSoul,
  parseDraft,
  parseIndex,
  type SoulStoreBackend,
} from "./soul-store";

function setup(maxVersions?: number) {
  const backend = createMemoryBackend();
  let clock = 1_700_000_000_000;
  const store = new SoulStore("work", { backend, now: () => (clock += 1000), maxVersions });
  return { backend, store };
}

describe("SoulStore versions", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    ctx = setup();
  });

  it("does nothing on first visit: no files are created until something is written", async () => {
    expect(await ctx.store.noteServerContent("# 原有人格", true)).toBe(false);
    expect(ctx.backend.files.size).toBe(0);
  });

  it("keeps the pre-existing SOUL.md as the first version before the first write", async () => {
    await ctx.store.preserveBeforeWrite("# 原有人格", true);
    await ctx.store.recordWrite("# 新人格", "manual", "  语气更随意  ");

    const index = await ctx.store.loadIndex();
    expect(index.versions.map((v) => v.source)).toEqual(["manual", "initial"]);
    expect(index.versions[0].note).toBe("语气更随意");
    expect(index.lastKnownHash).toBe(hashSoul("# 新人格"));
    expect(await ctx.store.readVersion(index.versions[1].id)).toBe("# 原有人格");
    expect(await ctx.store.readVersion(index.versions[0].id)).toBe("# 新人格");
  });

  it("skips empty or missing SOUL.md when preserving", async () => {
    await ctx.store.preserveBeforeWrite("", false);
    await ctx.store.preserveBeforeWrite("   ", true);
    expect((await ctx.store.loadIndex()).versions).toHaveLength(0);
  });

  it("does not duplicate a version whose content equals the newest one", async () => {
    await ctx.store.recordWrite("A", "manual");
    await ctx.store.preserveBeforeWrite("A", true);
    await ctx.store.recordWrite("A", "preset");
    expect((await ctx.store.loadIndex()).versions).toHaveLength(1);
  });

  it("records content changed outside the desktop as an external version", async () => {
    await ctx.store.recordWrite("A", "manual");
    expect(await ctx.store.noteServerContent("A", true)).toBe(false);
    expect(await ctx.store.noteServerContent("B (vim)", true)).toBe(true);
    const index = await ctx.store.loadIndex();
    expect(index.versions[0].source).toBe("external");
    expect(index.lastKnownHash).toBe(hashSoul("B (vim)"));
    // 第二次看到同样内容不再重复记录。
    expect(await ctx.store.noteServerContent("B (vim)", true)).toBe(false);
  });

  it("preserves externally changed content before overwriting it", async () => {
    await ctx.store.recordWrite("A", "manual");
    await ctx.store.preserveBeforeWrite("B", true);
    await ctx.store.recordWrite("C", "market", "代码审查员");
    const index = await ctx.store.loadIndex();
    expect(index.versions.map((v) => [v.source, v.chars])).toEqual([
      ["market", 1],
      ["external", 1],
      ["manual", 1],
    ]);
  });

  it("prunes the oldest versions and their files beyond the limit", async () => {
    const small = setup(3);
    for (const content of ["1", "2", "3", "4", "5"]) await small.store.recordWrite(content, "manual");
    const index = await small.store.loadIndex();
    expect(index.versions).toHaveLength(3);
    const contents = await Promise.all(index.versions.map((v) => small.store.readVersion(v.id)));
    expect(contents).toEqual(["5", "4", "3"]);
    const versionFiles = [...small.backend.files.keys()].filter((k) => k.includes("/versions/"));
    expect(versionFiles).toHaveLength(3);
  });

  it("keeps versions strictly ordered even when the clock does not move", async () => {
    const backend = createMemoryBackend();
    const store = new SoulStore("default", { backend, now: () => 42 });
    await store.recordWrite("a", "manual");
    await store.recordWrite("b", "manual");
    const [newest, older] = (await store.loadIndex()).versions;
    expect(newest.createdAt).toBeGreaterThan(older.createdAt);
  });

  it("serializes concurrent writes on the same profile", async () => {
    await Promise.all(["a", "b", "c", "d"].map((c) => ctx.store.recordWrite(c, "manual")));
    expect((await ctx.store.loadIndex()).versions).toHaveLength(4);
  });
});

describe("SoulStore presets", () => {
  it("creates, renames, duplicates, updates and deletes presets", async () => {
    const { store, backend } = setup();
    const a = await store.createPreset({ name: "  工作  模式 ", content: "# 工作" });
    expect(a.name).toBe("工作 模式");
    const b = await store.createPreset({ name: "工作 模式", content: "# 另一个" });
    expect(b.name).toBe("工作 模式 (2)");

    const renamed = await store.renamePreset(b.id, "写作搭档");
    expect(renamed.name).toBe("写作搭档");
    await expect(store.renamePreset(b.id, "   ")).rejects.toThrow();

    const copy = await store.duplicatePreset(a.id);
    expect(copy.name).toBe("工作 模式 副本");
    expect(await store.readPreset(copy.id)).toBe("# 工作");

    const updated = await store.updatePresetContent(a.id, "# 工作 v2");
    expect(updated.hash).toBe(hashSoul("# 工作 v2"));
    expect(await store.readPreset(a.id)).toBe("# 工作 v2");
    expect(await store.readPreset(copy.id)).toBe("# 工作");

    await store.deletePreset(a.id);
    const index = await store.loadIndex();
    expect(index.presets.map((p) => p.name)).toEqual(["工作 模式 副本", "写作搭档"]);
    expect([...backend.files.keys()].some((k) => k.endsWith(`${a.id}.md`))).toBe(false);
  });

  it("keeps market origin on presets saved from the persona market", async () => {
    const { store } = setup();
    await store.createPreset({
      name: "代码审查员",
      content: "# 审查",
      origin: { kind: "market", personaId: "code-reviewer", personaName: "代码审查员" },
    });
    expect((await store.loadIndex()).presets[0].origin?.personaId).toBe("code-reviewer");
  });

  it("isolates presets and versions per profile", async () => {
    const backend = createMemoryBackend();
    const work = new SoulStore("work", { backend });
    const home = new SoulStore("home", { backend });
    await work.createPreset({ name: "A", content: "a" });
    await work.recordWrite("x", "manual");
    expect((await home.loadIndex()).presets).toHaveLength(0);
    expect((await home.loadIndex()).versions).toHaveLength(0);
  });
});

describe("SoulStore drafts", () => {
  it("round-trips and clears drafts", async () => {
    const { store } = setup();
    expect(await store.readDraft()).toBeNull();
    await store.writeDraft({ content: "改到一半", baseHash: "h", updatedAt: 5 });
    expect(await store.readDraft()).toEqual({ content: "改到一半", baseHash: "h", updatedAt: 5 });
    await store.clearDraft();
    expect(await store.readDraft()).toBeNull();
  });
});

describe("index parsing", () => {
  it("survives corrupt or partial index files", () => {
    expect(parseIndex("{not json").versions).toEqual([]);
    const index = parseIndex(
      JSON.stringify({
        versions: [
          { id: "v-1", createdAt: 1, source: "manual", hash: "h1", chars: 1 },
          { id: "../evil", createdAt: 2, source: "manual", hash: "h2" },
          { id: "v-3", createdAt: 3, source: "weird", hash: "h3" },
          null,
        ],
        presets: [{ id: "p-1", name: "A", hash: "h" }, { id: "p-2" }],
      }),
    );
    expect(index.versions.map((v) => v.id)).toEqual(["v-3", "v-1"]);
    expect(index.versions[0].source).toBe("manual");
    expect(index.presets.map((p) => p.id)).toEqual(["p-1"]);
    expect(parseDraft("[]")).toBeNull();
  });
});

describe("backend fallback", () => {
  it("falls back to local storage when the shell lacks the soul_store commands", async () => {
    const local = createMemoryBackend();
    let calls = 0;
    const native: SoulStoreBackend = {
      kind: "native",
      read: async () => {
        calls += 1;
        throw new Error("Command soul_store_read not found");
      },
      write: async () => {
        throw new Error("Command soul_store_write not found");
      },
      remove: async () => undefined,
    };
    const backend = createFallbackBackend(native, local);
    const store = new SoulStore("default", { backend });
    await store.recordWrite("x", "manual");
    expect(backend.kind).toBe("local");
    expect((await store.loadIndex()).versions).toHaveLength(1);
    expect(calls).toBe(1);
  });

  it("does not hide real native errors", async () => {
    const native: SoulStoreBackend = {
      kind: "native",
      read: async () => {
        throw new Error("Permission denied");
      },
      write: async () => undefined,
      remove: async () => undefined,
    };
    const backend = createFallbackBackend(native, createMemoryBackend());
    await expect(backend.read("default", "index.json")).rejects.toThrow("Permission denied");
    expect(backend.kind).toBe("native");
  });
});
