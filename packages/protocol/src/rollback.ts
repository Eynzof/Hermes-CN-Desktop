import { z } from "zod";

const TimestampLike = z.union([z.number(), z.string()]);

// ── Per-turn checkpoint binding (Core PR #307 / P-190) ────────────────

export const MessageCheckpoint = z
  .object({
    hash: z.string(),
    cwd: z.string().default(""),
    taken_at: TimestampLike.optional(),
  })
  .passthrough();
export type MessageCheckpoint = z.infer<typeof MessageCheckpoint>;

export const MessageDisplayMetadata = z
  .object({
    checkpoint: MessageCheckpoint.nullish(),
  })
  .passthrough();
export type MessageDisplayMetadata = z.infer<typeof MessageDisplayMetadata>;

export const SessionTimelineEntry = z
  .object({
    row_id: z.number(),
    preview: z.string(),
    timestamp: z.number().optional(),
    checkpoint: MessageCheckpoint.nullish(),
    display_metadata: MessageDisplayMetadata.nullish(),
  })
  .passthrough();
export type SessionTimelineEntry = z.infer<typeof SessionTimelineEntry>;

export const SessionTimelineResponse = z
  .object({
    session_id: z.string(),
    profile: z.string().optional(),
    entries: z.array(SessionTimelineEntry).default([]),
    pagination: z.record(z.unknown()).optional(),
  })
  .passthrough();
export type SessionTimelineResponse = z.infer<typeof SessionTimelineResponse>;

// ── Rollback RPCs (Core tui_gateway/contracts/tools_commands.py & canonical.py) ──

export const RollbackUndoHint = z
  .object({
    files: z.array(z.string()).default([]),
    text: z.string().optional(),
    checkpoint_count: z.number().optional(),
  })
  .passthrough();
export type RollbackUndoHint = z.infer<typeof RollbackUndoHint>;

export const RollbackCheckpoint = z
  .object({
    hash: z.string().default(""),
    short_hash: z.string().optional(),
    timestamp: TimestampLike.optional().transform((v) =>
      v === undefined ? "" : String(v),
    ),
    taken_at: TimestampLike.optional(),
    message: z.string().optional(),
    reason: z.string().optional(),
    cwd: z.string().optional(),
  })
  .passthrough();
export type RollbackCheckpoint = z.infer<typeof RollbackCheckpoint>;

export const RollbackListResult = z
  .object({
    enabled: z.boolean(),
    checkpoints: z.array(RollbackCheckpoint).default([]),
    undo_hint: RollbackUndoHint.nullish(),
  })
  .passthrough();
export type RollbackListResult = z.infer<typeof RollbackListResult>;

export const RollbackDiffResult = z
  .object({
    stat: z.string().default(""),
    diff: z.string().default(""),
    rendered: z.string().nullish(),
    files: z.array(z.string()).optional(),
  })
  .passthrough();
export type RollbackDiffResult = z.infer<typeof RollbackDiffResult>;

export const RollbackRestoreResult = z
  .object({
    success: z.boolean(),
    restored_to: z.string().nullish(),
    reason: z.string().nullish(),
    directory: z.string().nullish(),
    file: z.string().nullish(),
    restored_files: z.array(z.string()).nullish(),
    skipped_user_edits: z.array(z.string()).nullish(),
    skipped_oversize: z.array(z.string()).nullish(),
    failed_deletes: z.array(z.string()).nullish(),
    history_removed: z.number().nullish(),
    error: z.string().nullish(),
    debug: z.unknown().optional(),
  })
  .passthrough();
export type RollbackRestoreResult = z.infer<typeof RollbackRestoreResult>;

export const RollbackSessionDiffResult = z
  .object({
    enabled: z.boolean(),
    success: z.boolean().optional(),
    stat: z.string().default(""),
    diff: z.string().default(""),
    diff_lines: z.number().optional(),
    empty: z.boolean().optional(),
    error: z.string().nullish(),
  })
  .passthrough();
export type RollbackSessionDiffResult = z.infer<typeof RollbackSessionDiffResult>;

// ── Canonical session.mutate receipt (Core gateway/session_controls.py) ──

export const SessionMutateResult = z
  .object({
    session_id: z.string(),
    operation: z.string(),
    status: z.string().nullish(),
    model: z.string().nullish(),
    provider: z.string().nullish(),
    route: z.record(z.unknown()).nullish(),
    revision: z.number().nullish(),
    rewound_count: z.number().nullish(),
    branched_session_id: z.string().nullish(),
    title: z.string().nullish(),
    removed: z.number().nullish(),
    target_message: z.record(z.unknown()).nullish(),
  })
  .passthrough();
export type SessionMutateResult = z.infer<typeof SessionMutateResult>;
