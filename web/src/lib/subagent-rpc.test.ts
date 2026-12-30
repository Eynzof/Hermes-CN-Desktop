import { beforeEach, describe, expect, it, vi } from "vitest";
import { GatewayRpcError } from "@/lib/gateway-client";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  ensureGatewayRuntime: vi.fn(),
}));

vi.mock("@/lib/gateway-client", async () => {
  const actual = await vi.importActual<typeof import("@/lib/gateway-client")>(
    "@/lib/gateway-client",
  );
  return {
    ...actual,
    getGatewayClient: () => ({
      request: mocks.request,
    }),
  };
});

vi.mock("@/lib/gateway-runtime", () => ({
  ensureGatewayRuntime: mocks.ensureGatewayRuntime,
}));

import {
  SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
  requestSubagentContinue,
  requestSubagentList,
  requestSubagentRoster,
  requestSubagentTail,
  requestSubagentTranscript,
} from "./subagent-rpc";

beforeEach(() => {
  mocks.request.mockReset();
  mocks.ensureGatewayRuntime.mockReset();
});

describe("subagent-rpc", () => {
  it("requests subagent.list with session_id and optional profile", async () => {
    mocks.request.mockResolvedValue({
      subagents: [
        {
          subagent_id: "sa-1",
          goal: "Audit gateway",
          status: "running",
          child_session_id: "child-1",
          accepting_steer: true,
          last_tool: "read_file",
        },
      ],
      delegations: [
        {
          delegation_id: "del-1",
          task_index: 0,
          status: "failed",
          goal: "Verify dmg",
          error: "timeout after 90s",
        },
      ],
    });

    const result = await requestSubagentList("sess-1", "work");
    expect(mocks.ensureGatewayRuntime).toHaveBeenCalledTimes(1);
    expect(mocks.request).toHaveBeenCalledWith(
      "subagent.list",
      { session_id: "sess-1", profile: "work" },
      { timeoutMs: 10_000 },
    );
    expect(result.subagents).toHaveLength(1);
    expect(result.subagents[0]?.child_session_id).toBe("child-1");
    expect(result.delegations).toHaveLength(1);
    expect(result.delegations[0]?.error).toBe("timeout after 90s");
  });

  it("requests subagent.roster omitting profile for default and including it for named profiles", async () => {
    mocks.request.mockResolvedValue({
      sessions: [{ session_id: "sess-a", subagents: 2, background: 1 }],
    });

    const defaultRes = await requestSubagentRoster("default");
    expect(mocks.request).toHaveBeenLastCalledWith("subagent.roster", {}, { timeoutMs: 10_000 });
    expect(defaultRes.sessions[0]).toMatchObject({ session_id: "sess-a", subagents: 2, background: 1 });

    await requestSubagentRoster("work");
    expect(mocks.request).toHaveBeenLastCalledWith(
      "subagent.roster",
      { profile: "work" },
      { timeoutMs: 10_000 },
    );
  });

  it("requests subagent.tail and parses availability + truncation", async () => {
    mocks.request.mockResolvedValue({
      subagent_id: "sa-2",
      available: true,
      text: "line 1\nline 2",
      truncated: true,
    });

    const result = await requestSubagentTail("sess-1", "sa-2");
    expect(mocks.request).toHaveBeenCalledWith(
      "subagent.tail",
      { session_id: "sess-1", subagent_id: "sa-2" },
      { timeoutMs: 10_000 },
    );
    expect(result).toEqual({
      subagent_id: "sa-2",
      available: true,
      text: "line 1\nline 2",
      truncated: true,
    });
  });

  it("requests session.transcript scoped to subagent_id with cursor and limit", async () => {
    mocks.request.mockResolvedValue({
      session_id: "sess-1",
      subagent_id: "sa-3",
      available: true,
      running: false,
      child_session_id: "child-3",
      next_cursor: "cur-2",
      reset: false,
      rows: [{ role: "assistant", row_kind: "message", text: "done" }],
    });

    const result = await requestSubagentTranscript("sess-1", "sa-3", {
      cursor: "cur-1",
      limit: 50,
      order: "oldest",
      profile: "work",
    });
    expect(mocks.request).toHaveBeenCalledWith(
      "session.transcript",
      {
        session_id: "sess-1",
        subagent_id: "sa-3",
        cursor: "cur-1",
        limit: 50,
        order: "oldest",
        profile: "work",
      },
      { timeoutMs: 15_000 },
    );
    expect(result.available).toBe(true);
    expect(result.child_session_id).toBe("child-3");
    expect(result.rows).toHaveLength(1);
    expect(result.next_cursor).toBe("cur-2");
  });

  it("returns continued result on subagent.continue happy path", async () => {
    mocks.request.mockResolvedValue({
      status: "continued",
      subagent_id: "sa-4",
      delegation_id: "del-9",
    });

    const result = await requestSubagentContinue("sess-1", "sa-4", "skip network check");
    expect(mocks.request).toHaveBeenCalledWith(
      "subagent.continue",
      {
        session_id: "sess-1",
        subagent_id: "sa-4",
        text: "skip network check",
      },
      { timeoutMs: 15_000 },
    );
    expect(result).toMatchObject({
      status: "continued",
      subagent_id: "sa-4",
      delegation_id: "del-9",
    });
  });

  it("gracefully degrades subagent.continue when Core returns -32601 or unknown method", async () => {
    mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601, "Method not found"));

    const byCode = await requestSubagentContinue("sess-1", "sa-5", "resume please");
    expect(byCode).toEqual({
      status: "rejected",
      subagent_id: "sa-5",
      error: SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE,
      unsupported: true,
    });

    mocks.request.mockRejectedValueOnce(new Error("unknown method: subagent.continue"));
    const byMsg = await requestSubagentContinue("sess-1", "sa-5", "resume please");
    expect(byMsg.unsupported).toBe(true);
    expect(byMsg.status).toBe("rejected");
    expect(byMsg.error).toBe(SUBAGENT_CONTINUE_UNSUPPORTED_MESSAGE);
  });

  it("rethrows non-unsupported errors from subagent.continue", async () => {
    mocks.request.mockRejectedValueOnce(new GatewayRpcError(5000, "internal failure"));
    await expect(requestSubagentContinue("sess-1", "sa-6", "hi")).rejects.toThrow("internal failure");
  });
});
