import { describe, expect, it } from "vitest";
import type { GroupRoomEvent } from "@hermes/protocol";
import { GatewayRpcError } from "@/lib/gateway-client";
import { isGroupNotFound, isGroupsUnsupported } from "./labels";
import { applyLogDelta, changedRoomIds, mergeLocalEvent, sendAttemptFor, type GroupLogData } from "./sync";

function ev(seq: number, kind = "message.member", text = `第 ${seq} 条`): GroupRoomEvent {
  return {
    room_id: "room-1",
    seq,
    event_id: `e${seq}`,
    kind,
    actor: { kind: "gateway", id: "install:x" },
    payload: { text },
    created_at: 1_800_000_000 + seq,
  };
}

const seqs = (data: GroupLogData | undefined) => data?.events.map((e) => e.seq);

describe("group log cache", () => {
  it("讨论进行中插一句：本地并进的消息不推进游标，之前没拉到的成员发言之后还能拉回来", () => {
    // 客户端拉到 3；内核里成员已经说到 5，用户这时发了一句，内核给它 seq 6。
    const loaded = applyLogDelta(undefined, 0, { events: [ev(1, "message.user"), ev(2), ev(3)], cursor: 3 });
    const afterSend = mergeLocalEvent(loaded, ev(6, "message.user", "插一句"));
    expect(seqs(afterSend)).toEqual([1, 2, 3, 6]);
    expect(afterSend?.lastSeq).toBe(3);

    // 下一次增量从 3 往后拉，4、5 都能回来，6 不重复。
    const next = applyLogDelta(afterSend, afterSend!.lastSeq, { events: [ev(4), ev(5), ev(6, "message.user", "插一句")], cursor: 6 });
    expect(seqs(next)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(next.lastSeq).toBe(6);
  });

  it("拉取期间本地并进的消息不会被拉取结果覆盖", () => {
    const loaded: GroupLogData = { events: [ev(1), ev(2)], lastSeq: 2 };
    // 拉取从 2 开始；拉取进行中用户发了 seq 5；拉取只拿到 3、4。
    const during = mergeLocalEvent(loaded, ev(5, "message.user"));
    const next = applyLogDelta(during, 2, { events: [ev(3), ev(4)], cursor: 4 });
    expect(seqs(next)).toEqual([1, 2, 3, 4, 5]);
    expect(next.lastSeq).toBe(4);
  });

  it("日志还没加载出来时，本地事件不会建出一份只有这一条的缓存", () => {
    expect(mergeLocalEvent(undefined, ev(9, "message.user"))).toBeUndefined();
  });

  it("游标只往前走", () => {
    const current: GroupLogData = { events: [ev(1)], lastSeq: 8 };
    expect(applyLogDelta(current, 3, { events: [], cursor: 5 }).lastSeq).toBe(8);
    expect(applyLogDelta(undefined, 3, { events: [], cursor: 0 }).lastSeq).toBe(3);
    expect(applyLogDelta(undefined, 0, { events: [ev(4)], cursor: 0 }).lastSeq).toBe(4);
  });
});

describe("changedRoomIds", () => {
  it("带了 room_ids 就只刷这些群", () => {
    expect(changedRoomIds({ room_ids: ["room-a", "", 3, "room-b"] })).toEqual(["room-a", "room-b"]);
    expect(changedRoomIds({ room_ids: [] })).toEqual([]);
  });

  it("没带 room_ids（或读不懂）就刷新所有打开着的群", () => {
    expect(changedRoomIds({})).toBeNull();
    expect(changedRoomIds({ broadcast_id: "x" })).toBeNull();
    expect(changedRoomIds(undefined)).toBeNull();
    expect(changedRoomIds({ room_ids: "room-a" })).toBeNull();
  });
});

describe("sendAttemptFor", () => {
  it("同一份草稿重发时沿用同一个 event_id，草稿改过就换新的", () => {
    let n = 0;
    const make = () => `id-${++n}`;
    const first = sendAttemptFor(null, "大家好", make);
    expect(first).toEqual({ text: "大家好", eventId: "id-1" });
    expect(sendAttemptFor(first, "大家好", make)).toBe(first);
    expect(sendAttemptFor(first, "大家好！", make)).toEqual({ text: "大家好！", eventId: "id-2" });
  });

  it("回复的话题换了也换新 event_id，同一话题重发沿用", () => {
    let n = 0;
    const make = () => `id-${++n}`;
    const plain = sendAttemptFor(null, "同意", make);
    const reply = sendAttemptFor(plain, "同意", make, "thread-a");
    expect(reply).toEqual({ text: "同意", eventId: "id-2", threadId: "thread-a" });
    expect(sendAttemptFor(reply, "同意", make, "thread-a")).toBe(reply);
    expect(sendAttemptFor(reply, "同意", make)).toEqual({ text: "同意", eventId: "id-3" });
  });
});

describe("group error kinds", () => {
  it("群不存在（含已解散）", () => {
    expect(isGroupNotFound(new GatewayRpcError(4114, "hosted room not found"))).toBe(true);
    expect(isGroupNotFound(new Error("hosted room not found"))).toBe(true);
    expect(isGroupNotFound(new Error("request timeout"))).toBe(false);
    expect(isGroupNotFound(null)).toBe(false);
  });

  it("只有内核不认识 groups.* 才算不支持群聊，连不上不算", () => {
    expect(isGroupsUnsupported(new GatewayRpcError(-32601, "unknown method"))).toBe(true);
    expect(isGroupsUnsupported(new Error("connection closed"))).toBe(false);
    expect(isGroupsUnsupported(new Error("request timeout"))).toBe(false);
    expect(isGroupsUnsupported(undefined)).toBe(false);
  });
});

describe("sendAttemptFor 带附件", () => {
  it("附件换了就换新 id，附件没变沿用", () => {
    let n = 0;
    const make = () => `id-${(n += 1)}`;
    const first = sendAttemptFor(null, "看图", make, undefined, "att-1");
    expect(sendAttemptFor(first, "看图", make, undefined, "att-1")).toBe(first);
    expect(sendAttemptFor(first, "看图", make, undefined, "att-1,att-2").eventId).toBe("id-2");
    expect(sendAttemptFor(first, "看图", make).eventId).toBe("id-3");
  });
});
