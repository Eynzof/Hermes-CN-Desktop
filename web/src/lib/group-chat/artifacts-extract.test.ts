import { describe, expect, it } from "vitest";
import type { GroupRoomEvent, GroupRoomMember } from "@hermes/protocol";
import {
  extractGroupAttachments,
  extractGroupDeliverables,
} from "./artifacts-extract";

const members: GroupRoomMember[] = [
  { member_id: "archivist", profile: "archivist", handle: "archivist", display_name: "档案官" },
];

function ev(
  seq: number,
  kind: string,
  payload: Record<string, unknown>,
  actor: GroupRoomEvent["actor"] = { kind: "user", id: "desktop" },
  eventId = `e-${seq}`,
): GroupRoomEvent {
  return {
    room_id: "r1",
    seq,
    event_id: eventId,
    kind,
    actor,
    payload,
    created_at: 1_800_000_000 + seq,
  };
}

describe("artifacts-extract", () => {
  it("aggregates user attachments newest-first", () => {
    const events = [
      ev(1, "message.user", {
        text: "附件1",
        attachments: [
          { attachment_id: "a1", kind: "file", name: "Q1-定价模型.xlsx", size: 184000, mime: "application/vnd.ms-excel" },
        ],
      }),
      ev(3, "message.user", {
        text: "截图",
        attachments: [
          { attachment_id: "a2", kind: "image", name: "架构图.png", size: 42000, mime: "image/png" },
        ],
      }),
    ];
    const result = extractGroupAttachments(events);
    expect(result.map((r) => r.attachment.name)).toEqual(["架构图.png", "Q1-定价模型.xlsx"]);
    expect(result[0]!.seq).toBe(3);
  });

  it("extracts archive codes, /artifacts/ links, and publish_artifact tool outputs", () => {
    const events = [
      ev(
        2,
        "message.member",
        { text: "### 评审纪要（一页版）| ARCH-2026-0002\n核心结论如下，另见 /artifacts/q1-pricing-brief。" },
        { kind: "member", id: "archivist", display_name: "档案官" },
        "m-2",
      ),
      ev(
        4,
        "message.member",
        { text: "已发布最新一版成本表" },
        { kind: "member", id: "archivist", display_name: "档案官" },
        "m-4",
      ),
      ev(5, "turn.tools", {
        message_event_id: "m-4",
        tools: [{ name: "publish_artifact", status: "ok" }],
      }),
    ];
    const result = extractGroupDeliverables(events, members);
    expect(result).toHaveLength(3);
    expect(result.some((item) => item.code === "ARCH-2026-0002" && item.title === "评审纪要（一页版）")).toBe(true);
    expect(result.some((item) => item.href === "/artifacts?slug=q1-pricing-brief")).toBe(true);
    expect(result.some((item) => item.seq === 4 && item.kindLabel === "已发布产物")).toBe(true);
  });

  it("extracts query-style /artifacts?slug= links as valid artifacts library routes", () => {
    const events = [
      ev(
        6,
        "message.member",
        { text: "产物已发布：/artifacts?slug=release-checklist-v1" },
        { kind: "member", id: "archivist", display_name: "档案官" },
        "m-6",
      ),
    ];
    const result = extractGroupDeliverables(events, members);
    expect(result).toHaveLength(1);
    expect(result[0]?.href).toBe("/artifacts?slug=release-checklist-v1");
  });
});
