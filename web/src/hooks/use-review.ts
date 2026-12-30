// Lightweight Git review pane state machine (H284a / H284b).
// Reads are sequence-guarded so stale responses after a repo or scope switch
// are discarded; mutations surface real backend errors and resync state.

import { useCallback, useEffect, useRef, useState } from "react";
import { useSetAtom } from "jotai";
import type {
  ReviewDiffPreview,
  ReviewDiffResult,
  ReviewFile,
  ReviewScope,
  ReviewShipInfo,
} from "@/lib/runtime";
import { buildSuggestedCommitMessage } from "@/lib/review-commit-message";
import { reviewRefreshRevisionAtom } from "@/stores/review-rail";

export type ReviewTreeMode = "list" | "tree";
export type ReviewDiffMode = "unified" | "split";
export type CommitAction = "commit" | "commitPush";

export interface ReviewFeedback {
  tone: "success" | "warning" | "info";
  text: string;
  items?: string[];
}

export interface UseReviewOptions {
  initialScope?: ReviewScope;
  baseRef?: string | null;
  /** Incrementing nonce (e.g. after a conversation turn settles) triggers a silent refresh. */
  refreshTrigger?: number;
}

const TREE_MODE_KEY = "hermes-cn.review.treeMode";
const DIFF_MODE_KEY = "hermes-cn.review.diffMode";
const COMMIT_DEFAULT_KEY = "hermes-cn.review.commitDefault";

function readStored<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const value = localStorage.getItem(key);
    return value && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Persistence is best-effort; private-mode storage failures are non-fatal.
  }
}

const EMPTY_SHIP: ReviewShipInfo = {
  ghReady: false,
  pr: null,
  branch: null,
  aheadCount: 0,
  lastCommitSummary: null,
  ciChecks: null,
};

function normalizeFile(file: ReviewFile, scope: ReviewScope): ReviewFile {
  const hasExplicitZones =
    file.hasStaged !== undefined || file.hasUnstaged !== undefined;
  const hasStaged = hasExplicitZones
    ? Boolean(file.hasStaged)
    : scope !== "branch" && Boolean(file.staged);
  const hasUnstaged = hasExplicitZones
    ? Boolean(file.hasUnstaged)
    : scope !== "branch" && !file.staged;
  const hasBothZones = file.hasBothZones ?? (hasStaged && hasUnstaged);
  return {
    ...file,
    staged: hasStaged,
    hasStaged,
    hasUnstaged,
    hasBothZones,
    sensitive: file.sensitive ?? false,
  };
}

function normalizeShipInfo(info: ReviewShipInfo | null | undefined): ReviewShipInfo {
  if (!info) return EMPTY_SHIP;
  return {
    ghReady: Boolean(info.ghReady),
    ghError: info.ghError,
    pr: info.pr ?? null,
    branch: info.branch ?? null,
    aheadCount: typeof info.aheadCount === "number" ? info.aheadCount : 0,
    lastCommitSummary: info.lastCommitSummary ?? null,
    ciChecks: info.ciChecks ?? null,
  };
}

function countDiffLines(text: string): number {
  if (!text) return 0;
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return text.endsWith("\n") ? count : count + 1;
}

export function normalizeDiffResult(result: ReviewDiffResult): ReviewDiffPreview {
  if (typeof result === "string") {
    return {
      diff: result,
      truncated: false,
      truncationReason: null,
      totalLines: countDiffLines(result),
      totalBytes: new TextEncoder().encode(result).length,
    };
  }
  return {
    diff: result.diff ?? "",
    truncated: Boolean(result.truncated),
    truncationReason: result.truncationReason ?? null,
    totalLines: typeof result.totalLines === "number" ? result.totalLines : countDiffLines(result.diff ?? ""),
    totalBytes: typeof result.totalBytes === "number" ? result.totalBytes : (result.diff ?? "").length,
  };
}

