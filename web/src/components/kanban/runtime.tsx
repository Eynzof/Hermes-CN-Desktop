// 整个应用挂一份：看板用起来以后（进过看板页，或者内核里已经有任务）就绑定事件流，
// 看板任务完成 / 受阻 / 失败时在任何页面都能提醒；另外渲染看板的应用内提示，
// 和状态栏里“看板：运行中 N、就绪 M”的入口（官方桌面端的状态栏计数）。

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { NavKanbanIcon } from "@hermes/icons";
import { bindKanban, boardKey, boardsKey, fetchBoard, fetchBoards, getBoardEpoch, useKanbanScope } from "@/lib/kanban/api";
import { K } from "@/lib/kanban/text";
import { useKanbanBoardOwnership } from "./board-ownership";
import { KanbanToasts } from "./primitives";
import statusStyles from "@/components/app-shell/app-status-bar.module.css";

/** 看板是不是已经在用：在看板页，或者任何一个看板上有卡片。 */
function useKanbanInUse(): boolean {
  const scope = useKanbanScope();
  const onKanban = useLocation().pathname.startsWith("/kanban");
  const { data: boards } = useQuery({
    queryKey: boardsKey(scope),
    queryFn: fetchBoards,
    staleTime: 30_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
  const used = onKanban || (boards?.boards.some((board) => (board.total ?? 0) > 0) ?? false);
  // 一旦用过，这次启动就一直绑着，不随切页反复开关事件流。
  const [sticky, setSticky] = useState(false);
  useEffect(() => {
    if (used) setSticky(true);
  }, [used]);
  return used || sticky;
}

export function KanbanRuntime() {
  const inUse = useKanbanInUse();
  useEffect(() => (inUse ? bindKanban() : undefined), [inUse]);
  return <KanbanToasts />;
}

/**
 * 状态栏：有运行中或就绪的卡片时显示数量，点了去看板；没有就不占位置。
 * 移植自上游 apps/desktop/src/plugins/kanban/plugin.tsx 的 KanbanCount（MIT，见 legal/hermes-agent.MIT.txt）。
 */
export function KanbanStatusCount() {
  const scope = useKanbanScope();
  const inUse = useKanbanInUse();
  const ownership = useKanbanBoardOwnership();
  const resolvedSlug = ownership.boardSlug;
  const { data: board } = useQuery({
    queryKey: boardKey(scope, resolvedSlug, false),
    queryFn: async () => {
      const startEpoch = getBoardEpoch(resolvedSlug);
      const data = await fetchBoard(false, resolvedSlug || undefined);
      if (resolvedSlug && getBoardEpoch(resolvedSlug) !== startEpoch) {
        throw new Error("看板状态已更新，正在重新加载。");
      }
      return data;
    },
    refetchInterval: 60_000,
    enabled: inUse && Boolean(resolvedSlug) && ownership.boardPresent,
    retry: false,
  });
  if (!board) return null;
  const count = (name: string) => board.columns.find((col) => col.name === name)?.tasks.length ?? 0;
  const running = count("running");
  const ready = count("ready");
  if (running + ready === 0) return null;
  return (
    <Link to="/kanban" className={statusStyles.updateLink} title={K.countTip(running, ready)} aria-label={K.countTip(running, ready)}>
      <NavKanbanIcon size={12} aria-hidden="true" />
      <span>
        看板 {running + ready}
      </span>
    </Link>
  );
}
