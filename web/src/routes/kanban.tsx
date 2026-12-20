import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";
import { KanbanBoardPage } from "@/components/kanban/board";
import { $newTaskLane } from "@/components/kanban/hooks";

/**
 * 看板页。`?new=<列>` 是命令面板“看板：新建任务”的入口：交给页面打开新建对话框，
 * 再把参数去掉，刷新或返回不会又弹出来。
 */
export function KanbanRoute() {
  const [params, setParams] = useSearchParams();
  const lane = params.get("new");
  useEffect(() => {
    if (!lane) return;
    $newTaskLane.set(lane);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("new");
        return next;
      },
      { replace: true },
    );
  }, [lane, setParams]);
  return <KanbanBoardPage />;
}
