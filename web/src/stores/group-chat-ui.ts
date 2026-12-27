import { atom } from "jotai";
import type { GroupRoom, GroupRoutingMode } from "@hermes/protocol";

export type GroupCollabTab = "members" | "files" | "settings";

/** Right-side GroupCollabRail open state & active tab. */
export const groupCollabRailOpenAtom = atom<boolean>(false);
export const groupCollabRailTabAtom = atom<GroupCollabTab>("members");

/**
 * Lightweight runtime summary cached per room from `groups.state` responses so
 * `WorkbenchGroupsPane` and `WorkbenchRailNav` can show live status (working member,
 * pending approval, routing mode) without adding extra backend endpoints.
 */
export interface GroupRoomRuntimeSummary {
  roomId: string;
  working: boolean;
  blocked: boolean;
  pendingCount: number;
  pendingMemberName?: string;
  activeMemberId?: string;
  activeMemberName?: string;
  activeTool?: string;
  roundIndex?: number;
  routing?: GroupRoutingMode;
  leadMemberId?: string;
  updatedAt: number;
}

export const groupRoomSummariesAtom = atom<Record<string, GroupRoomRuntimeSummary>>({});

/** Latest non-disbanded rooms snapshot for rail navigation & fallback routing. */
export const groupRoomsSnapshotAtom = atom<GroupRoom[] | undefined>(undefined);
