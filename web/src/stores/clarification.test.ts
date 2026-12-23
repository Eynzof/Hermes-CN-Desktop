import { createStore } from "jotai/vanilla";
import { describe, expect, it } from "vitest";
import { parseGatewayEvent } from "@hermes/protocol";
import { isRuntimeRunning, streamSilenceMs } from "@/lib/session-activity";
import {
  answerClarificationQuestionAtom, applyGatewayEventAtom, chatRuntimeBySessionAtom, markSessionInterruptedAtom,
  removeClarificationAtom, restorePendingClarificationAtom,
} from "./chat";

const request = (sid: string, rid: string) => parseGatewayEvent({
  type: "clarify.request", session_id: sid,
  payload: { request_id: rid, question: "选择目标", choices: ["甲", "乙"], multi_select: true },
});

describe("clarification lifecycle", () => {
  it("preserves choices and scopes answers to their session and request", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, request("a", "a1"));
    store.set(applyGatewayEventAtom, request("a", "a1"));
    store.set(applyGatewayEventAtom, request("b", "b1"));
    const pending = store.get(chatRuntimeBySessionAtom).a.pendingClarifications!;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ choices: ["甲", "乙"], multiSelect: true });
    store.set(removeClarificationAtom, pending[0]);
    expect(store.get(chatRuntimeBySessionAtom).a.pendingClarifications).toEqual([]);
    expect(store.get(chatRuntimeBySessionAtom).b.pendingClarifications).toHaveLength(1);
  });

  it("expires only the matching question", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, request("a", "first"));
    store.set(applyGatewayEventAtom, request("a", "second"));
    store.set(applyGatewayEventAtom, parseGatewayEvent({type: "clarify.expire", session_id: "a", payload: {request_id: "first"}}));
    expect(store.get(chatRuntimeBySessionAtom).a.pendingClarifications?.map(r => r.requestId)).toEqual(["second"]);
  });

  it("removes interrupted questions and ignores late requests", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, request("a", "a1"));
    store.set(markSessionInterruptedAtom, "a");
    store.set(applyGatewayEventAtom, request("a", "late"));
    expect(store.get(chatRuntimeBySessionAtom).a.pendingClarifications).toEqual([]);
  });

  it("removes cards when the turn finishes", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, request("a", "a1"));
    store.set(applyGatewayEventAtom, parseGatewayEvent({type: "message.complete", session_id: "a", payload: {}}));
    expect(store.get(chatRuntimeBySessionAtom).a.pendingClarifications).toEqual([]);
  });

  const trip = [
    { qid: "city", question: "  去哪座城市？ ", choices: ["杭州", 7, null, "成都"], multi_select: true },
    { qid: "days", question: "玩几天？", choices: "三天", multi_select: "true" },
  ];
  const ask = (store: ReturnType<typeof createStore>, sid: string, payload: Record<string, unknown>) =>
    store.set(applyGatewayEventAtom, parseGatewayEvent({ type: "clarify.request", session_id: sid, payload }));
  const cardsOf = (store: ReturnType<typeof createStore>, sid: string) =>
    store.get(chatRuntimeBySessionAtom)[sid]?.pendingClarifications ?? [];

  it("批量请求留下完整的卡片，选项和多选标记按规则补齐", () => {
    const store = createStore();
    ask(store, "a", { request_id: "trip", questions: trip });
    expect(cardsOf(store, "a")).toEqual([{
      requestId: "trip", sessionId: "a", question: "", choices: [], multiSelect: false, answers: {},
      questions: [
        { qid: "city", question: "去哪座城市？", choices: ["杭州", "成都"], multiSelect: true },
        { qid: "days", question: "玩几天？", choices: [], multiSelect: false },
      ],
    }]);
  });

  it("逐题记录答案只动对应的卡片，最后可以移除", () => {
    const store = createStore();
    ask(store, "a", { request_id: "trip", questions: trip });
    ask(store, "a", { request_id: "other", questions: trip });
    ask(store, "b", { request_id: "trip", questions: trip });
    const answer = (qid: string, text: string) =>
      store.set(answerClarificationQuestionAtom, { sessionId: "a", requestId: "trip", qid, answer: text });
    answer("city", "杭州");
    answer("days", "");
    expect(cardsOf(store, "a").map((card) => card.answers)).toEqual([{ city: "杭州", days: "" }, {}]);
    expect(cardsOf(store, "b")[0].answers).toEqual({});

    store.set(removeClarificationAtom, cardsOf(store, "a")[0]);
    expect(cardsOf(store, "a").map((card) => card.requestId)).toEqual(["other"]);

    const before = store.get(chatRuntimeBySessionAtom);
    answer("city", "成都");
    store.set(answerClarificationQuestionAtom, { sessionId: "gone", requestId: "trip", qid: "city", answer: "成都" });
    expect(store.get(chatRuntimeBySessionAtom)).toBe(before);
  });

  it("丢掉无效的题，一道都不剩时按单题处理", () => {
    const store = createStore();
    const broken = [null, "x", { qid: "", question: "没有编号" }, { qid: 3, question: "编号不是字符串" }, { qid: "blank", question: "  " }, { qid: "none" }];
    ask(store, "a", { request_id: "mixed", questions: [...broken, trip[1]] });
    ask(store, "a", { request_id: "single", questions: broken, question: "继续？", choices: ["是", 1], multi_select: 1 });
    ask(store, "a", { request_id: "useless", questions: broken });
    ask(store, "a", { request_id: "", question: "没有请求编号" });
    ask(store, "a", { request_id: 5, question: "请求编号不是字符串" });
    const cards = cardsOf(store, "a");
    expect(cards.map((card) => card.requestId)).toEqual(["mixed", "single"]);
    expect(cards[0].questions?.map((item) => item.qid)).toEqual(["days"]);
    expect(cards[1]).toEqual({ requestId: "single", sessionId: "a", question: "继续？", choices: ["是"], multiSelect: false });
  });

  it("重发不清掉答案；带答案时原位合并，全部答完就收起", () => {
    const store = createStore();
    ask(store, "a", { request_id: "trip", questions: trip });
    ask(store, "a", { request_id: "later", question: "还有吗？" });
    store.set(answerClarificationQuestionAtom, { sessionId: "a", requestId: "trip", qid: "city", answer: "杭州" });

    const before = store.get(chatRuntimeBySessionAtom).a;
    ask(store, "a", { request_id: "trip", questions: trip });
    expect(store.get(chatRuntimeBySessionAtom).a).toBe(before);

    ask(store, "a", { request_id: "trip", questions: trip, answers: { days: 3, unknown: "忽略" } });
    expect(cardsOf(store, "a").map((card) => card.requestId)).toEqual(["trip", "later"]);
    expect(cardsOf(store, "a")[0].answers).toEqual({ city: "杭州" });

    ask(store, "a", { request_id: "trip", questions: trip, answers: { days: "三天" } });
    expect(cardsOf(store, "a").map((card) => card.requestId)).toEqual(["later"]);
    ask(store, "a", { request_id: "done", questions: trip, answers: { city: "成都", days: "两天" } });
    expect(cardsOf(store, "a").map((card) => card.requestId)).toEqual(["later"]);
  });

  it("keeps a single question delivered in the batch format", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, parseGatewayEvent({
      type: "clarify.request", session_id: "a",
      payload: { request_id: "only", questions: [{ qid: "q0", question: "继续吗？" }] },
    }));
    expect(store.get(chatRuntimeBySessionAtom).a.pendingClarifications?.[0].questions)
      .toEqual([{ qid: "q0", question: "继续吗？", choices: [], multiSelect: false }]);
  });

});

