import type { createStore } from "jotai";
import { isRuntimeRunning } from "@/lib/session-activity";
import { chatRuntimeBySessionAtom } from "./chat";
import { stoppingTurnsAtom, type StoppingTurn } from "./stopping-turn";

type StoreReader = Pick<ReturnType<typeof createStore>, "get">;

export interface SessionTurnState {
  /** 这一轮还没结束（在回复、等审批或澄清）。 */
  busy: boolean;
  /** 点过“停止回复”、还在等这一轮收尾时的记录。 */
  stop?: StoppingTurn;
}

/**
 * 某个对话这一刻的回复状态，按会话 key（网关会话 id，没有时是路由里的 id）直接读 store，
 * 和对话页渲染时用的 `runtimeIsBusy`、`stoppingTurnsAtom[key]` 是同一份数据。
 * 不依赖页面当前显示的是哪个对话：选文件夹时切到了别的对话，改的仍是点按钮的那个对话，
 * 状态也按它读。
 */
export function readSessionTurnState(store: StoreReader, key: string): SessionTurnState {
  if (!key) return { busy: false };
  return {
    busy: isRuntimeRunning(store.get(chatRuntimeBySessionAtom)[key]),
    stop: store.get(stoppingTurnsAtom)[key],
  };
}
