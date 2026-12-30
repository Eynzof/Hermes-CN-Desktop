// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HermesGitReviewBridge } from "@/lib/runtime";
import { useReview } from "./use-review";

function installMockGitBridge(overrides: Partial<HermesGitReviewBridge> = {}) {
  const review: HermesGitReviewBridge = {
    list: vi.fn().mockResolvedValue({
      files: [],
      base: null,
      isRepo: true,
      sensitiveFiles: [],
    }),
    diff: vi.fn().mockResolvedValue({
      diff: "",
      truncated: false,
      truncationReason: null,
      totalLines: 0,
      totalBytes: 0,
    }),
    stage: vi.fn().mockResolvedValue({ ok: true }),
    unstage: vi.fn().mockResolvedValue({ ok: true }),
    revert: vi.fn().mockResolvedValue({ ok: true }),
    revParse: vi.fn().mockResolvedValue("abc1234"),
    commit: vi.fn().mockResolvedValue({ ok: true, excludedSensitiveFiles: [] }),
    commitContext: vi.fn().mockResolvedValue({ diff: "", recent: "" }),
    push: vi.fn().mockResolvedValue({ ok: true }),
    shipInfo: vi.fn().mockResolvedValue({
      ghReady: true,
      pr: null,
      branch: "feat/demo",
      aheadCount: 0,
      lastCommitSummary: null,
      ciChecks: null,
    }),
    createPr: vi.fn().mockResolvedValue({ url: "https://github.com/org/repo/pull/1" }),
    ...overrides,
  };

  window.hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
    openExternalUrl: vi.fn().mockResolvedValue({ ok: true }),
    git: {
      review,
      worktree: { list: vi.fn(), add: vi.fn(), remove: vi.fn() },
      branch: { list: vi.fn(), switch: vi.fn() },
      repoStatus: vi.fn(),
    },
  } as unknown as typeof window.hermesDesktop;

  return review;
}

afterEach(() => {
  cleanup();
  delete window.hermesDesktop;
  window.localStorage.clear();
});

