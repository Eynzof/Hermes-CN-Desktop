// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetDemoFlagForTests,
  enterDemoMode,
  exitDemoMode,
  isDemoMode,
  resetDemoMode,
} from "@/demo/flag";
import { getActiveDemoStoreForTests } from "@/demo/runtime";
import { getGatewayClient } from "@/lib/gateway-client";
import { openKanbanEvents } from "@/lib/kanban/socket";
import { getActiveQueryClient, liveQueryClient, queryClient } from "@/lib/query-client";
import { runtime } from "@/lib/runtime";
import {
  downloadExternalImageFile,
  fetchExternalJSON,
  fetchExternalProbe,
  fetchExternalText,
  fetchJSON,
  postJSON,
  putJSON,
} from "@/lib/transport";
import {
  __resetUiStoreForTests,
  initUiStore,
  readUiValue,
  writeUiValue,
} from "@/lib/ui-store";

function installMockRealBridge() {
  const realBridge = {
    request: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_REQUEST_LEAK")),
    externalRequest: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_EXTERNAL_LEAK")),
    uiStoreSnapshot: vi.fn().mockResolvedValue({ kv: { "live.sentinel": "keep-me" }, profile: "work-real" }),
    uiStoreSetKv: vi.fn().mockResolvedValue(undefined),
    uiStoreRemoveKv: vi.fn().mockResolvedValue(undefined),
    uiStoreRecordEvent: vi.fn().mockResolvedValue(undefined),
    uiStoreRecordTurnStats: vi.fn().mockResolvedValue(undefined),
    readMemory: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_MEMORY_LEAK")),
    addMemoryEntry: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_MEMORY_WRITE_LEAK")),
    updateMemoryEntry: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_MEMORY_WRITE_LEAK")),
    deleteMemoryEntry: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_MEMORY_WRITE_LEAK")),
    desktopNotify: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_NOTIFY_LEAK")),
    startManagedRuntime: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_START_LEAK")),
    restartManagedRuntime: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_RESTART_LEAK")),
    terminalStart: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_TERMINAL_LEAK")),
    pickDirectory: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_PICKER_LEAK")),
    saveFileToDisk: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_SAVE_LEAK")),
    setGuideState: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_GUIDE_LEAK")),
    setYoloMode: vi.fn().mockRejectedValue(new Error("REAL_BRIDGE_YOLO_LEAK")),
    setUiZoom: vi.fn().mockResolvedValue(1.1),
  };
  (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = realBridge;
  return realBridge;
}

describe("Demo Mode 6-seam isolation, reset & exit restoration", () => {
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let wsSpy: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    await exitDemoMode().catch(() => undefined);
    __resetDemoFlagForTests();
    __resetUiStoreForTests({}, { initialized: false });
    liveQueryClient.clear();
    window.localStorage.clear();
    window.sessionStorage.clear();

    window.localStorage.setItem("live-user-key", "live-value-intact");
    window.sessionStorage.setItem("live-session-key", "live-session-intact");
    (window as unknown as { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
      platform: "tauri",
      managed: true,
      backendReady: false,
      guideState: "pending",
      currentProfile: "work-real",
    };

    const bridge = installMockRealBridge();
    await initUiStore();
    expect(readUiValue("live.sentinel", "")).toBe("keep-me");
    bridge.uiStoreSnapshot.mockClear();
    bridge.uiStoreSetKv.mockClear();
    bridge.uiStoreRemoveKv.mockClear();
    liveQueryClient.setQueryData(["live-sentinel-query"], { secret: "must-stay" });

    fetchSpy = vi.fn().mockRejectedValue(new Error("REAL_FETCH_LEAK"));
    wsSpy = vi.fn().mockImplementation(() => {
      throw new Error("REAL_WEBSOCKET_LEAK");
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    globalThis.WebSocket = wsSpy as unknown as typeof WebSocket;
  });

  afterEach(async () => {
    await exitDemoMode().catch(() => undefined);
    __resetDemoFlagForTests();
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = originalWebSocket;
    delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
    delete (window as unknown as { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
    liveQueryClient.clear();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it("isolates REST, Gateway, Kanban WS, Desktop IPC, localStorage, ui-store and QueryClient with zero leaks", async () => {
    const realBridge = (window as unknown as { hermesDesktop: ReturnType<typeof installMockRealBridge> }).hermesDesktop;
    const realSetItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const realRemoveItemSpy = vi.spyOn(Storage.prototype, "removeItem");
    const navigate = vi.fn();

    await enterDemoMode({
      returnPath: "/guide",
      enteredFromGuide: true,
      hadConfiguredModel: false,
      navigate,
    });

    expect(isDemoMode()).toBe(true);
    expect(navigate).toHaveBeenCalledWith("/tasks/demo-dev-feature?panel=artifacts", { replace: true });

    // Runtime getters report ready in Demo Mode WITHOUT mutating window.__HERMES_RUNTIME__
    expect(runtime.isBackendReady()).toBe(true);
    expect(runtime.getGuideState()).toBe("completed");
    expect(runtime.getCurrentProfile()).toBe("default");
    const rawRuntime = (window as unknown as { __HERMES_RUNTIME__: Record<string, unknown> }).__HERMES_RUNTIME__;
    expect(rawRuntime.backendReady).toBe(false);
    expect(rawRuntime.guideState).toBe("pending");
    expect(rawRuntime.currentProfile).toBe("work-real");

    // QueryClient isolation: liveQueryClient untouched while proxy routes to demo QueryClient
    expect(getActiveQueryClient()).not.toBe(liveQueryClient);
    queryClient.setQueryData(["demo-only-query"], { temp: 1 });
    expect(liveQueryClient.getQueryData(["demo-only-query"])).toBeUndefined();
    expect(liveQueryClient.getQueryData(["live-sentinel-query"])).toEqual({ secret: "must-stay" });

    // Storage sandbox: writes stay ephemeral and never hit real Storage.prototype
    window.localStorage.setItem("demo-draft", "ephemeral-text");
    expect(window.localStorage.getItem("demo-draft")).toBe("ephemeral-text");
    expect(window.localStorage.getItem("live-user-key")).toBeNull();
    expect(realSetItemSpy).not.toHaveBeenCalled();
    expect(realRemoveItemSpy).not.toHaveBeenCalled();

    // ui-store isolation: live KV hidden, writes stay in demo overlay
    expect(readUiValue("live.sentinel", "missing")).toBe("missing");
    writeUiValue("demo.ephemeral", "sandbox-val");
    expect(readUiValue("demo.ephemeral", "")).toBe("sandbox-val");

    // External network helpers hard-fail without calling fetch or real bridge
    await expect(fetchExternalProbe("https://example.com", { method: "GET", headers: {} })).rejects.toThrow(/演示模式/);
    await expect(fetchExternalJSON("https://example.com/api")).rejects.toThrow(/演示模式/);
    await expect(fetchExternalText("https://example.com/doc")).rejects.toThrow(/演示模式/);
    await expect(downloadExternalImageFile("https://example.com/pic.png")).rejects.toThrow(/演示模式/);

    // REST reads & writes stay in memory
    const status = await fetchJSON<{ ok?: boolean; version: string }>("/api/status");
    expect(status.version).toContain("demo");

    await postJSON("/api/plugins/kanban/tasks", {
      board: "weekly-ops-release",
      title: "演示模式临时新建卡片",
      column: "triage",
      priority: "P1",
    });
    const boardAfterCreate = await fetchJSON<{ columns: Array<{ tasks: Array<{ title: string }> }> }>(
      "/api/plugins/kanban/board?board=weekly-ops-release",
    );
    expect(
      boardAfterCreate.columns.flatMap((c) => c.tasks).some((t) => t.title === "演示模式临时新建卡片"),
    ).toBe(true);

    // Kanban event bus receives in-memory events without opening WebSocket
    const kanbanEvents: unknown[] = [];
    const stopKanban = openKanbanEvents(
      () => ({ board: "weekly-ops-release", since: undefined }),
      (ev) => kanbanEvents.push(ev),
    );
    await postJSON("/api/plugins/kanban/tasks", {
      board: "weekly-ops-release",
      title: "实时事件总线测试卡",
      column: "ready",
    });
    expect(kanbanEvents.length).toBeGreaterThan(0);
    stopKanban();

    // Desktop IPC bridge proxy intercepts reads/writes & blocks native mutations
    const demoBridge = (window as unknown as {
      hermesDesktop: {
        readMemory: () => Promise<{ memory: { entries: Array<{ content: string }> } }>;
        addMemoryEntry: (content: string) => Promise<{ success: boolean }>;
        desktopNotify: (input: { title: string; body: string }) => Promise<{ delivered: boolean }>;
        terminalStart: () => Promise<unknown>;
        artifactSandboxInfo: unknown;
        externalMemory: unknown;
        softwareUpdateSnapshot: unknown;
      };
    }).hermesDesktop;
    expect(demoBridge).not.toBe(realBridge);
    expect(demoBridge.artifactSandboxInfo).toBeUndefined();
    expect(demoBridge.externalMemory).toBeUndefined();
    expect(demoBridge.softwareUpdateSnapshot).toBeUndefined();

    const memBefore = await demoBridge.readMemory();
    expect(memBefore.memory.entries.length).toBeGreaterThan(0);
    await demoBridge.addMemoryEntry("演示中新增的临时记忆条目");
    const memAfter = await demoBridge.readMemory();
    expect(memAfter.memory.entries.some((e) => e.content === "演示中新增的临时记忆条目")).toBe(true);

    const notifyRes = await demoBridge.desktopNotify({ title: "t", body: "b" });
    expect(notifyRes.delivered).toBe(false);
    await expect(demoBridge.terminalStart()).rejects.toThrow(/演示模式/);

    // Simulated interactive chat streaming in DemoGatewayClient
    const gw = getGatewayClient();
    const streamedEvents: Array<{ type: string }> = [];
    const offGw = gw.onAny((ev) => streamedEvents.push({ type: ev.type }));
    await gw.request("prompt.submit", {
      session_id: "demo-dev-feature",
      profile: "default",
      text: "帮我整理一份上线检查清单并做个周报汇总",
    });
    await vi.waitFor(
      () => expect(streamedEvents.some((e) => e.type === "message.complete")).toBe(true),
      { timeout: 3_000 },
    );
    expect(streamedEvents.some((e) => e.type === "message.start")).toBe(true);
    expect(streamedEvents.some((e) => e.type === "tool.start")).toBe(true);
    expect(streamedEvents.some((e) => e.type === "tool.complete")).toBe(true);
    expect(streamedEvents.some((e) => e.type === "message.delta")).toBe(true);

    // Also verify canonical submitOperation path
    const opEvents: Array<{ type: string }> = [];
    const offOp = gw.onAny((ev) => opEvents.push({ type: ev.type }));
    await gw.submitOperation?.({
      owner: {
        backend_id: "demo",
        principal: "demo",
        profile_id: "default",
        session_id: "demo-office-copy",
      },
      op: "submit",
      submission_id: "demo-op-sub-1",
      expected_revision: 1,
      expected_generation: 1,
      frozen_payload: { text: "帮我把文案改成更简短的版本" },
    });
    await vi.waitFor(
      () => expect(opEvents.some((e) => e.type === "message.complete")).toBe(true),
      { timeout: 3_000 },
    );
    offOp();
    offGw();

    // Reset wipes in-memory mutations back to initial clean fixtures
    await resetDemoMode({ navigate });
    const boardAfterReset = await fetchJSON<{ columns: Array<{ tasks: Array<{ title: string }> }> }>(
      "/api/plugins/kanban/board?board=weekly-ops-release",
    );
    expect(
      boardAfterReset.columns.flatMap((c) => c.tasks).some((t) => t.title === "演示模式临时新建卡片"),
    ).toBe(false);
    expect(window.localStorage.getItem("demo-draft")).toBeNull();
    const memAfterReset = await (window as unknown as {
      hermesDesktop: { readMemory: () => Promise<{ memory: { entries: Array<{ content: string }> } }> };
    }).hermesDesktop.readMemory();
    expect(memAfterReset.memory.entries.some((e) => e.content === "演示中新增的临时记忆条目")).toBe(false);

    // Mutate config & skills in memory before exit
    await putJSON("/api/config", { model: { default: "qwen3.5-plus" } });
    expect(getActiveDemoStoreForTests()).not.toBeNull();

    // Exit restores pre-demo route, bridge, storage, ui-store, QueryClient & runtime cleanly
    navigate.mockClear();
    await exitDemoMode({ navigate });

    expect(isDemoMode()).toBe(false);
    expect(getActiveDemoStoreForTests()).toBeNull();
    expect(navigate).toHaveBeenCalledWith("/guide", { replace: true });
    expect((window as unknown as { hermesDesktop: unknown }).hermesDesktop).toBe(realBridge);
    expect(getActiveQueryClient()).toBe(liveQueryClient);
    expect(liveQueryClient.getQueryData(["live-sentinel-query"])).toEqual({ secret: "must-stay" });
    expect(window.localStorage.getItem("live-user-key")).toBe("live-value-intact");
    expect(window.localStorage.getItem("demo-draft")).toBeNull();
    expect(window.sessionStorage.getItem("live-session-key")).toBe("live-session-intact");
    expect(readUiValue("live.sentinel", "")).toBe("keep-me");
    expect(readUiValue("demo.ephemeral", "gone")).toBe("gone");
    expect(runtime.isBackendReady()).toBe(false);
    expect(runtime.getGuideState()).toBe("pending");

    // ZERO real network, WebSocket, storage, or bridge mutations ever occurred!
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(realSetItemSpy).not.toHaveBeenCalled();
    expect(realRemoveItemSpy).not.toHaveBeenCalled();
    expect(realBridge.request).not.toHaveBeenCalled();
    expect(realBridge.externalRequest).not.toHaveBeenCalled();
    expect(realBridge.uiStoreSetKv).not.toHaveBeenCalled();
    expect(realBridge.uiStoreRemoveKv).not.toHaveBeenCalled();
    expect(realBridge.uiStoreRecordEvent).not.toHaveBeenCalled();
    expect(realBridge.uiStoreRecordTurnStats).not.toHaveBeenCalled();
    expect(realBridge.readMemory).not.toHaveBeenCalled();
    expect(realBridge.addMemoryEntry).not.toHaveBeenCalled();
    expect(realBridge.desktopNotify).not.toHaveBeenCalled();
    expect(realBridge.startManagedRuntime).not.toHaveBeenCalled();
    expect(realBridge.terminalStart).not.toHaveBeenCalled();
    expect(realBridge.setGuideState).not.toHaveBeenCalled();
    expect(realBridge.setYoloMode).not.toHaveBeenCalled();
  });
});
