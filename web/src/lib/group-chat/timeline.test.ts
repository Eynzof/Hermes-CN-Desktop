import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroupRoomEvent, GroupRoomMember } from "@hermes/protocol";
import {
  awaitingRoute,
  buildGroupTimeline,
  handedOffThreads,
  isModelConfigFailure,
  memberLiveStatus,
  mergeRoomEvents,
  pausedDiscussions,
  userMessageStates,
} from "./timeline";

const members: GroupRoomMember[] = [
  { member_id: "alice", profile: "alice", handle: "alice" },
  { member_id: "bob", profile: "bob", handle: "bob", display_name: "老鲍" },
];

let nextSeq = 1;
function ev(kind: string, payload: Record<string, unknown>, actor: Partial<GroupRoomEvent["actor"]> = {}, eventId?: string): GroupRoomEvent {
  const seq = nextSeq++;
  return {
    room_id: "room-1",
    seq,
    event_id: eventId ?? `e${seq}`,
    kind,
    actor: { kind: "gateway", id: "install:x", ...actor },
    payload,
    created_at: 1_800_000_000 + seq,
  };
}

/** 真实内核一轮「到上限暂停」的日志形状（来自 1.0.3-cn.2 实测）。 */
function boundedDiscussion() {
  nextSeq = 1;
  const user = ev("message.user", { text: "#pingpong 讨论", thread_id: "t1" }, { kind: "user", id: "desktop" }, "user:d1");
  const a = ev("message.member", { text: "我先说 @bob", member_id: "alice", discussion_event_id: "user:d1", thread_id: "t1" }, { kind: "member", id: "alice", profile: "alice" }, "dmessage:a");
  const settled = ev("turn.settled", { member_id: "alice", passed: false, discussion_event_id: "user:d1", thread_id: "t1" });
  const b = ev("message.member", { text: "我补充 @alice", member_id: "bob", discussion_event_id: "user:d1", thread_id: "t1" }, { kind: "member", id: "bob", profile: "bob" }, "dmessage:b");
  const bounded = ev("room.activity", { status: "bounded", reason_code: "max_rounds", discussion_event_id: "user:d1", thread_id: "t1" });
  return [user, a, settled, b, bounded];
}

describe("mergeRoomEvents", () => {
  it("dedupes by seq and keeps order", () => {
    const [u, a, s] = boundedDiscussion();
    expect(mergeRoomEvents([u!, s!], [a!, s!]).map((e) => e.seq)).toEqual([1, 2, 3]);
  });
});

