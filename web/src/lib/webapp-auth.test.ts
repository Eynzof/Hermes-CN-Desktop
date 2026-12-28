// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { runtime } from "./runtime";
import { GatewayClient } from "./gateway-client";
import { resolveBootstrapProfile } from "@/hooks/use-profiles";
import { activeProfileAtom } from "@/stores/ui";
import { __resetUiStoreForTests } from "./ui-store";
import { createStore } from "jotai";
import {
  __resetWebappAuthRedirectForTests,
  buildGatewayWebappSubprotocols,
  buildPluginWebappSubprotocols,
  buildWebappWsTarget,
  getWebappActiveProfile,
  getWebappInitialProfile,
  handleWebappUnauthenticatedResponse,
  isValidWebappProfileName,
  mintWebappSocketTicket,
  normalizeWebappBasePath,
  normalizeWebappProfileName,
  readWebappLaunchSessionToken,
  resolveSafeLoginUrl,
  setWebappActiveProfile,
} from "./webapp-auth";

afterEach(() => {
  delete window.__HERMES_UI_SURFACE__;
  delete window.__HERMES_AUTH_REQUIRED__;
  delete window.__HERMES_BASE_PATH__;
  delete window.__HERMES_INITIAL_PROFILE__;
  delete window.__HERMES_DASHBOARD_PROFILE__;
  delete window.__HERMES_SESSION_TOKEN__;
  delete window.__HERMES_RUNTIME__;
  window.sessionStorage.clear();
  __resetWebappAuthRedirectForTests();
  vi.restoreAllMocks();
});