export interface UseReview {
  scope: ReviewScope;
  baseRef: string | null;
  listBase: string | null;
  files: ReviewFile[];
  sensitiveFiles: string[];
  loading: boolean;
  /** The desktop git bridge is available (false in pure-browser web mode). */
  hasBridge: boolean;
  /** Backend verdict: the workspace root is inside a git work tree. */
  isRepo: boolean;
  selectedPath: string | null;
  selectedFile: ReviewFile | undefined;
  diff: string | null;
  diffPreview: ReviewDiffPreview | null;
  diffLoading: boolean;
  /** True after the user requested `full: true` for the current file. */
  diffFullLoaded: boolean;
  shipInfo: ReviewShipInfo;
  shipBusy: boolean;
  generatingCommitMsg: boolean;
  commitMessage: string;
  actionError: string | null;
  actionFeedback: ReviewFeedback | null;
  treeMode: ReviewTreeMode;
  diffMode: ReviewDiffMode;
  commitDefault: CommitAction;
  setCommitMessage: (value: string) => void;
  setScope: (scope: ReviewScope, preferredPath?: string | null) => void;
  refresh: () => void;
  selectFile: (file: ReviewFile) => void;
  loadFullDiff: () => Promise<void>;
  clearSelection: () => void;
  stageAll: () => void;
  revertAll: () => Promise<boolean>;
  stage: (path: string) => void;
  unstage: (path: string) => void;
  revert: (path: string) => Promise<boolean>;
  commit: (message: string, push: boolean) => Promise<boolean>;
  push: () => Promise<boolean>;
  generateCommitMessage: () => Promise<string | null>;
  createOrOpenPr: () => Promise<void>;
  dismissError: () => void;
  dismissFeedback: () => void;
  setTreeMode: (mode: ReviewTreeMode) => void;
  setDiffMode: (mode: ReviewDiffMode) => void;
  setCommitDefault: (action: CommitAction) => void;
}