describe("useReview (H284a contract alignment)", () => {
  it("requests diff with full: false initially, full: true on expand, and handles legacy string responses", async () => {
    const diffMock = vi
      .fn()
      .mockResolvedValueOnce({
        diff: "@@ -1 +1 @@\n-old\n+new\n",
        truncated: true,
        truncationReason: "lockfile",
        totalLines: 600,
        totalBytes: 42_000,
      })
      .mockResolvedValueOnce({
        diff: "@@ -1 +1 @@\n-old\n+new full\n",
        truncated: true,
        truncationReason: "size",
        totalLines: 600,
        totalBytes: 2_200_000,
      });

    const bridge = installMockGitBridge({
      list: vi.fn().mockResolvedValue({
        files: [
          {
            path: "pnpm-lock.yaml",
            added: 412,
            removed: 188,
            status: "M",
            staged: true,
            hasStaged: true,
            hasUnstaged: true,
            hasBothZones: true,
            sensitive: false,
          },
        ],
        base: null,
        isRepo: true,
        sensitiveFiles: [],
      }),
      diff: diffMock,
    });

    const { result } = renderHook(() => useReview("/repo", true));

    await waitFor(() => {
      expect(result.current.files).toHaveLength(1);
      expect(result.current.diffPreview?.truncated).toBe(true);
    });

    expect(result.current.files[0]?.hasBothZones).toBe(true);
    expect(diffMock).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: "pnpm-lock.yaml", full: false }),
    );
    expect(result.current.diffFullLoaded).toBe(false);

    await act(async () => {
      await result.current.loadFullDiff();
    });
    expect(diffMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ filePath: "pnpm-lock.yaml", full: true }),
    );
    expect(result.current.diffFullLoaded).toBe(true);
    expect(result.current.diffPreview?.truncated).toBe(true);

    // Calling loadFullDiff again after hard-cap does NOT re-request backend.
    const callsAfterFirstExpand = diffMock.mock.calls.length;
    await act(async () => {
      await result.current.loadFullDiff();
    });
    expect(diffMock.mock.calls.length).toBe(callsAfterFirstExpand);

    // Legacy string diff fallback compatibility.
    diffMock.mockResolvedValueOnce("@@ -1 +1 @@\n-a\n+b\n");
    await act(async () => {
      bridge.list = vi.fn().mockResolvedValue({
        files: [{ path: "legacy.ts", added: 1, removed: 1, status: "M", staged: false }],
        base: null,
        isRepo: true,
      });
      result.current.refresh();
    });
    await waitFor(() => {
      expect(result.current.selectedPath).toBe("legacy.ts");
      expect(result.current.diffPreview?.diff).toContain("+b");
      expect(result.current.diffPreview?.truncated).toBe(false);
    });
  });

  it("always fetches shipInfo even when working tree files are empty", async () => {
    const shipInfo = vi.fn().mockResolvedValue({
      ghReady: true,
      pr: { url: "https://github.com/org/repo/pull/42", state: "OPEN", number: 42 },
      branch: "feat/clean-tree",
      aheadCount: 2,
      lastCommitSummary: { sha: "1234567890abcdef", message: "fix timeout", relativeTime: "2 minutes ago" },
      ciChecks: {
        status: "fail",
        passed: 2,
        failed: 1,
        pending: 0,
        failedItems: [{ name: "web-test", detail: "assertion failed" }],
      },
    });
    installMockGitBridge({ shipInfo });

    const { result } = renderHook(() => useReview("/repo", true));

    await waitFor(() => {
      expect(result.current.shipInfo.aheadCount).toBe(2);
      expect(result.current.shipInfo.pr?.number).toBe(42);
      expect(result.current.shipInfo.ciChecks?.status).toBe("fail");
    });
    expect(result.current.files).toHaveLength(0);
    expect(shipInfo).toHaveBeenCalledWith({ repoPath: "/repo" });
  });

  it("surfaces real revert error and still refreshes the file list", async () => {
    const listMock = vi.fn().mockResolvedValue({
      files: [{ path: "locked.txt", added: 1, removed: 0, status: "M", staged: false }],
      base: null,
      isRepo: true,
      sensitiveFiles: [],
    });
    installMockGitBridge({
      list: listMock,
      revert: vi.fn().mockRejectedValue(new Error("文件被外部进程占用")),
    });

    const { result } = renderHook(() => useReview("/repo", true));
    await waitFor(() => expect(result.current.files).toHaveLength(1));

    const callsBefore = listMock.mock.calls.length;
    let ok = true;
    await act(async () => {
      ok = await result.current.revert("locked.txt");
    });
    expect(ok).toBe(false);
    expect(result.current.actionError).toContain("文件被外部进程占用");
    expect(listMock.mock.calls.length).toBeGreaterThan(callsBefore);
  });

  it("surfaces excludedSensitiveFiles after commit and refreshes silently on turn settle / focus", async () => {
    const listMock = vi.fn().mockResolvedValue({
      files: [
        { path: "src/a.ts", added: 4, removed: 1, status: "M", staged: false, sensitive: false },
        { path: ".env.local", added: 2, removed: 0, status: "?", staged: false, sensitive: true },
      ],
      base: null,
      isRepo: true,
      sensitiveFiles: [".env.local"],
    });
    installMockGitBridge({
      list: listMock,
      commit: vi.fn().mockResolvedValue({ ok: true, excludedSensitiveFiles: [".env.local"] }),
    });

    const { result, rerender } = renderHook(
      ({ trigger }) => useReview("/repo", true, { baseRef: "abc123", refreshTrigger: trigger }),
      { initialProps: { trigger: 0 } },
    );

    await waitFor(() => expect(result.current.sensitiveFiles).toEqual([".env.local"]));

    await act(async () => {
      const ok = await result.current.commit("update a.ts", false);
      expect(ok).toBe(true);
    });
    expect(result.current.actionFeedback?.tone).toBe("warning");
    expect(result.current.actionFeedback?.items).toEqual([".env.local"]);

    const countBeforeTurn = listMock.mock.calls.length;
    rerender({ trigger: 1 });
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThan(countBeforeTurn));

    const countBeforeFocus = listMock.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThan(countBeforeFocus));
  });

  it("guards against cross-repo async race on cwd switch and resets repo-scoped state", async () => {
    let resolveRepoACommit!: (value: { ok: boolean; excludedSensitiveFiles: string[] }) => void;
    let resolveRepoAList!: (value: {
      files: Array<{ path: string; added: number; removed: number; status: string; staged: boolean }>;
      base: string | null;
      isRepo: boolean;
      sensitiveFiles: string[];
    }) => void;
    let rejectRepoAPush!: (err: Error) => void;

    const listMock = vi.fn().mockImplementation(({ repoPath }: { repoPath: string }) => {
      if (repoPath === "/repo-a") {
        if (listMock.mock.calls.filter((c) => c[0].repoPath === "/repo-a").length === 1) {
          return Promise.resolve({
            files: [{ path: "a.ts", added: 3, removed: 0, status: "M", staged: false }],
            base: null,
            isRepo: true,
            sensitiveFiles: [],
          });
        }
        return new Promise((res) => {
          resolveRepoAList = res;
        });
      }
      return Promise.resolve({
        files: [{ path: "b.ts", added: 1, removed: 0, status: "A", staged: false }],
        base: null,
        isRepo: true,
        sensitiveFiles: [],
      });
    });

    const shipInfoMock = vi.fn().mockImplementation(({ repoPath }: { repoPath: string }) =>
      Promise.resolve({
        ghReady: true,
        pr: null,
        branch: repoPath === "/repo-a" ? "feat/repo-a" : "feat/repo-b",
        aheadCount: repoPath === "/repo-a" ? 3 : 0,
        lastCommitSummary: null,
        ciChecks: null,
      }),
    );

    const commitMock = vi.fn().mockImplementation(
      () =>
        new Promise<{ ok: boolean; excludedSensitiveFiles: string[] }>((res) => {
          resolveRepoACommit = res;
        }),
    );
    const pushMock = vi.fn().mockImplementation(
      () =>
        new Promise<{ ok: boolean }>((_res, rej) => {
          rejectRepoAPush = rej;
        }),
    );

    installMockGitBridge({
      list: listMock,
      shipInfo: shipInfoMock,
      commit: commitMock,
      push: pushMock,
    });

    const { result, rerender } = renderHook(
      ({ cwd }) => useReview(cwd, true),
      { initialProps: { cwd: "/repo-a" } },
    );

    await waitFor(() => {
      expect(result.current.files[0]?.path).toBe("a.ts");
      expect(result.current.shipInfo.branch).toBe("feat/repo-a");
    });

    act(() => {
      result.current.setCommitMessage("repo-a commit draft");
    });
    expect(result.current.commitMessage).toBe("repo-a commit draft");

    // Start slow commit + slow refresh on /repo-a.
    let commitPromise!: Promise<boolean>;
    act(() => {
      commitPromise = result.current.commit("repo-a commit draft", false);
      result.current.refresh();
    });
    expect(result.current.shipBusy).toBe(true);

    // Switch immediately to /repo-b before /repo-a resolves.
    rerender({ cwd: "/repo-b" });

    // Repo-scoped transient state must reset immediately on switch.
    expect(result.current.shipBusy).toBe(false);
    expect(result.current.commitMessage).toBe("");

    await waitFor(() => {
      expect(result.current.files[0]?.path).toBe("b.ts");
      expect(result.current.shipInfo.branch).toBe("feat/repo-b");
    });

    // Late resolution of /repo-a commit and list MUST NOT pollute /repo-b.
    await act(async () => {
      resolveRepoACommit({ ok: true, excludedSensitiveFiles: [".env"] });
      resolveRepoAList({
        files: [{ path: "stale-a.ts", added: 99, removed: 0, status: "M", staged: false }],
        base: null,
        isRepo: true,
        sensitiveFiles: [".env"],
      });
      const ok = await commitPromise;
      expect(ok).toBe(false);
    });

    expect(result.current.files.map((f) => f.path)).toEqual(["b.ts"]);
    expect(result.current.shipInfo.branch).toBe("feat/repo-b");
    expect(result.current.actionFeedback).toBeNull();
    expect(result.current.actionError).toBeNull();

    // Also verify rejected slow push from /repo-b after switching back to /repo-a doesn't leak errors.
    let pushPromise!: Promise<boolean>;
    act(() => {
      pushPromise = result.current.push();
    });
    rerender({ cwd: "/repo-a" });
    await act(async () => {
      rejectRepoAPush(new Error("repo-b push timeout"));
      const ok = await pushPromise;
      expect(ok).toBe(false);
    });
    expect(result.current.actionError).toBeNull();
  });

  it("falls back from lastTurn to uncommitted when switching to a session with baseRef === null", async () => {
    const listMock = vi.fn().mockResolvedValue({
      files: [{ path: "dirty.ts", added: 2, removed: 1, status: "M", staged: false }],
      base: null,
      isRepo: true,
      sensitiveFiles: [],
    });
    installMockGitBridge({ list: listMock });

    const { result, rerender } = renderHook(
      ({ baseRef }) => useReview("/repo", true, { initialScope: "lastTurn", baseRef }),
      { initialProps: { baseRef: "sha-turn-1" as string | null } },
    );

    await waitFor(() => expect(result.current.scope).toBe("lastTurn"));

    // Switch to a session without a turn baseline.
    rerender({ baseRef: null });

    await waitFor(() => {
      expect(result.current.scope).toBe("uncommitted");
      expect(result.current.files.map((f) => f.path)).toEqual(["dirty.ts"]);
    });
    expect(listMock).toHaveBeenLastCalledWith({
      repoPath: "/repo",
      scope: "uncommitted",
      baseRef: null,
    });
  });

  it("preserves preview & allows retry on loadFullDiff failure and skips repeated full: true on focus at 2 MiB hard limit", async () => {
    const diffMock = vi
      .fn()
      .mockResolvedValueOnce({
        diff: "@@ -1 +1 @@\n-preview-old\n+preview-new\n",
        truncated: true,
        truncationReason: "size",
        totalLines: 4000,
        totalBytes: 2_500_000,
      })
      .mockRejectedValueOnce(new Error("读取超时"))
      .mockResolvedValueOnce({
        diff: "@@ -1 +1 @@\n-full-old\n+full-new\n",
        truncated: true,
        truncationReason: "size",
        totalLines: 4000,
        totalBytes: 2_500_000,
      });

    installMockGitBridge({
      list: vi.fn().mockResolvedValue({
        files: [{ path: "big.json", added: 3000, removed: 1000, status: "M", staged: false }],
        base: null,
        isRepo: true,
        sensitiveFiles: [],
      }),
      diff: diffMock,
    });

    const { result } = renderHook(() => useReview("/repo", true));
    await waitFor(() => expect(result.current.diffPreview?.diff).toContain("+preview-new"));

    // First expand fails -> keep existing preview and keep diffFullLoaded = false so retry works.
    await act(async () => {
      await result.current.loadFullDiff();
    });
    expect(result.current.diffPreview?.diff).toContain("+preview-new");
    expect(result.current.diffFullLoaded).toBe(false);
    expect(result.current.actionError).toContain("读取超时");

    // Retry succeeds and hits the 2 MiB hard limit.
    await act(async () => {
      await result.current.loadFullDiff();
    });
    expect(result.current.diffPreview?.diff).toContain("+full-new");
    expect(result.current.diffFullLoaded).toBe(true);
    expect(result.current.diffPreview?.truncated).toBe(true);

    // Window focus silent refresh must NOT re-request diff with full: true when already at 2 MiB cap.
    const diffCallsBeforeFocus = diffMock.mock.calls.length;
    window.dispatchEvent(new Event("focus"));
    await new Promise((res) => setTimeout(res, 20));
    expect(diffMock.mock.calls.length).toBe(diffCallsBeforeFocus);
  });
});
