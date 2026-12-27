import {
  AiSkillsIcon,
  AiTurboIcon,
  ChatArchiveIcon,
  ChatStarIcon,
  DocCodeIcon,
  DocFolderIcon,
  DocFolderOpenIcon,
  NavDocsIcon,
  NavProjectIcon,
  type HermesIconComponent,
} from "@hermes/icons";
import type { SessionFolderColor, SessionFolderIcon } from "@/lib/session-folders";

export interface FolderColorMeta {
  id: SessionFolderColor;
  label: string;
  cssVar: string;
}

export const FOLDER_COLOR_OPTIONS: readonly FolderColorMeta[] = [
  { id: "neutral", label: "中性灰", cssVar: "var(--h-folder-color-neutral)" },
  { id: "blue", label: "钴蓝", cssVar: "var(--h-folder-color-blue)" },
  { id: "green", label: "翠绿", cssVar: "var(--h-folder-color-green)" },
  { id: "amber", label: "琥珀", cssVar: "var(--h-folder-color-amber)" },
  { id: "violet", label: "紫罗兰", cssVar: "var(--h-folder-color-violet)" },
  { id: "rose", label: "玫红", cssVar: "var(--h-folder-color-rose)" },
];

export interface FolderIconMeta {
  id: SessionFolderIcon;
  label: string;
  component: HermesIconComponent;
}

export const FOLDER_ICON_OPTIONS: readonly FolderIconMeta[] = [
  { id: "folder", label: "文件夹", component: DocFolderIcon },
  { id: "spark", label: "灵感", component: AiSkillsIcon },
  { id: "code", label: "代码", component: DocCodeIcon },
  { id: "book", label: "文档", component: NavDocsIcon },
  { id: "briefcase", label: "工作", component: NavProjectIcon },
  { id: "inbox", label: "收件箱", component: ChatArchiveIcon },
  { id: "star", label: "星标", component: ChatStarIcon },
  { id: "bolt", label: "快捷", component: AiTurboIcon },
];

const COLOR_MAP = new Map<SessionFolderColor, FolderColorMeta>(
  FOLDER_COLOR_OPTIONS.map((item) => [item.id, item]),
);

const ICON_MAP = new Map<SessionFolderIcon, HermesIconComponent>(
  FOLDER_ICON_OPTIONS.map((item) => [item.id, item.component]),
);

export function folderColorVar(color: SessionFolderColor): string {
  return COLOR_MAP.get(color)?.cssVar ?? "var(--h-folder-color-neutral)";
}

export function resolveFolderIconComponent(
  icon: SessionFolderIcon,
  expanded = false,
): HermesIconComponent {
  if (icon === "folder") {
    return expanded ? DocFolderOpenIcon : DocFolderIcon;
  }
  return ICON_MAP.get(icon) ?? DocFolderIcon;
}

/** Shorten an absolute path for compact inline display (e.g. `/Users/foo/Hermes` -> `~/Hermes`). */
export function abbreviateFolderCwd(path: string | null | undefined): string {
  const clean = (path ?? "").trim();
  if (!clean) return "";
  const normalized = clean.replace(/\\/g, "/");
  const homeMatch = normalized.match(/^\/(?:Users|home)\/[^/]+(\/.*)?$/);
  if (homeMatch) {
    const rest = homeMatch[1] ?? "";
    if (!rest || rest === "/") return "~";
    const parts = rest.split("/").filter(Boolean);
    return parts.length <= 1 ? `~/${parts[0]}` : `~/${parts[parts.length - 1]}`;
  }
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `…/${parts[parts.length - 1]}`;
}