describe("CN Webapp surface auth & WS subprotocols", () => {
  it("normalizes reverse-proxy base paths and constructs token-free WS targets", () => {
    expect(normalizeWebappBasePath("")).toBe("");
    expect(normalizeWebappBasePath("/")).toBe("");
    expect(normalizeWebappBasePath("/hermes/")).toBe("/hermes");

    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_AUTH_REQUIRED__ = true;
    window.__HERMES_BASE_PATH__ = "/hermes";
    window.__HERMES_SESSION_TOKEN__ = "must-not-appear-in-ws-url";

    expect(runtime.isGatewayWebapp()).toBe(true);
    expect(runtime.isNativeGateway()).toBe(true);
    expect(runtime.getSessionToken()).toBeUndefined();
    expect(runtime.getApiUrl("/api/config")).toBe("/hermes/api/config");

    const wsTarget = buildWebappWsTarget("/api/ws");
    expect(wsTarget).toContain("/hermes/api/ws");
    expect(wsTarget).not.toContain("token=");
    expect(runtime.getGatewayUrl()).toBe(wsTarget);
  });

  it("reads private launch-link session token from sessionStorage when unauthenticated", () => {
    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_AUTH_REQUIRED__ = false;
    window.__HERMES_BASE_PATH__ = "";

    const storageKey = `hermes.webapp.session.v1:${JSON.stringify([window.location.origin, ""])}`;
    window.sessionStorage.setItem(storageKey, "launch-tok-123");

    expect(readWebappLaunchSessionToken()).toBe("launch-tok-123");
    expect(runtime.getSessionToken()).toBe("launch-tok-123");
  });

  it("builds dual subprotocols required by Core web_server_boundary", () => {
    expect(buildGatewayWebappSubprotocols("tk-1")).toEqual([
      "hermes-gateway-v1",
      "hermes-gateway-ticket.tk-1",
    ]);
    expect(buildPluginWebappSubprotocols("tk-2")).toEqual([
      "hermes-plugin-v1",
      "hermes-plugin-ticket.tk-2",
    ]);
  });

  it("validates login_url and redirects 401 behind Webapp auth gate without open redirect", () => {
    expect(resolveSafeLoginUrl("/login?next=%2F")).toBe("/login?next=%2F");
    expect(resolveSafeLoginUrl("https://evil.example/login")).toBeNull();
    expect(resolveSafeLoginUrl("//evil.example/login")).toBeNull();

    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_AUTH_REQUIRED__ = true;
    window.__HERMES_BASE_PATH__ = "/hermes";

    const nav = vi.fn();
    const handled = handleWebappUnauthenticatedResponse(
      401,
      JSON.stringify({ error: "session_expired", login_url: "/hermes/login?next=%2Fhermes%2F" }),
      nav,
    );
    expect(handled).toBe(true);
    expect(nav).toHaveBeenCalledWith("/hermes/login?next=%2Fhermes%2F");
  });

  it("mints single-use WS ticket and dials GatewayClient with dual subprotocols", async () => {
    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_AUTH_REQUIRED__ = true;
    window.__HERMES_INITIAL_PROFILE__ = "work";

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ticket: "gw-ticket-xyz", ttl_seconds: 30 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const minted = await mintWebappSocketTicket("gateway", { profile: "work", fetchImpl: fetchMock });
    expect(minted).toEqual({ ticket: "gw-ticket-xyz", ttlSeconds: 30 });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/webapp/socket-ticket?socket=gateway&profile=work",
      expect.objectContaining({ method: "POST", credentials: "same-origin" }),
    );

    const dialed: Array<{ url: string; protocols?: string | string[] }> = [];
    const client = new GatewayClient((url, protocols) => {
      dialed.push({ url, protocols });
      const fakeWs = {
        readyState: 1,
        send: vi.fn(),
        close: vi.fn(),
        onopen: null as null | (() => void),
        onclose: null as null | ((ev?: unknown) => void),
        onerror: null as null | (() => void),
        onmessage: null as null | ((ev: { data: string }) => void),
      };
      queueMicrotask(() => { fakeWs.onopen?.(); fakeWs.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) }); });
      return fakeWs as unknown as WebSocket;
    });

    await client.connect();
    expect(dialed).toHaveLength(1);
    expect(dialed[0]!.url).not.toContain("token=");
    expect(dialed[0]!.protocols).toEqual([
      "hermes-gateway-v1",
      "hermes-gateway-ticket.gw-ticket-xyz",
    ]);
  });

  it("deduplicates in-flight Webapp mints and schedules reconnect on non-401 failure (N-02)", async () => {
    vi.useFakeTimers();
    try {
      window.__HERMES_UI_SURFACE__ = "webapp";
      window.__HERMES_AUTH_REQUIRED__ = true;

      let attempt = 0;
      const fetchMock = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response("service restarting", { status: 503 });
        }
        return new Response(JSON.stringify({ ticket: "gw-ticket-retry", ttl_seconds: 30 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const dialed: Array<{ url: string; protocols?: string | string[] }> = [];
      const client = new GatewayClient((url, protocols) => {
        dialed.push({ url, protocols });
        const fakeWs = {
          readyState: 1,
          send: vi.fn(),
          close: vi.fn(),
          onopen: null as null | (() => void),
          onclose: null as null | ((ev?: unknown) => void),
          onerror: null as null | (() => void),
          onmessage: null as null | ((ev: { data: string }) => void),
        };
        queueMicrotask(() => { fakeWs.onopen?.(); fakeWs.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) }); });
        return fakeWs as unknown as WebSocket;
      });
      client.enableAutoReconnect();

      // Concurrent connects while mint is in flight share one fetch.
      const p1 = client.connect();
      const p2 = client.connect();
      await expect(Promise.all([p1, p2])).rejects.toThrow(/HTTP 503/);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Reconnect timer must have been scheduled and succeed on the retry.
      await vi.advanceTimersByTimeAsync(2_000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(dialed).toHaveLength(1);
      expect(dialed[0]!.protocols).toEqual([
        "hermes-gateway-v1",
        "hermes-gateway-ticket.gw-ticket-retry",
      ]);
      client.disableAutoReconnect();
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles Webapp WS 4401 close by triggering unauthenticated login redirect (F-11)", async () => {
    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_AUTH_REQUIRED__ = true;
    window.__HERMES_BASE_PATH__ = "/hermes";

    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ticket: "gw-ticket-4401", ttl_seconds: 30 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    let activeWs: { onopen: (() => void) | null; onclose: ((ev?: { code?: number }) => void) | null } | null = null;
    const client = new GatewayClient(() => {
      const fakeWs = {
        readyState: 1,
        send: vi.fn(),
        close: vi.fn(),
        onopen: null as null | (() => void),
        onclose: null as null | ((ev?: { code?: number }) => void),
        onerror: null as null | (() => void),
        onmessage: null as null | ((ev: { data: string }) => void),
      };
      activeWs = fakeWs;
      queueMicrotask(() => { fakeWs.onopen?.(); fakeWs.onmessage?.({ data: JSON.stringify({ method: "event", params: { type: "gateway.ready", payload: {} } }) }); });
      return fakeWs as unknown as WebSocket;
    });

    const authEvents: unknown[] = [];
    client.on("gateway.auth_required", (ev) => authEvents.push(ev));

    await client.connect();
    activeWs!.onclose?.({ code: 4401 });
    expect(authEvents).toHaveLength(1);
    // Second call to handleWebappUnauthenticatedResponse sees redirect already in-flight.
    const spyNav = vi.fn();
    expect(handleWebappUnauthenticatedResponse(401, '{"error":"session_expired"}', spyNav)).toBe(true);
    expect(spyNav).not.toHaveBeenCalled();
  });

  it("keeps abort timer armed through response body read so stalled ticket bodies cannot hang reconnect (#18)", async () => {
    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_AUTH_REQUIRED__ = true;

    const stalledFetch: typeof fetch = vi.fn(async (_input, init) => {
      const signal = init?.signal;
      return {
        ok: true,
        status: 200,
        json: () =>
          new Promise((_resolve, reject) => {
            if (signal?.aborted) {
              reject(new DOMException("Aborted", "AbortError"));
              return;
            }
            signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          }),
        text: async () => "",
      } as unknown as Response;
    });

    const started = Date.now();
    await expect(
      mintWebappSocketTicket("gateway", { timeoutMs: 40, fetchImpl: stalledFetch }),
    ).rejects.toThrow(/Aborted/);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("validates webapp profile names and tracks soft-switched active profile for WS tickets (#19)", () => {
    window.__HERMES_UI_SURFACE__ = "webapp";
    window.__HERMES_INITIAL_PROFILE__ = "../escape";
    expect(isValidWebappProfileName("../escape")).toBe(false);
    expect(isValidWebappProfileName("current")).toBe(false);
    expect(isValidWebappProfileName("CURRENT")).toBe(false);
    expect(isValidWebappProfileName("Current")).toBe(false);
    expect(isValidWebappProfileName("Team.alpha")).toBe(false);
    expect(isValidWebappProfileName("team_alpha-1")).toBe(true);
    expect(normalizeWebappProfileName("Work")).toBe("work");
    expect(getWebappInitialProfile()).toBeUndefined();

    window.__HERMES_INITIAL_PROFILE__ = "work";
    expect(getWebappActiveProfile()).toBe("work");
    expect(runtime.getCurrentProfile()).toBe("work");

    // URL/runtime profile on browser Webapp must win over persisted localStorage profile (#19).
    __resetUiStoreForTests({ "hermes.active-profile": "persisted-other" });
    const store = createStore();
    const unsub = store.sub(activeProfileAtom, () => {});
    expect(store.get(activeProfileAtom)).toBe("work");
    unsub();

    expect(
      resolveBootstrapProfile({
        alreadyHydrated: false,
        current: "persisted-other",
        electronProfile: "work",
        queryData: undefined,
        forceElectronProfile: true,
      }),
    ).toEqual({ next: "work", hydrated: true });

    setWebappActiveProfile("default");
    expect(getWebappActiveProfile()).toBe("default");
    expect(runtime.getCurrentProfile()).toBe("default");
    __resetUiStoreForTests();
  });
});
