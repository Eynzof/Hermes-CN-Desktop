// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildSettledApprovalDecision,
  recordSettledDecisionAtom,
  selectSettledDecisions,
  settledDecisionsBySessionAtom,
} from "@/stores/settled-decisions";
import { activeSessionIdAtom } from "@/stores/ui";
import { ClarificationDialog, DetailPendingOverlays, SecretPromptDialog } from "./detail-prompts";

const { clarifyRespondMock, secretRespondMock } = vi.hoisted(() => ({
  clarifyRespondMock: vi.fn().mockResolvedValue({}),
  secretRespondMock: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/lib/gateway-rpc", () => ({
  requestClarifyRespond: clarifyRespondMock,
  requestSecretRespond: secretRespondMock,
}));

vi.mock("@/components/chat/approval", () => ({
  ApprovalCard: () => <input aria-label="审批草稿" />,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it.each(["profile", "session", "request"])("resets approval state on a new %s", (change) => {
  const approval = { sessionId: "s", requestId: "r", command: "ls" };
  const store = createStore();
  const { rerender } = render(
    <Provider store={store}>
      <DetailPendingOverlays ownerProfile="p" pendingApproval={approval} />
    </Provider>,
  );
  const draft = () => screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(draft(), { target: { value: "old" } });
  rerender(
    <Provider store={store}>
      <DetailPendingOverlays
        ownerProfile={change === "profile" ? "p2" : "p"}
        pendingApproval={{
          ...approval,
          sessionId: change === "session" ? "s2" : "s",
          requestId: change === "request" ? "r2" : "r",
        }}
      />
    </Provider>,
  );
  expect(draft().value).toBe("");
});

describe("DetailPendingOverlays — settled 1-line outcome rows & StableActionButton (H247 1.7 / 1.11)", () => {
  it("records clarification & secret answers and renders clickable 1-line DecisionOutcomeRow inside DetailPendingOverlays", async () => {
    const store = createStore();
    const clarification = {
      sessionId: "sess-17",
      requestId: "clarify-1",
      question: "优先哪个目标分支？",
      choices: ["main", "release/1.0"],
      multiSelect: false,
    };

    const { rerender } = render(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-17"
          pendingClarification={clarification}
        />
      </Provider>,
    );

    // Submit button uses width-locked StableActionButton
    const submitBtn = screen.getByRole("button", { name: "提交回答" });
    expect(submitBtn.getAttribute("data-stable-action-button")).toBe("true");

    fireEvent.click(screen.getByLabelText("main"));
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(clarifyRespondMock).toHaveBeenCalledTimes(1);
    });

    // Clear active pending clarification while keeping sessionId: settled 1-line row remains reviewable!
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays ownerProfile="default" sessionId="sess-17" />
      </Provider>,
    );

    const row = screen.getByTestId("decision-outcome-row");
    expect(row.textContent).toContain("已选择：main");
    fireEvent.click(row);
    expect(screen.getByTestId("decision-review-dialog").textContent).toContain("优先哪个目标分支？");
    expect(screen.getByTestId("decision-review-answer").textContent).toBe("main");
  });

  it("records secret skip/submit without retaining plaintext secret value", async () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <SecretPromptDialog
          profile="work"
          request={{
            sessionId: "sess-sec",
            requestId: "sec-1",
            kind: "secret",
            envVar: "MY_API_TOKEN",
            prompt: "填写令牌",
          }}
        />
      </Provider>,
    );

    const input = screen.getByLabelText("密钥");
    fireEvent.change(input, { target: { value: "super-secret-value-123" } });
    fireEvent.click(screen.getByRole("button", { name: "提交" }));

    await waitFor(() => {
      expect(secretRespondMock).toHaveBeenCalledWith("secret", "sec-1", "super-secret-value-123");
    });

    const settled = selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "work", "sess-sec");
    expect(settled).toHaveLength(1);
    expect(settled[0]?.summary).toBe("已提交密钥：MY_API_TOKEN");
    expect(JSON.stringify(settled[0])).not.toContain("super-secret-value-123");
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "sess-sec")).toHaveLength(0);
  });

  it("isolates settled decisions across profiles and never falls back to global activeSessionIdAtom (P1-2)", () => {
    const store = createStore();
    store.set(activeSessionIdAtom, "active-s");
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "active-s", requestId: "r-a", command: "echo active-only" },
        "once",
        1_000,
        "default",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "shared-s", requestId: "r-w", command: "echo work-only" },
        "deny",
        2_000,
        "work",
      ),
    );

    // Omitting sessionId & pending props must NOT read global activeSessionIdAtom
    const { rerender } = render(
      <Provider store={store}>
        <DetailPendingOverlays ownerProfile="default" />
      </Provider>,
    );
    expect(screen.queryByTestId("decision-outcome-row")).toBeNull();

    // Same sessionId under another profile must NOT leak work profile's settled row
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays ownerProfile="default" sessionId="shared-s" />
      </Provider>,
    );
    expect(screen.queryByTestId("decision-outcome-row")).toBeNull();

    // Matching (work, shared-s) renders work's settled row
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays ownerProfile="work" sessionId="shared-s" />
      </Provider>,
    );
    expect(screen.getByTestId("decision-outcome-row").textContent).toContain("echo work-only");
  });

  it("renders ClarificationDialog submit button with width-locked StableActionButton", () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <ClarificationDialog
          profile="default"
          request={{
            sessionId: "s-c",
            requestId: "c-1",
            question: "确认？",
            choices: ["是"],
            multiSelect: false,
          }}
        />
      </Provider>,
    );
    expect(screen.getByRole("button", { name: "提交回答" }).getAttribute("data-stable-action-button")).toBe("true");
  });
});

