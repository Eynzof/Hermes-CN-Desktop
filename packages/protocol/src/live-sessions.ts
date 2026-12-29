import { z } from "zod";

export const SessionSurfaceMode = z.enum(["local", "live_im", "detached", "read_only"]);
export type SessionSurfaceMode = z.infer<typeof SessionSurfaceMode>;

export const ActiveTurnRunningTool = z
  .object({
    tool_id: z.string(),
    name: z.string(),
  })
  .passthrough();
export type ActiveTurnRunningTool = z.infer<typeof ActiveTurnRunningTool>;

export const ActiveTurnSnapshot = z
  .object({
    turn_id: z.string(),
    admission_id: z.string().nullable().optional(),
    segment: z.number().int().nonnegative(),
    attempt: z.number().int().positive(),
    offset: z.number().int().nonnegative(),
    text: z.string(),
    truncated: z.boolean(),
    tools: z.array(ActiveTurnRunningTool).default([]),
  })
  .passthrough();
export type ActiveTurnSnapshot = z.infer<typeof ActiveTurnSnapshot>;

export const SessionsWatchResult = z
  .object({
    watching: z.boolean(),
    seq: z.number().int().nonnegative().nullable().optional(),
  })
  .passthrough();
export type SessionsWatchResult = z.infer<typeof SessionsWatchResult>;

export const SessionsActivityState = z.enum(["running", "needs_human", "idle", "detached"]);
export type SessionsActivityState = z.infer<typeof SessionsActivityState>;

export const SessionsActivityItem = z
  .object({
    target_session_id: z.string(),
    state: SessionsActivityState,
  })
  .passthrough();
export type SessionsActivityItem = z.infer<typeof SessionsActivityItem>;

export const SessionsActivityPayload = z
  .object({
    profile: z.string(),
    seq: z.number().int().positive(),
    items: z.array(SessionsActivityItem),
  })
  .passthrough();
export type SessionsActivityPayload = z.infer<typeof SessionsActivityPayload>;

export const SessionForkLocalResult = z
  .object({
    session_id: z.string(),
    parent_session_id: z.string(),
    source: z.literal("gui"),
    profile: z.string(),
    session_surface_mode: z.literal("local"),
    copied_messages: z.number().int().nonnegative(),
  })
  .passthrough();
export type SessionForkLocalResult = z.infer<typeof SessionForkLocalResult>;

export const PersistedTurnReceipt = z
  .object({
    row_ids: z.array(z.number().int()).optional(),
    complete: z.boolean().optional(),
    user_row_id: z.number().int().nullable().optional(),
    user_row_ids: z.array(z.number().int()).nullable().optional(),
    final_assistant_row_id: z.number().int().nullable().optional(),
    submission_id: z.string().nullable().optional(),
  })
  .passthrough();
export type PersistedTurnReceipt = z.infer<typeof PersistedTurnReceipt>;
