// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSettledApprovalDecision,
  buildSettledClarificationDecision,
  buildSettledSecretDecision,
} from "@/stores/settled-decisions";
import { DecisionOutcomeRow, SettledDecisionsList } from "./decision-outcome-row";

afterEach(cleanup);

describe("DecisionOutcomeRow & SettledDecisionsList (H247 1.7)", () => {
  it("renders a 1-line outcome row and opens a read-only dialog with original command/diff/options on click", () => {
    const decision = buildSettledApprovalDecision(
      {
        sessionId: "s1",
        requestId: "r-diff",
        command: "write ~/.zshrc",
        reason: "更新 PATH 配置",
        why: "命中受保护路径",
        runsOn: "local",
        fileDiff: {
          path: "~/.zshrc",
          diff: "@@ -1 +1 @@\n-export A=1\n+export A=2",
          partial: false,
        },
      },
      "once",
      new Date(2026, 11, 29, 14, 20, 0).getTime(),
    );

    render(<DecisionOutcomeRow decision={decision} />);

    const row = screen.getByTestId("decision-outcome-row");
    expect(row.textContent).toContain("已允许本次执行：~/.zshrc");
    expect(screen.queryByTestId("decision-review-dialog")).toBeNull();

    fireEvent.click(row);
    const dialog = screen.getByTestId("decision-review-dialog");
    expect(dialog.textContent).toContain("已允许本次执行");
    expect(dialog.textContent).toContain("~/.zshrc");
    expect(screen.getByTestId("decision-review-diff").textContent).toContain("+export A=2");
    expect(dialog.textContent).toContain("仅供只读回看");

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByTestId("decision-review-dialog")).toBeNull();
  });

  it("shows original clarification options and highlights chosen answer in read-only dialog", () => {
    const decision = buildSettledClarificationDecision(
      {
        sessionId: "s1",
        requestId: "r-clarify",
        question: "发布渠道选哪一个？",
        choices: ["canary", "stable"],
        multiSelect: false,
      },
      "发布渠道选哪一个？",
      ["canary", "stable"],
      false,
      "canary",
    );

    render(<DecisionOutcomeRow decision={decision} />);
    fireEvent.click(screen.getByTestId("decision-outcome-row"));

    const dialog = screen.getByTestId("decision-review-dialog");
    expect(dialog.textContent).toContain("发布渠道选哪一个？");
    expect(dialog.textContent).toContain("stable");
    expect(screen.getByTestId("decision-review-answer").textContent).toBe("canary");
  });

  it("collapses older items when >2 settled decisions exist so the composer stays uncluttered", () => {
    const items = [
      buildSettledApprovalDecision({ sessionId: "s1", requestId: "r1", command: "cmd-1" }, "once", 1_000),
      buildSettledApprovalDecision({ sessionId: "s1", requestId: "r2", command: "cmd-2" }, "deny", 2_000),
      buildSettledSecretDecision({ sessionId: "s1", requestId: "r3", kind: "secret", envVar: "TOKEN_A" }, "submit", 3_000),
      buildSettledSecretDecision({ sessionId: "s1", requestId: "r4", kind: "sudo", command: "apt update" }, "skip", 4_000),
    ];

    render(<SettledDecisionsList decisions={items} />);

    // Only latest 2 visible initially
    expect(screen.getAllByTestId("decision-outcome-row")).toHaveLength(2);
    expect(screen.queryByText(/cmd-1/)).toBeNull();
    expect(screen.getByText(/TOKEN_A/)).toBeTruthy();

    const toggle = screen.getByTestId("settled-decisions-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("展开其余 2 条");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByTestId("decision-outcome-row")).toHaveLength(4);
    expect(screen.getByText(/cmd-1/)).toBeTruthy();
  });
});
