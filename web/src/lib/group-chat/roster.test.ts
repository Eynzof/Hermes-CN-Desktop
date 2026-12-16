import { describe, expect, it } from "vitest";
import {
  buildGroupRoster,
  memberLabel,
  mergeGroupRoster,
  newRoomId,
  normalizeGroupName,
  profileLabel,
} from "./roster";

describe("buildGroupRoster", () => {
  it("seats each profile as a local member keyed by its profile name", () => {
    const result = buildGroupRoster([{ profile: "alice" }, { profile: "bob", displayName: " Bob 老师 " }]);
    expect(result).toEqual({
      roster: [
        { member_id: "alice", profile: "alice", handle: "alice", target: { kind: "local", profile: "alice" } },
        {
          member_id: "bob",
          profile: "bob",
          handle: "bob",
          display_name: "Bob 老师",
          target: { kind: "local", profile: "bob" },
        },
      ],
    });
  });

  it("calls the default profile @hermes unless a hermes profile is also seated", () => {
    const plain = buildGroupRoster([{ profile: "default" }, { profile: "alice" }]);
    expect("roster" in plain && plain.roster[0]!.handle).toBe("hermes");
    const clash = buildGroupRoster([{ profile: "default" }, { profile: "hermes" }]);
    expect("roster" in clash && clash.roster.map((m) => m.handle)).toEqual(["default", "hermes"]);
  });

  it("enforces the kernel's 2-6 member window", () => {
    expect(buildGroupRoster([{ profile: "alice" }])).toEqual({ problem: "size" });
    const seven = Array.from({ length: 7 }, (_, i) => ({ profile: `p${i}` }));
    expect(buildGroupRoster(seven)).toEqual({ problem: "size" });
  });

  it("rejects duplicates, reserved handles and names the kernel cannot address", () => {
    expect(buildGroupRoster([{ profile: "alice" }, { profile: "Alice" }])).toEqual({ problem: "duplicate" });
    expect(buildGroupRoster([{ profile: "all" }, { profile: "bob" }])).toEqual({ problem: "duplicate" });
    expect(buildGroupRoster([{ profile: "小明" }, { profile: "bob" }])).toEqual({ problem: "invalid" });
  });
});

describe("mergeGroupRoster", () => {
  const existing = [
    { member_id: "default", profile: "default", handle: "default", target: { kind: "local", profile: "default" } },
    { member_id: "alice", profile: "alice", handle: "alice", display_name: "Ali" },
  ];

  it("keeps existing members untouched and appends new ones", () => {
    const result = mergeGroupRoster(existing, ["default", "carol"]);
    expect(result).toEqual({
      roster: [
        { member_id: "default", profile: "default", handle: "default", target: { kind: "local", profile: "default" } },
        { member_id: "carol", profile: "carol", handle: "carol", target: { kind: "local", profile: "carol" } },
      ],
    });
  });

  it("still enforces the size window", () => {
    expect(mergeGroupRoster(existing, ["alice"])).toEqual({ problem: "size" });
  });
});

describe("labels and ids", () => {
  it("names the default profile Hermes", () => {
    expect(profileLabel("default")).toBe("Hermes");
    expect(profileLabel("alice", " 小爱 ")).toBe("小爱");
    expect(memberLabel({ member_id: "default", profile: "default", handle: "hermes" })).toBe("Hermes");
    expect(memberLabel({ member_id: "bob", profile: "bob", handle: "bob", display_name: "" })).toBe("bob");
  });

  it("makes kernel-valid room ids and bounded names", () => {
    expect(newRoomId()).toMatch(/^room-[A-Za-z0-9][A-Za-z0-9._:-]*$/);
    expect(newRoomId()).not.toBe(newRoomId());
    expect(normalizeGroupName("   ")).toBe("新群聊");
    expect(normalizeGroupName("  周末  ")).toBe("周末");
    expect(normalizeGroupName("x".repeat(300))).toHaveLength(200);
  });
});
