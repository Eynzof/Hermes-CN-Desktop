import { z } from "zod";

export const SubagentSnapshot = z
  .object({
    subagent_id: z.string(),
    parent_id: z.string().nullable().optional(),
    depth: z.number().nullable().optional(),
    goal: z.string().nullable().optional(),
    delegation_id: z.string().nullable().optional(),
    model: z.string().nullable().optional(),
    started_at: z.number().nullable().optional(),
    status: z.string().nullable().optional(),
    tool_count: z.number().nullable().optional(),
    last_tool: z.string().nullable().optional(),
    accepting_steer: z.boolean().nullable().optional(),
    child_session_id: z.string().nullable().optional(),
  })
  .passthrough();
export type SubagentSnapshot = z.infer<typeof SubagentSnapshot>;

export const FailedDelegation = z
  .object({
    delegation_id: z.string(),
    task_index: z.number().optional(),
    status: z.string(),
    goal: z.string().optional(),
    error: z.string().nullable().optional(),
    dispatched_at: z.number().nullable().optional(),
    completed_at: z.number().nullable().optional(),
  })
  .passthrough();
export type FailedDelegation = z.infer<typeof FailedDelegation>;

export const SubagentListResult = z
  .object({
    subagents: z.array(SubagentSnapshot).optional().default([]),
    delegations: z.array(FailedDelegation).optional().default([]),
  })
  .passthrough();
export type SubagentListResult = z.infer<typeof SubagentListResult>;

export const SubagentRosterTask = z
  .object({
    subagent_id: z.string(),
    goal: z.string().optional().default(""),
    status: z.string().optional().default("running"),
    started_at: z.number().optional().default(0),
  })
  .passthrough();
export type SubagentRosterTask = z.infer<typeof SubagentRosterTask>;

export const SubagentRosterEntry = z
  .object({
    session_id: z.string(),
    subagents: z.number().optional().default(0),
    background: z.number().optional().default(0),
    tasks: z.array(SubagentRosterTask).optional(),
  })
  .passthrough();
export type SubagentRosterEntry = z.infer<typeof SubagentRosterEntry>;

export const SubagentRosterResult = z
  .object({
    sessions: z.array(SubagentRosterEntry).optional().default([]),
  })
  .passthrough();
export type SubagentRosterResult = z.infer<typeof SubagentRosterResult>;

export const SubagentTailResult = z
  .object({
    subagent_id: z.string(),
    available: z.boolean().optional().default(false),
    text: z.string().optional().default(""),
    truncated: z.boolean().optional().default(false),
  })
  .passthrough();
export type SubagentTailResult = z.infer<typeof SubagentTailResult>;

export const SubagentTranscriptRow = z
  .object({
    role: z.string(),
    row_kind: z.string().optional().default("message"),
    text: z.string().nullable().optional(),
    content: z.unknown().nullable().optional(),
    tool_call_id: z.string().nullable().optional(),
    timestamp: z.number().nullable().optional(),
    row_id: z.number().nullable().optional(),
    display_kind: z.string().nullable().optional(),
    display_metadata: z.unknown().nullable().optional(),
    name: z.string().nullable().optional(),
    context: z.string().nullable().optional(),
    args: z.record(z.string(), z.unknown()).nullable().optional(),
    reasoning: z.string().nullable().optional(),
    compacted_messages: z.number().nullable().optional(),
    truncated: z.boolean().nullable().optional(),
  })
  .passthrough();
export type SubagentTranscriptRow = z.infer<typeof SubagentTranscriptRow>;

export const SubagentTranscriptResult = z
  .object({
    session_id: z.string(),
    rows: z.array(SubagentTranscriptRow).optional().default([]),
    next_cursor: z.string().nullable().optional().default(null),
    reset: z.boolean().optional().default(false),
    subagent_id: z.string().nullable().optional(),
    available: z.boolean().nullable().optional(),
    running: z.boolean().nullable().optional(),
    child_session_id: z.string().nullable().optional(),
  })
  .passthrough();
export type SubagentTranscriptResult = z.infer<typeof SubagentTranscriptResult>;

export const SubagentContinueResult = z
  .object({
    status: z.enum(["continued", "rejected"]),
    subagent_id: z.string(),
    delegation_id: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    unsupported: z.boolean().optional(),
  })
  .passthrough();
export type SubagentContinueResult = z.infer<typeof SubagentContinueResult>;
