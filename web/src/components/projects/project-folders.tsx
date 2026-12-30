import { useCallback, useState } from "react";
import { DocFolderAddIcon, DocFolderIcon, SysWarnIcon } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import { useFolderStatuses } from "@/hooks/use-folder-status";
import { usePickFolder } from "@/hooks/use-pick-folder";
import { describeRelocateResult, useWorkspaceActions } from "@/hooks/use-workspace-actions";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { useConfirm } from "@/lib/use-confirm";
import { classifyOperationError } from "@/lib/error-normalizer";
import {
  addWorkspaceProjectFolder,
  removeWorkspaceProjectFolder,
  setWorkspaceProjectPrimary,
  workspaceFolderOwner,
  type WorkspaceProject,
} from "@/lib/workspaces";
import s from "./project-folders.module.css";

interface ProjectFoldersProps {
  project: WorkspaceProject;
  /** 会话列表（含内核记的 cwd），换文件夹时用来找旧文件夹下的对话。 */
  sessions?: readonly SessionSummary[];
}

type Notice = { tone: "ok" | "error"; text: string } | null;

function errorText(error: unknown): string {
  return classifyOperationError(error, {
    domain: "operation",
    fallbackTitle: "操作失败，请稍后重试",
  }).title;
}

/**
 * 项目详情页的「文件夹」一节：追加、移除、设主文件夹、更换（文件夹挪了位置）。
 * 文件夹不存在时标出来，给「重新选择文件夹」。参照官方桌面版的项目文件夹列表。
 */
export function ProjectFolders({ project, sessions = [] }: ProjectFoldersProps) {
  const profile = useActiveProfileName();
  const statuses = useFolderStatuses(project.folders, profile);
  const pickFolder = usePickFolder();
  const { confirm } = useConfirm();
  const { verifyFolder, relocateProjectFolder } = useWorkspaceActions();
  const [notice, setNotice] = useState<Notice>(null);
  const [workingPath, setWorkingPath] = useState<string | null>(null);

  const addFolder = useCallback(async () => {
    setNotice(null);
    try {
      const picked = await pickFolder({ title: "添加文件夹", confirmLabel: "添加" });
      if (!picked) return;
      const folder = await verifyFolder(picked, profile);
      if (project.folders.includes(folder)) {
        setNotice({ tone: "error", text: `这个项目已经有文件夹 ${folder}` });
        return;
      }
      const owner = workspaceFolderOwner(folder, project.id);
      if (owner) {
        const ok = await confirm({
          title: "文件夹已属于别的项目",
          body: `${folder} 现在属于项目「${owner.name}」。移到「${project.name}」后，这个文件夹下的对话也会归到「${project.name}」。`,
          confirmLabel: "移过来",
        });
        if (!ok) return;
      }
      addWorkspaceProjectFolder(project.id, folder);
      setNotice({ tone: "ok", text: `已添加文件夹 ${folder}` });
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    }
  }, [confirm, pickFolder, profile, project.folders, project.id, project.name, verifyFolder]);

  const relocate = useCallback(async (fromPath: string, missing: boolean) => {
    setNotice(null);
    try {
      const picked = await pickFolder({
        title: missing ? "重新选择文件夹" : "更换文件夹",
        body: `原来的文件夹：${fromPath}\n选新的位置后，这个文件夹下的对话会跟着换过去。`,
        confirmLabel: "换成这个文件夹",
        initialPath: fromPath,
      });
      if (!picked || picked === fromPath) return;
      const owner = workspaceFolderOwner(picked, project.id);
      if (owner) {
        const ok = await confirm({
          title: "文件夹已属于别的项目",
          body: `${picked} 现在属于项目「${owner.name}」。换过来后，它下面的对话也会归到「${project.name}」。`,
          confirmLabel: "换过来",
        });
        if (!ok) return;
      }
      setWorkingPath(fromPath);
      const outcome = await relocateProjectFolder(project, fromPath, picked, sessions, profile);
      setNotice(describeRelocateResult(outcome));
    } catch (error) {
      setNotice({ tone: "error", text: errorText(error) });
    } finally {
      setWorkingPath(null);
    }
  }, [confirm, pickFolder, profile, project, relocateProjectFolder, sessions]);

  const removeFolder = useCallback(async (path: string) => {
    setNotice(null);
    const ok = await confirm({
      title: "移除文件夹",
      body: `从项目「${project.name}」移除 ${path}？只是不再算在这个项目里，文件夹和里面的对话都不会删除。`,
      confirmLabel: "移除",
      danger: true,
    });
    if (!ok) return;
    removeWorkspaceProjectFolder(project.id, path);
  }, [confirm, project.id, project.name]);

  return (
    <section className={s.section} aria-label="项目文件夹">
      <div className={s.head}>
        <h2>文件夹</h2>
        <span className={s.meta}>{project.folders.length} 个</span>
        <button
          type="button"
          className={s.headAction}
          disabled={workingPath !== null}
          onClick={() => void addFolder()}
        >
          <DocFolderAddIcon size={12} /> 添加文件夹
        </button>
      </div>

      {project.folders.length === 0 ? (
        <div className={s.empty}>
          <p>这个项目还没有文件夹。添加一个文件夹后，就能在这个项目里新建对话。</p>
          <button type="button" className={s.primaryButton} onClick={() => void addFolder()}>
            <DocFolderAddIcon size={12} /> 添加文件夹
          </button>
        </div>
      ) : (
        <ul className={s.list}>
          {project.folders.map((folder) => {
            const primary = folder === project.path;
            const missing = statuses[folder] === "missing";
            const busy = workingPath === folder;
            // 迁移进行中整个区域都不能动，免得同时移除旧文件夹或再起一次迁移。
            const locked = workingPath !== null;
            return (
              <li
                key={folder}
                className={s.row}
                data-missing={missing ? "true" : undefined}
                data-testid="project-folder-row"
                data-folder={folder}
                data-status={statuses[folder] ?? "unknown"}
              >
                <span className={s.icon} aria-hidden>
                  {missing ? <SysWarnIcon size={16} /> : <DocFolderIcon size={16} />}
                </span>
                <span className={s.pathBlock}>
                  <span className={s.path} title={folder}>{folder}</span>
                  {missing ? (
                    <span className={s.missing} role="alert">
                      文件夹不存在，可能被移走或删掉了。
                    </span>
                  ) : null}
                </span>
                {primary ? <span className={s.badge} title="新建对话默认用这个文件夹">主</span> : null}
                <span className={s.actions}>
                  {missing ? (
                    <button
                      type="button"
                      className={s.primaryButton}
                      disabled={locked}
                      onClick={() => void relocate(folder, missing)}
                    >
                      {busy ? "正在迁移…" : "重新选择文件夹"}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={s.textButton}
                      disabled={locked}
                      onClick={() => void relocate(folder, missing)}
                    >
                      {busy ? "正在迁移…" : "更换文件夹"}
                    </button>
                  )}
                  {!primary ? (
                    <button
                      type="button"
                      className={s.textButton}
                      disabled={locked}
                      onClick={() => setWorkspaceProjectPrimary(project.id, folder)}
                    >
                      设为主文件夹
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={s.textButton}
                    data-tone="danger"
                    disabled={locked}
                    onClick={() => void removeFolder(folder)}
                  >
                    移除
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {notice ? (
        <p className={s.notice} data-tone={notice.tone} role={notice.tone === "error" ? "alert" : "status"}>
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}
