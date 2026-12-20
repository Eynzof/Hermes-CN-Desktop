import { useQuery } from "@tanstack/react-query";
import { fetchOrchestration, orchestrationKey, useKanbanScope } from "@/lib/kanban/api";
import { atom } from "@/lib/kanban/store";

/**
 * 一次性的“在这一列新建任务”请求：命令面板从任何地方发起，跳到看板页后由页面
 * 接住并清掉。不持久化，页面重新挂载不会把用户关掉的对话框又打开。
 * 移植自上游 apps/desktop/src/plugins/kanban/ui.tsx（MIT，见 legal/hermes-agent.MIT.txt）。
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

/**
 * 标完成时要原样带回去的结果。内核 complete_task 执行 `SET result = ?`，PATCH 里不带
 * result 就会把卡上已有的结果清成空，所以已有结果的卡一定要带上。
 */
export function keptResult(task: { result?: null | string }): string | undefined {
  return task.result?.trim() ? task.result : undefined;
}

type CompletionCandidate = { result?: null | string; status: string };

/**
 * 批量标完成怎么拆：
 * - keep：已有结果的，逐张 PATCH 带回各自的原结果；
 * - plain：审查通过、没有结果的，内核不要求结果，批量改状态即可；
 * - missing：缺结果的，问一句完成说明后批量写进去。
 * 看板数据里找不到的卡（刚被删 / 被筛掉）按缺结果处理，交给内核判断。
 */
export function planBulkCompletion(
  ids: Iterable<string>,
  tasks: ReadonlyMap<string, CompletionCandidate>,
): { keep: Array<{ id: string; result: string }>; missing: string[]; plain: string[] } {
  const plan = { keep: [] as Array<{ id: string; result: string }>, missing: [] as string[], plain: [] as string[] };
  for (const id of ids) {
    const task = tasks.get(id);
    const result = task ? keptResult(task) : undefined;
    if (result !== undefined) plan.keep.push({ id, result });
    else if (task && !needsCompletionNote(task)) plan.plain.push(id);
    else plan.missing.push(id);
  }
  return plan;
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
