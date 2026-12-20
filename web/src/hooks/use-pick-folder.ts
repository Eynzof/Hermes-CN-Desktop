import { useCallback } from "react";
import { useConfirm } from "@/lib/use-confirm";
import { runtime } from "@/lib/runtime";
import { normalizeWorkspacePath } from "@/lib/workspaces";

export interface PickFolderOptions {
  title: string;
  body?: string;
  confirmLabel?: string;
  initialPath?: string;
}

/**
 * 选一个文件夹：本机桌面端用系统选择框；连远程 Hermes 或在浏览器里时输入完整路径
 * （远程时路径是远程机器上的）。取消返回 ""。
 */
export function usePickFolder() {
  const { prompt } = useConfirm();
  return useCallback(async (options: PickFolderOptions): Promise<string> => {
    if (!runtime.isRemote() && window.hermesDesktop?.pickDirectory) {
      const result = await window.hermesDesktop.pickDirectory();
      return result.canceled ? "" : normalizeWorkspacePath(result.paths[0] ?? "");
    }
    const value = await prompt({
      title: options.title,
      body: options.body ?? (runtime.isRemote()
        ? "输入文件夹在远程服务器上的完整路径"
        : "输入文件夹的完整路径"),
      confirmLabel: options.confirmLabel ?? "确定",
      input: {
        placeholder: runtime.isRemote() ? "/path/to/project" : "/Users/me/project",
        initialValue: options.initialPath ?? "",
      },
    });
    return normalizeWorkspacePath(value ?? "");
  }, [prompt]);
}
