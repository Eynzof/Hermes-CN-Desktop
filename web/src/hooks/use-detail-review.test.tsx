// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetDetailReviewBaselinesForTests,
  useDetailReview,
} from "./use-detail-review";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function installRevParseMock(revParse: ReturnType<typeof vi.fn>) {
  window.hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
    openExternalUrl: vi.fn().mockResolvedValue({ ok: true }),
    git: {
      review: {
        list: vi.fn(),
        diff: vi.fn(),
        stage: vi.fn(),
        unstage: vi.fn(),
        revert: vi.fn(),
        revParse,
        commit: vi.fn(),
        commitContext: vi.fn(),
        push: vi.fn(),
        shipInfo: vi.fn(),
        createPr: vi.fn(),
      },
      worktree: { list: vi.fn(), add: vi.fn(), remove: vi.fn() },
      branch: { list: vi.fn(), switch: vi.fn() },
      repoStatus: vi.fn(),
    },
  } as unknown as typeof window.hermesDesktop;
}

afterEach(() => {
  cleanup();
  __resetDetailReviewBaselinesForTests();
  delete window.hermesDesktop;
});

describe("useDetailReview (session baseline race guards)", () => {
  it("invalidates stale revParse when switching to empty workspace or cached session", async () => {
    const slowA = deferred<string | null>();
    const revParse = vi.fn().mockImplementation(({ repoPath }: { repoPath: string }) => {
      if (repoPath === "/repo-b") return Promise.resolve("sha-b-cached");
      if (repoPath === "/repo-a") return slowA.promise;
      return Promise.resolve("sha-other");
    });
    installRevParseMock(revParse);

    const noop = vi.fn();
    const { result, rerender } = renderHook(
      ({ sessionId, workspaceRoot, busy }) =>
        useDetailReview({
          sessionId,
          workspaceRoot,
          busy,
          onOpenReviewPanel: noop,
          onOpenCheckpoints: noop,
          onAskAgentFix: noop,
        }),
      { initialProps: { sessionId: "sess-b", workspaceRoot: "/repo-b", busy: false } },
    );

    // Populate cache for sess-b first.
    await waitFor(() => expect(result.current.baseRef).toBe("sha-b-cached"));

    // Switch to sess-a (triggers slow revParse).
    rerender({ sessionId: "sess-a", workspaceRoot: "/repo-a", busy: false });
    expect(revParse).toHaveBeenCalledWith({ repoPath: "/repo-a", ref: "HEAD" });

    // Switch back to cached sess-b BEFORE sess-a revParse resolves.
    rerender({ sessionId: "sess-b", workspaceRoot: "/repo-b", busy: false });
    expect(result.current.baseRef).toBe("sha-b-cached");

    // Late resolution from sess-a MUST NOT overwrite sess-b's baseRef.
    await act(async () => {
      slowA.resolve("sha-a-late");
      await slowA.promise;
    });
    expect(result.current.baseRef).toBe("sha-b-cached");

    // Now test switching to !key (empty workspace) while another slow revParse is in flight.
    const slowC = deferred<string | null>();
    revParse.mockImplementationOnce(() => slowC.promise);
    rerender({ sessionId: "sess-c", workspaceRoot: "/repo-c", busy: false });
    rerender({ sessionId: "sess-c", workspaceRoot: "", busy: false });
    expect(result.current.baseRef).toBeNull();

    await act(async () => {
      slowC.resolve("sha-c-late");
      await slowC.promise;
    });
    expect(result.current.baseRef).toBeNull();
  });

  it("isolates prevBusyRef by key so switching from idle session A to streaming session B preserves B's pre-turn baseline", async () => {
    const revParse = vi.fn().mockImplementation(({ repoPath }: { repoPath: string }) => {
      if (repoPath === "/repo-a") return Promise.resolve("sha-a-0");
      if (repoPath === "/repo-b") return Promise.resolve("sha-b-pre-turn");
      return Promise.resolve(null);
    });
    installRevParseMock(revParse);

    const noop = vi.fn();
    const { result, rerender } = renderHook(
      ({ sessionId, workspaceRoot, busy }) =>
        useDetailReview({
          sessionId,
          workspaceRoot,
          busy,
          onOpenReviewPanel: noop,
          onOpenCheckpoints: noop,
          onAskAgentFix: noop,
        }),
      { initialProps: { sessionId: "sess-b", workspaceRoot: "/repo-b", busy: false } },
    );

    // Session B records its pre-turn baseline.
    await waitFor(() => expect(result.current.baseRef).toBe("sha-b-pre-turn"));

    // Switch to idle Session A.
    rerender({ sessionId: "sess-a", workspaceRoot: "/repo-a", busy: false });
    await waitFor(() => expect(result.current.baseRef).toBe("sha-a-0"));

    // Meanwhile HEAD in /repo-b advances mid-turn.
    revParse.mockImplementation(({ repoPath }: { repoPath: string }) =>
      Promise.resolve(repoPath === "/repo-b" ? "sha-b-mid-turn-WRONG" : "sha-a-0"),
    );
    const revParseCallsBeforeSwitch = revParse.mock.calls.length;

    // Switch from idle Session A (busy=false) to streaming Session B (busy=true).
    rerender({ sessionId: "sess-b", workspaceRoot: "/repo-b", busy: true });

    // Must NOT call captureBaseline for B and MUST keep B's pre-turn baseline.
    expect(revParse.mock.calls.length).toBe(revParseCallsBeforeSwitch);
    expect(result.current.baseRef).toBe("sha-b-pre-turn");

    // When Session B finishes its turn (same key, busy true -> false), refreshTrigger bumps.
    const triggerBeforeSettle = result.current.refreshTrigger;
    rerender({ sessionId: "sess-b", workspaceRoot: "/repo-b", busy: false });
    expect(result.current.refreshTrigger).toBe(triggerBeforeSettle + 1);
  });
});
