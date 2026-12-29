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
