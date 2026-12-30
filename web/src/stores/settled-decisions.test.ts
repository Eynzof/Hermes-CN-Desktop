import { createStore } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import { invalidateAttachedSessions, rememberSessionMapping } from "@/lib/session-map";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { applyGatewayEventAtom, startPromptAtom } from "./chat";
import {
  MAX_SETTLED_DECISIONS_PER_SESSION,
  buildSettledApprovalDecision,
  buildSettledClarificationDecision,
  buildSettledSecretDecision,
  clearSettledDecisionsForSessionAtom,
  filterVisibleSettledDecisions,
  latestSettledDecisionBoundaryAt,
  recordSettledDecisionAtom,
  selectSettledDecisions,
  settledDecisionsBySessionAtom,
} from "./settled-decisions";

afterEach(() => {
  invalidateAttachedSessions();
  __resetUiStoreForTests();
});

describe("settled-decisions store (H247 1.7)", () => {
  it("records approval, clarification, and secret outcomes per (profile, session) without storing raw secrets", () => {
    const store = createStore();

    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        {
          sessionId: "s1",
          requestId: "req-1",
          command: "rm -rf ./dist",
          reason: "清理旧构建产物",
          why: "匹配危险删除命令",
          runsOn: "local",
        },
        "once",
        1_000,
        "default",
      ),
    );

    store.set(
      recordSettledDecisionAtom,
      buildSettledClarificationDecision(
        {
          sessionId: "s1",
          requestId: "req-2",
          question: "选择部署环境",
          choices: ["staging", "production"],
          multiSelect: false,
        },
        "选择部署环境",
        ["staging", "production"],
        false,
        "staging",
        undefined,
        2_000,
        "default",
      ),
    );

    store.set(
      recordSettledDecisionAtom,
      buildSettledSecretDecision(
        {
          sessionId: "s1",
          requestId: "req-3",
          kind: "secret",
          envVar: "STRIPE_API_KEY",
          prompt: "用于调用 Stripe 测试环境",
        },
        "submit",
        3_000,
        "default",
      ),
    );

    const list = selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "s1");
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({
      profile: "default",
      kind: "approval",
      tone: "approved",
      summary: "已允许本次执行：rm -rf ./dist",
    });
    expect(list[1]).toMatchObject({
      profile: "default",
      kind: "clarification",
      tone: "answered",
      summary: "已选择：staging",
      detail: { chosenOptions: ["staging"] },
    });
    expect(list[2]).toMatchObject({
      profile: "default",
      kind: "secret",
      tone: "approved",
      summary: "已提交密钥：STRIPE_API_KEY",
      detail: { envVar: "STRIPE_API_KEY" },
    });
    expect(JSON.stringify(list[2])).not.toContain("sk_");

    store.set(clearSettledDecisionsForSessionAtom, { profile: "default", sessionId: "s1" });
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "s1")).toHaveLength(0);
  });

  it("isolates identical sessionIds across different profiles (P1-2)", () => {
    const store = createStore();
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "same-session", requestId: "r-1", command: "echo from-default" },
        "once",
        1_000,
        "default",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "same-session", requestId: "r-1", command: "echo from-work" },
        "deny",
        2_000,
        "work",
      ),
    );

    const map = store.get(settledDecisionsBySessionAtom);
    const defaultList = selectSettledDecisions(map, "default", "same-session");
    const workList = selectSettledDecisions(map, "work", "same-session");
    expect(defaultList).toHaveLength(1);
    expect(defaultList[0]?.summary).toBe("已允许本次执行：echo from-default");
    expect(workList).toHaveLength(1);
    expect(workList[0]?.summary).toBe("已拒绝：echo from-work");

    store.set(clearSettledDecisionsForSessionAtom, { profile: "default", sessionId: "same-session" });
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "same-session")).toHaveLength(0);
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "work", "same-session")).toHaveLength(1);
  });

  it("caps stored settled decisions per session to MAX_SETTLED_DECISIONS_PER_SESSION (20)", () => {
    const store = createStore();
    for (let i = 1; i <= MAX_SETTLED_DECISIONS_PER_SESSION + 5; i += 1) {
      store.set(
        recordSettledDecisionAtom,
        buildSettledApprovalDecision(
          { sessionId: "s-cap", requestId: `r-${i}`, command: `echo ${i}` },
          i % 2 === 0 ? "deny" : "once",
          i * 1_000,
          "default",
        ),
      );
    }

    const list = selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "s-cap");
    expect(list).toHaveLength(MAX_SETTLED_DECISIONS_PER_SESSION);
    expect(list[0]?.requestId).toBe("r-6");
    expect(list.at(-1)?.requestId).toBe(`r-${MAX_SETTLED_DECISIONS_PER_SESSION + 5}`);
  });

  it("clears settled decisions across gateway/persistent session aliases for the target profile only (H270)", () => {
    const store = createStore();
    rememberSessionMapping("gw-alias-1", "rest-alias-1", "default");
    rememberSessionMapping("gw-alias-work", "rest-alias-1", "work");

    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "gw-alias-1", requestId: "r-gw", command: "echo default-gw" },
        "once",
        1_000,
        "default",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "rest-alias-1", requestId: "r-rest", command: "echo default-rest" },
        "once",
        2_000,
        "default",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "gw-alias-work", requestId: "r-work-gw", command: "echo work-gw" },
        "once",
        3_000,
        "work",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "rest-alias-1", requestId: "r-work-rest", command: "echo work-rest" },
        "once",
        4_000,
        "work",
      ),
    );

    store.set(clearSettledDecisionsForSessionAtom, {
      profile: "default",
      sessionId: "rest-alias-1",
    });

    const after = store.get(settledDecisionsBySessionAtom);
    expect(selectSettledDecisions(after, "default", "rest-alias-1")).toHaveLength(0);
    expect(selectSettledDecisions(after, "default", "gw-alias-1")).toHaveLength(0);
    expect(selectSettledDecisions(after, "work", "rest-alias-1")).toHaveLength(1);
    expect(selectSettledDecisions(after, "work", "gw-alias-work")).toHaveLength(1);
  });

  it("clears settled decisions on background message.complete / error and startPromptAtom while preserving sibling profiles", () => {
    const store = createStore();
    rememberSessionMapping("gw-bg-1", "rest-bg-1", "default");

    // Seed active streaming turn + settled decision in default profile, plus sibling work profile entry
    store.set(applyGatewayEventAtom, { type: "message.start", session_id: "gw-bg-1", payload: {} }, false, "default");
    store.set(
      recordSettledDecisionAtom,
      buildSettledClarificationDecision(
        { sessionId: "gw-bg-1", requestId: "c-1", question: "风格？", choices: ["简洁"], multiSelect: false },
        "风格？",
        ["简洁"],
        false,
        "简洁",
        undefined,
        5_000,
        "default",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "gw-bg-1", requestId: "a-work", command: "echo work" },
        "once",
        5_000,
        "work",
      ),
    );

    // Mid-turn delta must NOT clear settled decisions
    store.set(applyGatewayEventAtom, { type: "message.delta", session_id: "gw-bg-1", payload: { text: "思考中" } }, false, "default");
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "gw-bg-1")).toHaveLength(1);

    // Turn completion in background clears default profile session & aliases, leaves work profile untouched
    store.set(
      applyGatewayEventAtom,
      { type: "message.complete", session_id: "gw-bg-1", payload: { text: "完成", status: "complete" } },
      false,
      "default",
    );
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "gw-bg-1")).toHaveLength(0);
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "work", "gw-bg-1")).toHaveLength(1);

    // Starting a brand-new prompt clears any stale decisions recorded under aliases for that profile
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "rest-bg-1", requestId: "a-stale", command: "echo stale" },
        "once",
        6_000,
        "default",
      ),
    );
    store.set(startPromptAtom, { sessionId: "gw-bg-1", text: "爱为何物", ownerProfile: "default", now: 10_000 });
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "rest-bg-1")).toHaveLength(0);
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "work", "gw-bg-1")).toHaveLength(1);
  });

  it("computes timeline boundary and filters stale settled decisions when no pending cards exist", () => {
    const boundary = latestSettledDecisionBoundaryAt([
      { role: "user", status: "complete", createdAt: 10_000, compacted: true },
      { role: "user", status: "complete", createdAt: 1_000 },
      { role: "assistant", status: "complete", createdAt: 1_000, stats: { durationMs: 4_000 } },
      { role: "assistant", status: "streaming", createdAt: 9_000 },
    ]);
    expect(boundary).toBe(5_000);

    const oldDecision = buildSettledApprovalDecision(
      { sessionId: "s1", requestId: "r-old", command: "echo old" },
      "once",
      4_500,
      "default",
    );
    const freshDecision = buildSettledApprovalDecision(
      { sessionId: "s1", requestId: "r-fresh", command: "echo fresh" },
      "once",
      5_500,
      "default",
    );

    expect(
      filterVisibleSettledDecisions([oldDecision, freshDecision], {
        hasPendingCards: false,
        latestTimelineBoundaryAt: boundary,
        runtimeIsBusy: true,
      }).map((d) => d.requestId),
    ).toEqual(["r-fresh"]);

    // When idle and settledTurnAt covers freshDecision, it is filtered out too
    expect(
      filterVisibleSettledDecisions([oldDecision, freshDecision], {
        hasPendingCards: false,
        latestTimelineBoundaryAt: boundary,
        runtimeIsBusy: false,
        settledTurnAt: 5_500,
      }),
    ).toHaveLength(0);

    // While a pending card is active, settled decisions stay visible alongside it
    expect(
      filterVisibleSettledDecisions([oldDecision, freshDecision], {
        hasPendingCards: true,
        latestTimelineBoundaryAt: boundary,
        runtimeIsBusy: true,
      }),
    ).toHaveLength(2);
  });
});