describe("DetailPendingOverlays — turn lifecycle & timeline fallback (H270)", () => {
  it("keeps settled clarification row visible while current turn stays busy, then clears on busy true -> false without touching other sessions/profiles", async () => {
    const store = createStore();
    const clarification = {
      sessionId: "sess-turn-1",
      requestId: "clarify-turn-1",
      question: "文章长度要求？",
      choices: ["1000-1500 字", "3000 字以上"],
      multiSelect: false,
    };

    // Unrelated session & sibling profile settled rows must survive clearing sess-turn-1
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "sess-other", requestId: "req-other", command: "echo keep-other-session" },
        "once",
        5_000,
        "default",
      ),
    );
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "sess-turn-1", requestId: "req-work", command: "echo keep-work-profile" },
        "once",
        5_000,
        "work",
      ),
    );

    const { rerender } = render(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-turn-1"
          pendingClarification={clarification}
          runtimeIsBusy={true}
          streamStatus="streaming"
        />
      </Provider>,
    );

    fireEvent.click(screen.getByLabelText("1000-1500 字"));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));

    await waitFor(() => {
      expect(clarifyRespondMock).toHaveBeenCalledTimes(1);
    });

    // Scene 1: card cleared, turn still streaming (runtimeIsBusy: true) -> settled row stays visible
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-turn-1"
          pendingClarification={null}
          runtimeIsBusy={true}
          streamStatus="streaming"
        />
      </Provider>,
    );
    expect(screen.getByTestId("decision-outcome-row").textContent).toContain("1000-1500 字");

    // Scene 2: turn completes (runtimeIsBusy: true -> false) with no pending cards -> settled row clears automatically
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-turn-1"
          pendingClarification={null}
          runtimeIsBusy={false}
          streamStatus="complete"
        />
      </Provider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId("decision-outcome-row")).toBeNull();
    });
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "sess-turn-1")).toHaveLength(0);

    // Scene 5: other session in same profile and same sessionId in other profile stay intact
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "default", "sess-other")).toHaveLength(1);
    expect(selectSettledDecisions(store.get(settledDecisionsBySessionAtom), "work", "sess-turn-1")).toHaveLength(1);
  });

  it("keeps first answered question visible when second question of a batch clarification is still pending (Scene 4)", async () => {
    clarifyRespondMock.mockResolvedValueOnce({ remaining: ["q2"] });
    const store = createStore();
    const batchRequest = {
      sessionId: "sess-batch",
      requestId: "clarify-batch",
      question: "第 1 题：目标平台？",
      choices: ["macOS", "Windows"],
      multiSelect: false,
      questions: [
        { qid: "q1", question: "第 1 题：目标平台？", choices: ["macOS", "Windows"], multiSelect: false },
        { qid: "q2", question: "第 2 题：是否打包？", choices: ["是", "否"], multiSelect: false },
      ],
    };

    const { rerender } = render(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-batch"
          pendingClarification={batchRequest}
          runtimeIsBusy={true}
          streamStatus="streaming"
        />
      </Provider>,
    );

    fireEvent.click(screen.getByLabelText("macOS"));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));

    await waitFor(() => {
      expect(clarifyRespondMock).toHaveBeenCalledTimes(1);
    });

    // Q1 answered, Q2 still pending -> Q1 settled row must stay visible above Q2
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-batch"
          pendingClarification={{ ...batchRequest, answers: { q1: "macOS" } }}
          runtimeIsBusy={true}
          streamStatus="streaming"
        />
      </Provider>,
    );

    expect(screen.getByTestId("decision-outcome-row").textContent).toContain("已选择：macOS");
    expect(screen.getByText(/第 2 题：是否打包/)).toBeTruthy();
  });

  it("does not wipe a newly answered clarification during an idle reconnect micro-gap before deltas resume", async () => {
    const store = createStore();
    const clarification = {
      sessionId: "sess-reconnect",
      requestId: "clarify-rc",
      question: "继续执行？",
      choices: ["继续", "取消"],
      multiSelect: false,
    };

    const { rerender } = render(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-reconnect"
          pendingClarification={clarification}
          runtimeIsBusy={true}
          streamStatus="idle"
        />
      </Provider>,
    );

    fireEvent.click(screen.getByLabelText("继续"));
    fireEvent.click(screen.getByRole("button", { name: "提交回答" }));

    await waitFor(() => {
      expect(clarifyRespondMock).toHaveBeenCalledTimes(1);
    });

    // Card closes while streamStatus is still "idle" (before streaming resumes) -> do NOT prematurely clear
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-reconnect"
          pendingClarification={null}
          runtimeIsBusy={false}
          streamStatus="idle"
        />
      </Provider>,
    );

    expect(screen.getByTestId("decision-outcome-row").textContent).toContain("已选择：继续");
  });

  it("hides settled decisions older than the latest completed assistant reply or latest user message when no pending cards exist", () => {
    const store = createStore();
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "sess-stale", requestId: "req-old", command: "echo from-1305" },
        "once",
        10_000,
        "default",
      ),
    );

    const { rerender } = render(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-stale"
          runtimeIsBusy={false}
          streamStatus="complete"
          messages={[
            { role: "user", status: "complete", createdAt: 9_000 },
            { role: "assistant", status: "complete", createdAt: 9_000, stats: { durationMs: 3_000 } },
          ]}
        />
      </Provider>,
    );

    // Completed assistant finished at 9_000 + 3_000 = 12_000 > settledAt 10_000 -> must NOT render below it
    expect(screen.queryByTestId("decision-outcome-row")).toBeNull();

    // Even if runtimeIsBusy is true for a new turn (13:14 user message at 20_000), stale 10_000 decision stays hidden
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-stale"
          runtimeIsBusy={true}
          streamStatus="streaming"
          messages={[
            { role: "user", status: "complete", createdAt: 9_000 },
            { role: "assistant", status: "complete", createdAt: 9_000, stats: { durationMs: 3_000 } },
            { role: "user", status: "complete", createdAt: 20_000 },
            { role: "assistant", status: "streaming", createdAt: 20_000 },
          ]}
        />
      </Provider>,
    );
    expect(screen.queryByTestId("decision-outcome-row")).toBeNull();

    // A fresh decision settled during the 13:14 turn (21_000 >= 20_000) DOES render while streaming
    store.set(
      recordSettledDecisionAtom,
      buildSettledApprovalDecision(
        { sessionId: "sess-stale", requestId: "req-new", command: "echo from-1314" },
        "once",
        21_000,
        "default",
      ),
    );
    rerender(
      <Provider store={store}>
        <DetailPendingOverlays
          ownerProfile="default"
          sessionId="sess-stale"
          runtimeIsBusy={true}
          streamStatus="streaming"
          messages={[
            { role: "user", status: "complete", createdAt: 9_000 },
            { role: "assistant", status: "complete", createdAt: 9_000, stats: { durationMs: 3_000 } },
            { role: "user", status: "complete", createdAt: 20_000 },
            { role: "assistant", status: "streaming", createdAt: 20_000 },
          ]}
        />
      </Provider>,
    );
    const rows = screen.getAllByTestId("decision-outcome-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("echo from-1314");
  });
});
