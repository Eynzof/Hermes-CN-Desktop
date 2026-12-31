import { describe, expect, it } from "vitest";
import { localizeToolArgKey, lookupToolCatalog } from "./tool-catalog";

describe("wiki tool catalog entries and arg labels", () => {
  it("registers wiki_search before the generic search regex as a known memory tool", () => {
    const entry = lookupToolCatalog("wiki_search");
    expect(entry.known).toBe(true);
    expect(entry.kind).toBe("memory");
    expect(entry.label).toBe("检索记忆星图");
    expect(entry.singlePast).toBe("检索了记忆星图");
    expect(entry.singleRunning).toBe("正在检索记忆星图");
    expect(entry.singleError).toBe("检索记忆星图失败");
    expect(entry.preparing).toBe("正在准备检索记忆星图…");
    expect(entry.category?.key).toBe("memory");
    expect(entry.category?.format(2)).toBe("2 次记忆操作");
  });

  it("registers wiki_read, wiki_write, and wiki_clarify as known memory tools", () => {
    const readEntry = lookupToolCatalog("wiki_read");
    expect(readEntry.known).toBe(true);
    expect(readEntry.kind).toBe("memory");
    expect(readEntry.label).toBe("读取记忆星图");
    expect(readEntry.singlePast).toBe("读取了记忆星图");
    expect(readEntry.singleRunning).toBe("正在读取记忆星图");
    expect(readEntry.singleError).toBe("读取记忆星图失败");
    expect(readEntry.preparing).toBe("正在准备读取记忆星图…");
    expect(readEntry.category?.key).toBe("memory");
    expect(readEntry.category?.format(3)).toBe("3 次记忆操作");

    const writeEntry = lookupToolCatalog("wiki-write");
    expect(writeEntry.known).toBe(true);
    expect(writeEntry.kind).toBe("memory");
    expect(writeEntry.label).toBe("更新记忆星图");
    expect(writeEntry.singlePast).toBe("更新了记忆星图");
    expect(writeEntry.singleRunning).toBe("正在更新记忆星图");
    expect(writeEntry.singleError).toBe("更新记忆星图失败");
    expect(writeEntry.preparing).toBe("正在准备更新记忆星图…");
    expect(writeEntry.category?.key).toBe("memory");
    expect(writeEntry.category?.format(2)).toBe("2 次记忆操作");

    const clarifyEntry = lookupToolCatalog("wiki_clarify");
    expect(clarifyEntry.known).toBe(true);
    expect(clarifyEntry.kind).toBe("memory");
    expect(clarifyEntry.label).toBe("记录待确认记忆");
    expect(clarifyEntry.singlePast).toBe("提交了记忆确认");
    expect(clarifyEntry.singleRunning).toBe("正在提交记忆确认");
    expect(clarifyEntry.singleError).toBe("提交记忆确认失败");
    expect(clarifyEntry.preparing).toBe("正在准备提交记忆确认…");
    expect(clarifyEntry.category?.key).toBe("memory");
    expect(clarifyEntry.category?.format(1)).toBe("1 次记忆操作");
  });

  it("localizes wiki tool argument keys into Chinese", () => {
    expect(localizeToolArgKey("page")).toBe("主题页");
    expect(localizeToolArgKey("entries")).toBe("条目");
    expect(localizeToolArgKey("aliases")).toBe("别名");
    expect(localizeToolArgKey("facts")).toBe("事实");
    expect(localizeToolArgKey("replaces")).toBe("替换条目");
  });
});
