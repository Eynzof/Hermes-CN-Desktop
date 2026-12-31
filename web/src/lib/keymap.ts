import {
  detectHostOS, formatChord, isImeComposingKeyboardEvent, isPrimaryPlatformMod, type HostOS,
} from "./shortcut-keys";

export type ShortcutGroup = "navigation" | "chat" | "panels" | "editor";
export type TypingPolicy = "yes" | "no" | "empty";
type Scope = "global" | "app" | "terminal" | "chat" | "find" | "composer" | "editor" | "history" | "pinned-board";
type Bindings = readonly string[];
type PlatformKeys = { mac: Bindings; other: Bindings };

function action<Id extends string>(
  id: Id, group: ShortcutGroup, label: string, binding: string | Bindings | PlatformKeys,
  typing: TypingPolicy, scope: Scope, desktopOnly = false,
) {
  const chords = typeof binding === "string" ? [binding] : binding;
  const keys: PlatformKeys = "mac" in chords ? chords : { mac: chords, other: chords };
  return { id, group, label, keys, typing, scope, desktopOnly };
}

const zoom = ["Mod+-", "Mod+Plus", "Mod+0"];
const macOnly = (key: string) => ({ mac: [key], other: [] });

/** Canonical chords, including context-specific shortcuts owned by local widgets and native menus. */
export const KEY_ACTIONS = [
  action("command-palette.toggle", "navigation", "打开命令面板与快速搜索", "Mod+K", "yes", "app"),
  action("command-palette.alternate", "navigation", "打开命令面板（含终端）", "Mod+Shift+P", "yes", "global"),
  action("nav.shortcuts-cheatsheet", "navigation", "快捷键速查表", "Mod+/", "yes", "app"),
  action("nav.shortcuts-question", "navigation", "查看快捷键（输入框外）", "?", "no", "app"),
  action("nav.new-chat", "navigation", "新建对话", "Mod+N", "no", "app"),
  action("nav.settings", "navigation", "打开设置", "Mod+,", "yes", "app"),
  action("notifications-inbox.toggle", "navigation", "通知中心", "Mod+Shift+A", "no", "app"),
  action("panel.sidebar-toggle", "navigation", "折叠 / 展开侧边栏", "Mod+\\", "yes", "app"),
  action("nav.history-back", "navigation", "返回上一页", { mac: ["Mod+["], other: ["Alt+ArrowLeft"] }, "no", "history"),
  action("nav.history-forward", "navigation", "前进到下一页", { mac: ["Mod+]"], other: ["Alt+ArrowRight"] }, "no", "history"),
  action("nav.session-prev", "navigation", "上一条对话", "Alt+ArrowUp", "no", "app"),
  action("nav.session-next", "navigation", "下一条对话", "Alt+ArrowDown", "no", "app"),
  action("nav.chats", "navigation", "切换到对话", "Mod+1", "yes", "app", true),
  action("nav.agents", "navigation", "切换到智能体", "Mod+2", "yes", "app", true),
  action("nav.groups", "navigation", "切换到群聊", "Mod+3", "yes", "app", true),
  action("nav.kanban", "navigation", "切换到看板", "Mod+4", "yes", "app", true),
  action("nav.artifacts", "navigation", "切换到产物库", "Mod+5", "yes", "app", true),
  action("app.interface-scale", "navigation", "界面缩放（缩小 / 放大 / 复位）", zoom, "yes", "app", true),
  action("app.devtools", "navigation", "开发者工具", {
    mac: ["F12", "Mod+Alt+I"], other: ["F12", "Mod+Shift+I"],
  }, "yes", "global", true),
  action("app.background", "navigation", "后台服务与任务", macOnly("Mod+Shift+B"), "yes", "global", true),
  action("app.close", "navigation", "关闭主窗口", macOnly("Mod+W"), "yes", "global", true),
  action("app.quit", "navigation", "退出或转入后台", macOnly("Mod+Q"), "yes", "global", true),
  action("app.quit-all", "navigation", "停止后台服务并退出", macOnly("Mod+Alt+Q"), "yes", "global", true),

  action("chat.stop", "chat", "停止生成", "Mod+.", "yes", "global"),
  action("chat.focus", "chat", "聚焦对话输入框", "Mod+L", "yes", "app"),
  action("chat.attach", "chat", "添加附件", "Mod+U", "yes", "app"),
  action("chat.copy-latest", "chat", "复制最近一条助手回复", "Mod+Shift+C", "yes", "app"),
  action("chat.latest", "chat", "跳到最新消息（输入框为空时）", "Mod+ArrowDown", "empty", "app"),
  action("chat.archive", "chat", "归档当前对话", "Mod+Shift+E", "yes", "app"),
  action("chat.undo-archive", "chat", "撤销归档（输入框外）", "Mod+Z", "no", "app"),
  action("chat.find", "chat", "对话内查找", "Mod+F", "yes", "app"),
  action("chat.turns", "chat", "打开对话目录（未查找时）", "Mod+G", "yes", "chat"),
  action("chat.step-turn", "chat", "上一回合 / 下一回合", ["Alt+Shift+ArrowUp", "Alt+Shift+ArrowDown"], "no", "chat"),
  action("find.next", "chat", "查找下一处", "Mod+G", "yes", "find"),
  action("find.previous", "chat", "查找上一处", "Mod+Shift+G", "yes", "find"),
  action("find.step", "chat", "查找框内下一处 / 上一处", ["Enter", "Shift+Enter"], "yes", "find"),
  action("composer.queue", "chat", "生成中排队发送", "Alt+Enter", "yes", "composer"),
  action("composer.recall", "chat", "首尾回溯历史输入", ["ArrowUp", "ArrowDown"], "yes", "composer"),
  action("composer.default-model", "chat", "选择并设为默认模型", "Mod+Click", "yes", "composer"),
  action("chat.dismiss", "chat", "关闭浮层或取消当前操作", "Escape", "yes", "global"),
  action("chat.subagent", "chat", "切换同批子任务", ["[", "]"], "no", "app"),

  action("chat.toggle-preview", "panels", "切换右侧预览分栏", "Mod+B", "yes", "app"),
  action("panel.close-preview-rail", "panels", "关闭右侧预览分栏", "Mod+Shift+W", "yes", "app"),
  action("panel.terminal", "panels", "切换终端面板", "Mod+J", "yes", "app"),
  action("terminal.close", "panels", "关闭当前终端标签（多标签时）", "Mod+Shift+W", "yes", "terminal"),
  action("terminal.find", "panels", "查找终端输出", "Mod+F", "yes", "terminal"),
  action("terminal.zoom", "panels", "终端字号（缩小 / 放大 / 复位）", zoom, "yes", "terminal"),
  action("terminal.clear", "panels", "清空终端", macOnly("Mod+K"), "yes", "terminal"),
  action("terminal.copy", "panels", "复制终端选区", { mac: ["Mod+C"], other: ["Mod+C", "Mod+Shift+C"] }, "yes", "terminal"),
  action("terminal.paste", "panels", "粘贴到终端", { mac: ["Mod+V"], other: ["Mod+Shift+V"] }, "yes", "terminal"),
  action("terminal.select-all", "panels", "全选终端内容", macOnly("Mod+A"), "yes", "terminal"),

  action("editor.edit", "editor", "编辑预览中的文件", "E", "no", "editor"),
  action("editor.save", "editor", "保存修改", "Mod+S", "yes", "editor"),
  action("editor.submit", "editor", "确认消息编辑、提交改动或完成看板备注", "Mod+Enter", "yes", "editor"),
  action("board.move", "editor", "调整固定看板顺序", ["Alt+ArrowLeft", "Alt+ArrowRight"], "no", "pinned-board"),
  action("board.select", "editor", "多选看板任务", "Mod+Click", "no", "pinned-board"),
];