describe("buildGroupTimeline", () => {
  it("renders user and member messages with names, and hides bookkeeping events", () => {
    const items = buildGroupTimeline(boundedDiscussion(), members, { maxContinues: 5 });
    expect(items.map((item) => item.type)).toEqual(["user", "member", "member", "paused"]);
    expect(items[1]).toMatchObject({ type: "member", name: "alice", handle: "alice", profile: "alice", text: "我先说 @bob" });
    expect(items[2]).toMatchObject({ type: "member", name: "老鲍" });
    expect(items[3]).toMatchObject({
      type: "paused",
      discussionEventId: "user:d1",
      count: 2,
      actionable: true,
      reason: "讨论轮数到上限",
    });
  });

  it("attaches recorded tools and explains failures in Chinese", () => {
    nextSeq = 1;
    const events = [
      ev("message.member", { text: "做完了", member_id: "alice" }, { kind: "member", id: "alice" }, "dmessage:x"),
      ev("turn.tools", { message_event_id: "dmessage:x", tools: [{ name: "terminal", status: "ok" }, { name: "web", status: "error" }] }),
      ev("turn.failed", { member_id: "bob", error: "HTTP 429", reason_code: "provider_rate_limit" }),
      ev("room.stop_requested", { cancel_id: "c1" }),
    ];
    const items = buildGroupTimeline(events, members);
    expect(items[0]).toMatchObject({ type: "member", tools: [{ name: "terminal", status: "ok" }, { name: "web", status: "error" }] });
    expect(items[1]).toMatchObject({ type: "notice", tone: "error", text: "老鲍 没能回复：模型服务限流，请稍后再试" });
    expect(items[2]).toMatchObject({ type: "notice", text: "已停止讨论" });
  });

  it("preserves optional rich tool payload fields (arguments, summary, error, duration) when present", () => {
    nextSeq = 1;
    const events = [
      ev("message.member", { text: "已核实", member_id: "alice" }, { kind: "member", id: "alice" }, "dmessage:rich"),
      ev("turn.tools", {
        message_event_id: "dmessage:rich",
        tools: [
          {
            tool_id: "call-1",
            name: "patch",
            status: "ok",
            arguments: { path: "docs/a.md", old_string: "a", new_string: "b" },
            summary: JSON.stringify({ success: true }),
            elapsed_seconds: 0.45,
          },
          {
            name: "Web Search",
            status: "error",
            args: '{"query":"定价"}',
            error: "timeout",
            duration_ms: 1200,
          },
        ],
      }),
    ];
    const items = buildGroupTimeline(events, members);
    expect(items[0]).toMatchObject({
      type: "member",
      tools: [
        {
          id: "call-1",
          name: "patch",
          status: "ok",
          arguments: { path: "docs/a.md", old_string: "a", new_string: "b" },
          summary: JSON.stringify({ success: true }),
          durationMs: 450,
        },
        {
          name: "Web Search",
          status: "error",
          arguments: { query: "定价" },
          error: "timeout",
          durationMs: 1200,
        },
      ],
    });
  });

  it("names routed and assigned members and keeps departed members' names", () => {
    nextSeq = 1;
    const events = [
      ev("room.routed", { member_ids: ["bob"], everyone: false, fallback: false, discussion_event_id: "d", thread_id: "t" }),
      ev("room.assignment", { member_ids: ["alice"], lead_member_id: "bob", fallback: false }),
      ev("room.assignment", { member_ids: ["bob"], lead_member_id: "bob", fallback: true }),
      ev(
        "room.members_changed",
        {
          previous_members: [...members, { member_id: "carol", profile: "carol", handle: "carol" }],
          members,
        },
        { kind: "system", id: "room-control" },
      ),
      ev("message.member", { text: "我还在", member_id: "carol" }, { kind: "member", id: "carol" }),
    ];
    const texts = buildGroupTimeline(events, members).map((item) => (item.type === "notice" ? item.text : item.type === "member" ? item.name : ""));
    expect(texts).toEqual(["交给 老鲍 回答", "组长 老鲍 把问题交给 alice", "组长 老鲍 没有分配，自己来回答", "carol 离开了群", "carol"]);
    // 离群成员的发言记下档案名，头像靠它查名册。
    expect(buildGroupTimeline(events, members).at(-1)).toMatchObject({ type: "member", memberId: "carol", profile: "carol" });
  });
});

describe("pausedDiscussions", () => {
  it("stops offering Continue after a Stop, a Continue, or a new message in the thread", () => {
    const base = boundedDiscussion();
    const boundedSeq = base.at(-1)!.seq;
    expect(pausedDiscussions(base, 5).get(boundedSeq)).toEqual({ count: 2, actionable: true });

    const stopped = [...base, ev("room.stop_requested", { cancel_id: "c" })];
    expect(pausedDiscussions(stopped, 5).get(boundedSeq)?.actionable).toBe(false);

    const continued = [...boundedDiscussion(), ev("room.continued", { discussion_event_id: "user:d1", grant: 1 })];
    expect(pausedDiscussions(continued, 5).get(boundedSeq)?.actionable).toBe(false);

    const followUp = [...boundedDiscussion(), ev("message.user", { text: "换个话题", thread_id: "t1" }, { kind: "user", id: "desktop" })];
    expect(pausedDiscussions(followUp, 5).get(boundedSeq)?.actionable).toBe(false);
  });

  it("refuses Continue once the discussion used every grant", () => {
    nextSeq = 1;
    const events = [
      ev("message.user", { text: "x", thread_id: "t1" }, { kind: "user", id: "desktop" }, "user:d1"),
      ev("room.continued", { discussion_event_id: "user:d1", grant: 1 }),
      ev("room.activity", { status: "bounded", reason_code: "max_rounds", discussion_event_id: "user:d1", thread_id: "t1" }),
    ];
    expect(pausedDiscussions(events, 1).get(3)?.actionable).toBe(false);
    expect(pausedDiscussions(events, 2).get(3)?.actionable).toBe(true);
  });
});

describe("memberLiveStatus", () => {
  it("maps driver activity to phases, preferring a running task", () => {
    const live = memberLiveStatus([
      { member_id: "alice", status: "queued" },
      { member_id: "alice", status: "running", tool: "terminal", started_at: 5 },
      { member_id: "bob", status: "stopping" },
    ]);
    expect(live.get("alice")).toEqual({ phase: "working", tool: "terminal", startedAt: 5 });
    expect(live.get("bob")).toEqual({ phase: "stopping" });
    expect(live.has("carol")).toBe(false);
  });
});

