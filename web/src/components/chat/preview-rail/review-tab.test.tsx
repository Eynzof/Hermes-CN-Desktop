// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import type { HermesGitReviewBridge } from "@/lib/runtime";
import { ReviewTab } from "./review-tab";
import { ReviewDiffView } from "./review-diff-view";
import { ReviewShipBar } from "./review-ship-bar";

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

  it("warns accurately for staged sensitive files, staged-index-only, empty-index skip, and sensitive-only changes", async () => {
    // Case (a): sensitive file is staged -> danger alert warning that commit WILL include it.
    installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [
          {
            path: ".env.production",
            added: 2,
            removed: 0,
            status: "A",
            staged: true,
            hasStaged: true,
            hasUnstaged: false,
            hasBothZones: false,
            sensitive: true,
          },
          {
            path: "src/app.ts",
            added: 4,
            removed: 1,
            status: "M",
            staged: false,
            hasStaged: false,
            hasUnstaged: true,
            hasBothZones: false,
            sensitive: false,
          },
        ],
        base: null,
        isRepo: true,
        sensitiveFiles: [".env.production"],
      }),
    });

    const first = render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      const banner = screen.getByTestId("review-sensitive-banner");
      expect(banner.getAttribute("data-tone")).toBe("danger");
      expect(banner.textContent).toContain("以下 1 个敏感文件已在暂存区，本次提交会包含它们");
      expect(banner.textContent).not.toContain("已自动跳过");
      expect(screen.getByTestId("review-staged-sensitive-badge")).toBeTruthy();
    });
    first.unmount();

    // Case (b): index non-empty (normal file staged), sensitive file unstaged.
    installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [
          {
            path: "src/app.ts",
            added: 4,
            removed: 1,
            status: "M",
            staged: true,
            hasStaged: true,
            hasUnstaged: false,
            hasBothZones: false,
            sensitive: false,
          },
          {
            path: ".env.local",
            added: 2,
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
    });

    const second = render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      const banner = screen.getByTestId("review-sensitive-banner");
      expect(banner.textContent).toContain("本次仅提交暂存区内容，以下 1 个未暂存敏感文件不会被提交");
    });
    second.unmount();

    // Case (c1): index empty, mixed sensitive + normal -> auto-skip message.
    installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [
          {
            path: "src/app.ts",
            added: 4,
            removed: 1,
            status: "M",
            staged: false,
            hasStaged: false,
            hasUnstaged: true,
            hasBothZones: false,
            sensitive: false,
          },
          {
            path: ".env.local",
            added: 2,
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
    });

    const third = render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      const banner = screen.getByTestId("review-sensitive-banner");
      expect(banner.textContent).toContain("检测到 1 个敏感文件，提交时将自动跳过");
    });
    third.unmount();

    // Case (c2): index empty, ALL dirty files are sensitive -> will not auto-stage/commit.
    installReviewBridge({
      list: vi.fn().mockResolvedValue({
        files: [
          {
            path: ".env.local",
            added: 2,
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
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      const banner = screen.getByTestId("review-sensitive-banner");
      expect(banner.textContent).toContain("不会自动暂存提交");
    });
  });

  it("transitions lastTurn to Clean Ship bar after commit and restricts revert to dirty files only", async () => {
    let committed = false;
    const listMock = vi.fn().mockImplementation(() => {
      if (!committed) {
        return Promise.resolve({
          files: [
            {
              path: "src/already-committed.ts",
              added: 3,
              removed: 0,
              status: "M",
              staged: false,
              hasStaged: false,
              hasUnstaged: false,
              hasBothZones: false,
              sensitive: false,
            },
            {
              path: "src/dirty.ts",
              added: 5,
              removed: 1,
              status: "M",
              staged: false,
              hasStaged: false,
              hasUnstaged: true,
              hasBothZones: false,
              sensitive: false,
            },
          ],
          base: "sha-turn-base",
          isRepo: true,
          sensitiveFiles: [],
        });
      }
      return Promise.resolve({
        files: [
          {
            path: "src/already-committed.ts",
            added: 3,
            removed: 0,
            status: "M",
            staged: false,
            hasStaged: false,
            hasUnstaged: false,
            hasBothZones: false,
            sensitive: false,
          },
          {
            path: "src/dirty.ts",
            added: 5,
            removed: 1,
            status: "M",
            staged: false,
            hasStaged: false,
            hasUnstaged: false,
            hasBothZones: false,
            sensitive: false,
          },
        ],
        base: "sha-turn-base",
        isRepo: true,
        sensitiveFiles: [],
      });
    });

    const shipInfoMock = vi.fn().mockImplementation(() =>
      Promise.resolve({
        ghReady: true,
        pr: null,
        branch: "feat/turn-ship",
        aheadCount: committed ? 1 : 0,
        lastCommitSummary: committed
          ? { sha: "abc1234", message: "feat: finish dirty.ts", relativeTime: "刚刚" }
          : null,
        ciChecks: null,
      }),
    );

    installReviewBridge({
      list: listMock,
      shipInfo: shipInfoMock,
      commit: vi.fn().mockImplementation(async () => {
        committed = true;
        return { ok: true, excludedSensitiveFiles: [] };
      }),
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active baseRef="sha-turn-base" />
      </ConfirmProvider>,
    );

    // Switch to lastTurn scope.
    await waitFor(() => expect(screen.getByRole("tab", { name: "本轮改动" })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "本轮改动" }));

    await waitFor(() => {
      expect(screen.getByTestId("review-file-row-src/already-committed.ts")).toBeTruthy();
      expect(screen.getByTestId("review-file-row-src/dirty.ts")).toBeTruthy();
    });

    // Only dirty file can be reverted; committed file has no revert button.
    expect(screen.queryByRole("button", { name: "还原 src/already-committed.ts" })).toBeNull();
    expect(screen.getByRole("button", { name: "还原 src/dirty.ts" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "还原全部改动" })).toBeTruthy();
    expect(screen.getByTestId("review-commit-input")).toBeTruthy();

    // Commit while on lastTurn -> must immediately switch to Clean Ship bar and hide revert buttons.
    fireEvent.change(screen.getByTestId("review-commit-input"), {
      target: { value: "feat: finish dirty.ts" },
    });
    fireEvent.click(screen.getByTestId("review-commit-btn"));

    await waitFor(() => {
      expect(screen.queryByTestId("review-commit-input")).toBeNull();
      expect(screen.getByTestId("review-clean-ship-row")).toBeTruthy();
      expect(screen.getByTestId("review-push-btn")).toBeTruthy();
      expect(screen.getByTestId("review-pr-btn")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "还原全部改动" })).toBeNull();
      expect(screen.queryByRole("button", { name: "还原 src/dirty.ts" })).toBeNull();
    });
  });

  it("retains Clean Ship Create PR button after push (aheadCount === 0, pr === null) and surfaces ghError even when ghReady is true", async () => {
    installReviewBridge({
      list: vi.fn().mockResolvedValue({ files: [], base: null, isRepo: true, sensitiveFiles: [] }),
      shipInfo: vi.fn().mockResolvedValue({
        ghReady: true,
        ghError: "gh pr view 查询超时",
        pr: null,
        branch: "feat/pushed-no-pr",
        aheadCount: 0,
        lastCommitSummary: { sha: "deadbeef", message: "chore: ready for pr", relativeTime: "刚刚" },
        ciChecks: null,
      }),
    });

    render(
      <ConfirmProvider>
        <ReviewTab workspaceRoot="/repo" active />
      </ConfirmProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("review-clean-ship-row")).toBeTruthy();
      const prBtn = screen.getByTestId("review-pr-btn") as HTMLButtonElement;
      expect(prBtn.disabled).toBe(false);
      expect(prBtn.textContent).toContain("创建 PR");
      expect(screen.getByTestId("review-gh-error").textContent).toContain("gh pr view 查询超时");
    });
  });

  it("does not flash previous file highlighted tokens on the first render frame when switching files", async () => {
    const fileA = {
      path: "src/first.ts",
      added: 1,
      removed: 0,
      status: "M",
      staged: false,
    };
    const diffA = {
      diff: "@@ -1 +1 @@\n-const alphaOld = 1;\n+const alphaNew = 2;\n",
      truncated: false,
      truncationReason: null,
      totalLines: 3,
      totalBytes: 56,
    };
    const fileB = {
      path: "scripts/second.sql",
      added: 1,
      removed: 0,
      status: "M",
      staged: false,
    };
    const diffB = {
      diff: "@@ -1 +1 @@\n-SELECT old_col FROM tbl;\n+SELECT new_col FROM tbl;\n",
      truncated: false,
      truncationReason: null,
      totalLines: 3,
      totalBytes: 62,
    };

    const { rerender } = render(
      <ReviewDiffView
        file={fileA}
        diffPreview={diffA}
        loading={false}
        diffMode="unified"
        diffFullLoaded={false}
        onChangeDiffMode={vi.fn()}
        onLoadFullDiff={vi.fn()}
      />,
    );

    // Wait for fileA's TS highlight to settle.
    await waitFor(() => {
      expect(screen.getByTestId("review-diff-unified").textContent).toContain("alphaNew");
    });

    // Rerender synchronously to fileB (SQL grammar not yet loaded -> async) and check immediately!
    rerender(
      <ReviewDiffView
        file={fileB}
        diffPreview={diffB}
        loading={false}
        diffMode="unified"
        diffFullLoaded={false}
        onChangeDiffMode={vi.fn()}
        onLoadFullDiff={vi.fn()}
      />,
    );

    const textOnFirstFrame = screen.getByTestId("review-diff-unified").textContent ?? "";
    expect(textOnFirstFrame).toContain("SELECT new_col FROM tbl;");
    expect(textOnFirstFrame).not.toContain("alphaNew");
    expect(textOnFirstFrame).not.toContain("alphaOld");
  });

  it("RC1-P1-02: wraps long split diff lines without overflow:hidden hard clipping and preserves syntax + empty cells", async () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/chat/preview-rail/review-diff-view.module.css"),
      "utf8",
    );
    const splitCodeMatch = css.match(/^\.splitCode\s*\{([^}]*)\}/ms);
    expect(splitCodeMatch).not.toBeNull();
    expect(splitCodeMatch![1]).toMatch(/white-space:\s*pre-wrap;/);
    expect(splitCodeMatch![1]).toMatch(/overflow-wrap:\s*anywhere;/);
    expect(splitCodeMatch![1]).toMatch(/word-break:\s*break-word;/);
    expect(splitCodeMatch![1]).not.toMatch(/overflow:\s*hidden/);
    expect(css).not.toMatch(/\.splitTable\s*\{[^}]*min-width:\s*560px/s);

    const longUrl = "https://example.com/very/long/unbroken/endpoint/segment/for/split/diff/wrapping/verification/1234567890abcdef";
    const diff = {
      diff: [
        "@@ -1,2 +1,3 @@",
        `-export const endpoint = "${longUrl}/v1";`,
        `+export const endpoint = "${longUrl}/v2";`,
        `+export const extraAddedLine = "aligned with empty left cell";`,
      ].join("\n"),
      truncated: false,
      truncationReason: null,
      totalLines: 4,
      totalBytes: 260,
    };
    const { container } = render(
      <ReviewDiffView
        file={{ path: "src/config.ts", added: 2, removed: 1, status: "M", staged: false }}
        diffPreview={diff}
        loading={false}
        diffMode="split"
        diffFullLoaded={false}
        onChangeDiffMode={vi.fn()}
        onLoadFullDiff={vi.fn()}
      />,
    );

    const split = screen.getByTestId("review-diff-split");
    expect(split.textContent).toContain(`${longUrl}/v1`);
    expect(split.textContent).toContain(`${longUrl}/v2`);
    expect(container.querySelectorAll('[data-kind="empty"]').length).toBe(1);
    await waitFor(() => {
      expect(container.querySelectorAll('span[data-syn="keyword"]').length).toBeGreaterThan(0);
    });
  });

  it("RC1-P2-03: shows ⌘Enter on macOS and Ctrl+Enter on Windows in ReviewShipBar commit placeholder", () => {
    const platformDesc = Object.getOwnPropertyDescriptor(navigator, "platform");
    const uaDesc = Object.getOwnPropertyDescriptor(navigator, "userAgent");
    const setHost = (platform: string, userAgent: string) => {
      Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
      Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
    };
    const shipProps = {
      hasChangesToCommit: true,
      files: [],
      sensitiveFiles: [],
      shipInfo: {
        ghReady: true,
        pr: null,
        branch: "main",
        aheadCount: 0,
        lastCommitSummary: null,
        ciChecks: null,
      },
      busy: false,
      generatingCommitMsg: false,
      message: "",
      commitDefault: "commit" as const,
      onMessageChange: vi.fn(),
      onGenerateCommitMsg: vi.fn(),
      onCommit: vi.fn(),
      onSetCommitDefault: vi.fn(),
      onPush: vi.fn(),
      onPr: vi.fn(),
    };

    try {
      setHost("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
      const macView = render(<ReviewShipBar {...shipProps} />);
      expect(screen.getByTestId("review-commit-input").getAttribute("placeholder")).toBe(
        "输入提交说明（⌘Enter 提交）",
      );
      macView.unmount();

      setHost("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
      const winView = render(<ReviewShipBar {...shipProps} />);
      const placeholder = screen.getByTestId("review-commit-input").getAttribute("placeholder") ?? "";
      expect(placeholder).toBe("输入提交说明（Ctrl+Enter 提交）");
      expect(placeholder).not.toContain("⌘");
      winView.unmount();
    } finally {
      if (platformDesc) Object.defineProperty(navigator, "platform", platformDesc);
      if (uaDesc) Object.defineProperty(navigator, "userAgent", uaDesc);
    }
  });
});
