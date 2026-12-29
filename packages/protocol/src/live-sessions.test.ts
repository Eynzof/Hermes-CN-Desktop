import { describe, expect, it } from "vitest";
import {
  ActiveTurnSnapshot,
  SessionActiveListItem,
  SessionDetail,
  SessionForkLocalResult,
  SessionInfo,
  SessionResumeResult,
  SessionSurfaceMode,
  SessionsActivityPayload,
  SessionsWatchResult,
  parseGatewayEvent,
} from "./index";

describe("H200 Batch 4 live session protocol schemas", () => {
  it("parses SessionSurfaceMode values and rejects unknown modes", () => {
    for (const mode of ["local", "live_im", "detached", "read_only"] as const) {
      expect(SessionSurfaceMode.parse(mode)).toBe(mode);
    }
    expect(SessionSurfaceMode.safeParse("invalid").success).toBe(false);
  });

  it("parses ActiveTurnSnapshot with bounded UTF-16 prefix and running tools", () => {
    const parsed = ActiveTurnSnapshot.parse({
      turn_id: "turn-42",
      admission_id: "adm-1",
      segment: 0,
      attempt: 2,
      offset: 40_000,
      text: "hello",
      truncated: true,
      tools: [{ tool_id: "call-1", name: "read_file" }],
    });
    expect(parsed).toMatchObject({
      turn_id: "turn-42",
      admission_id: "adm-1",
      segment: 0,
      attempt: 2,
      offset: 40_000,
      text: "hello",
      truncated: true,
      tools: [{ tool_id: "call-1", name: "read_file" }],
    });
    expect(
      ActiveTurnSnapshot.parse({
        turn_id: "turn-43",
        admission_id: null,
        segment: 1,
        attempt: 1,
        offset: 0,
        text: "",
        truncated: false,
        tools: [],
      }).admission_id,
    ).toBeNull();
  });

  it("parses sessions.watch/unwatch results and sessions.activity events without top-level session_id", () => {
    expect(SessionsWatchResult.parse({ watching: true, seq: 0 })).toEqual({
      watching: true,
      seq: 0,
    });
    expect(SessionsWatchResult.parse({ watching: false })).toEqual({ watching: false });

    const payload = SessionsActivityPayload.parse({
      profile: "research",
      seq: Number.MAX_SAFE_INTEGER,
      items: [
        { target_session_id: "im-1", state: "running" },
        { target_session_id: "im-2", state: "needs_human" },
        { target_session_id: "im-3", state: "idle" },
        { target_session_id: "im-4", state: "detached" },
      ],
    });
    expect(payload.items).toHaveLength(4);

    const event = parseGatewayEvent({
      type: "sessions.activity",
      payload: {
        profile: "research",
        seq: 1,
        items: [{ target_session_id: "im-1", state: "running" }],
      },
    });
    expect(event.type).toBe("sessions.activity");
    expect(event.session_id).toBeUndefined();
    expect(event.payload).toMatchObject({
      profile: "research",
      seq: 1,
      items: [{ target_session_id: "im-1", state: "running" }],
    });
  });

  it("parses SessionForkLocalResult strictly", () => {
    const parsed = SessionForkLocalResult.parse({
      session_id: "child-1",
      parent_session_id: "im-1",
      source: "gui",
      profile: "research",
      session_surface_mode: "local",
      copied_messages: 4,
    });
    expect(parsed).toMatchObject({
      session_id: "child-1",
      parent_session_id: "im-1",
      source: "gui",
      profile: "research",
      session_surface_mode: "local",
      copied_messages: 4,
    });
    expect(
      SessionForkLocalResult.safeParse({
        session_id: "child-1",
        parent_session_id: "im-1",
        source: "telegram",
        profile: "research",
        session_surface_mode: "local",
        copied_messages: 0,
      }).success,
    ).toBe(false);
  });

  it("parses session_surface_mode, active_turn, and IM chat/thread ids while preserving cn.16 compatibility", () => {
    const resumeNew = SessionResumeResult.parse({
      session_id: "im-1",
      session_surface_mode: "live_im",
      active_turn: {
        turn_id: "t1",
        admission_id: "a1",
        segment: 0,
        attempt: 1,
        offset: 5,
        text: "hello",
        truncated: false,
        tools: [],
      },
      info: { session_surface_mode: "live_im" },
    });
    expect(resumeNew.session_surface_mode).toBe("live_im");
    expect(resumeNew.active_turn?.turn_id).toBe("t1");
    expect(SessionInfo.parse({ session_surface_mode: "detached" }).session_surface_mode).toBe(
      "detached",
    );

    const resumeOldCn16 = SessionResumeResult.parse({
      session_id: "legacy-1",
    });
    expect(resumeOldCn16.session_surface_mode).toBeUndefined();
    expect(resumeOldCn16.active_turn).toBeUndefined();

    const activeItem = SessionActiveListItem.parse({
      id: "im-1",
      status: "working",
      session_surface_mode: "live_im",
    });
    expect(activeItem.session_surface_mode).toBe("live_im");

    const detail = SessionDetail.parse({
      id: "im-1",
      source: "feishu",
      user_id: "ou_123",
      chat_id: "oc_group_1",
      thread_id: "omt_thread_9",
      chat_type: "group",
      model: "claude",
      title: "研发群",
      started_at: 1000,
      ended_at: null,
      message_count: 5,
      input_tokens: 10,
      output_tokens: 20,
      estimated_cost_usd: null,
    });
    expect(detail.chat_id).toBe("oc_group_1");
    expect(detail.thread_id).toBe("omt_thread_9");
    expect(detail.chat_type).toBe("group");
  });
});
