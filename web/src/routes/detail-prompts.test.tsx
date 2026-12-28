// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DetailPendingOverlays } from "./detail-prompts";

vi.mock("@/components/chat/approval", () => ({
  ApprovalCard: () => <input aria-label="审批草稿" />,
}));

afterEach(cleanup);

it.each(["profile", "session", "request"])("resets approval state on a new %s", (change) => {
  const approval = { sessionId: "s", requestId: "r", command: "ls" };
  const { rerender } = render(<DetailPendingOverlays ownerProfile="p" pendingApproval={approval} />);
  const draft = () => screen.getByRole<HTMLInputElement>("textbox");
  fireEvent.change(draft(), { target: { value: "old" } });
  rerender(<DetailPendingOverlays ownerProfile={change === "profile" ? "p2" : "p"} pendingApproval={{
    ...approval,
    sessionId: change === "session" ? "s2" : "s",
    requestId: change === "request" ? "r2" : "r",
  }} />);
  expect(draft().value).toBe("");
});
