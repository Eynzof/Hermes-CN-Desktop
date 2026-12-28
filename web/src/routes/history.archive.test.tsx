// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runtime } from "@/lib/runtime";
import { __resetSessionProfilesForTests, noteListedSessions, rememberSessionProfile } from "@/lib/session-profile";
import { isSessionPinned, pinSession } from "@/lib/session-ui-state";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { activeProfileAtom } from "@/stores/ui";
import {
  archiveUndoEntriesAtom,
  rememberArchivedSession,
  resetArchiveUndoHistory,
} from "@/stores/archive-undo";
import { HistoryRoute } from "./history";

const transport = vi.hoisted(() => ({ fetchJSON: vi.fn(), postJSON: vi.fn(), deleteJSON: vi.fn() }));
vi.mock("@/lib/transport", () => transport);
vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "A",
  useProfiles: () => ({ data: [{ name: "A" }, { name: "B" }] }),
}));
vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({ setSessionTitle: vi.fn(), resumeSession: vi.fn() }),
}));
vi.mock("@/hooks/use-session-branch", () => ({
  useSessionBranch: () => ({ branchSession: vi.fn(), error: "", clearError: vi.fn() }),
}));

const store = getDefaultStore();
const all = (profile: string) => ["sessions", profile, 200, 0, "all"];
const active = (profile: string) => ["sessions", profile, 50, 0, "active"];
const search = (profile: string) => ["sessions-search", profile, "test"];

describe("history archive ownership", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    resetArchiveUndoHistory();
    store.set(activeProfileAtom, "default");
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
  });

  it.each([false, true])("keeps A/S untouched when toggling B/S (archived=%s)", async (archived) => {
    store.set(activeProfileAtom, "A");
    vi.spyOn(runtime, "isManaged").mockReturnValue(true);
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    for (const profile of ["A", "B"]) {
      const row = { id: "S", title: profile + " 的对话", profile, archived, started_at: 1, message_count: 1 };
      qc.setQueryData(all(profile), { sessions: [row], total: 1 });
      qc.setQueryData(active(profile), { sessions: [row], total: 1 });
      qc.setQueryData(search(profile), { results: [{ session_id: "S" }] });
      if (archived) rememberArchivedSession({ sessionId: "S", profile, title: row.title });
    }
    noteListedSessions("B", ["S"]);
    rememberSessionProfile("S", "A");
    pinSession("S");
    const original = [all("A"), active("A"), search("A")].map((key) => qc.getQueryData(key));
    const send = archived ? transport.deleteJSON : transport.postJSON;
    let finish!: () => void;
    send.mockReturnValueOnce(new Promise((resolve) => { finish = () => resolve({ ok: true }); }));
    transport.fetchJSON.mockResolvedValue({ sessions: [], total: 0 });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/history"]}><HistoryRoute /></MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "B" }));
    if (archived) fireEvent.click(screen.getByRole("tab", { name: /^已归档/ }));
    expect(screen.getByText("B 的对话")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "对话操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: archived ? "取消归档" : "归档" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect.soft(send.mock.calls[0]?.[0]).toBe("/api/sessions/S/archive?profile=B");
    expect.soft(qc.getQueryData(all("B"))).toMatchObject({ sessions: [], total: 0 });
    expect.soft(qc.getQueryData(active("B"))).toMatchObject({ sessions: [], total: 0 });
    expect.soft(qc.getQueryData(search("B"))).toEqual({ results: [] });
    for (const [index, key] of [all("A"), active("A"), search("A")].entries()) {
      expect.soft(qc.getQueryData(key)).toBe(original[index]);
    }
    await act(async () => finish());
    await waitFor(() => expect(qc.isMutating()).toBe(0));
    expect(isSessionPinned("S")).toBe(true);
    expect(store.get(archiveUndoEntriesAtom).map(({ profile, title }) => [profile, title]))
      .toEqual(archived ? [["A", "A 的对话"]] : [["B", "B 的对话"]]);
    for (const key of [all("A"), active("A"), search("A")]) {
      expect(qc.getQueryState(key)?.isInvalidated).toBe(false);
    }
  });
});
