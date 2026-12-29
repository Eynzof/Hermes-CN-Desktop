import { MAX_HISTORY_BYTES, MAX_PAGE_COUNT, byteLength, type Frame, type SessionOwner } from "@hermes/gateway-client";
import { MessagesResponse } from "@hermes/protocol";
import { fetchJSON } from "./transport";

/** Legacy canonical gateways without session.transcript page backward over REST. */
export async function readSessionHistory({ session_id, profile_id }: SessionOwner): Promise<Frame[]> {
  const pages: Frame[][] = [];
  const seen = new Set<string>();
  let bytes = 0;
  const query = new URLSearchParams({ profile: profile_id, order: "latest", tail: "1",
    limit: "128", max_bytes: "2097152", inline_images: "false" });
  for (let i = 0; i < MAX_PAGE_COUNT; i++) {
    const page = await fetchJSON(`/api/sessions/${encodeURIComponent(session_id)}/messages?${query}`, {}, MessagesResponse);
    if (page.session_id !== session_id || (page.profile && page.profile !== profile_id) ||
        (bytes += byteLength(page.messages)) > MAX_HISTORY_BYTES) throw new Error("Invalid history page");
    pages.unshift(page.messages);
    if (!page.pagination?.has_more) return pages.flat();
    const cursor = page.pagination.next_cursor;
    const next = cursor || String(page.pagination.oldest_id ?? page.messages[0]?.id ?? "");
    if (!next || seen.has(next)) throw new Error("Stale history cursor");
    seen.add(next);
    query.delete("before_id");
    query.delete("before_cursor");
    query.set(cursor ? "before_cursor" : "before_id", next);
  }
  throw new Error("History page limit exceeded");
}

export function historyFromSnapshot(id: string, profile: string, rows: Frame[]) {
  // A compaction handoff can share the durable row of a visible message.
  // Keep that positive ID on the actionable message and retain row_id as
  // provenance on the synthetic summary.
  const used = new Set(rows.filter(row => row.row_kind !== "compaction").map(row => row.row_id ?? row.id));
  let synthetic = -1;
  const messages = rows.map(row => {
    const compaction = row.row_kind === "compaction";
    let messageId = row.row_id ?? row.id;
    if (compaction && (messageId == null || used.has(messageId))) {
      while (used.has(synthetic)) synthetic--;
      messageId = synthetic--;
    }
    used.add(messageId);
    return {
      ...row, id: messageId, session_id: row.session_id ?? id,
      timestamp: row.timestamp ?? 0, content: row.text ?? row.content ?? "",
      ...(compaction ? { _compressed_summary: true } : {}),
    };
  });
  return MessagesResponse.parse({ session_id: id, profile, messages });
}
