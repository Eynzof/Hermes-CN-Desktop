import type { QueryClient } from "@tanstack/react-query";
import type { GatewayEvent, SessionDetail, SessionSummary, SessionsResponse } from "@hermes/protocol";

/** Refresh every cached session-list variant (sidebar, history, archived). */
export function invalidateSessionListQueries(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries({ queryKey: ["sessions"] });
}

/** Gateway terminal events persist status, token totals and the final preview. */
export function gatewayEventChangesSessionList(event: GatewayEvent): boolean {
  return event.type === "message.complete" || event.type === "error";
}

/** Only the stored id is a REST identity. A live handle can be another
 * conversation's stored id, even within the same profile. */
export function syncSessionTitle(client: QueryClient, profile: string, id: string, title: string) {
  const matches = (row: SessionSummary) => row.id === id && (!row.profile || row.profile === profile);
  const lists = { queryKey: ["sessions", profile] };
  const detail = { queryKey: ["session", profile, id], exact: true };
  // An older in-flight GET must not win the race with a committed title.
  void client.cancelQueries({ ...detail, predicate: q => q.state.data !== undefined });
  void client.cancelQueries({ ...lists, predicate: q => Boolean((q.state.data as SessionsResponse | undefined)?.sessions.some(matches)) });
  client.setQueriesData<SessionDetail>(detail, (row) => row && matches(row) ? { ...row, title } : row);
  client.setQueriesData<SessionsResponse>(lists, (page) => {
    if (!page?.sessions.some(matches)) return undefined;
    return { ...page, sessions: page.sessions.map(row => matches(row) ? { ...row, title } : row) };
  });
  // The first title can precede the new session's appearance on page one.
  void client.invalidateQueries({ ...lists, predicate: (query) => {
    const page = query.state.data as SessionsResponse | undefined;
    return query.queryKey[3] === 0 && !page?.sessions.some(matches);
  } });
}
