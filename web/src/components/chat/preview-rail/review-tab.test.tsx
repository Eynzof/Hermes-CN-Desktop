// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import type { HermesGitReviewBridge } from "@/lib/runtime";
import { ReviewTab } from "./review-tab";

function installReviewBridge(overrides: Partial<HermesGitReviewBridge> = {}) {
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
    revParse: vi.fn().mockResolvedValue("abc123"),
    commit: vi.fn().mockResolvedValue({ ok: true, excludedSensitiveFiles: [] }),
    commitContext: vi.fn().mockResolvedValue({
      diff: "diff --git a/src/timeout.ts b/src/timeout.ts\n+fix retry timeout",
      recent: "fix(web): tighten error copy",
    }),
    push: vi.fn().mockResolvedValue({ ok: true }),
    shipInfo: vi.fn().mockResolvedValue({
      ghReady: true,
      pr: null,
      branch: "feat/timeout-hint",
      aheadCount: 0,
      lastCommitSummary: null,
      ciChecks: null,
    }),
    createPr: vi.fn().mockResolvedValue({ url: "https://github.com/org/repo/pull/1082" }),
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

describe("ReviewTab (H284b lightweight Git panel)", () => {
  it("renders syntax-highlighted unified/split diff, hasBothZones/sensitive badges, filter, AI commit msg, and zero inline comment controls", async () => {
    const sampleDiff = [
      "diff --git a/web/src/timeout.ts b/web/src/timeout.ts",
      "@@ -1,2 +1,2 @@",
      '-export const timeoutMs = 15000;',
      '+export const timeoutMs = 20000;',
    ].join("\n");

    const bridge = installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [
          {
            path: "web/src/timeout.ts",
            added: 12,
            removed: 4,
            status: "M",
            staged: true,
            hasStaged: true,
            hasUnstaged: true,
            hasBothZones: true,
            sensitive: false,
          },
          {
            path: ".env.local",
            added: 3,
            removed: 0,
            status: "?",
            staged: false,
            hasStaged: false,
            hasUnstaged: true,
            hasBothZones: false,
            sensitive: true,
          },
        ],
        base: null,
        isRepo: true,
        sensitiveFiles: [".env.local"],
      }),
      diff: vi.fn().mockResolvedValue({
        diff: sampleDiff,
        truncated: false,
        truncationReason: null,
        totalLines: 4,
        totalBytes: sampleDiff.length,
      }),
      commit: vi.fn().mockResolvedValue({ ok: true, excludedSensitiveFiles: [".env.local"] }),
    });

    const { container } = render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active baseRef="base123" />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("review-file-row-web/src/timeout.ts")).toBeTruthy();
      expect(screen.getByTestId("review-both-zones-badge")).toBeTruthy();
      expect(screen.getByTestId("review-sensitive-badge")).toBeTruthy();
      expect(screen.getByTestId("review-sensitive-banner")).toBeTruthy();
    });

    // Syntax highlighting loads lazily and emits real token spans.
    await waitFor(() => {
      expect(container.querySelectorAll('span[data-syn="keyword"]').length).toBeGreaterThan(0);
    });

    // Zero inline code comment buttons or comment popovers (product red line).
    expect(screen.queryByRole("button", { name: /批注|评论/ })).toBeNull();

    // Switch to Split diff mode.
    fireEvent.click(screen.getByRole("tab", { name: "分栏" }));
    expect(screen.getByTestId("review-diff-split")).toBeTruthy();

    // Filter files by path.
    fireEvent.change(screen.getByTestId("review-file-filter"), { target: { value: ".env" } });
    expect(screen.queryByTestId("review-file-row-web/src/timeout.ts")).toBeNull();
    expect(screen.getByTestId("review-file-row-.env.local")).toBeTruthy();
    fireEvent.change(screen.getByTestId("review-file-filter"), { target: { value: "" } });

    // AI generate commit message via git_review_commit_context.
    fireEvent.click(screen.getByTestId("review-ai-commit-msg-btn"));
    await waitFor(() => {
      expect((screen.getByTestId("review-commit-input") as HTMLInputElement).value).not.toBe("");
    });
    expect(bridge.commitContext).toHaveBeenCalledWith({ repoPath: "/repo" });

    // Commit shows excludedSensitiveFiles in feedback banner.
    fireEvent.click(screen.getByTestId("review-commit-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("review-feedback-banner").textContent).toContain("已自动跳过 1 个敏感文件");
      expect(screen.getByTestId("review-feedback-banner").textContent).toContain(".env.local");
    });
  });

  it("shows lockfile truncation banner, expands via full: true, and hides expand button at 2 MiB hard limit", async () => {
    const diffMock = vi
      .fn()
      .mockResolvedValueOnce({
        diff: "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n@@ -1 +1 @@\n-old: 1\n+new: 2\n",
        truncated: true,
        truncationReason: "lockfile",
        totalLines: 4820,
        totalBytes: 320_000,
      })
      .mockResolvedValueOnce({
        diff: "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml\n@@ -1 +1 @@\n-old: 1\n+new: 2\n",
        truncated: true,
        truncationReason: "size",
        totalLines: 4820,
        totalBytes: 2_400_000,
      });

    installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [{ path: "pnpm-lock.yaml", added: 412, removed: 188, status: "M", staged: false }],
        base: null,
        isRepo: true,
        sensitiveFiles: [],
      }),
      diff: diffMock,
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      const banner = screen.getByTestId("review-diff-truncation-banner");
      expect(banner.textContent).toContain("锁文件已自动折叠");
      expect(banner.textContent).toContain("4820 行");
    });

    fireEvent.click(screen.getByTestId("review-expand-diff-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("review-diff-truncation-banner").textContent).toContain("已达 2 MiB 完整预览上限");
      expect(screen.queryByTestId("review-expand-diff-btn")).toBeNull();
    });
  });

  it("retains Push / PR / CI failure fix loop on a clean working tree and degrades gracefully when ghReady is false", async () => {
    const pushMock = vi.fn().mockResolvedValue({ ok: true });
    const askAgentFix = vi.fn();

    installReviewBridge({
      list: vi.fn().mockResolvedValue({ files: [], base: null, isRepo: true, sensitiveFiles: [] }),
      push: pushMock,
      shipInfo: vi.fn().mockResolvedValue({
        ghReady: false,
        ghError: "未登录 GitHub CLI，请先运行 gh auth login",
        pr: { url: "https://github.com/Eynzof/Hermes-CN-Desktop/pull/1082", state: "OPEN", number: 1082 },
        branch: "feat/timeout-hint",
        aheadCount: 1,
        lastCommitSummary: {
          sha: "a92f41c000000000",
          message: "优化请求超时提示",
          relativeTime: "刚刚",
        },
        ciChecks: {
          status: "fail",
          passed: 2,
          failed: 1,
          pending: 0,
          failedItems: [{ name: "web-test", detail: "timeout.test.ts 断言失败" }],
        },
      }),
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active onAskAgentFix={askAgentFix} />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("review-clean-state")).toBeTruthy();
      expect(screen.getByTestId("review-last-commit-card").textContent).toContain("优化请求超时提示");
      expect(screen.getByTestId("review-clean-ship-row")).toBeTruthy();
      expect(screen.getByTestId("review-ci-failed-list").textContent).toContain("web-test");
    });

    // Clicking "让 Agent 修复" emits a structured prompt with failed check details.
    fireEvent.click(screen.getByTestId("review-ci-fix-btn"));
    expect(askAgentFix).toHaveBeenCalledTimes(1);
    const prompt = askAgentFix.mock.calls[0]![0] as string;
    expect(prompt).toContain("PR #1082");
    expect(prompt).toContain("web-test");
    expect(prompt).toContain("timeout.test.ts 断言失败");

    // Push remains fully available on a clean tree with aheadCount > 0.
    fireEvent.click(screen.getByTestId("review-push-btn"));
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith({ repoPath: "/repo" }));
  });

  it("requires useConfirm before single-file revert and surfaces real error on failure", async () => {
    const revertMock = vi.fn().mockRejectedValue(new Error("权限不足，无法恢复"));
    installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [{ path: "web/src/a.ts", added: 3, removed: 1, status: "M", staged: false }],
        base: null,
        isRepo: true,
        sensitiveFiles: [],
      }),
      revert: revertMock,
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => expect(screen.getByRole("button", { name: "还原 web/src/a.ts" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "还原 web/src/a.ts" }));

    // Dialog opens via useConfirm; revert has not executed yet.
    expect(revertMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "还原" }));

    await waitFor(() => {
      expect(revertMock).toHaveBeenCalledWith({ repoPath: "/repo", filePath: "web/src/a.ts" });
      expect(screen.getByTestId("review-error-banner").textContent).toContain("权限不足，无法恢复");
    });
  });

  it("guides non-Git workspaces to file checkpoints instead of showing an error", async () => {
    const onOpenCheckpoints = vi.fn();
    installReviewBridge({
      list: vi.fn().mockResolvedValue({ files: [], base: null, isRepo: false, sensitiveFiles: [] }),
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/plain-folder" active onOpenCheckpoints={onOpenCheckpoints} />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("review-non-git-empty")).toBeTruthy();
      expect(screen.getByText("当前目录不是 Git 仓库")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("review-open-checkpoints-btn"));
    expect(onOpenCheckpoints).toHaveBeenCalledTimes(1);
  });
});