export function useReview(
  workspaceRoot: string,
  active: boolean,
  options: UseReviewOptions = {},
): UseReview {
  const cwd = workspaceRoot?.trim() ?? "";
  const baseRef = options.baseRef ?? null;
  const refreshTrigger = options.refreshTrigger ?? 0;
  const bridge = typeof window !== "undefined" ? window.hermesDesktop?.git?.review : undefined;
  const bumpGlobalRevision = useSetAtom(reviewRefreshRevisionAtom);

  const [scope, setScopeState] = useState<ReviewScope>(options.initialScope ?? "uncommitted");
  const [listBase, setListBase] = useState<string | null>(null);
  const [files, setFiles] = useState<ReviewFile[]>([]);
  const [sensitiveFiles, setSensitiveFiles] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [isRepo, setIsRepo] = useState(true);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffPreview, setDiffPreview] = useState<ReviewDiffPreview | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffFullLoaded, setDiffFullLoaded] = useState(false);
  const [shipInfo, setShipInfo] = useState<ReviewShipInfo>(EMPTY_SHIP);
  const [shipBusy, setShipBusy] = useState(false);
  const [generatingCommitMsg, setGeneratingCommitMsg] = useState(false);
  const [commitMessage, setCommitMessage] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<ReviewFeedback | null>(null);
  const [treeMode, setTreeModeState] = useState<ReviewTreeMode>(() =>
    readStored(TREE_MODE_KEY, "list", ["tree", "list"]),
  );
  const [diffMode, setDiffModeState] = useState<ReviewDiffMode>(() =>
    readStored(DIFF_MODE_KEY, "unified", ["unified", "split"]),
  );
  const [commitDefault, setCommitDefaultState] = useState<CommitAction>(() =>
    readStored(COMMIT_DEFAULT_KEY, "commit", ["commit", "commitPush"]),
  );

  // Repo generation guard: invalidates stale async reads and mutations when `cwd` switches.
  const cwdRef = useRef(cwd);
  const repoGenRef = useRef(0);
  if (cwdRef.current !== cwd) {
    cwdRef.current = cwd;
    repoGenRef.current += 1;
  }
  const isCurrentRepo = useCallback(
    (targetCwd: string, gen: number) =>
      cwdRef.current === targetCwd && repoGenRef.current === gen,
    [],
  );

  const effectiveScope: ReviewScope = scope === "lastTurn" && !baseRef ? "uncommitted" : scope;

  const refreshSeq = useRef(0);
  const diffSeq = useRef(0);
  const shipSeq = useRef(0);
  const selectedRef = useRef<string | null>(null);
  selectedRef.current = selectedPath;
  const pendingSelectPathRef = useRef<string | null>(null);
  const diffFullLoadedRef = useRef(false);
  diffFullLoadedRef.current = diffFullLoaded;
  const diffHitHardLimitRef = useRef(false);
  diffHitHardLimitRef.current = diffFullLoaded && Boolean(diffPreview?.truncated);

  const fetchDiff = useCallback(
    async (file: ReviewFile, full: boolean, silent = false): Promise<void> => {
      const targetCwd = cwd;
      const gen = repoGenRef.current;
      const seq = (diffSeq.current += 1);
      if (!bridge || !targetCwd) {
        if (isCurrentRepo(targetCwd, gen)) {
          setDiffPreview(null);
          setDiffFullLoaded(false);
          diffHitHardLimitRef.current = false;
        }
        return;
      }
      if (effectiveScope === "lastTurn" && !baseRef) {
        if (isCurrentRepo(targetCwd, gen)) {
          setDiffPreview(null);
          setDiffFullLoaded(false);
          diffHitHardLimitRef.current = false;
        }
        return;
      }
      if (!silent) setDiffLoading(true);
      try {
        const raw = await bridge.diff({
          repoPath: targetCwd,
          filePath: file.path,
          scope: effectiveScope,
          baseRef: effectiveScope === "lastTurn" ? baseRef : null,
          staged: file.staged,
          full,
        });
        if (!isCurrentRepo(targetCwd, gen) || seq !== diffSeq.current || selectedRef.current !== file.path) {
          return;
        }
        const preview = normalizeDiffResult(raw);
        setDiffPreview(preview);
        setDiffFullLoaded(full);
        diffHitHardLimitRef.current = full && preview.truncated;
      } catch (err) {
        if (!isCurrentRepo(targetCwd, gen) || seq !== diffSeq.current || selectedRef.current !== file.path) {
          return;
        }
        if (full) {
          // Preserve existing preview and keep diffFullLoaded false so the user can retry.
          setActionError(`加载完整补丁失败：${err instanceof Error ? err.message : String(err)}`);
        } else if (!silent) {
          setDiffPreview(normalizeDiffResult(""));
          setDiffFullLoaded(false);
          diffHitHardLimitRef.current = false;
        }
      } finally {
        if (isCurrentRepo(targetCwd, gen) && seq === diffSeq.current && selectedRef.current === file.path) {
          setDiffLoading(false);
        }
      }
    },
    [baseRef, bridge, cwd, effectiveScope, isCurrentRepo],
  );

  const selectFile = useCallback(
    (file: ReviewFile): void => {
      selectedRef.current = file.path;
      setSelectedPath(file.path);
      setDiffFullLoaded(false);
      diffHitHardLimitRef.current = false;
      void fetchDiff(file, false, false);
    },
    [fetchDiff],
  );

  const refresh = useCallback(
    async (opts?: { silent?: boolean }): Promise<ReviewFile[]> => {
      const targetCwd = cwd;
      const gen = repoGenRef.current;
      const seq = (refreshSeq.current += 1);
      const silent = opts?.silent ?? false;

      if (!active || !targetCwd || !bridge) {
        if (isCurrentRepo(targetCwd, gen)) {
          setFiles([]);
          setSensitiveFiles([]);
          setListBase(null);
          setIsRepo(true);
          if (seq === refreshSeq.current) setLoading(false);
        }
        return [];
      }

      if (!silent) setLoading(true);
      try {
        const effectiveBase = effectiveScope === "lastTurn" ? baseRef : null;
        if (effectiveScope === "lastTurn" && !effectiveBase) {
          // Verify whether the directory is still a git repo even when no turn baseRef exists.
          const probe = await bridge.list({ repoPath: targetCwd, scope: "uncommitted", baseRef: null });
          if (!isCurrentRepo(targetCwd, gen) || seq !== refreshSeq.current) return [];
          setIsRepo(probe.isRepo);
          setFiles([]);
          setSensitiveFiles([]);
          setListBase(null);
          setSelectedPath(null);
          setDiffPreview(null);
          setDiffFullLoaded(false);
          diffHitHardLimitRef.current = false;
          return [];
        }

        const result = await bridge.list({
          repoPath: targetCwd,
          scope: effectiveScope,
          baseRef: effectiveBase,
        });
        if (!isCurrentRepo(targetCwd, gen) || seq !== refreshSeq.current) return [];

        const normalized = result.files.map((file) => normalizeFile(file, effectiveScope));
        const nextSensitive =
          result.sensitiveFiles ?? normalized.filter((f) => f.sensitive).map((f) => f.path);

        setFiles(normalized);
        setSensitiveFiles(nextSensitive);
        setListBase(result.base ?? null);
        setIsRepo(result.isRepo);

        const preferred = pendingSelectPathRef.current;
        pendingSelectPathRef.current = null;

        const currentSelected = selectedRef.current;
        const target =
          (preferred ? normalized.find((f) => f.path === preferred) : undefined) ??
          (currentSelected ? normalized.find((f) => f.path === currentSelected) : undefined) ??
          normalized[0];

        if (target) {
          const changedFile = target.path !== currentSelected;
          selectedRef.current = target.path;
          setSelectedPath(target.path);
          if (changedFile) {
            setDiffFullLoaded(false);
            diffHitHardLimitRef.current = false;
            void fetchDiff(target, false, silent);
          } else if (!(silent && diffHitHardLimitRef.current)) {
            void fetchDiff(target, diffFullLoadedRef.current, true);
          }
        } else {
          selectedRef.current = null;
          setSelectedPath(null);
          setDiffPreview(null);
          setDiffFullLoaded(false);
          diffHitHardLimitRef.current = false;
        }

        return normalized;
      } catch {
        if (isCurrentRepo(targetCwd, gen) && seq === refreshSeq.current && !silent) {
          setFiles([]);
          setSensitiveFiles([]);
        }
        return [];
      } finally {
        if (isCurrentRepo(targetCwd, gen) && seq === refreshSeq.current) setLoading(false);
      }
    },
    [active, baseRef, bridge, cwd, effectiveScope, fetchDiff, isCurrentRepo],
  );

  // Always fetch shipInfo when active (even when `files` is empty) so aheadCount,
  // lastCommitSummary, PR link, and CI checks stay visible on clean working trees.
  const refreshShip = useCallback(async (): Promise<void> => {
    const targetCwd = cwd;
    const gen = repoGenRef.current;
    const seq = (shipSeq.current += 1);
    if (!active || !targetCwd || !bridge) {
      if (isCurrentRepo(targetCwd, gen)) setShipInfo(EMPTY_SHIP);
      return;
    }
    try {
      const info = await bridge.shipInfo({ repoPath: targetCwd });
      if (isCurrentRepo(targetCwd, gen) && seq === shipSeq.current) {
        setShipInfo(normalizeShipInfo(info));
      }
    } catch {
      if (isCurrentRepo(targetCwd, gen) && seq === shipSeq.current) setShipInfo(EMPTY_SHIP);
    }
  }, [active, bridge, cwd, isCurrentRepo]);

  const setScope = useCallback((nextScope: ReviewScope, preferredPath?: string | null) => {
    if (preferredPath !== undefined) {
      pendingSelectPathRef.current = preferredPath;
    }
    setActionError(null);
    setScopeState((prev) => {
      if (prev === nextScope && preferredPath) {
        const match = files.find((f) => f.path === preferredPath);
        if (match) {
          pendingSelectPathRef.current = null;
          selectFile(match);
        }
      }
      return nextScope;
    });
  }, [files, selectFile]);

  const loadFullDiff = useCallback(async (): Promise<void> => {
    const current = files.find((f) => f.path === selectedRef.current);
    if (!current || diffFullLoaded) return;
    await fetchDiff(current, true, false);
  }, [diffFullLoaded, fetchDiff, files]);

  const clearSelection = useCallback(() => {
    selectedRef.current = null;
    setSelectedPath(null);
    setDiffPreview(null);
    setDiffLoading(false);
    setDiffFullLoaded(false);
    diffHitHardLimitRef.current = false;
  }, []);

  const afterMutation = useCallback(
    async (targetCwd: string, gen: number) => {
      if (!isCurrentRepo(targetCwd, gen)) return;
      bumpGlobalRevision((n) => n + 1);
      await Promise.all([refresh({ silent: true }), refreshShip()]);
    },
    [bumpGlobalRevision, isCurrentRepo, refresh, refreshShip],
  );

  const runSimpleMutation = useCallback(
    (label: string, fn: (targetCwd: string, gen: number) => Promise<void>) => {
      const targetCwd = cwd;
      const gen = repoGenRef.current;
      setActionError(null);
      setActionFeedback(null);
      void fn(targetCwd, gen).catch((err) => {
        if (!isCurrentRepo(targetCwd, gen)) return;
        setActionError(`${label}失败：${err instanceof Error ? err.message : String(err)}`);
      });
    },
    [cwd, isCurrentRepo],
  );

  const stageAll = useCallback(() => {
    if (!bridge || !cwd) return;
    runSimpleMutation("暂存全部", async (targetCwd, gen) => {
      await bridge.stage({ repoPath: targetCwd, filePath: null });
      await afterMutation(targetCwd, gen);
    });
  }, [afterMutation, bridge, cwd, runSimpleMutation]);

  const stage = useCallback(
    (path: string) => {
      if (!bridge || !cwd) return;
      runSimpleMutation("暂存", async (targetCwd, gen) => {
        await bridge.stage({ repoPath: targetCwd, filePath: path });
        await afterMutation(targetCwd, gen);
      });
    },
    [afterMutation, bridge, cwd, runSimpleMutation],
  );

  const unstage = useCallback(
    (path: string) => {
      if (!bridge || !cwd) return;
      runSimpleMutation("取消暂存", async (targetCwd, gen) => {
        await bridge.unstage({ repoPath: targetCwd, filePath: path });
        await afterMutation(targetCwd, gen);
      });
    },
    [afterMutation, bridge, cwd, runSimpleMutation],
  );

  // Per contract: revert failures MUST display the real error AND refresh the list.
  const runRevert = useCallback(
    async (filePath: string | null): Promise<boolean> => {
      const targetCwd = cwd;
      const gen = repoGenRef.current;
      if (!bridge || !targetCwd) return false;
      setActionError(null);
      setActionFeedback(null);
      try {
        await bridge.revert({ repoPath: targetCwd, filePath });
        if (!isCurrentRepo(targetCwd, gen)) return false;
        await afterMutation(targetCwd, gen);
        if (!isCurrentRepo(targetCwd, gen)) return false;
        setActionFeedback({
          tone: "success",
          text: filePath ? `已还原 ${filePath}` : "已还原当前目录改动",
        });
        return true;
      } catch (err) {
        if (!isCurrentRepo(targetCwd, gen)) return false;
        const label = filePath ? "还原" : "还原全部";
        setActionError(`${label}失败：${err instanceof Error ? err.message : String(err)}`);
        await refresh({ silent: true });
        return false;
      }
    },
    [afterMutation, bridge, cwd, isCurrentRepo, refresh],
  );

  const revert = useCallback((path: string) => runRevert(path), [runRevert]);
  const revertAll = useCallback(() => runRevert(null), [runRevert]);

  const commit = useCallback(
    async (message: string, push: boolean): Promise<boolean> => {
      const targetCwd = cwd;
      const gen = repoGenRef.current;
      if (!bridge || !targetCwd || !message.trim() || shipBusy) return false;
      setActionError(null);
      setActionFeedback(null);
      setShipBusy(true);
      try {
        const result = await bridge.commit({ repoPath: targetCwd, message: message.trim(), push });
        if (!isCurrentRepo(targetCwd, gen)) return false;
        setCommitMessage("");
        const skipped = result.excludedSensitiveFiles ?? [];
        if (skipped.length > 0) {
          setActionFeedback({
            tone: "warning",
            text: push
              ? `已提交并推送，已自动跳过 ${skipped.length} 个敏感文件：`
              : `已提交，已自动跳过 ${skipped.length} 个敏感文件：`,
            items: skipped,
          });
        } else {
          setActionFeedback({
            tone: "success",
            text: push ? "已提交并推送到远端" : "已提交到本地分支",
          });
        }
        await afterMutation(targetCwd, gen);
        return true;
      } catch (err) {
        if (!isCurrentRepo(targetCwd, gen)) return false;
        setActionError(`提交失败：${err instanceof Error ? err.message : String(err)}`);
        await refresh({ silent: true });
        return false;
      } finally {
        if (isCurrentRepo(targetCwd, gen)) setShipBusy(false);
      }
    },
    [afterMutation, bridge, cwd, isCurrentRepo, refresh, shipBusy],
  );

  const push = useCallback(async (): Promise<boolean> => {
    const targetCwd = cwd;
    const gen = repoGenRef.current;
    if (!bridge || !targetCwd || shipBusy) return false;
    setActionError(null);
    setActionFeedback(null);
    setShipBusy(true);
    try {
      await bridge.push({ repoPath: targetCwd });
      if (!isCurrentRepo(targetCwd, gen)) return false;
      setActionFeedback({ tone: "success", text: "已推送到远端" });
      await afterMutation(targetCwd, gen);
      return true;
    } catch (err) {
      if (!isCurrentRepo(targetCwd, gen)) return false;
      setActionError(`推送失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    } finally {
      if (isCurrentRepo(targetCwd, gen)) setShipBusy(false);
    }
  }, [afterMutation, bridge, cwd, isCurrentRepo, shipBusy]);

  const generateCommitMessage = useCallback(async (): Promise<string | null> => {
    const targetCwd = cwd;
    const gen = repoGenRef.current;
    if (!bridge || !targetCwd || generatingCommitMsg) return null;
    setActionError(null);
    setGeneratingCommitMsg(true);
    try {
      const ctx = await bridge.commitContext({ repoPath: targetCwd });
      if (!isCurrentRepo(targetCwd, gen)) return null;
      const suggested = buildSuggestedCommitMessage(ctx, files);
      if (!suggested) {
        setActionFeedback({ tone: "info", text: "暂无可生成说明的非敏感改动" });
        return null;
      }
      return suggested;
    } catch (err) {
      if (!isCurrentRepo(targetCwd, gen)) return null;
      setActionError(`生成提交说明失败：${err instanceof Error ? err.message : String(err)}`);
      return null;
    } finally {
      if (isCurrentRepo(targetCwd, gen)) setGeneratingCommitMsg(false);
    }
  }, [bridge, cwd, files, generatingCommitMsg, isCurrentRepo]);

  const createOrOpenPr = useCallback(async (): Promise<void> => {
    const targetCwd = cwd;
    const gen = repoGenRef.current;
    if (!bridge || !targetCwd || shipBusy) return;
    const existing = shipInfo.pr;
    if (existing?.url) {
      void window.hermesDesktop?.openExternalUrl?.({ url: existing.url });
      return;
    }
    setActionError(null);
    setActionFeedback(null);
    setShipBusy(true);
    try {
      const { url } = await bridge.createPr({ repoPath: targetCwd });
      if (!isCurrentRepo(targetCwd, gen)) return;
      if (url) void window.hermesDesktop?.openExternalUrl?.({ url });
      setActionFeedback({ tone: "success", text: "已创建 PR" });
      await afterMutation(targetCwd, gen);
    } catch (err) {
      if (!isCurrentRepo(targetCwd, gen)) return;
      setActionError(`创建 PR 失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (isCurrentRepo(targetCwd, gen)) setShipBusy(false);
    }
  }, [afterMutation, bridge, cwd, isCurrentRepo, shipBusy, shipInfo.pr]);

  const setTreeMode = useCallback((mode: ReviewTreeMode) => {
    setTreeModeState(mode);
    writeStored(TREE_MODE_KEY, mode);
  }, []);

  const setDiffMode = useCallback((mode: ReviewDiffMode) => {
    setDiffModeState(mode);
    writeStored(DIFF_MODE_KEY, mode);
  }, []);

  const setCommitDefault = useCallback((action: CommitAction) => {
    setCommitDefaultState(action);
    writeStored(COMMIT_DEFAULT_KEY, action);
  }, []);

  const dismissError = useCallback(() => setActionError(null), []);
  const dismissFeedback = useCallback(() => setActionFeedback(null), []);

  // Repo switched -> invalidate all stale sequences and reset repo-scoped state immediately.
  useEffect(() => {
    refreshSeq.current += 1;
    diffSeq.current += 1;
    shipSeq.current += 1;
    pendingSelectPathRef.current = null;
    clearSelection();
    setFiles([]);
    setSensitiveFiles([]);
    setListBase(null);
    setIsRepo(true);
    setLoading(false);
    setShipInfo(EMPTY_SHIP);
    setShipBusy(false);
    setGeneratingCommitMsg(false);
    setCommitMessage("");
    setActionError(null);
    setActionFeedback(null);
  }, [cwd, clearSelection]);

  // Fall back to uncommitted when switching to a session that has no turn baseline.
  useEffect(() => {
    if (scope === "lastTurn" && !baseRef) {
      setScopeState("uncommitted");
    }
  }, [baseRef, scope]);

  // Initial load & reload on active / scope / repo / baseRef change.
  useEffect(() => {
    if (!active) return;
    void refresh();
    void refreshShip();
  }, [active, refresh, refreshShip]);

  // Silent auto-refresh when a conversation turn completes.
  const prevTriggerRef = useRef(refreshTrigger);
  useEffect(() => {
    if (prevTriggerRef.current === refreshTrigger) return;
    prevTriggerRef.current = refreshTrigger;
    if (!active) return;
    void refresh({ silent: true });
    void refreshShip();
  }, [active, refresh, refreshShip, refreshTrigger]);

  // Silent auto-refresh when the window regains focus or becomes visible again.
  useEffect(() => {
    if (!active) return;
    const onSilentSync = () => {
      void refresh({ silent: true });
      void refreshShip();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") onSilentSync();
    };
    window.addEventListener("focus", onSilentSync);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onSilentSync);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, refresh, refreshShip]);

  const selectedFile = files.find((f) => f.path === selectedPath);

  return {
    scope: effectiveScope,
    baseRef,
    listBase,
    files,
    sensitiveFiles,
    loading,
    hasBridge: Boolean(bridge),
    isRepo,
    selectedPath,
    selectedFile,
    diff: diffPreview?.diff ?? null,
    diffPreview,
    diffLoading,
    diffFullLoaded,
    shipInfo,
    shipBusy,
    generatingCommitMsg,
    commitMessage,
    actionError,
    actionFeedback,
    treeMode,
    diffMode,
    commitDefault,
    setCommitMessage,
    setScope,
    refresh: () => {
      void refresh();
      void refreshShip();
    },
    selectFile,
    loadFullDiff,
    clearSelection,
    stageAll,
    revertAll,
    stage,
    unstage,
    revert,
    commit,
    push,
    generateCommitMessage,
    createOrOpenPr,
    dismissError,
    dismissFeedback,
    setTreeMode,
    setDiffMode,
    setCommitDefault,
  };
}
