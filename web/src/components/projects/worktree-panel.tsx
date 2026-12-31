import { isImeComposingKeyboardEvent } from "@/lib/shortcut-keys";
import { useState } from "react";
import {
  AiGitBranchIcon,
  ChatDeleteIcon,
  CtrlCloseIcon,
  CtrlPlusIcon,
  ImRefreshIcon,
  NavExternalIcon,
  NavNewChatIcon,
  SysLockIcon,
} from "@hermes/icons";
import type { GitBranch, Worktree } from "@/lib/runtime";
import { LoadingIndicator } from "@hermes/shared-ui";
import { useWorktrees } from "@/hooks/use-worktrees";
import { useConfirm } from "@/lib/use-confirm";
import { shortenPath } from "@/lib/paths";
import s from "./worktree-panel.module.css";

interface WorktreePanelProps {
  /** The project's directory — treated as the repo root. */
  repoPath: string;
  onNewChat: (path: string) => void;
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

function openInFinder(path: string): void {
  void window.hermesDesktop?.openWorkspacePath?.({ path });
}

// Backend-authoritative git worktree integration for a project (issue #327):
// the repo's live worktrees + branch list, with create / remove / switch /
// checkout, mirroring the upstream desktop "Start work" flow.
export function WorktreePanel({ repoPath, onNewChat }: WorktreePanelProps) {
  const wt = useWorktrees(repoPath);
  const [newName, setNewName] = useState("");
  const { confirm } = useConfirm();

  // The git bridge only exists in the desktop shell; hide the panel in the browser.
  if (typeof window === "undefined" || !window.hermesDesktop?.git) {
    return null;
  }

  const submitCreate = () => {
    const name = newName.trim();
    if (!name || wt.busy) return;
    void wt.addWorktree(name).then((ok) => {
      if (ok) setNewName("");
    });
  };

  const onRemove = async (tree: Worktree) => {
    if (tree.isMain) return;
    const confirmed = await confirm({
      title: "删除工作树",
      body: `确定删除工作树「${basename(tree.path)}」吗？会删除这个工作树的文件夹，但保留它的分支。`,
      confirmLabel: "删除",
      danger: true,
    });
    if (confirmed) void wt.removeWorktree(tree.path);
  };

  // Branches that aren't checked out anywhere can be turned into a worktree.
  const checkoutable = wt.branches.filter((b) => !b.checkedOut);

  return (
    <section className={s.panel}>
      <div className={s.head}>
        <h2 className={s.title}>
          <AiGitBranchIcon size={16} aria-hidden /> Git 工作树
        </h2>
        {wt.status?.branch ? (
          <span className={s.branchChip} title="当前分支">
            {wt.status.branch}
          </span>
        ) : wt.status?.detached ? (
          <span className={s.branchChip} data-tone="muted">
            游离 HEAD
          </span>
        ) : null}
        {wt.status ? <RepoStatusSummary status={wt.status} /> : null}
        <button
          type="button"
          className={s.iconBtn}
          onClick={wt.refresh}
          title="刷新"
          aria-label="刷新工作树"
        >
          {wt.loading ? <LoadingIndicator size="xs" /> : <ImRefreshIcon size={12} aria-hidden />}
        </button>
      </div>

      {wt.error ? (
        <div className={s.error} role="alert">
          <span>{wt.error}</span>
          <button type="button" className={s.errorClose} onClick={wt.dismissError} aria-label="关闭">
            <CtrlCloseIcon size={12} aria-hidden />
          </button>
        </div>
      ) : null}

      {!wt.isRepo && !wt.loading ? (
        <p className={s.hint}>
          这个文件夹还不是 Git 仓库。新建工作树时，会自动初始化仓库并创建一个空的初始提交。
        </p>
      ) : null}

      {wt.worktrees.length > 0 ? (
        <ul className={s.list}>
          {wt.worktrees.map((tree) => (
            <li key={tree.path} className={s.row}>
              <span className={s.rowMain}>
                <span className={s.rowBranch}>
                  {tree.branch ?? (tree.detached ? "游离 HEAD" : "—")}
                  {tree.isMain ? <span className={s.badge}>主</span> : null}
                  {tree.locked ? (
                    <span className={s.badge} data-tone="muted" title="已锁定">
                      <SysLockIcon size={12} aria-hidden />
                    </span>
                  ) : null}
                </span>
                <span className={s.rowPath} title={tree.path}>
                  {shortenPath(tree.path)}
                </span>
              </span>
              <span className={s.rowActions}>
                <button
                  type="button"
                  className={s.iconBtn}
                  onClick={() => onNewChat(tree.path)}
                  disabled={wt.busy || wt.loading || !tree.path}
                  title="新建对话"
                  aria-label="新建对话"
                >
                  <NavNewChatIcon size={12} aria-hidden />
                </button>
                <button
                  type="button"
                  className={s.iconBtn}
                  onClick={() => openInFinder(tree.path)}
                  title="在文件管理器打开"
                  aria-label="在文件管理器打开"
                >
                  <NavExternalIcon size={12} aria-hidden />
                </button>
                <button
                  type="button"
                  className={s.iconBtn}
                  onClick={() => onRemove(tree)}
                  disabled={tree.isMain || wt.busy}
                  title={tree.isMain ? "主工作树不可删除" : "删除工作树"}
                  aria-label="删除工作树"
                  data-tone="danger"
                >
                  <ChatDeleteIcon size={12} aria-hidden />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className={s.createRow}>
        <input
          className={s.input}
          value={newName}
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposingKeyboardEvent(event)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submitCreate();
            }
          }}
          placeholder="输入名称新建工作树（会创建 hermes/<名称> 分支）"
          disabled={wt.busy}
        />
        <button
          type="button"
          className={s.createBtn}
          onClick={submitCreate}
          disabled={!newName.trim() || wt.busy}
        >
          <CtrlPlusIcon size={12} aria-hidden /> 新建
        </button>
      </div>

      {checkoutable.length > 0 ? (
        <BranchPicker
          branches={checkoutable}
          busy={wt.busy}
          onCheckout={(name) => void wt.checkoutBranch(name)}
          onSwitch={(name) => void wt.switchBranch(name)}
        />
      ) : null}
    </section>
  );
}

function RepoStatusSummary({ status }: { status: import("@/lib/runtime").RepoStatus }) {
  return (
    <span className={s.statusSummary}>
      {status.ahead > 0 ? <span title="领先远程分支">↑{status.ahead}</span> : null}
      {status.behind > 0 ? <span title="落后远程分支">↓{status.behind}</span> : null}
      {status.added > 0 ? <span className={s.add}>+{status.added}</span> : null}
      {status.removed > 0 ? <span className={s.del}>−{status.removed}</span> : null}
      {status.changed > 0 ? (
        <span title="改动文件数">{status.changed} 个改动</span>
      ) : (
        <span className={s.clean}>无改动</span>
      )}
    </span>
  );
}

function BranchPicker({
  branches,
  busy,
  onCheckout,
  onSwitch,
}: {
  branches: GitBranch[];
  busy: boolean;
  onCheckout: (name: string) => void;
  onSwitch: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details className={s.branches} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={s.branchesSummary}>未检出的分支（{branches.length}）</summary>
      <ul className={s.branchList}>
        {branches.map((branch) => (
          <li key={branch.name} className={s.branchRow}>
            <span className={s.branchName} title={branch.name}>
              {branch.name}
              {branch.isDefault ? <span className={s.badge}>默认</span> : null}
            </span>
            <span className={s.rowActions}>
              <button
                type="button"
                className={s.miniBtn}
                onClick={() => onCheckout(branch.name)}
                disabled={busy}
                title="把这个分支检出为新的工作树"
              >
                检出为工作树
              </button>
              <button
                type="button"
                className={s.miniBtn}
                onClick={() => onSwitch(branch.name)}
                disabled={busy}
                title="在主工作树中切换到这个分支"
              >
                切换
              </button>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}
