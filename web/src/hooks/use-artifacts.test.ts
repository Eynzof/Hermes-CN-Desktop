// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GatewayEvent } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";
import {
  __resetSessionProfilesForTests,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { ARTIFACT_CATEGORY_TABS, countForCategory, resolveArtifactFileUrl } from "@/components/artifacts/artifact-meta";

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

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
    postJSON: vi.fn(),
    patchJSON: vi.fn(),
    deleteJSON: vi.fn(),
  };
});

import { deleteJSON, fetchJSON, postJSON } from "@/lib/transport";
import {
  activeArtifactSelectionAtom,
  artifactKeys,
  deleteArtifact,
  encodeUtf8ToBase64,
  getArtifactContent,
  getArtifactDetail,
  getArtifactVersions,
  listArtifacts,
  openArtifactUrlInBrowser,
  reindexArtifacts,
  retainArtifactWsSync,
} from "./use-artifacts";

afterEach(() => {
  wsState.listeners.clear();
  getDefaultStore().set(activeArtifactSelectionAtom, null);
  getDefaultStore().set(activeProfileAtom, "default");
  __resetSessionProfilesForTests();
  delete window.hermesDesktop;
  vi.restoreAllMocks();
  vi.clearAllMocks();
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

  it("does not clear a cross-profile selection when an unscoped artifact.deleted WS event omits profile", () => {
    const qc = new QueryClient();
    vi.spyOn(qc, "invalidateQueries").mockResolvedValue();
    const store = getDefaultStore();
    store.set(activeProfileAtom, "default");
    store.set(activeArtifactSelectionAtom, { slug: "same", profile: "work", view: "preview" });

    const release = retainArtifactWsSync(qc);

    for (const listener of wsState.listeners) {
      listener({
        type: "artifact.deleted",
        payload: {
          slug: "same",
          title: "默认档同名产物",
          kind: "page",
          source: "published",
          current_version: 1,
          session_id: "s1",
          updated_at: "2026-12-28T12:00:00Z",
        },
      } as GatewayEvent);
    }

    expect(store.get(activeArtifactSelectionAtom)).toEqual({
      slug: "same",
      profile: "work",
      view: "preview",
    });

    release();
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

describe("artifact profile routing, category counts, and sandbox cache invalidation", () => {
  it("appends wireProfile(profile) across list/detail/versions/content/delete/reindex and non-sandbox file URLs", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "work");

    vi.mocked(fetchJSON).mockResolvedValue({} as never);
    vi.mocked(deleteJSON).mockResolvedValue({ deleted: true, slug: "demo" } as never);
    vi.mocked(postJSON).mockResolvedValue({
      scanned_sessions: 1,
      indexed_artifacts: 1,
      duration_ms: 10,
    } as never);

    await listArtifacts({ limit: 20 });
    await getArtifactDetail("demo");
    await getArtifactVersions("demo");
    await getArtifactContent("demo", 2, "index.html");
    await deleteArtifact("demo");
    await reindexArtifacts({ full: true });

    expect(vi.mocked(fetchJSON).mock.calls[0]?.[0]).toBe("/api/artifacts?limit=20&offset=0&profile=work");
    expect(vi.mocked(fetchJSON).mock.calls[1]?.[0]).toBe("/api/artifacts/demo?profile=work");
    expect(vi.mocked(fetchJSON).mock.calls[2]?.[0]).toBe("/api/artifacts/demo/versions?profile=work");
    expect(vi.mocked(fetchJSON).mock.calls[3]?.[0]).toBe(
      "/api/artifacts/demo/versions/2/content?path=index.html&profile=work",
    );
    expect(vi.mocked(deleteJSON).mock.calls[0]?.[0]).toBe("/api/artifacts/demo?profile=work");
    expect(vi.mocked(postJSON).mock.calls[0]?.[0]).toBe("/api/artifacts/reindex?profile=work");

    const fileUrl = resolveArtifactFileUrl(null, {
      slug: "demo",
      version: 2,
      path: "docs/report.pdf",
    });
    expect(fileUrl).toBe("/api/artifacts/demo/versions/2/files/docs/report.pdf?profile=work");

    const crossProfileUrl = resolveArtifactFileUrl(null, {
      slug: "demo",
      version: 2,
      path: "docs/report.pdf",
      profile: "research",
    });
    expect(crossProfileUrl).toBe(
      "/api/artifacts/demo/versions/2/files/docs/report.pdf?profile=research",
    );
  });

  it("computes the 'all' category badge from counts_by_kind sum rather than filtered total", () => {
    const allTab = ARTIFACT_CATEGORY_TABS.find((tab) => tab.id === "all")!;
    const slidesTab = ARTIFACT_CATEGORY_TABS.find((tab) => tab.id === "slides")!;
    const docsTab = ARTIFACT_CATEGORY_TABS.find((tab) => tab.id === "markdown")!;

    const countsByKind = { slides: 2, markdown: 18 };
    // Filtered list for slides returns total=2 while counts_by_kind spans all kinds.
    expect(countForCategory(allTab, countsByKind, 2)).toBe(20);
    expect(countForCategory(slidesTab, countsByKind, 2)).toBe(2);
    expect(countForCategory(docsTab, countsByKind, 2)).toBe(18);
    expect(countForCategory(allTab, undefined, 7)).toBe(7);
    expect(countForCategory(allTab, {}, 0)).toBe(0);
  });

  it("never clears selection on unscoped WS artifact.deleted when multi-profile routing is active", () => {
    setExplicitProfileRouting(true);
    const store = getDefaultStore();
    store.set(activeProfileAtom, "default");
    store.set(activeArtifactSelectionAtom, {
      slug: "same",
      profile: "default",
      view: "preview",
    });

    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const release = retainArtifactWsSync(qc);

    // Unscoped delete (missing profile) under multi-profile routing must NOT clear active selection.
    for (const listener of wsState.listeners) {
      listener({
        type: "artifact.deleted",
        payload: { slug: "same" },
      } as unknown as GatewayEvent);
    }
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: artifactKeys.all });
    expect(store.get(activeArtifactSelectionAtom)?.slug).toBe("same");

    // Scoped delete for another profile must NOT clear default selection.
    for (const listener of wsState.listeners) {
      listener({
        type: "artifact.deleted",
        payload: { slug: "same", profile: "copy" },
      } as unknown as GatewayEvent);
    }
    expect(store.get(activeArtifactSelectionAtom)?.slug).toBe("same");

    // Scoped delete with matching profile clears selection.
    for (const listener of wsState.listeners) {
      listener({
        type: "artifact.deleted",
        payload: { slug: "same", profile: "default" },
      } as unknown as GatewayEvent);
    }
    expect(store.get(activeArtifactSelectionAtom)).toBeNull();

    release();
  });

  it("isolates infiniteList cache keys by profile and filter under artifactKeys.all", () => {
    const defaultKey = artifactKeys.infiniteList("default", { limit: 50, kind: "markdown" });
    const workKey = artifactKeys.infiniteList("work", { limit: 50, kind: "markdown" });
    const searchKey = artifactKeys.infiniteList("default", { limit: 50, q: "report" });

    expect(defaultKey.slice(0, 2)).toEqual(artifactKeys.lists());
    expect(defaultKey[0]).toBe(artifactKeys.all[0]);
    expect(defaultKey).not.toEqual(workKey);
    expect(defaultKey).not.toEqual(searchKey);
  });
});