describe("awaitingRoute", () => {
  const handles = ["alice", "bob"];
  const user = (text: string, thread: string, actorId = "desktop") =>
    ev("message.user", { text, thread_id: thread }, { kind: "user", id: actorId }, `user:${nextSeq}`);

  it("waits only in auto rooms for an unaddressed message in a new thread", () => {
    nextSeq = 1;
    const events = [user("谁懂露营？", "t1")];
    expect(awaitingRoute(events, "auto", handles)).toBe(true);
    expect(awaitingRoute(events, "everyone", handles)).toBe(false);
    expect(awaitingRoute([user("@bob 你呢", "t2")], "auto", handles)).toBe(false);
    expect(awaitingRoute([user("@all 早", "t3")], "auto", handles)).toBe(false);
    expect(awaitingRoute([user("提醒", "t4", "cron:job1")], "auto", handles)).toBe(false);
  });

  it("stops waiting once the route lands, a turn starts or the user stops", () => {
    nextSeq = 1;
    const asked = user("谁懂露营？", "t1");
    const routed = ev("room.routed", { member_ids: ["bob"], everyone: false, fallback: false, discussion_event_id: asked.event_id, thread_id: "t1" });
    expect(awaitingRoute([asked, routed], "auto", handles)).toBe(false);
    expect(awaitingRoute([asked, ev("room.stop_requested", { cancel_id: "c" })], "auto", handles)).toBe(false);
    // 在已有话题里的回复不走路由。
    expect(awaitingRoute([asked, routed, user("再说说", "t1")], "auto", handles)).toBe(false);
  });
});

describe("userMessageStates（排队和停止后没人回答）", () => {
  const user = (text: string, thread: string, id: string) =>
    ev("message.user", { text, thread_id: thread }, { kind: "user", id: "desktop" }, id);
  const reply = (thread: string, discussion: string) =>
    ev("message.member", { text: "答", member_id: "alice", discussion_event_id: discussion, thread_id: thread }, { kind: "member", id: "alice" });
  const done = (discussion: string, status = "settled") =>
    ev("room.activity", { discussion_event_id: discussion, status });

  it("还没答完的里面最早那条在讨论，后面的排队；讨论结束后下一条接上", () => {
    nextSeq = 1;
    const first = user("第一个", "q1", "q1");
    const second = user("第二个", "q2", "q2");
    const third = user("第三个", "q3", "q3");
    let states = userMessageStates([first, second, third]);
    expect(states.get(first.seq)).toBe("active");
    expect(states.get(second.seq)).toBe("queued");
    expect(states.get(third.seq)).toBe("queued");

    states = userMessageStates([first, second, third, reply("q1", "q1"), done("q1")]);
    expect(states.has(first.seq)).toBe(false);
    expect(states.get(second.seq)).toBe("active");
    expect(states.get(third.seq)).toBe("queued");
  });

  it("同一个话题里接着说的，并进那轮讨论，不算排队", () => {
    nextSeq = 1;
    const first = user("第一个", "q1", "q1");
    const follow = user("补充一句", "q1", "q1b");
    const states = userMessageStates([first, follow]);
    expect(states.has(first.seq)).toBe(false);
    expect(states.get(follow.seq)).toBe("active");
  });

  it("停止之前发的：没人回答的标出来，已经有人回答的不标；停止之后发的照常", () => {
    nextSeq = 1;
    const answered = user("有人答了", "q1", "q1");
    const answer = reply("q1", "q1");
    const waiting = user("还在排队", "q2", "q2");
    const stop = ev("room.stop_requested", {});
    const after = user("停了以后再问", "q3", "q3");
    const states = userMessageStates([answered, answer, waiting, stop, after]);
    expect(states.has(answered.seq)).toBe(false);
    expect(states.get(waiting.seq)).toBe("unanswered");
    expect(states.get(after.seq)).toBe("active");
  });

  it("「继续」重新打开到上限暂停的讨论", () => {
    nextSeq = 1;
    const first = user("讨论", "q1", "q1");
    const bounded = done("q1", "bounded");
    const second = user("下一个", "q2", "q2");
    expect(userMessageStates([first, bounded, second]).get(second.seq)).toBe("active");
    const resumed = ev("room.continued", { discussion_event_id: "q1" });
    const states = userMessageStates([first, bounded, second, resumed]);
    expect(states.get(first.seq)).toBe("active");
    expect(states.get(second.seq)).toBe("queued");
  });

  it("时间线只在有人回答时标「排队中」，附件跟着消息走", () => {
    nextSeq = 1;
    const first = user("第一个", "q1", "q1");
    const second = ev("message.user", {
      text: "",
      thread_id: "q2",
      attachments: [{ attachment_id: "att-1", kind: "image", name: "图.png", size: 10, mime: "image/png" }],
    }, { kind: "user", id: "desktop" }, "q2");
    const idle = buildGroupTimeline([first, second], members);
    const busy = buildGroupTimeline([first, second], members, { working: true });
    const last = (items: ReturnType<typeof buildGroupTimeline>) => items.at(-1) as Extract<(typeof items)[number], { type: "user" }>;
    expect(last(idle).status).toBeUndefined();
    expect(last(busy).status).toBe("queued");
    expect(last(busy).eventId).toBe("q2");
    expect(last(busy).attachments).toEqual([{ attachmentId: "att-1", kind: "image", name: "图.png", size: 10, mime: "image/png" }]);
  });
});

