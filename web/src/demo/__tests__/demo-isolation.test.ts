// @vitest-environment jsdom
import { createElement, useEffect, useRef } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/components/chat/chat-types";
import { resolveArtifactFileUrl } from "@/components/artifacts/artifact-meta";
import { DemoModeRouterHost } from "@/demo/demo-mode-root";
import {
  __resetDemoFlagForTests,
  enterDemoMode,
  exitDemoMode,
  hasDemoUrlParam,
  isDemoMode,
  resetDemoMode,
} from "@/demo/flag";
import { getActiveDemoStoreForTests } from "@/demo/runtime";
import {
  installDemoStorageSandbox,
  uninstallDemoStorageSandbox,
} from "@/demo/storage-sandbox";
import { openExternalUrl } from "@/lib/external-links";
import { getGatewayClient } from "@/lib/gateway-client";
import {
  __resetGatewayRuntimeForTests,
  acquireGatewayRuntime,
} from "@/lib/gateway-runtime";
import { openKanbanEvents } from "@/lib/kanban/socket";
import { installMemoryWatchdogHost } from "@/lib/memory-watchdog-host";
import { getActiveQueryClient, liveQueryClient, queryClient } from "@/lib/query-client";
import {
  __resetReadAnchorsForTests,
  READ_ANCHORS_STORAGE_KEY,
  useTimelineReadAnchor,
} from "@/lib/read-anchor";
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
    cleanup();
    __resetGatewayRuntimeForTests();
    await exitDemoMode().catch(() => undefined);
    __resetDemoFlagForTests();
    window.history.replaceState(null, "", "/");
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
    const modelUrl = "http://192.168.1.10:11434/v1/models";
    await expect(fetchExternalJSON(modelUrl, { allowModelEndpoint: true })).rejects.toThrow(/演示模式/);
    await expect(fetchExternalProbe(modelUrl, {
      method: "GET", headers: {}, allowModelEndpoint: true,
    })).rejects.toThrow(/演示模式/);
    await expect(fetchExternalText("https://example.com/doc")).rejects.toThrow(/演示模式/);
    await expect(downloadExternalImageFile("https://example.com/pic.png")).rejects.toThrow(/演示模式/);

    // REST reads & writes stay in memory
    const status = await fetchJSON<{ ok?: boolean; version: string }>("/api/status");
    expect(status.version).toBe("1.0.3-cn.19");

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

  it("P0-1: cold-start /?demo=1 never mounts live <App /> before Demo Mode activates", async () => {
    window.history.replaceState(null, "", "/?demo=1");
    const renderedKeys: string[] = [];

    render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/?demo=1"] },
        createElement(DemoModeRouterHost, {
          renderApp: (remountKey: string) => {
            renderedKeys.push(remountKey);
            return createElement("div", { "data-testid": `app-${remountKey}` }, remountKey);
          },
        }),
      ),
    );

    // First paint shows lightweight loading shell, never live <App />
    expect(renderedKeys).not.toContain("live");
    await vi.waitFor(() => {
      expect(screen.getByTestId("app-demo-1")).toBeTruthy();
    });
    expect(renderedKeys).not.toContain("live");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(hasDemoUrlParam()).toBe(false);
  });

  it("P0-2 & P1-1: suspends live GatewayClient on enter, navigates away BEFORE flipping active:false, and clears window.location.search", async () => {
    const liveClient = getGatewayClient();
    const disableSpy = vi.spyOn(liveClient, "disableAutoReconnect");
    const closeSpy = vi.spyOn(liveClient, "close");
    const releaseLiveLease = acquireGatewayRuntime();

    window.history.replaceState(null, "", "/?demo=1#/guide?demo=1");
    await enterDemoMode({
      returnPath: "/guide",
      enteredFromGuide: true,
      hadConfiguredModel: false,
    });

    // Live gateway was suspended and closed before entering Demo Mode
    expect(disableSpy).toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalled();

    // Unmounting live GatewayRuntime after Demo Mode entered still disables LIVE client (not DemoGatewayClient)
    const demoClient = getGatewayClient();
    const demoDisableSpy = vi.spyOn(demoClient, "disableAutoReconnect");
    disableSpy.mockClear();
    releaseLiveLease();
    expect(disableSpy).toHaveBeenCalledTimes(1);
    expect(demoDisableSpy).not.toHaveBeenCalled();

    // Exiting navigates BEFORE flipping active:false so live <App /> never mounts on /tasks/demo-*
    const demoActiveDuringNavigate: boolean[] = [];
    const exitNavigate = vi.fn(() => {
      demoActiveDuringNavigate.push(isDemoMode());
    });
    await exitDemoMode({ navigate: exitNavigate });

    expect(exitNavigate).toHaveBeenCalledWith("/guide", { replace: true });
    expect(demoActiveDuringNavigate).toEqual([true]);
    expect(isDemoMode()).toBe(false);
    expect(window.location.search).toBe("");
    expect(window.location.hash).not.toContain("demo=");
    expect(hasDemoUrlParam()).toBe(false);
  });

  it("P0-5: artifact file URLs resolve to inline data URIs and openExternalUrl blocks window.open fallback", async () => {
    await enterDemoMode({ returnPath: "/", hadConfiguredModel: true });

    const imgUrl = resolveArtifactFileUrl(null, {
      slug: "launch-cover-poster",
      version: 1,
      path: "launch-cover-v111.png",
    });
    expect(imgUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(imgUrl).not.toContain("/api/artifacts/");

    const nativeOpen = vi.fn();
    const handled = await openExternalUrl("https://hermesagent.org.cn", { nativeOpen });
    expect(handled).toBe(true);
    expect(nativeOpen).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("P1-2 & P2: session.interrupt aborts simulated streaming immediately and prompt.btw emits btw.complete", async () => {
    await enterDemoMode({ returnPath: "/", hadConfiguredModel: true });
    const gw = getGatewayClient();

    const events: Array<{ type: string; payload?: Record<string, unknown> }> = [];
    const off = gw.onAny((ev) =>
      events.push({ type: ev.type, payload: ev.payload as Record<string, unknown> | undefined }),
    );

    await gw.request("prompt.submit", {
      session_id: "demo-dev-feature",
      profile: "default",
      text: "给我详细解释桌面端架构和完整实现步骤",
    });
    await vi.waitFor(() => expect(events.some((e) => e.type === "message.start")).toBe(true));

    const res = await gw.request<{ ok: boolean; interrupted: boolean }>("session.interrupt", {
      session_id: "demo-dev-feature",
    });
    expect(res).toMatchObject({ ok: true, interrupted: true });

    const completes = events.filter((e) => e.type === "message.complete");
    expect(completes).toHaveLength(1);
    expect(completes[0]?.payload).toMatchObject({
      finish_reason: "interrupted",
      status: "interrupted",
    });

    // Ensure no further deltas or duplicate completions fire after interrupt
    const countAfterInterrupt = events.length;
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(events.length).toBe(countAfterInterrupt);

    // P2: prompt.btw returns task_id and emits btw.complete
    const btwRes = await gw.request<{ task_id: string }>("prompt.btw", {
      session_id: "demo-dev-feature",
      question: "顺便确认下支持哪些导出格式？",
    });
    expect(btwRes.task_id).toBeTruthy();
    await vi.waitFor(() => expect(events.some((e) => e.type === "btw.complete")).toBe(true));
    off();
  });

  it("P1-3: uninstallDemoStorageSandbox restores inherited Window.prototype storage without shadowing own property", () => {
    const hadOwnLocalBefore = Object.prototype.hasOwnProperty.call(window, "localStorage");
    const descBefore = Object.getOwnPropertyDescriptor(window, "localStorage");

    installDemoStorageSandbox();
    window.localStorage.setItem("ephemeral-proto-test", "1");
    uninstallDemoStorageSandbox();

    if (!hadOwnLocalBefore && !descBefore) {
      expect(Object.prototype.hasOwnProperty.call(window, "localStorage")).toBe(false);
    }
    expect(window.localStorage.getItem("live-user-key")).toBe("live-value-intact");
    expect(window.localStorage.getItem("ephemeral-proto-test")).toBeNull();
  });

  it("P1-3: memory-watchdog-host skips native bridge probes while Demo Mode is active", async () => {
    const webMemoryStatus = vi.fn().mockResolvedValue({ ram: 16 * 1024 ** 3, footprint: 4 * 1024 ** 3 });
    const swapWebProcess = vi.fn().mockResolvedValue(true);
    const setLowMemoryTarget = vi.fn().mockResolvedValue(true);
    const existing = (window as unknown as { hermesDesktop: Record<string, unknown> }).hermesDesktop;
    (window as unknown as { hermesDesktop: Record<string, unknown> }).hermesDesktop = {
      ...existing,
      webMemoryStatus,
      swapWebProcess,
      setLowMemoryTarget,
    };

    const stopWatchdog = installMemoryWatchdogHost();
    webMemoryStatus.mockClear();
    swapWebProcess.mockClear();
    setLowMemoryTarget.mockClear();

    await enterDemoMode({ returnPath: "/", hadConfiguredModel: true });
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("blur"));
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(webMemoryStatus).not.toHaveBeenCalled();
    expect(swapWebProcess).not.toHaveBeenCalled();
    expect(setLowMemoryTarget).not.toHaveBeenCalled();

    stopWatchdog();
  });

  it("P0-2 R3: real MemoryRouter exit from /tasks/demo-dev-feature never mounts live <App /> on demo pathname", async () => {
    const mountedSnapshots: Array<{ key: string; pathname: string; search: string }> = [];

    function ProbeApp({ remountKey }: { remountKey: string }) {
      const loc = useLocation();
      mountedSnapshots.push({ key: remountKey, pathname: loc.pathname, search: loc.search });
      return createElement(
        "div",
        { "data-testid": `probe-${remountKey}` },
        `${remountKey}:${loc.pathname}${loc.search}${loc.hash}`,
      );
    }

    render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/"] },
        createElement(DemoModeRouterHost, {
          renderApp: (remountKey: string) => createElement(ProbeApp, { remountKey }),
        }),
      ),
    );

    await enterDemoMode({
      returnPath: "/",
      enteredFromGuide: false,
      hadConfiguredModel: true,
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("probe-demo-1").textContent).toBe(
        "demo-1:/tasks/demo-dev-feature?panel=artifacts",
      );
    });

    mountedSnapshots.length = 0;
    await exitDemoMode();

    await vi.waitFor(() => {
      expect(screen.getByTestId("probe-live").textContent).toBe("live:/");
    });

    // Live <App /> must NEVER have rendered on /tasks/demo-* or /groups/demo-*
    const leakedLiveMounts = mountedSnapshots.filter(
      (s) => s.key === "live" && /^\/(?:tasks|groups)\/demo-/.test(s.pathname),
    );
    expect(leakedLiveMounts).toEqual([]);

    // Verify hash anchors, query+hash, empty string, and ?demo=1#moa never deadlock on demo-loading-shell
    const exitCases: Array<{ targetPath: string; expectedText: string }> = [
      { targetPath: "/models#moa", expectedText: "live:/models#moa" },
      { targetPath: "/guide?step=2#top", expectedText: "live:/guide?step=2#top" },
      { targetPath: "", expectedText: "live:/" },
      { targetPath: "?demo=1#moa", expectedText: "live:/#moa" },
    ];

    for (let i = 0; i < exitCases.length; i += 1) {
      const { targetPath, expectedText } = exitCases[i]!;
      await enterDemoMode({
        returnPath: "/",
        enteredFromGuide: false,
        hadConfiguredModel: false,
        initialRoute: i % 2 === 0 ? "/groups/demo-room-launch" : "/tasks/demo-dev-feature",
      });
      await vi.waitFor(() => {
        expect(screen.getByTestId(`probe-demo-${i + 2}`)).toBeTruthy();
      });

      mountedSnapshots.length = 0;
      await exitDemoMode({ targetPath });
      await vi.waitFor(
        () => {
          expect(screen.getByTestId("probe-live").textContent).toBe(expectedText);
        },
        { timeout: 1_000 },
      );
      expect(
        mountedSnapshots.filter((s) => s.key === "live" && /^\/(?:tasks|groups)\/demo-/.test(s.pathname)),
      ).toEqual([]);
    }
  });

  it("BLK-04: exiting Demo Mode unmounts useTimelineReadAnchor on demo-dev-feature with ZERO writes to real localStorage or uiStoreSetKv", async () => {
    __resetReadAnchorsForTests();
    const realBridge = (window as unknown as { hermesDesktop: ReturnType<typeof installMockRealBridge> }).hermesDesktop;
    const realSetItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const sampleMessages: ChatMessage[] = [
      { id: "demo-m1", role: "user", createdAt: 1_000, text: "帮我检查快捷键导出", status: "complete" },
      { id: "demo-m2", role: "assistant", createdAt: 2_000, text: "已完成检查与预览", status: "complete" },
    ];

    let unmountSawSandboxInstalled: boolean | null = null;
    function DemoChatAnchorHarness({ remountKey }: { remountKey: string }) {
      const loc = useLocation();
      const viewportRef = useRef<HTMLDivElement | null>(null);
      const contentRef = useRef<HTMLDivElement | null>(null);
      const isDemoSession = remountKey.startsWith("demo-") && loc.pathname.startsWith("/tasks/demo-dev-feature");
      const { recordScrollAnchor } = useTimelineReadAnchor({
        anchorKey: isDemoSession ? "default:demo-dev-feature" : null,
        active: isDemoSession,
        loading: false,
        visibleMessages: isDemoSession ? sampleMessages : [],
        mountedWindowStart: 0,
        containerRef: viewportRef,
        messagesRef: contentRef,
        syncScrollTop: () => undefined,
        onExpandWindowToIndex: () => undefined,
      });

      useEffect(() => {
        if (!remountKey.startsWith("demo-")) return;
        return () => {
          // Any demo component cleanup writing to localStorage must still hit the demo sandbox!
          window.localStorage.setItem("demo-unmount-cleanup-sentinel", "must-not-leak");
          unmountSawSandboxInstalled = window.localStorage.getItem("live-user-key") === null;
        };
      }, [remountKey]);

      return createElement(
        "div",
        {
          "data-testid": `anchor-harness-${remountKey}`,
          "data-demo-ready": isDemoSession ? "true" : "false",
        },
        createElement(
          "div",
          {
            ref: (el: HTMLDivElement | null) => {
              viewportRef.current = el;
              if (el) {
                Object.defineProperty(el, "scrollHeight", { configurable: true, value: 1200 });
                Object.defineProperty(el, "clientHeight", { configurable: true, value: 600 });
                Object.defineProperty(el, "scrollTop", { configurable: true, value: 120, writable: true });
              }
            },
            "data-testid": `viewport-${remountKey}`,
            onScroll: () => recordScrollAnchor(false),
          },
          createElement(
            "div",
            { ref: contentRef },
            sampleMessages.map((m) =>
              createElement(
                "div",
                { key: m.id, "data-part": "timeline-item", "data-message-id": m.id },
                m.text,
              ),
            ),
          ),
        ),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": `record-anchor-${remountKey}`,
            onClick: () => recordScrollAnchor(false),
          },
          "record",
        ),
      );
    }

    render(
      createElement(
        MemoryRouter,
        { initialEntries: ["/"] },
        createElement(DemoModeRouterHost, {
          renderApp: (remountKey: string) => createElement(DemoChatAnchorHarness, { remountKey }),
        }),
      ),
    );

    await enterDemoMode({
      returnPath: "/",
      enteredFromGuide: false,
      hadConfiguredModel: true,
    });
    await vi.waitFor(() => {
      expect(screen.getByTestId("anchor-harness-demo-1").getAttribute("data-demo-ready")).toBe("true");
    });

    // Trigger anchor capture on demo-dev-feature so lastValidAnchorRef is populated
    fireEvent.click(screen.getByTestId("record-anchor-demo-1"));

    // Clear spies right before exiting to prove exit itself does ZERO real writes
    realSetItemSpy.mockClear();
    realBridge.uiStoreSetKv.mockClear();

    await exitDemoMode();
    await vi.waitFor(() => {
      expect(screen.getByTestId("anchor-harness-live")).toBeTruthy();
    });

    // Demo tree must have unmounted WHILE sandbox was still active!
    expect(unmountSawSandboxInstalled).toBe(true);
    // Real ui-store & localStorage must remain 100% untouched (no default:demo-dev-feature!)
    expect(realBridge.uiStoreSetKv).not.toHaveBeenCalled();
    expect(realSetItemSpy).not.toHaveBeenCalled();
    expect(readUiValue<Record<string, unknown>>(READ_ANCHORS_STORAGE_KEY, {})).toEqual({});
    expect(window.localStorage.getItem("hermes_ui_backup")).toBeNull();
    expect(window.localStorage.getItem("demo-unmount-cleanup-sentinel")).toBeNull();
    expect(window.localStorage.getItem("live-user-key")).toBe("live-value-intact");
  });
});