export type KeyAction = typeof KEY_ACTIONS[number];
export type KeyActionId = KeyAction["id"];
const actions = new Map<string, KeyAction>(KEY_ACTIONS.map((item) => [item.id, item]));

export function getKeyAction(id: string) {
  return actions.get(id);
}

export function actionChords(action: KeyAction, os: HostOS) {
  return os === "macos" ? action.keys.mac : action.keys.other;
}

export function shortcutLabel(action: KeyAction, os: HostOS): string {
  return actionChords(action, os).map((chord) => formatChord(chord, os)).join(" / ");
}

export function ariaShortcut(id: KeyActionId, os = detectHostOS()): string {
  return actionChords(actions.get(id)!, os)
    .map((chord) => chord.replace("Mod+", os === "macos" ? "Meta+" : "Control+"))
    .join(" ");
}

export interface ShortcutEvent {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

const physicalKeys: Record<string, string> = {
  "\\": "Backslash", "[": "BracketLeft", "]": "BracketRight", "/": "Slash", ",": "Comma", ".": "Period",
};

// Avoid splitting every registered chord on every keystroke.
const parsedChords = new Map(KEY_ACTIONS.flatMap(({ keys }) => [...keys.mac, ...keys.other]).map((chord) => {
  const parts = chord.split("+");
  const key = parts.pop()!;
  return [chord, { key, parts }] as const;
}));

/** Physical keypad and non-US layout aliases used by the embedded terminal. */
export function zoomKey(event: ShortcutEvent): string {
  if (event.key === "+" || event.code === "NumpadAdd") return "+";
  if (event.code === "Equal") return event.shiftKey && event.key !== "=" ? "+" : "=";
  if (event.code === "Minus" || event.code === "NumpadSubtract") return "-";
  if (event.code === "Digit0" || event.code === "Numpad0") return "0";
  return event.key;
}

function matchesChord(chord: string, event: ShortcutEvent, os: HostOS): boolean {
  const { key, parts } = parsedChords.get(chord)!;
  if (parts.includes("Mod") ? !isPrimaryPlatformMod(event, os) : event.ctrlKey || event.metaKey) return false;
  if (!!event.altKey !== parts.includes("Alt")) return false;
  if (key === "?") return event.key === "?";
  if (key === "Plus") return zoomKey(event) === "+" || (zoomKey(event) === "=" && !event.shiftKey);
  if (!!event.shiftKey !== parts.includes("Shift")) return false;
  if (key === "-" || key === "0") return zoomKey(event) === key;
  // Option+I can arrive as a dead key on macOS.
  return event.key.toLowerCase() === key.toLowerCase() ||
    (!!event.code && (event.code === physicalKeys[key] || (event.altKey === true && event.code === "Key" + key)));
}

export function matchesAction(id: KeyActionId, event: ShortcutEvent, os = detectHostOS()): boolean {
  return !isImeComposingKeyboardEvent(event) &&
    actionChords(actions.get(id)!, os).some((chord) => matchesChord(chord, event, os));
}
