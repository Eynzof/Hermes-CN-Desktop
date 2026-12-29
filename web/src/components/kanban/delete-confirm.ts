import type { ConfirmDialogSpec } from "@/components/ui/confirm-dialog";

export function singleTaskDeleteConfirmSpec(titleOrId: string, status?: string): ConfirmDialogSpec {
  const label = titleOrId.trim() || "未命名任务";
  const runningHint = status === "running" ? "该任务当前正在运行，" : "";
  return {
    title: `删除任务「${label}」`,
    body: `${runningHint}删除后将永久移除该任务及其评论、运行记录与附件，此操作不可撤销。`,
    confirmLabel: "确认删除",
    cancelLabel: "取消",
    danger: true,
  };
}

export function bulkTaskDeleteConfirmSpec(count: number, runningCount = 0): ConfirmDialogSpec {
  const runningHint = runningCount > 0 ? `其中包含 ${runningCount} 个正在运行的任务。` : "";
  return {
    title: `删除选中的 ${count} 个任务`,
    body: `${runningHint}删除后将永久移除这 ${count} 个任务及其评论、运行记录与附件，此操作不可撤销。`,
    confirmLabel: "确认删除",
    cancelLabel: "取消",
    danger: true,
  };
}