/**
 * Enzo-Win 上 1.0.4-qa.1 的真实形状：Hermes 自己托管时建群、成员答了一句（epoch 1），
 * 网关起来后接管（authority.lost 2、authority.claimed 3），之后的事件都是 epoch 3。
 */
function handedOffRoom() {
  nextSeq = 1;
  const at = (event: GroupRoomEvent, epoch: number): GroupRoomEvent => ({ ...event, authority_epoch: epoch });
  return [
    at(ev("message.user", { text: "@alice 只回一行", thread_id: "t-old" }, { kind: "user", id: "desktop" }, "user:old"), 1),
    at(ev("message.member", { text: "好的", member_id: "alice", discussion_event_id: "user:old", thread_id: "t-old" }, { kind: "member", id: "alice", profile: "alice" }, "dmessage:old"), 1),
    at(ev("turn.settled", { member_id: "alice", passed: false, discussion_event_id: "user:old" }), 1),
    at(ev("room.activity", { status: "settled", reason_code: "silent_round", discussion_event_id: "user:old", thread_id: "t-old" }), 1),
    at(ev("authority.lost", { authority_epoch: 2 }, { kind: "system", id: "authority-control" }), 2),
    at(ev("authority.claimed", { authority_epoch: 3 }, { kind: "system", id: "authority-control" }), 3),
    at(ev("message.user", { text: "@alice 新话题", thread_id: "t-new" }, { kind: "user", id: "desktop" }, "user:new"), 3),
    at(ev("message.member", { text: "收到", member_id: "alice", discussion_event_id: "user:new", thread_id: "t-new" }, { kind: "member", id: "alice", profile: "alice" }, "dmessage:new"), 3),
  ];
}

describe("群聊服务接管之前的话题（内核 cn.4 接不上）", () => {
  it("handedOffThreads：话题里有比现在 epoch 小的消息才算；老内核不带 epoch 时一个都不算", () => {
    expect([...handedOffThreads(handedOffRoom())]).toEqual(["t-old"]);
    expect(handedOffThreads(boundedDiscussion()).size).toBe(0);
  });

  it("接管之前暂停的讨论不能「继续」", () => {
    const events = boundedDiscussion().map((event) => ({ ...event, authority_epoch: 1 }));
    nextSeq = events.length + 1;
    const claimed = { ...ev("authority.claimed", { authority_epoch: 3 }, { kind: "system", id: "authority-control" }), authority_epoch: 3 };
    expect(pausedDiscussions(events, 5).get(5)?.actionable).toBe(true);
    expect(pausedDiscussions([...events, claimed], 5).get(5)?.actionable).toBe(false);
  });

  it("卡住时的提示说清楚：接不上接管前的话题；刚启动没准备好的失败不再说「未知错误」", () => {
    const events = handedOffRoom();
    nextSeq = events.length + 1;
    const stuck = { ...ev("member.unavailable", {
      error: "Members could not be woken: message.member authority epoch does not match the room",
      reason_code: "prepare_failed",
    }), authority_epoch: 3 };
    const draining = { ...ev("turn.failed", {
      member_id: "alice", error: "runtime_draining", reason_code: "unknown", discussion_event_id: "user:new",
    }), authority_epoch: 3 };
    const texts = buildGroupTimeline([...events, stuck, draining], members)
      .filter((item) => item.type === "notice")
      .map((item) => (item as { text: string }).text);
    expect(texts).toContain("这条消息接在群聊服务接管这个群之前的话题上，成员接不上，没有回复");
    expect(texts).toContain("alice 没能回复：TA 一直没启动好，稍后再发一次");
  });
});