describe("resuming a waiting clarification", () => {
  const session = "live-session";
  const batch = {
    request_id: "original-id",
    questions: [
      { qid: "q0", question: "颜色", choices: ["红", "绿"] },
      { qid: "q1", question: "形状", choices: ["圆", "方"] },
    ],
    answers: { q0: "绿" },
  };

  it("restores a single choice and its original reply address", () => {
    const store = createStore();
    store.set(restorePendingClarificationAtom, session, {
      request_id: "single-id", question: "饮料", choices: ["茶", "水"],
    });
    expect(store.get(chatRuntimeBySessionAtom)[session].pendingClarifications).toMatchObject([
      { sessionId: session, requestId: "single-id", question: "饮料", choices: ["茶", "水"] },
    ]);
  });

  it("restores acknowledged batch answers even when the live request is replayed", () => {
    const store = createStore();
    store.set(restorePendingClarificationAtom, session, batch);
    store.set(applyGatewayEventAtom, parseGatewayEvent({
      type: "clarify.request", session_id: session, payload: { ...batch, answers: undefined },
    }));
    const cards = store.get(chatRuntimeBySessionAtom)[session].pendingClarifications!;
    expect(isRuntimeRunning(store.get(chatRuntimeBySessionAtom)[session])).toBe(true);
    expect(streamSilenceMs(store.get(chatRuntimeBySessionAtom)[session])).toBeNull();
    expect(cards).toHaveLength(1);
    expect(cards[0].answers).toEqual({ q0: "绿" });
    expect(cards[0].questions!.find(q => !(q.qid in cards[0].answers!))?.qid).toBe("q1");
  });

  it("refreshes the same live request without duplicating it", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, parseGatewayEvent({
      type: "clarify.request", session_id: session, payload: { ...batch, answers: undefined },
    }));
    store.set(restorePendingClarificationAtom, session, batch);
    expect(store.get(chatRuntimeBySessionAtom)[session].pendingClarifications).toMatchObject([
      { requestId: "original-id", answers: { q0: "绿" } },
    ]);
  });

  it("replaces a question resolved elsewhere with the one now waiting", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, request(session, "already-resolved"));
    store.set(restorePendingClarificationAtom, session, batch);
    expect(store.get(chatRuntimeBySessionAtom)[session].pendingClarifications?.map(card => card.requestId))
      .toEqual(["original-id"]);
  });

  it("stops displaying a restored idle session as busy after its request expires", () => {
    const store = createStore();
    store.set(restorePendingClarificationAtom, session, batch);
    store.set(applyGatewayEventAtom, parseGatewayEvent({
      type: "clarify.expire", session_id: session, payload: { request_id: "original-id" },
    }));
    expect(isRuntimeRunning(store.get(chatRuntimeBySessionAtom)[session])).toBe(false);
  });

  it("releases a restored question when the turn fails", () => {
    const store = createStore();
    store.set(restorePendingClarificationAtom, session, batch);
    store.set(applyGatewayEventAtom, parseGatewayEvent({
      type: "error", session_id: session, payload: { message: "provider unavailable" },
    }));
    const runtime = store.get(chatRuntimeBySessionAtom)[session];
    expect(runtime.pendingClarifications).toEqual([]);
    expect(isRuntimeRunning(runtime)).toBe(false);
  });

  it("closes a batch whose last answer has already been accepted", () => {
    const store = createStore();
    store.set(restorePendingClarificationAtom, session, batch);
    store.set(restorePendingClarificationAtom, session, { ...batch, answers: { q0: "绿", q1: "圆" } });
    expect(store.get(chatRuntimeBySessionAtom)[session].pendingClarifications).toEqual([]);
  });

  it("clears a resolved prompt only in the resumed session", () => {
    const store = createStore();
    store.set(applyGatewayEventAtom, request(session, "expired"));
    store.set(applyGatewayEventAtom, request("other", "still-waiting"));
    store.set(restorePendingClarificationAtom, session, undefined);
    expect(store.get(chatRuntimeBySessionAtom)[session].pendingClarifications).toEqual([]);
    expect(store.get(chatRuntimeBySessionAtom).other.pendingClarifications).toHaveLength(1);
  });
});
