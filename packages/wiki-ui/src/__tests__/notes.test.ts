import { describe, expect, it } from "vitest";
import {
  applyNotesGraphChanges,
  dailyTitle,
  dailyUid,
  extractGraphTodos,
  formatFreshnessBanner,
  getPageBacklinks,
  indexNotesGraph,
  isBlockSuperseded,
  parseDailyTitle,
  parseDailyUid,
  parseNoteBlock,
  parseNoteInline,
  parsePageGovernance,
  resolvePageUidByName,
  type NotesGraphDto,
} from "../notes";
import { isSafeWikiHref } from "../components/safe-href";

describe("@hermes/wiki-ui notes pure helpers", () => {
  it("handles wikilinks, tags, attrs, nested delimiters, and unclosed brackets linearly", () => {
    const tokens = parseNoteBlock("类型:: 约束性规则 — 参见 [[项目约定]] 和 #架构 以及 ((blk_123456))");
    expect(tokens.some((t) => t.t === "attr" && t.title === "类型")).toBe(true);
    expect(tokens.some((t) => t.t === "page" && t.title === "项目约定")).toBe(true);
    expect(tokens.some((t) => t.t === "tag" && t.title === "架构")).toBe(true);
    expect(tokens.some((t) => t.t === "bref" && t.uid === "blk_123456")).toBe(true);

    // Must not hang or blow stack on thousands of unclosed brackets.
    const unclosed = "[".repeat(4000) + "{{".repeat(1000);
    const parsed = parseNoteInline(unclosed);
    expect(parsed.length).toBeGreaterThan(0);
  });

  it("indexes optional additive page fields, resolves aliases, and collects alias + block backlinks", () => {
    const graph: NotesGraphDto = {
      epoch: "e1",
      seq: 10,
      pages: [
        {
          uid: "pg_conv",
          title: "项目约定",
          createdAt: 1000,
          updatedAt: 2000,
          shortcut: 0,
          kind: "rule",
          parentUid: "pg_hub",
          summary: "核心工程规范",
          pinned: true,
          aliases: ["Project Conventions"],
        },
        {
          uid: "pg_hub",
          title: "工程总览",
          createdAt: 900,
          updatedAt: 1500,
          shortcut: null,
          kind: "hub",
        },
        {
          uid: "pg_ref",
          title: "发布清单",
          createdAt: 1200,
          updatedAt: 3000,
          shortcut: null,
        },
      ],
      blocks: [
        {
          uid: "blk_1",
          pageUid: "pg_conv",
          parentUid: "pg_conv",
          order: 0,
          string: "类型:: 约束性规则",
          open: true,
          heading: 0,
          createdAt: 1000,
          updatedAt: 1000,
        },
        {
          uid: "blk_sup",
          pageUid: "pg_conv",
          parentUid: "blk_1",
          order: 0,
          string: "旧约定：允许直接 push main",
          open: true,
          heading: 0,
          createdAt: 1000,
          updatedAt: 1000,
          props: { status: "superseded", superseded_by: "blk_1", superseded_at: "2026-12-30T00:00:00Z" },
        },
        {
          uid: "blk_alias_ref",
          pageUid: "pg_ref",
          parentUid: "pg_ref",
          order: 0,
          string: "请先遵守 [[Project Conventions]]",
          open: true,
          heading: 0,
          createdAt: 1200,
          updatedAt: 1200,
        },
      ],
    };

    const indexed = indexNotesGraph(graph);
    expect(resolvePageUidByName(indexed, "project conventions")).toBe("pg_conv");
    expect(resolvePageUidByName(indexed, "项目约定")).toBe("pg_conv");
    expect(isBlockSuperseded(indexed.blocks.get("blk_sup")!)).toBe(true);
    expect(isBlockSuperseded(indexed.blocks.get("blk_1")!)).toBe(false);

    const backlinks = getPageBacklinks(indexed, "pg_conv");
    expect(backlinks).toHaveLength(1);
    expect(backlinks[0]!.sourcePage.uid).toBe("pg_ref");

    // Case-insensitive backlinks match alias variants identically to buildGraphDataset.
    const variantIndexed = indexNotesGraph({
      epoch: "e2",
      seq: 1,
      pages: [
        { uid: "p_target", title: "Project Guide", createdAt: 1, updatedAt: 1, shortcut: null, aliases: ["Dev Guide"] },
        { uid: "p_src", title: "Onboarding", createdAt: 1, updatedAt: 2, shortcut: null },
      ],
      blocks: [
        { uid: "b_ci", pageUid: "p_src", parentUid: "p_src", order: 0, string: "See [[dev guide]] and [[PROJECT GUIDE]]", open: true, heading: 0, createdAt: 1, updatedAt: 1 },
      ],
    });
    expect(getPageBacklinks(variantIndexed, "p_target").map((g) => g.sourcePage.uid)).toEqual(["p_src"]);
  });

  it("rejects control-character, protocol-relative, and unsafe URL schemes in isSafeWikiHref", () => {
    for (const bad of [
      "/\t/evil.com",
      "/\n/evil.com",
      "/\r/evil.com",
      "/foo\u0000bar",
      "//evil.com",
      "javascript:alert(1)",
      "data:text/html,x",
      "/\\evil.com",
    ]) {
      expect(isSafeWikiHref(bad), bad).toBe(false);
    }
    expect(isSafeWikiHref("/knowledge/pg_1")).toBe(true);
    expect(isSafeWikiHref("https://example.com/wiki")).toBe(true);
  });

  it("parses page governance freshness without letting nested superseded children disable governance", () => {
    const nowMs = Date.parse("2026-12-30T00:00:00+08:00");
    const info = parsePageGovernance(
      [
        { string: "类型:: 约束性规则" },
        { string: "复核周期:: 60d" },
        { string: "上次复核:: 2026-10-01" },
      ],
      nowMs,
    );
    expect(info).not.toBeNull();
    expect(info!.isOverdue).toBe(true);
    expect(formatFreshnessBanner(info!)).toContain("约束性规则");

    // Top-level #历史 explicitly marks an archived page and suppresses freshness banners.
    const archived = parsePageGovernance([{ string: "类型:: 动态状态" }, { string: "#历史" }], nowMs);
    expect(archived).toBeNull();
  });

  it("extracts todos, handles daily dates, and merges incremental changes", () => {
    const d = new Date(2026, 11, 30);
    expect(parseDailyTitle(dailyTitle(d))?.getFullYear()).toBe(2026);
    expect(parseDailyUid(dailyUid(d))?.getMonth()).toBe(11);

    const base: NotesGraphDto = {
      epoch: "ep-1",
      seq: 1,
      pages: [{ uid: "p1", title: "清单", createdAt: 1, updatedAt: 1, shortcut: null }],
      blocks: [
        {
          uid: "b1",
          pageUid: "p1",
          parentUid: "p1",
          order: 0,
          string: "{{[[TODO]]}} 完成一期联调",
          open: true,
          heading: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    };
    expect(extractGraphTodos(base)).toHaveLength(1);
    expect(applyNotesGraphChanges(base, { reset: true, epoch: "ep-2", seq: 2 })).toBeNull();
    const merged = applyNotesGraphChanges(base, {
      reset: false,
      epoch: "ep-1",
      seq: 2,
      pages: [{ uid: "p2", title: "新增", createdAt: 2, updatedAt: 2, shortcut: null }],
      deletedPages: [],
      blocks: [],
      deletedBlocks: ["b1"],
    });
    expect(merged?.pages).toHaveLength(2);
    expect(merged?.blocks).toHaveLength(0);
  });
});
