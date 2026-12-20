// 看板的应用内提示（官方桌面端用宿主的 host.notify）。整个应用一个提示栈，
// 由 KanbanToasts 渲染在右下角；带“打开看板”这类动作时点了就跳转。

import { atom } from "./store";

export type KanbanToastKind = "info" | "success" | "warning" | "error";

export interface KanbanToastInput {
  kind: KanbanToastKind;
  title?: string;
  message: string;
  detail?: string;
  action?: { label: string; to: string };
}

export interface KanbanToast extends KanbanToastInput {
  id: number;
}

const MAX_TOASTS = 4;
const DISMISS_MS: Record<KanbanToastKind, number> = {
  info: 4_000,
  success: 6_000,
  warning: 8_000,
  error: 10_000,
};

export const $kanbanToasts = atom<KanbanToast[]>([]);

let nextId = 1;

export function dismissKanbanToast(id: number): void {
  $kanbanToasts.set($kanbanToasts.get().filter((toast) => toast.id !== id));
}

export function kanbanNotify(input: KanbanToastInput): number {
  const id = nextId++;
  $kanbanToasts.set([...$kanbanToasts.get(), { ...input, id }].slice(-MAX_TOASTS));
  setTimeout(() => dismissKanbanToast(id), DISMISS_MS[input.kind]);
  return id;
}
