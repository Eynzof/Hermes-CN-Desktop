// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";

const wsState = vi.hoisted(() => ({
  listeners: new Set<(ev: GatewayEvent) => void>(),
}));

vi.mock("@/lib/gateway-client", () => ({
  getGatewayClient: () => ({
    onAny: (cb: (ev: GatewayEvent) => void) => {
      wsState.listeners.add(cb);
      return () => wsState.listeners.delete(cb);
    },
  }),
}));

import {
  activeArtifactSelectionAtom,
  artifactKeys,
  encodeUtf8ToBase64,
  openArtifactUrlInBrowser,
  retainArtifactWsSync,
} from "./use-artifacts";

afterEach(() => {
  wsState.listeners.clear();
  getDefaultStore().set(activeArtifactSelectionAtom, null);
  delete window.hermesDesktop;
  vi.restoreAllMocks();
});

describe("use-artifacts WS sync and browser bridge fallback", () => {
  it("invalidates artifact queries on artifact.created/updated/deleted and clears deleted selection", () => {
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries").mockResolvedValue();
    const store = getDefaultStore();
    store.set(activeArtifactSelectionAtom, { slug: "demo-1", view: "preview" });

    const release = retainArtifactWsSync(qc);

    for (const listener of wsState.listeners) {
      listener({
        type: "artifact.created",
        payload: {
          slug: "demo-2",
          title: "新页面",
          kind: "page",
          source: "published",
          current_version: 1,
          session_id: "s1",
          updated_at: "2026-12-26T12:00:00Z",
        },
      } as GatewayEvent);
    }
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: artifactKeys.all });
    expect(store.get(activeArtifactSelectionAtom)?.slug).toBe("demo-1");

    for (const listener of wsState.listeners) {
      listener({
        type: "artifact.deleted",
        payload: {
          slug: "demo-1",
          title: "旧页面",
          kind: "page",
          source: "published",
          current_version: 1,
          session_id: "s1",
          updated_at: "2026-12-26T12:05:00Z",
        },
      } as GatewayEvent);
    }
    expect(invalidateSpy).toHaveBeenCalledTimes(2);
    expect(store.get(activeArtifactSelectionAtom)).toBeNull();

    release();
    expect(wsState.listeners.size).toBe(0);
  });

  it("validates URLs before opening in browser and rejects forbidden schemes", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);

    await expect(openArtifactUrlInBrowser("javascript:alert(1)")).rejects.toThrow();
    await expect(openArtifactUrlInBrowser("file:///etc/passwd")).rejects.toThrow();
    await expect(openArtifactUrlInBrowser("http://example.com/page")).rejects.toThrow();

    await openArtifactUrlInBrowser("https://hermesagent.org.cn/docs");
    expect(openSpy).toHaveBeenCalledWith(
      "https://hermesagent.org.cn/docs",
      "_blank",
      "noopener,noreferrer",
    );

    const sandboxUrl =
      "http://127.0.0.1:45678/p/0123456789abcdef0123456789abcdef/a/demo/v/1/index.html";
    await openArtifactUrlInBrowser(sandboxUrl);
    expect(openSpy).toHaveBeenLastCalledWith(sandboxUrl, "_blank", "noopener,noreferrer");
  });

  it("encodes UTF-8 strings including CJK characters into valid base64", () => {
    const encoded = encodeUtf8ToBase64("# 你好 Hermes 产物");
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0)),
    );
    expect(decoded).toBe("# 你好 Hermes 产物");
  });
});
