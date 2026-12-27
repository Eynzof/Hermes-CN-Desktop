// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  chatRailDestination,
  extractChatRouteSessionId,
  forgetRememberedChatSessions,
  getRememberedChatPath,
  getRememberedTabPath,
  isChatRoutePath,
  rememberChatPath,
  rememberTabPath,
  resetAllNavMemoryForTests,
  resetRememberedChatPaths,
} from "./chat-route-memory";
import { rememberSessionMapping } from "./session-map";
import { __resetUiStoreForTests } from "./ui-store";

describe("chat-route-memory", () => {
  beforeEach(() => {
    __resetUiStoreForTests();
    resetAllNavMemoryForTests();
    delete window.__HERMES_RUNTIME__;
  });

  afterEach(() => {
    __resetUiStoreForTests();
    resetAllNavMemoryForTests();
    delete window.__HERMES_RUNTIME__;
  });

  it("identifies chat routes and decodes session ids cleanly", () => {
    expect(isChatRoutePath("/")).toBe(true);
    expect(isChatRoutePath("/?folder=f1")).toBe(true);
    expect(isChatRoutePath("/tasks/sess-1")).toBe(true);
    expect(isChatRoutePath("/tasks/sess-1?profile=work")).toBe(true);
    expect(isChatRoutePath("/tasks/")).toBe(false);
    expect(isChatRoutePath("/models")).toBe(false);
    expect(isChatRoutePath("/agents")).toBe(false);

    expect(extractChatRouteSessionId("/tasks/sess-1?profile=work")).toBe("sess-1");
    expect(extractChatRouteSessionId("/tasks/sess%20with%20space")).toBe("sess with space");
    expect(extractChatRouteSessionId("/tasks/")).toBeNull();
    expect(extractChatRouteSessionId("/")).toBeNull();
  });

  it("remembers the last chat detail route (including query params) and ignores non-chat routes", () => {
    rememberChatPath("default", "/tasks/sess-1?profile=work");
    rememberChatPath("default", "/models");
    rememberChatPath("default", "/kanban");
    rememberChatPath("default", "/agents");

    expect(chatRailDestination("default", "/models")).toBe("/tasks/sess-1?profile=work");
    expect(chatRailDestination("default", "/kanban")).toBe("/tasks/sess-1?profile=work");
    expect(chatRailDestination("default", "/agents")).toBe("/tasks/sess-1?profile=work");
  });

  it("stays on current chat route when already on /tasks/:id or /", () => {
    rememberChatPath("default", "/tasks/sess-1");
    expect(chatRailDestination("default", "/tasks/sess-1")).toBe("/tasks/sess-1");
    expect(chatRailDestination("default", "/tasks/sess-2?profile=work")).toBe(
      "/tasks/sess-2?profile=work",
    );
    expect(chatRailDestination("default", "/")).toBe("/");
  });

  it("tracks returning to / when the user explicitly navigated to new chat before leaving", () => {
    rememberChatPath("default", "/tasks/sess-1");
    rememberChatPath("default", "/");
    expect(chatRailDestination("default", "/models")).toBe("/");
  });

  it("clears remembered chat and workbench paths when the remembered session is archived or deleted", () => {
    rememberChatPath("default", "/tasks/sess-1");
    rememberTabPath("default", "workbench", "/tasks/sess-1");

    // Unrelated session deletion keeps sess-1 intact
    forgetRememberedChatSessions(["sess-other"]);
    expect(chatRailDestination("default", "/models")).toBe("/tasks/sess-1");
    expect(getRememberedTabPath("default", "workbench")).toBe("/tasks/sess-1");

    // Deleting/archiving sess-1 clears both chat rail and workbench tab memory
    forgetRememberedChatSessions(["sess-1"]);
    expect(chatRailDestination("default", "/models")).toBe("/");
    expect(getRememberedTabPath("default", "workbench")).toBeUndefined();
  });

  it("respects ?profile= ownership when deleting a shared session id from another profile", () => {
    rememberChatPath("default", "/tasks/shared-1?profile=work");

    // Deleting default's copy must not wipe work's remembered session
    forgetRememberedChatSessions([{ id: "shared-1", profile: "default" }]);
    expect(getRememberedChatPath("default")).toBe("/tasks/shared-1?profile=work");

    // Deleting work's copy clears it
    forgetRememberedChatSessions([{ id: "shared-1", profile: "work" }]);
    expect(getRememberedChatPath("default")).toBeUndefined();
  });

  it("clears remembered chat path when an aliased gateway/persistent session id is forgotten", () => {
    rememberSessionMapping("gw-sess-1", "persist-sess-1");
    rememberChatPath("default", "/tasks/gw-sess-1");

    forgetRememberedChatSessions(["persist-sess-1"]);
    expect(chatRailDestination("default", "/models")).toBe("/");
  });

  it("isolates and resets remembered chat paths across profile and backend connection switches", () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:9120",
    };
    rememberChatPath("default", "/tasks/managed-sess");
    rememberTabPath("default", "workbench", "/tasks/managed-sess");
    rememberTabPath("default", "skills", "/mcp");

    // Different profile sees "/"
    expect(chatRailDestination("work", "/models")).toBe("/");

    // Different backend connection sees "/"
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "remote",
      dashboardApiBaseUrl: "https://remote.example",
    };
    expect(chatRailDestination("default", "/models")).toBe("/");

    // Explicit reset clears remembered chat routes while keeping non-chat tab memory intact
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:9120",
    };
    resetRememberedChatPaths();
    expect(chatRailDestination("default", "/models")).toBe("/");
    expect(getRememberedTabPath("default", "workbench")).toBeUndefined();
    expect(getRememberedTabPath("default", "skills")).toBe("/mcp");
  });
});
