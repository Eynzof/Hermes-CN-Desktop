// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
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

import { useArchiveSession, useDeleteSession, useDeleteSessions } from "./use-sessions";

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
    resetAllNavMemoryForTests();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  }

  it("clears the remembered chat path when archiving that session", async () => {
    mockTransport.postJSON.mockResolvedValue({ ok: true });
    rememberChatPath("default", "/tasks/sess-arch");

    const { result } = renderHook(() => useArchiveSession({ recordUndoToast: false }), { wrapper });
    await act(async () => {
      await result.current.mutateAsync("sess-arch");
    });

    expect(chatRailDestination("default", "/models")).toBe("/");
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
