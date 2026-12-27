import { describe, expect, it } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import {
  normalizeCheckpoints,
  parseRollbackDiff,
  resolveCheckpointSelection,
} from "./checkpoint-diff";

describe("checkpoint-diff utilities", () => {
  it("normalizes checkpoints and matches bound user turns via display_metadata.checkpoint hash", () => {
    const messages: ChatMessage[] = [
      { id: "u1", rowId: 10, role: "user", createdAt: 1000, text: "初始化项目结构" },
      {
        id: "u2",
        rowId: 20,
        role: "user",
        createdAt: 2000,
        text: "重构登录鉴权逻辑并补全单元测试",
        checkpoint: { hash: "a1b2c3d4e5f600", cwd: "/repo", taken_at: 1798358400 },
      },
    ];

    const normalized = normalizeCheckpoints(
      [
        { hash: "a1b2c3d4e5f600", timestamp: "2026-12-27T08:00:00Z", message: "before patch" },
        { hash: "ff0011223344", timestamp: "2026-12-27T07:55:00Z", message: "before write_file" },
      ],
      messages,
    );

    expect(normalized[0]).toMatchObject({
      index: 1,
      shortHash: "a1b2c3d",
      reasonLabel: "补丁编辑前",
      linkedTurn: {
        ordinal: 2,
        messageId: "u2",
        rowId: 20,
        preview: "重构登录鉴权逻辑并补全单元测试",
      },
    });
    expect(normalized[1]?.reasonLabel).toBe("写入文件前");
    expect(normalized[1]?.linkedTurn).toBeUndefined();

    expect(resolveCheckpointSelection(normalized, "2")).toBe("ff0011223344");
    expect(resolveCheckpointSelection(normalized, "a1b2c3d")).toBe("a1b2c3d4e5f600");
    expect(resolveCheckpointSelection(normalized, null)).toBe("a1b2c3d4e5f600");
  });

  it("parses multi-file unified diffs and merges stat-only truncated files", () => {
    const sections = parseRollbackDiff({
      stat: [
        " src/auth.ts  | 4 ++--",
        " src/new.ts   | 2 ++",
        " src/large.ts | 120 ++++++++",
        " 3 files changed, 124 insertions(+), 2 deletions(-)",
      ].join("\n"),
      diff: [
        "diff --git a/src/auth.ts b/src/auth.ts",
        "index 111..222 100644",
        "--- a/src/auth.ts",
        "+++ b/src/auth.ts",
        "@@ -1,3 +1,3 @@",
        "-const ok = false;",
        "+const ok = true;",
        "diff --git a/src/new.ts b/src/new.ts",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/src/new.ts",
        "@@ -0,0 +1,2 @@",
        "+export const x = 1;",
        "+export const y = 2;",
      ].join("\n"),
    });

    expect(sections).toHaveLength(3);
    expect(sections[0]).toMatchObject({ path: "src/auth.ts", status: "modified", added: 1, removed: 1 });
    expect(sections[1]).toMatchObject({ path: "src/new.ts", status: "added", added: 2, removed: 0 });
    expect(sections[2]).toMatchObject({ path: "src/large.ts", truncatedOnly: true });
  });
});
