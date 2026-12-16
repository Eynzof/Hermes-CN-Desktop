import type { GroupRoomMember } from "@hermes/protocol";

/** 内核 `validate_roster`：一个群 2～6 个成员。 */
export const GROUP_MIN_MEMBERS = 2;
export const GROUP_MAX_MEMBERS = 6;
/** 内核 `MAX_ROOM_NAME_CHARS`。 */
export const GROUP_NAME_MAX_CHARS = 200;

/** 内核保留的 @ 全体 写法，成员不能用作自己的名字。 */
const RESERVED_HANDLES = new Set(["all", "everyone"]);
/** 内核 `IDENTIFIER_RE`：handle / member_id 都必须满足。 */
const IDENTIFIER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** 建群时可选的一个身份（profile）。 */
export interface GroupCandidate {
  profile: string;
  /** 用户给身份起的显示名；没有就留空。 */
  displayName?: string;
}

/** `groups.create` 收的成员行。 */
export interface GroupRosterEntry {
  member_id: string;
  profile: string;
  handle: string;
  display_name?: string;
  target: { kind: "local"; profile: string };
}

export type GroupRosterProblem = "size" | "duplicate" | "invalid";

/** 身份在群里的名字：自定义显示名优先，默认身份叫 Hermes。 */
export function profileLabel(profile: string, displayName?: string | null): string {
  const custom = displayName?.trim();
  if (custom) return custom;
  return profile === "default" ? "Hermes" : profile;
}

/** 群成员在界面上显示的名字。 */
export function memberLabel(member: Pick<GroupRoomMember, "display_name" | "handle" | "member_id" | "profile">): string {
  return member.display_name?.trim() || (member.profile === "default" ? "Hermes" : member.handle || member.member_id);
}

/**
 * 身份在群里被 @ 的名字。默认身份的 profile 名叫 default，@default 很别扭，
 * 改叫 @hermes；如果已经有一个叫 hermes 的身份，就退回 default。
 */
function baseHandle(profile: string, taken: ReadonlySet<string>): string {
  if (profile === "default" && !taken.has("hermes")) return "hermes";
  return profile;
}

/**
 * 把选中的身份排成 `groups.create` 要的成员表，或者说明为什么排不成。
 * member_id 用 profile 名，和官方桌面端建的本机成员一致。
 */
export function buildGroupRoster(
  candidates: readonly GroupCandidate[],
): { roster: GroupRosterEntry[] } | { problem: GroupRosterProblem } {
  if (candidates.length < GROUP_MIN_MEMBERS || candidates.length > GROUP_MAX_MEMBERS) {
    return { problem: "size" };
  }
  const profiles = new Set(candidates.map((c) => c.profile.toLowerCase()));
  const seen = new Set<string>(RESERVED_HANDLES);
  const roster: GroupRosterEntry[] = [];
  for (const candidate of candidates) {
    const profile = candidate.profile.trim();
    const handle = baseHandle(profile, profiles);
    if (!IDENTIFIER_RE.test(profile) || !IDENTIFIER_RE.test(handle)) {
      return { problem: "invalid" };
    }
    const keys = [`h:${handle.toLowerCase()}`, `p:${profile.toLowerCase()}`];
    if (RESERVED_HANDLES.has(handle.toLowerCase()) || keys.some((key) => seen.has(key))) {
      return { problem: "duplicate" };
    }
    keys.forEach((key) => seen.add(key));
    const display = candidate.displayName?.trim();
    roster.push({
      member_id: profile,
      profile,
      handle,
      ...(display ? { display_name: display.slice(0, 200) } : {}),
      target: { kind: "local", profile },
    });
  }
  return { roster };
}

/**
 * 改成员时的新成员表：原来就在群里的成员保持原样（member_id / handle 不变，
 * 历史消息才对得上），新加的按 {@link buildGroupRoster} 的规则生成。
 */
export function mergeGroupRoster(
  existing: readonly GroupRoomMember[],
  profiles: readonly string[],
): { roster: GroupRosterEntry[] } | { problem: GroupRosterProblem } {
  const fresh = buildGroupRoster(profiles.map((profile) => ({ profile })));
  if ("problem" in fresh && fresh.problem === "size") return fresh;
  const freshByProfile = new Map(("roster" in fresh ? fresh.roster : []).map((entry) => [entry.profile, entry]));
  const roster: GroupRosterEntry[] = [];
  const seen = new Set<string>(RESERVED_HANDLES);
  for (const profile of profiles) {
    const kept = existing.find((member) => member.profile === profile);
    const entry: GroupRosterEntry | undefined = kept
      ? {
          member_id: kept.member_id,
          profile: kept.profile,
          handle: kept.handle,
          ...(kept.display_name ? { display_name: kept.display_name } : {}),
          target: { kind: "local", profile: kept.profile },
        }
      : freshByProfile.get(profile);
    if (!entry) return { problem: "invalid" };
    const keys = [`h:${entry.handle.toLowerCase()}`, `p:${entry.profile.toLowerCase()}`, `i:${entry.member_id.toLowerCase()}`];
    if (keys.some((key) => seen.has(key))) return { problem: "duplicate" };
    keys.forEach((key) => seen.add(key));
    roster.push(entry);
  }
  return { roster };
}

export function rosterProblemText(problem: GroupRosterProblem): string {
  switch (problem) {
    case "size":
      return `一个群需要 ${GROUP_MIN_MEMBERS}～${GROUP_MAX_MEMBERS} 个成员。`;
    case "duplicate":
      return "成员名字重复了，换一个身份再试。";
    case "invalid":
      return "有身份的名字不能在群里使用（只能用英文字母、数字、- 和 _）。";
  }
}

function randomId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 14)}`;
}

/** 新群的 id。建群是幂等的：同一个 id 重发只会拿回同一个群。 */
export function newRoomId(): string {
  return `room-${randomId()}`;
}

/** 一次发言的 event_id；新话题时也用作 thread_id。 */
export function newEventId(): string {
  return randomId();
}

/** 群名：去掉首尾空白，截到内核上限；空了用默认名。 */
export function normalizeGroupName(name: string, fallback = "新群聊"): string {
  const trimmed = name.trim();
  return (trimmed || fallback).slice(0, GROUP_NAME_MAX_CHARS);
}
