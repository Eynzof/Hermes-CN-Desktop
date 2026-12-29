import { columnLabel, K } from "@/lib/kanban/text";
import type { KanbanEvent } from "@/lib/kanban/types";

/** task_events 一行 → 给人看的一句话；不认识的种类退回“种类 + key=value”。 */
export function eventText(event: KanbanEvent): { detail?: string; label: string } {
  let p: Record<string, unknown> = {};
  if (typeof event.payload === "string" && event.payload) {
    try {
      p = JSON.parse(event.payload) as Record<string, unknown>;
    } catch {
      return { label: event.kind.replace(/_/g, " "), detail: event.payload };
    }
  } else if (event.payload && typeof event.payload === "object") {
    p = event.payload as Record<string, unknown>;
  }
  const str = (key: string): null | string => {
    const value = p[key];
    return typeof value === "string" && value ? value : null;
  };
  const col = (key: string) => {
    const value = str(key);
    return value ? columnLabel(value) : null;
  };
  switch (event.kind) {
    case "created":
      return { label: K.evtCreated(col("status") ?? "", str("assignee") ?? "") };
    case "status": {
      const reason = str("reason");
      return {
        label: K.evtMovedTo(col("status") ?? "?"),
        detail: reason === "parent_reopened" ? K.evtParentReopened(str("parent") ?? "") : (reason ?? undefined),
      };
    }
    case "assigned": {
      const assignee = str("assignee");
      return { label: assignee ? K.evtAssignedTo(assignee) : K.evtUnassigned };
    }
    case "commented":
      return { label: K.evtCommentBy(str("author") ?? K.someone) };
    case "claimed":
      return { label: str("source_status") === "review" ? K.evtClaimedReview : K.evtClaimedWorker };
    case "spawned":
      return { label: K.evtWorkerStarted, detail: p.pid != null ? `pid ${String(p.pid)}` : undefined };
    case "completed":
      return { label: K.evtCompleted };
    case "blocked":
      return { label: K.evtBlocked, detail: str("reason") ?? undefined };
    case "unblocked":
      return { label: K.evtUnblocked(col("status") ?? "") };
    case "reclaimed":
      return { label: K.evtReclaimed, detail: str("reason") ?? undefined };
    case "specified":
      return { label: K.evtSpecified };
    case "promoted":
      return { label: K.evtPromoted };
    case "scheduled":
      return { label: K.evtScheduled, detail: str("reason") ?? undefined };
    case "archived":
      return { label: K.evtArchived };
    case "reprioritized":
      return { label: K.evtReprioritized(String(p.priority ?? "?")) };
    default: {
      const detail = Object.entries(p)
        .filter(([, value]) => value != null && typeof value !== "object")
        .map(([key, value]) => `${key}=${String(value)}`)
        .join(" ");
      return { label: event.kind.replace(/_/g, " "), detail: detail || undefined };
    }
  }
}
