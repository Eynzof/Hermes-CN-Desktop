import { describe, expect, it, vi } from "vitest";
import { filterAgentMentions, getMentionCandidates, MENTION_STARTERS } from "./composer-mentions";

const agents = [
  { handle: "researcher", label: "资料研究员", role: "查资料" },
  { handle: "reviewer", label: "审稿人" },
  { handle: "hermes", label: "Hermes" },
];

describe("常驻对话里 @ 智能体", () => {
  it("按 @ 名字的开头或显示名筛，插入纯文本 @handle", () => {
    expect(filterAgentMentions(agents, "re").map((c) => c.insertText)).toEqual(["@researcher", "@reviewer"]);
    expect(filterAgentMentions(agents, "审稿")).toEqual([
      { insertText: "@reviewer", display: "审稿人 @reviewer", meta: "智能体", kind: "agent", keepOpen: false },
    ]);
    expect(filterAgentMentions(agents, "re")[0]!.meta).toBe("查资料");
  });

  it("输入了引用前缀（@file: 这类）就不提智能体", () => {
    expect(filterAgentMentions(agents, "file:")).toEqual([]);
  });

  it("只打了 @：智能体排在引用前面", async () => {
    const completePath = vi.fn();
    const out = await getMentionCandidates("", { completePath, agents });
    expect(out.slice(0, 3).map((c) => c.kind)).toEqual(["agent", "agent", "agent"]);
    expect(out.slice(3)).toEqual([...MENTION_STARTERS]);
    expect(completePath).not.toHaveBeenCalled();
  });

  it("匹配到智能体时不再补一串引用起手项；文件匹配照常排在后面", async () => {
    const completePath = vi.fn().mockResolvedValue({ items: [] });
    const out = await getMentionCandidates("rev", { completePath, agents });
    expect(out.map((c) => c.insertText)).toEqual(["@reviewer"]);
    completePath.mockResolvedValue({ items: [{ text: "@file:review.md", display: "review.md" }] });
    const withFile = await getMentionCandidates("rev", { completePath, agents });
    expect(withFile.map((c) => c.insertText)).toEqual(["@reviewer", "@file:review.md"]);
  });

  it("内核补全里同名的 @档案 去掉，不重复", async () => {
    const completePath = vi.fn().mockResolvedValue({
      items: [{ text: "@bob", display: "@bob", meta: "agent profile" }, { text: "@folder:backups/", display: "backups/" }],
    });
    const out = await getMentionCandidates("b", { completePath, agents: [{ handle: "bob", label: "bob" }] });
    expect(out.map((c) => [c.insertText, c.kind])).toEqual([["@bob", "agent"], ["@folder:backups/", "folder"]]);
  });

  it("没有智能体（普通对话）时和以前一样", async () => {
    const completePath = vi.fn();
    expect(await getMentionCandidates("", { completePath })).toEqual([...MENTION_STARTERS]);
  });
});
