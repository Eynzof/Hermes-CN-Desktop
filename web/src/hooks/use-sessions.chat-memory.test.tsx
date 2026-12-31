// @vitest-environment jsdom
import { MemoryRouter, useLocation } from "react-router-dom";
import { ArchiveUndoToast } from "@/components/session-actions/archive-undo-toast";
import { resetArchiveUndoHistory } from "@/stores/archive-undo";
import { useArchiveChatShortcut } from "./use-archive-chat-shortcut";
import { useArchiveUndoShortcut } from "./use-archive-undo-shortcut";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  chatRailDestination,
  rememberChatPath,
  resetAllNavMemoryForTests,
} from "@/lib/chat-route-memory";

const mockTransport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => mockTransport.fetchJSON(...args),
  postJSON: (...args: unknown[]) => mockTransport.postJSON(...args),
  deleteJSON: (...args: unknown[]) => mockTransport.deleteJSON(...args),
}));

import { useArchiveSession, useDeleteSession, useDeleteSessions, useUnarchiveSession } from "./use-sessions";

describe("use-sessions remembered chat path cleanup", () => {
  let qc: QueryClient;

  beforeEach(() => {
    resetAllNavMemoryForTests();
    mockTransport.fetchJSON.mockReset();
    mockTransport.postJSON.mockReset();
    mockTransport.deleteJSON.mockReset();
    qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    resetArchiveUndoHistory();
    vi.restoreAllMocks();
    resetAllNavMemoryForTests();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }

  it.each(["MacIntel", "Win32"])("archives the active profile and undoes only the newest entry on %s", async (platform) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    const mod = platform === "MacIntel" ? { metaKey: true } : { ctrlKey: true };
    mockTransport.postJSON.mockResolvedValue({ ok: true });
    mockTransport.deleteJSON.mockResolvedValue({ ok: true });
    const cancel = vi.fn(() => true);
    function ActiveChat() {
      const loc = useLocation();
      useArchiveChatShortcut(loc.pathname === "/" ? undefined : "session", "work", false);
      useArchiveUndoShortcut(1, cancel);
      return <output data-testid="path">{loc.pathname}</output>;
    }
    render(<MemoryRouter initialEntries={["/tasks/session"]}><ActiveChat /><ArchiveUndoToast /></MemoryRouter>, { wrapper });
    fireEvent.keyDown(window, { ...mod, key: "E", shiftKey: true, isComposing: true });
    expect(mockTransport.postJSON).not.toHaveBeenCalled();
    expect(fireEvent.keyDown(window, { ...mod, key: "E", shiftKey: true })).toBe(false);
    await screen.findByTestId("archive-undo-toast");
    expect(mockTransport.postJSON).toHaveBeenCalledOnce();
    expect(mockTransport.postJSON.mock.calls[0]![0]).toContain("session");
    expect(screen.getByTestId("path").textContent).toBe("/");
    expect(fireEvent.keyDown(window, { ...mod, key: "z" })).toBe(false);
    await waitFor(() => expect(mockTransport.deleteJSON).toHaveBeenCalledOnce());
    expect(cancel).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("archive-undo-toast")).toBeNull());
    fireEvent.keyDown(window, { ...mod, key: "z" });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("clears the remembered chat path when archiving that session", async () => {
    mockTransport.postJSON.mockResolvedValue({ ok: true });
    rememberChatPath("default", "/tasks/sess-arch");

    const { result } = renderHook(() => useArchiveSession({ recordUndoToast: false }), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ id: "sess-arch", profile: "default" });
    });

    expect(chatRailDestination("default", "/models")).toBe("/");
  });

  it.each([false, true])("rolls back only B when a mutation fails (archived=%s)", async (archived) => {
    const key = (profile: string) => ["sessions", profile, 50, 0, "all"];
    const search = (profile: string) => ["sessions-search", profile, "find"];
    const before = { sessions: [{ id: "S", profile: "B", archived }], total: 1 };
    const searchBefore = { results: [{ session_id: "S" }] };
    qc.setQueryData(key("A"), { sessions: [{ id: "S", profile: "A" }], total: 1 });
    qc.setQueryData(key("B"), before);
    qc.setQueryData(search("A"), searchBefore);
    qc.setQueryData(search("B"), searchBefore);
    rememberChatPath("A", "/tasks/S?profile=B");
    const send = archived ? mockTransport.deleteJSON : mockTransport.postJSON;
    send.mockImplementationOnce(async () => {
      qc.setQueryData(key("A"), { sessions: [{ id: "new" }], total: 1 });
      qc.setQueryData(search("A"), { results: [{ session_id: "new" }] });
      throw new Error("offline");
    });
    const { result } = renderHook(archived ? useUnarchiveSession : useArchiveSession, { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ id: "S", profile: "B" })).rejects.toThrow("offline");
    });
    expect(qc.getQueryData(key("B"))).toEqual(before);
    expect(qc.getQueryData(search("B"))).toEqual(searchBefore);
    expect(qc.getQueryData(key("A"))).toEqual({ sessions: [{ id: "new" }], total: 1 });
    expect(qc.getQueryData(search("A"))).toEqual({ results: [{ session_id: "new" }] });
    expect(chatRailDestination("A", "/models")).toBe("/tasks/S?profile=B");
  });

  it("clears the remembered chat path when deleting that session (single and batch)", async () => {
    mockTransport.fetchJSON.mockResolvedValue({
      session_id: "sess-del",
      exists: true,
      runtime_revision: 0,
      runtime_generation: 0,
      project_id: null,
    });
    mockTransport.deleteJSON.mockResolvedValue({ ok: true, deleted_ids: ["sess-del"] });

    rememberChatPath("default", "/tasks/sess-del");
    const single = renderHook(() => useDeleteSession(), { wrapper });
    await act(async () => {
      await single.result.current.mutateAsync("sess-del");
    });
    expect(chatRailDestination("default", "/models")).toBe("/");

    mockTransport.fetchJSON.mockResolvedValue({
      session_id: "sess-batch",
      exists: true,
      runtime_revision: 0,
      runtime_generation: 0,
      project_id: null,
    });
    mockTransport.deleteJSON.mockResolvedValue({ ok: true, deleted_ids: ["sess-batch"] });

    rememberChatPath("default", "/tasks/sess-batch?profile=work");
    const batch = renderHook(() => useDeleteSessions(), { wrapper });
    await act(async () => {
      await batch.result.current.mutateAsync([{ id: "sess-batch", profile: "work" }]);
    });
    expect(chatRailDestination("default", "/models")).toBe("/");
  });
});
