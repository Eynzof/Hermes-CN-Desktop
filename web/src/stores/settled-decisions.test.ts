import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import {
  MAX_SETTLED_DECISIONS_PER_SESSION,
  buildSettledApprovalDecision,
  buildSettledClarificationDecision,
  buildSettledSecretDecision,
  clearSettledDecisionsForSessionAtom,
  recordSettledDecisionAtom,
  settledDecisionsBySessionAtom,
} from "./settled-decisions";

describe("settled-decisions store (H247 1.7)", () => {
  it("records approval, clarification, and secret outcomes per session without storing raw secrets", () => {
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
      ),
    );

    const list = store.get(settledDecisionsBySessionAtom).s1 ?? [];
    expect(list).toHaveLength(3);
    expect(list[0]).toMatchObject({
      kind: "approval",
      tone: "approved",
      summary: "已允许本次执行：rm -rf ./dist",
    });
    expect(list[1]).toMatchObject({
      kind: "clarification",
      tone: "answered",
      summary: "已选择：staging",
      detail: { chosenOptions: ["staging"] },
    });
    expect(list[2]).toMatchObject({
      kind: "secret",
      tone: "approved",
      summary: "已提交密钥：STRIPE_API_KEY",
      detail: { envVar: "STRIPE_API_KEY" },
    });
    expect(JSON.stringify(list[2])).not.toContain("sk_");

    store.set(clearSettledDecisionsForSessionAtom, "s1");
    expect(store.get(settledDecisionsBySessionAtom).s1).toBeUndefined();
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
        ),
      );
    }

    const list = store.get(settledDecisionsBySessionAtom)["s-cap"] ?? [];
    expect(list).toHaveLength(MAX_SETTLED_DECISIONS_PER_SESSION);
    expect(list[0]?.requestId).toBe("r-6");
    expect(list.at(-1)?.requestId).toBe(`r-${MAX_SETTLED_DECISIONS_PER_SESSION + 5}`);
  });
});
