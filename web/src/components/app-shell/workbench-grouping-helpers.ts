import type { SessionSummary } from "@hermes/protocol";
import {
  folderGroupOrderKey,
  folderTopItemId,
  pinTopItemId,
  sessionFolderKey,
  type SessionGroupingStateV1,
} from "@/lib/session-folders";
import { applyGroupSessionOrder } from "@/lib/workbench-session-order";
import {
  RECENT_GROUP_KEY,
  type PinnedTopRenderItem,
} from "./workbench-chats-pane";

export interface BuildWorkbenchGroupingInput {
  grouping: SessionGroupingStateV1;
  rawPinned: readonly SessionSummary[];
  rawNonPinned: readonly SessionSummary[];
  useManualOrder: boolean;
  ownerOf: (sess: SessionSummary) => string;
  folderIdOf: (sess: SessionSummary) => string | null;
}

export interface WorkbenchGroupingLists {
  pinnedTopItems: PinnedTopRenderItem[];
  recent: SessionSummary[];
}

/**
 * Partition non-active sessions into:
 * 1. Unified "已固定" top-level items (interleaved single pinned sessions & virtual folders),
 * 2. Remaining unassigned/unpinned sessions for "最近对话",
 * applying saved manual order when `useManualOrder` is enabled.
 */
export function buildWorkbenchGroupingLists({
  grouping,
  rawPinned,
  rawNonPinned,
  useManualOrder,
  ownerOf,
  folderIdOf,
}: BuildWorkbenchGroupingInput): WorkbenchGroupingLists {
  const byFolder = new Map<string, SessionSummary[]>();
  for (const folder of grouping.folders) {
    byFolder.set(folder.id, []);
  }
  const ungrouped: SessionSummary[] = [];

  for (const sess of rawNonPinned) {
    const fid = folderIdOf(sess);
    if (fid && byFolder.has(fid)) {
      byFolder.get(fid)!.push(sess);
    } else {
      ungrouped.push(sess);
    }
  }

  if (useManualOrder) {
    for (const [fid, list] of byFolder.entries()) {
      byFolder.set(
        fid,
        applyGroupSessionOrder(list, grouping.groupSessionOrder[folderGroupOrderKey(fid)]),
      );
    }
  }

  const recent = useManualOrder
    ? applyGroupSessionOrder(ungrouped, grouping.groupSessionOrder[RECENT_GROUP_KEY])
    : ungrouped;

  const pinByEntryKey = new Map<string, SessionSummary>();
  const pinTopIdBySessionKey = new Map<string, string>();
  for (const sess of rawPinned) {
    const owner = ownerOf(sess);
    const rowKey = sessionFolderKey(sess.id, owner);
    const compositeTopId = pinTopItemId(rowKey);
    const bareTopId = pinTopItemId(sess.id);
    const matchedInOrder = grouping.pinnedTopOrder.includes(compositeTopId)
      ? compositeTopId
      : grouping.pinnedTopOrder.includes(bareTopId)
        ? bareTopId
        : compositeTopId;
    pinTopIdBySessionKey.set(rowKey, matchedInOrder);
    pinByEntryKey.set(compositeTopId, sess);
    if (!pinByEntryKey.has(bareTopId)) {
      pinByEntryKey.set(bareTopId, sess);
    }
  }

  const folderMap = new Map(grouping.folders.map((folder) => [folder.id, folder]));
  const placedSessions = new Set<string>();
  const placedFolders = new Set<string>();
  const ordered: PinnedTopRenderItem[] = [];

  for (const entry of grouping.pinnedTopOrder) {
    if (entry.startsWith("folder:")) {
      const fid = entry.slice("folder:".length);
      const folder = folderMap.get(fid);
      if (folder && !placedFolders.has(fid)) {
        placedFolders.add(fid);
        ordered.push({
          type: "folder",
          topId: folderTopItemId(fid),
          folder,
          sessions: byFolder.get(fid) ?? [],
        });
      }
    } else if (entry.startsWith("pin:")) {
      const sess = pinByEntryKey.get(entry);
      if (sess) {
        const rowKey = sessionFolderKey(sess.id, ownerOf(sess));
        if (!placedSessions.has(rowKey)) {
          placedSessions.add(rowKey);
          ordered.push({
            type: "pin",
            topId: pinTopIdBySessionKey.get(rowKey) ?? entry,
            session: sess,
          });
        }
      }
    }
  }

  const unplacedPins: PinnedTopRenderItem[] = [];
  for (const sess of rawPinned) {
    const rowKey = sessionFolderKey(sess.id, ownerOf(sess));
    if (!placedSessions.has(rowKey)) {
      unplacedPins.push({
        type: "pin",
        topId: pinTopIdBySessionKey.get(rowKey) ?? pinTopItemId(rowKey),
        session: sess,
      });
    }
  }

  const unplacedFolders: PinnedTopRenderItem[] = [];
  for (const folder of grouping.folders) {
    if (!placedFolders.has(folder.id)) {
      unplacedFolders.push({
        type: "folder",
        topId: folderTopItemId(folder.id),
        folder,
        sessions: byFolder.get(folder.id) ?? [],
      });
    }
  }

  return {
    pinnedTopItems: [...unplacedPins, ...ordered, ...unplacedFolders],
    recent,
  };
}