describe("内核 cn.5 的新原因", () => {
  it("读不了前面记录、被结束的讨论：那条消息算「没人回答」，能放回输入框", () => {
    nextSeq = 1;
    const user = ev("message.user", { text: "接着说", thread_id: "t1" }, { kind: "user", id: "desktop" }, "user:d1");
    const closed = ev("room.activity", {
      status: "settled", reason_code: "history_unreadable", discussion_event_id: "user:d1", thread_id: "t1",
    });
    const next = ev("message.user", { text: "新话题", thread_id: "t2" }, { kind: "user", id: "desktop" }, "user:d2");
    const states = userMessageStates([user, closed, next]);
    expect(states.get(user.seq)).toBe("unreadable");
    expect(states.get(next.seq)).toBe("active");
    const [item] = buildGroupTimeline([user, closed], members).filter((entry) => entry.type === "user");
    expect((item as { status?: string }).status).toBe("unreadable");
  });

  it("平常答完的讨论（silent_round）不受影响", () => {
    nextSeq = 1;
    const user = ev("message.user", { text: "hi", thread_id: "t1" }, { kind: "user", id: "desktop" }, "user:d1");
    const done = ev("room.activity", {
      status: "settled", reason_code: "silent_round", discussion_event_id: "user:d1", thread_id: "t1",
    });
    expect(userMessageStates([user, done]).has(user.seq)).toBe(false);
  });

  it("接管时正在回答的一轮：说清楚结果不确定", () => {
    nextSeq = 1;
    const deferred = ev("turn.deferred", {
      member_id: "alice", reason: "handoff_interrupted", execution_generation: 1, discussion_event_id: "user:d1",
      thread_id: "t1",
    });
    const texts = buildGroupTimeline([deferred], members)
      .filter((item) => item.type === "notice")
      .map((item) => (item as { text: string }).text);
    expect(texts).toContain("alice 的回复暂缓：群聊服务接管这个群时 TA 正在回答，结果不确定");
  });
});

describe("H165 Phase 2B：duration_s、omitted、passed、round_index 与话题引用链", () => {
  it("保留 Core 的 turn.tools duration_s 与 omitted 截断计数，以及 message.member round_index", () => {
    nextSeq = 1;
    const events = [
      ev("message.member", { text: "核验完成", member_id: "alice", round_index: 2, thread_id: "t1" }, { kind: "member", id: "alice" }, "m1"),
      ev("turn.tools", {
        message_event_id: "m1",
        omitted: 3,
        tools: [{ name: "web_search", status: "ok", duration_s: 1.25 }],
      }),
    ];
    const items = buildGroupTimeline(events, members);
    expect(items[0]).toMatchObject({
      type: "member",
      roundIndex: 2,
      toolsOmitted: 3,
      tools: [{ name: "web_search", status: "ok", durationMs: 1250 }],
    });
  });

  it("turn.settled(passed=true) 输出克制的无新增补充条目；同 thread_id 接力与追问自动挂接 replyTo", () => {
    nextSeq = 1;
    const events = [
      ev("message.user", { text: "先评审 99 元月付方案", thread_id: "t-price" }, { kind: "user", id: "desktop" }, "u1"),
      ev("message.member", { text: "一页评审纪要：99 元成立。", member_id: "alice", thread_id: "t-price", round_index: 1 }, { kind: "member", id: "alice" }, "m1"),
      ev("message.member", { text: "同意，毛利红线确认无误。", member_id: "bob", thread_id: "t-price", round_index: 1 }, { kind: "member", id: "bob" }, "m2"),
      ev("turn.settled", { member_id: "bob", passed: true, thread_id: "t-price" }),
      ev("message.user", { text: "再补充一下年付现金流", thread_id: "t-price" }, { kind: "user", id: "desktop" }, "u2"),
    ];
    const items = buildGroupTimeline(events, members);
    expect(items.map((i) => i.type)).toEqual(["user", "member", "member", "passed", "user"]);
    // 第一个成员紧跟用户消息，不重复挂引用；第二个成员接力第一个成员时挂接引用头
    expect((items[1] as { replyTo?: unknown }).replyTo).toBeUndefined();
    expect((items[2] as { replyTo?: { seq: number; author: string; quote: string } }).replyTo).toMatchObject({
      seq: 2,
      author: "alice",
      quote: "一页评审纪要：99 元成立。",
    });
    expect(items[3]).toMatchObject({ type: "passed", text: "老鲍 本轮无新增补充" });
    expect((items[4] as { replyTo?: { seq: number; author: string } }).replyTo).toMatchObject({
      seq: 3,
      author: "老鲍",
    });
  });

  it("memberLiveStatus 保留 roundIndex 与 threadId", () => {
    const live = memberLiveStatus([
      { member_id: "alice", status: "running", tool: "web_search", started_at: 100, round_index: 2, thread_id: "t-9" },
    ]);
    expect(live.get("alice")).toEqual({
      phase: "working",
      tool: "web_search",
      startedAt: 100,
      roundIndex: 2,
      threadId: "t-9",
    });
  });
});

