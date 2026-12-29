// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import {
  createSessionMutationClient,
  deleteSessionFenced,
  type SessionMutationTransport,
} from "@/lib/session-mutations";
import { renameSession } from "@/lib/session-rename";
import {
  isSessionPinned,
  pinSession,
  readPinnedSessionIds,
  readSessionTitleOverrides,
  rememberSessionTitleOverride,
  resolveSessionTitleOverride,
  writePinnedSessionIds,
} from "@/lib/session-ui-state";
import { useSessionRowActions } from "@/components/session-actions/use-session-row-actions";
import { __resetConnectionFenceForTests } from "@/lib/connection-fence";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setRuntime(config: Record<string, unknown>) {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    backendReady: true,
    ...config,
  };
}

function makeSession(id: string, profile: string): SessionSummary {
  return {
    id,
    profile,
    title: `会话 ${id}`,
    source: "web",
    model: "claude-opus-4-6",
    started_at: 100,
    ended_at: null,
    last_active: 200,
    message_count: 2,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

describe("R2 P1-2 & P1-3 regressions: profile-scoped receipt eviction, late sidebar callback fencing, and Remote URL legacy bare isolation", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.clearAllMocks();
    __resetConnectionFenceForTests();
    __resetUiStoreForTests();
    __resetSessionProfilesForTests();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("P1-2: succeeding DELETE on default/dup never evicts alpha/dup uncertain retry receipt", async () => {
    setRuntime({ connectionMode: "managed" });
    let seq = 0;
    const mutate = createSessionMutationClient(() => {
      seq += 1;
      return `req-${seq}`;
    });

    const sentRequestIds: string[] = [];
    let alphaCalls = 0;
    const transport: SessionMutationTransport = {
      fetchJSON: vi.fn(async () => ({
        session_id: "dup",
        exists: true,
        runtime_revision: 1,
        runtime_generation: 1,
      })) as unknown as SessionMutationTransport["fetchJSON"],
      deleteJSON: vi.fn(async (path: string) => {
        const url = new URL(path, "http://localhost");
        sentRequestIds.push(url.searchParams.get("request_id") ?? "");
        if (url.searchParams.get("profile") === "alpha") {
          alphaCalls += 1;
          if (alphaCalls === 1) {
            throw new Error("Failed to fetch"); // uncertain timeout -> retain receipt
          }
        }
        return { ok: true };
      }) as unknown as SessionMutationTransport["deleteJSON"],
    };

    // 1. alpha/dup times out -> receipt req-1 retained
    await expect(
      deleteSessionFenced({ id: "dup", profile: "alpha" }, transport, mutate),
    ).rejects.toThrow("Failed to fetch");

    // 2. default/dup succeeds -> uses req-2, MUST NOT evict alpha/dup's req-1
    await deleteSessionFenced({ id: "dup", profile: "default" }, transport, mutate);

    // 3. alpha/dup retries -> MUST reuse idempotent req-1
    await deleteSessionFenced({ id: "dup", profile: "alpha" }, transport, mutate);

    expect(sentRequestIds).toEqual(["req-1", "req-2", "req-1"]);
  });

  it("P1-3: late sidebar delete and rename callbacks drop cleanly after host switch without touching host B state", async () => {
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    const deleteDeferred = deferred<{ succeededIds: string[]; succeededTargets: Array<{ id: string; profile?: string }> }>();
    const onDeleted = vi.fn();
    const onDeletedTargets = vi.fn();

    const { result } = renderHook(() =>
      useSessionRowActions({
        deleteSessions: () => deleteDeferred.promise,
        isDeleting: false,
        setSessionTitle: vi.fn(),
        resumeSession: vi.fn(),
        archive: vi.fn(),
        profile: "default",
        onDeleted,
        onDeletedTargets,
      }),
    );

    act(() => {
      result.current.openDeleteDialog([makeSession("dup", "default")]);
    });

    const confirmPromise = act(async () => {
      await result.current.confirmDelete();
    });

    // Switch to Host B and pin Host B's own "dup"
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-b.example" });
    pinSession("dup", "default");
    expect(isSessionPinned("dup", "default", readPinnedSessionIds())).toBe(true);

    // Host A's delayed delete settles -> MUST NOT unpin Host B's "dup" or call onDeleted/onDeletedTargets
    deleteDeferred.resolve({
      succeededIds: ["dup"],
      succeededTargets: [{ id: "dup", profile: "default" }],
    });
    await confirmPromise;

    expect(isSessionPinned("dup", "default", readPinnedSessionIds())).toBe(true);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onDeletedTargets).not.toHaveBeenCalled();

    // Delayed rename started on Host A settles after switch to Host B -> MUST NOT write Host A title under Host B
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    const titleDeferred = deferred<string>();
    const renamePromise = renameSession(
      "dup",
      "Host A Secret Title",
      {
        setSessionTitle: () => titleDeferred.promise,
        resumeSession: vi.fn(),
      },
      "default",
    );

    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-b.example" });
    titleDeferred.resolve("Host A Secret Title");
    await renamePromise.catch(() => {});

    expect(
      resolveSessionTitleOverride(readSessionTitleOverrides(), "dup", "default"),
    ).toBeUndefined();
  });

  it("P1-3: legacy bare pins and title overrides never leak across Remote URLs (Remote A -> Remote B), while managed local retains legacy fallback", () => {
    // Seed shared UI store with legacy bare keys (written prior to composite scoping)
    setRuntime({ connectionMode: "managed" });
    writePinnedSessionIds(["dup"]);
    writeUiValue("hermes-cn-ui.sessionTitleOverrides", { dup: "Legacy Local Title" });

    // Local managed launch profile still reads its legacy bare state
    expect(isSessionPinned("dup", "default")).toBe(true);
    expect(resolveSessionTitleOverride(readSessionTitleOverrides(), "dup", "default")).toBe(
      "Legacy Local Title",
    );

    // Remote A & Remote B MUST NOT inherit legacy bare pin or title
    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-a.example" });
    expect(isSessionPinned("dup", "default")).toBe(false);
    expect(isSessionPinned("dup")).toBe(false);
    expect(resolveSessionTitleOverride(readSessionTitleOverrides(), "dup", "default")).toBeUndefined();
    expect(resolveSessionTitleOverride(readSessionTitleOverrides(), "dup")).toBeUndefined();

    // Pinning and renaming on Remote A stays isolated from Remote B
    pinSession("dup", "default");
    rememberSessionTitleOverride("dup", "Remote A Title", "default");
    expect(isSessionPinned("dup", "default")).toBe(true);
    expect(resolveSessionTitleOverride(readSessionTitleOverrides(), "dup", "default")).toBe(
      "Remote A Title",
    );

    setRuntime({ connectionMode: "remote", apiBaseUrl: "https://remote-b.example" });
    expect(isSessionPinned("dup", "default")).toBe(false);
    expect(resolveSessionTitleOverride(readSessionTitleOverrides(), "dup", "default")).toBeUndefined();
  });
});
