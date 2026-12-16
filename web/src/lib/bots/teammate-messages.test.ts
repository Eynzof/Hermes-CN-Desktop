import { describe, expect, it } from "vitest";
import { parseTeammateIncoming, parseTeammateReply } from "./teammate-messages";
import { chatAgentOf, isFreshStartCommand } from "./bot-chat";
import { parseRoster, toAgents } from "./roster";

// 1.0.3-cn.2 实测时 alice 那边收到的后台进程完成通知（路径换成了占位）。
const REPLY_NOTICE = [
  "后台进程通知：proc_5a9dc5d8f878 completed normally (exit code 0).",
  "Command: /rt/hermes-agent-cn-runtime -m bots.dm_delivery --run-delivery --author '{\"id\":\"bot:alice\",\"name\":\"alice\",\"is_bot\":true}' query-file /tmp/dm-0.txt --profile-home /h/profiles/bob hermes -p bob",
  "Output:",
  "{\"outcome\": \"@bob answered.\", \"reply\": \"\\u4f60\\u597d\\uff0c\\u6211\\u662f bob\", \"status\": \"settled\", \"delivery_id\": \"abc\"}",
].join("\n");

describe("智能体互发的消息", () => {
  it("认出收到的消息：署名、@ 名字、正文", () => {
    expect(parseTeammateIncoming("Message from 🤖 Alice (@alice): 你好，\n请介绍一下你自己。")).toEqual({
      kind: "incoming",
      name: "Alice",
      handle: "alice",
      body: "你好，\n请介绍一下你自己。",
      notifyOnly: false,
    });
  });

  it("不用回复的消息标出来，标记本身不显示", () => {
    const parsed = parseTeammateIncoming("Message from 🤖 研究员 (@researcher): [no reply needed] 资料已经放好了");
    expect(parsed).toMatchObject({ name: "研究员", handle: "researcher", notifyOnly: true, body: "资料已经放好了" });
  });

  it("普通的用户消息不当成互发消息", () => {
    expect(parseTeammateIncoming("帮我问问 @bob")).toBeNull();
    expect(parseTeammateIncoming("Message from Alice: hi")).toBeNull();
    expect(parseTeammateIncoming(undefined)).toBeNull();
  });

  it("认出对方的回复（后台投递进程的完成通知）", () => {
    expect(parseTeammateReply(REPLY_NOTICE)).toEqual({
      kind: "reply",
      handle: "bob",
      reply: "你好，我是 bob",
      failed: false,
      outcome: "@bob answered.",
    });
  });

  it("没回成的也认出来，标成失败", () => {
    const notice = REPLY_NOTICE.replace(
      /\{"outcome".*\}/,
      JSON.stringify({ outcome: "@bob never answered: canonical Bot Chat target is unavailable — NOT sent.", status: "failed", error: "x" }),
    );
    expect(parseTeammateReply(notice)).toMatchObject({ handle: "bob", reply: "", failed: true });
  });

  it("一次发给几个智能体：每个智能体一份，回了的、没回完的分开标", () => {
    // 内核 bots/dm_coordination.py run_fan_out 的输出（1.0.3-cn.2）。
    const notice = [
      "后台进程通知：proc_7 completed (exit code 1).",
      "Command: /rt/hermes-agent-cn-runtime -m bots.dm_delivery --fan-out /h/bots/dm/fanout-1.json",
      "Output:",
      JSON.stringify({
        outcome: "@bob answered. @carol never answered within the wait: its turn is still running.",
        replies: [
          { to: "@bob", delivery_id: "d1", status: "settled", reply: "bob 的看法" },
          { to: "@carol", delivery_id: "d2", status: "pending", detail: "No outcome within the bound. Do not resend." },
          { to: "@dave", delivery_id: "d3", status: "failed", error: "NOT sent: the fan-out runner did not start" },
        ],
        settled: 1,
        of: 3,
      }),
    ].join("\n");
    const parsed = parseTeammateReply(notice);
    expect(parsed?.kind).toBe("replies");
    const replies = parsed?.kind === "replies" ? parsed.replies : [];
    expect(replies.map((r) => [r.handle, r.reply, r.failed])).toEqual([
      ["bob", "bob 的看法", false],
      ["carol", "", true],
      ["dave", "", true],
    ]);
    expect(replies[1]!.outcome).toMatch(/within the wait/);
    expect(replies[2]!.outcome).toMatch(/NOT sent/);
  });

  it("认不出的投递输出（没有 status，也没有 replies）不当成失败，按普通通知显示", () => {
    const notice = REPLY_NOTICE.replace(/\{"outcome".*\}/, JSON.stringify({ outcome: "@bob answered.", reply: "hi" }));
    expect(parseTeammateReply(notice)).toBeNull();
  });

  it("别的后台进程通知不动", () => {
    expect(parseTeammateReply("后台进程通知：proc_1 completed normally (exit code 0).\nCommand: npm test\nOutput:\n{}")).toBeNull();
    expect(parseTeammateReply("后台进程通知：bots.dm_delivery 没有输出")).toBeNull();
  });
});

describe("常驻对话", () => {
  const agents = toAgents(parseRoster({
    profiles: [
      { name: "default", is_default: true },
      { name: "alice", ui_meta: { "hermes-bots": {} }, canonical_session: { id: "s1", resolved_id: "s2" } },
    ],
  }));

  it("标题是 Bot Chat 且档案是智能体，就是常驻对话", () => {
    expect(chatAgentOf(agents, { profile: "alice", title: "Bot Chat", sessionIds: [] })?.name).toBe("alice");
    expect(chatAgentOf(agents, { profile: "default", title: "Bot Chat", sessionIds: [] })).toBeUndefined();
  });

  it("标题还没刷新时按名册登记的 id 认", () => {
    expect(chatAgentOf(agents, { profile: "alice", title: null, sessionIds: [undefined, "s2"] })?.name).toBe("alice");
    expect(chatAgentOf(agents, { profile: "alice", title: "别的对话", sessionIds: ["s3"] })).toBeUndefined();
  });

  it("/new 和 /reset 改成压缩，别的命令不动", () => {
    expect(isFreshStartCommand("/new")).toBe(true);
    expect(isFreshStartCommand("  /reset 从头来 ")).toBe(true);
    expect(isFreshStartCommand("/newsletter")).toBe(false);
    expect(isFreshStartCommand("请 /new 一下")).toBe(false);
  });
});