describe("H191：reason_code 为 unknown 时保留并翻译真实错误", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("真实 404 模型未加载错误不再被吞成「未知错误」，且移除桌面端不适用的 CLI 文案", () => {
    nextSeq = 1;
    const rawError =
      "Model 'qwen3.8-flash-next-abliterated-v2-iq4-xs' isn't available on custom. " +
      "Pick a different model with /model (or `hermes model` in a terminal).\n\n" +
      "Provider said: HTTP 404: The model 'qwen3.8-flash-next-abliterated-v2-iq4-xs' is not loaded; " +
      "currently serving 'huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl'";
    const events = [
      ev("turn.failed", {
        member_id: "bob",
        reason_code: "unknown",
        error: rawError,
      }),
    ];
    const items = buildGroupTimeline(events, members);
    expect(items).toHaveLength(1);
    const item = items[0] as Extract<typeof items[number], { type: "notice" }>;
    expect(item.type).toBe("notice");
    expect(item.tone).toBe("error");
    expect(item.text).toContain("老鲍 没能回复：");
    expect(item.text).not.toContain("未知错误");
    expect(item.text).not.toContain("/model");
    expect(item.text).not.toContain("hermes model");
    expect(item.text).not.toContain("in a terminal");
    expect(item.text).not.toMatch(/[\r\n]/);
    expect(item.text).toContain("模型 'qwen3.8-flash-next-abliterated-v2-iq4-xs' 不可用");
    expect(item.text).toContain("HTTP 404");
    expect(item.text).toContain("is not loaded");
    expect(item.text).toContain("currently serving 'huihui-qwen4-35b-a3b-abliterated-ud-q6_k_xl'");
  });

  it("仅在 error 为空或空白时才回退「未知错误」", () => {
    nextSeq = 1;
    const events = [
      ev("turn.failed", { member_id: "bob", reason_code: "unknown", error: "" }),
      ev("turn.failed", { member_id: "alice", reason_code: "unknown", error: "   \n\t " }),
      ev("turn.failed", { member_id: "alice", reason_code: "unknown" }),
    ];
    const texts = buildGroupTimeline(events, members).map((item) => (item as { text: string }).text);
    expect(texts).toEqual([
      "老鲍 没能回复：未知错误",
      "alice 没能回复：未知错误",
      "alice 没能回复：未知错误",
    ]);
  });

  it("翻译 macOS Errno 65 本地网络权限错误，且非 macOS 仅展示连接错误", () => {
    nextSeq = 1;
    const failed = ev("turn.failed", {
      member_id: "alice",
      reason_code: "unknown",
      error: "httpx.ConnectError: [Errno 65] No route to host",
    });

    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh)" });
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { platform: "tauri" } });
    const macItem = buildGroupTimeline([failed], members)[0] as { text: string };
    expect(macItem.text).not.toContain("未知错误");
    expect(macItem.text).toContain("无法访问局域网模型服务");
    expect(macItem.text).toContain("系统设置 → 隐私与安全性 → 本地网络");

    vi.stubGlobal("navigator", { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" });
    vi.stubGlobal("window", { __HERMES_RUNTIME__: { platform: "tauri" } });
    const winItem = buildGroupTimeline([failed], members)[0] as { text: string };
    expect(winItem.text).toContain("连不上模型服务");
    expect(winItem.text).toContain("[Errno 65] No route to host");
    expect(winItem.text).not.toContain("系统设置 → 隐私与安全性 → 本地网络");
  });

  it("对错误体中的敏感凭据与参数做脱敏，且超长多行错误单行截断", () => {
    nextSeq = 1;
    const leaky = ev("turn.failed", {
      member_id: "bob",
      reason_code: "unknown",
      error:
        "HTTP 401: POST https://admin:supersecret@api.example.com/v1?api_key=querySecret123&token=tokSecret456 " +
        "failed (Authorization: Bearer bearerSecret789, key sk-abcdefghijklmnop1234567890)",
    });
    const verbose = ev("turn.failed", {
      member_id: "alice",
      reason_code: "unknown",
      error: `Upstream failure\n\nline2\n${"detail-segment ".repeat(30)}`,
    });
    const items = buildGroupTimeline([leaky, verbose], members) as Array<{ text: string }>;

    expect(items[0]!.text).toContain("模型服务拒绝了 API Key");
    expect(items[0]!.text).toContain("***");
    expect(items[0]!.text).not.toMatch(
      /admin:supersecret|supersecret|querySecret123|tokSecret456|bearerSecret789|sk-abcdefghijklmnop1234567890/,
    );

    expect(items[1]!.text).not.toMatch(/[\r\n]/);
    expect(items[1]!.text.endsWith("…")).toBe(true);
    expect(Array.from(items[1]!.text).length).toBeLessThanOrEqual(240);
  });

  it("turn.deferred 与 member.unavailable 同样不让 unknown 吞掉更具体的错误文本", () => {
    nextSeq = 1;
    const events = [
      ev("turn.deferred", {
        member_id: "alice",
        reason_code: "unknown",
        reason: "unknown",
        error: "HTTP 503 Service Unavailable",
      }),
      ev("member.unavailable", {
        reason_code: "unknown",
        error:
          "Model 'qwen3.8-test' isn't available on custom. " +
          "Pick a different model with /model (or `hermes model` in a terminal).",
      }),
      ev("member.unavailable", {
        member_id: "bob",
        reason_code: "unknown",
        error: "HTTP 502 Bad Gateway",
      }),
      ev("member.unavailable", {
        member_id: "alice",
      }),
    ];
    const texts = buildGroupTimeline(events, members).map((item) => (item as { text: string }).text);
    expect(texts[0]).toBe("alice 的回复暂缓：模型服务暂时不可用：HTTP 503 Service Unavailable");
    expect(texts[1]).toBe("有成员暂时联系不上：模型 'qwen3.8-test' 不可用（custom）");
    expect(texts[2]).toBe("老鲍 暂时联系不上：模型服务暂时不可用：HTTP 502 Bad Gateway");
    expect(texts[3]).toBe("alice 暂时联系不上");
  });
});

