import { useQuery } from "@tanstack/react-query";
import { fetchOrchestration, orchestrationKey, useKanbanScope } from "@/lib/kanban/api";
import { atom } from "@/lib/kanban/store";

/**
 * 一次性的“在这一列新建任务”请求：命令面板从任何地方发起，跳到看板页后由页面
 * 接住并清掉。不持久化，页面重新挂载不会把用户关掉的对话框又打开。
 */
export const $newTaskLane = atom<null | string>(null);

/**
 * 手动把卡标成“完成”要一句完成说明：内核拒绝没有结果的完成（EmptyCompletionError，
 * 审查通过的除外）。拖拽、右键、抽屉、批量都走这里，由看板页上的对话框接住。
 */
export interface CompletionRequest {
  count: number;
  resolve: (note: null | string) => void;
}

export const $completionRequest = atom<CompletionRequest | null>(null);

/** 打开完成说明对话框；取消返回 null。同时只有一个请求，新的会把旧的当作取消。 */
export function askCompletionNote(count = 1): Promise<null | string> {
  return new Promise((resolve) => {
    $completionRequest.get()?.resolve(null);
    $completionRequest.set({ count, resolve });
  });
}

/** 这次改到“完成”要不要先问完成说明：审查通过、或卡上已有结果的不用问。 */
export function needsCompletionNote(task: { result?: null | string; status: string }): boolean {
  return task.status !== "review" && !task.result?.trim();
}

/** 编排设置（全应用共用缓存，设置面板改了会失效）。 */
export function useOrchestration() {
  const scope = useKanbanScope();
  return useQuery({ queryKey: orchestrationKey(scope), queryFn: fetchOrchestration, staleTime: 60_000 }).data;
}

/** 调度器给未分配就绪卡片用的默认负责人（kanban.default_assignee）；没设是 ''，即不分配就不跑。 */
export function useDefaultAssignee(): string {
  return useOrchestration()?.default_assignee.trim() ?? "";
}
