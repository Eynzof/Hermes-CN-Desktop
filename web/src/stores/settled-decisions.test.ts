import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import {
  MAX_SETTLED_DECISIONS_PER_SESSION,
  buildSettledApprovalDecision,
  buildSettledClarificationDecision,
  buildSettledSecretDecision,
  clearSettledDecisionsForSessionAtom,
  recordSettledDecisionAtom,
  selectSettledDecisions,
  settledDecisionsBySessionAtom,
} from "./settled-decisions";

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
});