describe("H222：turn.failed 模型错误识别与成员档案元数据", () => {
  it("isModelConfigFailure 精准识别模型 404/not loaded、含点号版本号模型、鉴权 401/403、限流 429 与配置错误，排除非模型误报", () => {
    expect(
      isModelConfigFailure(
        "unknown",
        "HTTP 404: The model 'qwen3.8-flash-next' is not loaded; currently serving 'huihui-qwen4-35b'",
      ),
    ).toBe(true);
    // P2-2: model name containing dots must not be truncated by regex
    expect(isModelConfigFailure("unknown", "Model 'qwen3.8' isn't available")).toBe(true);
    expect(isModelConfigFailure("unknown", "Model 'qwen3.8' isn't available on custom")).toBe(true);
    expect(isModelConfigFailure("unknown", "Model 'gpt-missing' isn't available on custom")).toBe(true);
    expect(isModelConfigFailure("unknown", "HTTP 401 Unauthorized: invalid_api_key")).toBe(true);
    expect(isModelConfigFailure("unknown", "HTTP 403 Forbidden: region not supported")).toBe(true);
    expect(isModelConfigFailure("unknown", "HTTP 429 Too Many Requests: rate_limit_exceeded")).toBe(true);
    expect(isModelConfigFailure("unknown", "invalid model id on provider endpoint")).toBe(true);
    expect(isModelConfigFailure("unknown", "模型配置异常：服务商未响应")).toBe(true);
    expect(isModelConfigFailure("model_unavailable", "")).toBe(true);
    expect(isModelConfigFailure("missing_config", "")).toBe(true);
    expect(isModelConfigFailure("provider_auth_or_access", "")).toBe(true);
    expect(isModelConfigFailure("provider_quota_limit", "")).toBe(true);
    expect(isModelConfigFailure("provider_rate_limit", "")).toBe(true);
    expect(isModelConfigFailure("provider_server_error", "")).toBe(true);

    // Non-model failures must NOT trigger switch-model CTA
    expect(isModelConfigFailure("cancelled", "回复已取消")).toBe(false);
    expect(isModelConfigFailure("max_rounds", "讨论轮数到上限")).toBe(false);
    expect(isModelConfigFailure("max_messages", "发言条数到上限")).toBe(false);
    expect(isModelConfigFailure("user_stop", "你停止了讨论")).toBe(false);
    expect(isModelConfigFailure("queued_expired", "排队太久，已过期")).toBe(false);
    expect(isModelConfigFailure("runtime_offline", "这个身份的运行环境不在线")).toBe(false);
    expect(isModelConfigFailure("unknown", "回复已取消")).toBe(false);
    expect(isModelConfigFailure("unknown", "讨论轮次上限")).toBe(false);
    expect(isModelConfigFailure("unknown", "未知错误")).toBe(false);
    expect(isModelConfigFailure(undefined, undefined)).toBe(false);

    // P2-2: attachment 404, approval Access denied, and TLS errors under "Provider said" must NOT trigger
    expect(isModelConfigFailure("unknown", "HTTP 404: attachment att_01 not found")).toBe(false);
    expect(isModelConfigFailure("unknown", "Failed to fetch attachment (404)")).toBe(false);
    expect(isModelConfigFailure("unknown", "Approval policy rejected tool call: Access denied")).toBe(false);
    expect(isModelConfigFailure("unknown", "Access denied")).toBe(false);
    expect(isModelConfigFailure("unknown", "Provider said: TLS handshake failed")).toBe(false);
    expect(isModelConfigFailure("unknown", "Provider said: SSL certificate_verify_failed")).toBe(false);
  });

  it("turn.failed 仅为当前活跃本地成员写入 profile，远端 peer 与已移出成员不附带本地 profile", () => {
    nextSeq = 1;
    const rawError =
      "HTTP 404: The model 'qwen3.8-flash-next' is not loaded; currently serving 'huihui-qwen4-35b'";
    const activeMembers: GroupRoomMember[] = [
      {
        member_id: "bob",
        profile: "bob",
        handle: "bob",
        display_name: "老鲍",
        target: { kind: "local", profile: "bob" },
      },
      {
        member_id: "member-reviewer",
        profile: "reviewer",
        handle: "reviewer",
        display_name: "远端评审员",
        target: { kind: "peer", peer_id: "peer-1", installation_id: "inst-remote", profile: "reviewer" },
      },
    ];
    const events = [
      ev("turn.failed", {
        member_id: "bob",
        reason_code: "unknown",
        error: rawError,
      }),
      // P1: remote peer with colliding local profile name must NOT expose profile for local switching
      ev(
        "turn.failed",
        {
          member_id: "member-reviewer",
          reason_code: "model_unavailable",
          error: "Model 'qwen3.8' isn't available",
        },
        { kind: "member", id: "member-reviewer", profile: "reviewer" },
      ),
      // P2-1: departed member from previous_members must NOT expose profile for local switching
      ev("turn.failed", {
        member_id: "departed",
        reason_code: "model_unavailable",
        error: "Model 'qwen3.8' isn't available",
      }),
      ev("room.members_changed", {
        previous_members: [
          ...activeMembers,
          {
            member_id: "departed",
            profile: "departed",
            handle: "departed",
            display_name: "已离群成员",
            target: { kind: "local", profile: "departed" },
          },
        ],
        members: activeMembers,
      }),
    ];

    const items = buildGroupTimeline(events, activeMembers);
    const notices = items.filter(
      (item): item is Extract<(typeof items)[number], { type: "notice" }> =>
        item.type === "notice" && item.tone === "error",
    );
    expect(notices).toHaveLength(3);

    expect(notices[0]).toMatchObject({
      memberId: "bob",
      profile: "bob",
      memberName: "老鲍",
      reasonCode: "unknown",
      errorText: rawError,
    });
    expect(notices[0]!.text).toContain("老鲍 没能回复：");
    expect(notices[0]!.text).toContain("HTTP 404");

    // Remote peer notice keeps error text, but strips profile
    expect(notices[1]!.text).toContain("远端评审员 没能回复：");
    expect(notices[1]!.profile).toBeUndefined();

    // Departed member notice keeps name & error text, but strips profile
    expect(notices[2]!.text).toContain("已离群成员 没能回复：");
    expect(notices[2]!.profile).toBeUndefined();
  });
});
