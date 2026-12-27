import { describe, expect, it } from "vitest";
import {
  MessagesResponse,
  RollbackDiffResult,
  RollbackListResult,
  RollbackRestoreResult,
  RollbackSessionDiffResult,
  SessionMutateResult,
  SessionTimelineResponse,
} from "./index";

describe("rollback & P-190 checkpoint protocol schemas", () => {
  it("parses rollback.list with Core checkpoint rows and undo_hint", () => {
    const parsed = RollbackListResult.parse({
      enabled: true,
      checkpoints: [
        { hash: "a1b2c3d4e5f6", timestamp: "2026-12-27T08:00:00Z", message: "before patch" },
        { hash: "9988776655", taken_at: 1798358400, reason: "before write_file", cwd: "/repo" },
      ],
      undo_hint: {
        files: ["src/app.ts", "src/utils.ts"],
        text: "Modified files: src/app.ts, src/utils.ts",
      },
    });
    expect(parsed.enabled).toBe(true);
    expect(parsed.checkpoints).toHaveLength(2);
    expect(parsed.checkpoints[0]?.hash).toBe("a1b2c3d4e5f6");
    expect(parsed.checkpoints[1]?.reason).toBe("before write_file");
    expect(parsed.undo_hint?.files).toEqual(["src/app.ts", "src/utils.ts"]);
  });

  it("parses rollback.diff, rollback.restore, rollback.session_diff and session.mutate", () => {
    const diff = RollbackDiffResult.parse({
      stat: " src/app.ts | 4 ++--\n 1 file changed",
      diff: "diff --git a/src/app.ts b/src/app.ts\n-old\n+new\n",
      rendered: null,
    });
    expect(diff.diff).toContain("+new");

    const restored = RollbackRestoreResult.parse({
      success: true,
      restored_to: "a1b2c3d4",
      restored_files: ["src/app.ts"],
      skipped_user_edits: ["README.md"],
      skipped_oversize: [],
      failed_deletes: [],
      history_removed: 0,
    });
    expect(restored.skipped_user_edits).toEqual(["README.md"]);
    expect(restored.history_removed).toBe(0);

    const sessionDiff = RollbackSessionDiffResult.parse({
      enabled: true,
      success: true,
      stat: "1 file changed",
      diff: "+line",
      diff_lines: 1,
      empty: false,
    });
    expect(sessionDiff.enabled).toBe(true);

    const mutated = SessionMutateResult.parse({
      session_id: "sess-1",
      operation: "rewind",
      revision: 4,
      removed: 2,
      target_message: { id: 101, content: "original prompt" },
    });
    expect(mutated.revision).toBe(4);
    expect(mutated.removed).toBe(2);
  });

  it("propagates display_metadata.checkpoint and compacted flags on SessionMessage & timeline", () => {
    const messages = MessagesResponse.parse({
      session_id: "sess-p190",
      messages: [
        {
          id: 10,
          session_id: "sess-p190",
          role: "user",
          content: "old compacted turn",
          timestamp: 1000,
          active: 0,
          compacted: 1,
        },
        {
          id: 20,
          session_id: "sess-p190",
          role: "user",
          content: "active turn with checkpoint",
          timestamp: 2000,
          active: 1,
          compacted: 0,
          display_metadata: {
            checkpoint: {
              hash: "deadbeef1234",
              cwd: "/workspace/demo",
              taken_at: 1798358400.5,
            },
          },
        },
      ],
    });
    expect(messages.messages[0]?.compacted).toBe(1);
    expect(messages.messages[1]?.display_metadata?.checkpoint?.hash).toBe("deadbeef1234");

    const timeline = SessionTimelineResponse.parse({
      session_id: "sess-p190",
      entries: [
        {
          row_id: 20,
          preview: "active turn with checkpoint",
          timestamp: 2000,
          checkpoint: { hash: "deadbeef1234", cwd: "/workspace/demo", taken_at: 1798358400.5 },
          display_metadata: {
            checkpoint: { hash: "deadbeef1234", cwd: "/workspace/demo", taken_at: 1798358400.5 },
          },
        },
      ],
    });
    expect(timeline.entries[0]?.checkpoint?.hash).toBe("deadbeef1234");
  });
});
