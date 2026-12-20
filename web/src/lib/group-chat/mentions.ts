/**
 * 群聊输入框里的 @ 提及。
 *
 * 内核按 `@([A-Za-z0-9][A-Za-z0-9._:-]*)` 认 handle（不区分大小写），`@all` /
 * `@everyone` 是全体。没 @ 任何人的消息按群的「谁来回答」设置处理。
 */

const MENTION_RE = /@([A-Za-z0-9][A-Za-z0-9._:-]*)/g;

export interface MentionTarget {
  handle: string;
  label: string;
  /** 成员对应的档案名，@ 菜单里按它显示头像。「所有人」没有。 */
  profile?: string;
}

/** 文本里 @ 到的成员 handle（小写），以及是否 @ 了全体。 */
export function parseMentions(text: string, handles: readonly string[]): { handles: string[]; everyone: boolean } {
  const known = new Map(handles.map((handle) => [handle.toLowerCase(), handle.toLowerCase()]));
  const found = new Set<string>();
  let everyone = false;
  for (const match of text.matchAll(MENTION_RE)) {
    const handle = match[1]!.toLowerCase();
    if (handle === "all" || handle === "everyone") everyone = true;
    else if (known.has(handle)) found.add(handle);
  }
  return { handles: [...found], everyone };
}

/**
 * 光标前正在输入的 @ 片段：返回 @ 的位置和已输入的前缀；不在输入 @ 时返回 null。
 * 只认行首或空白 / 中文标点之后的 @，避免把邮箱里的 @ 当成提及。
 */
export function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const match = /(^|[\s，。！？、；：（）【】「」“”"'(),;:!?])@([A-Za-z0-9._:-]*)$/.exec(before);
  if (!match) return null;
  return { start: before.length - match[2]!.length - 1, query: match[2]! };
}

/** 候选成员：按前缀匹配 handle 或显示名，前缀为空时全部列出。 */
export function filterMentionTargets(targets: readonly MentionTarget[], query: string): MentionTarget[] {
  const q = query.toLowerCase();
  if (!q) return [...targets];
  return targets.filter(
    (target) => target.handle.toLowerCase().startsWith(q) || target.label.toLowerCase().includes(q),
  );
}

/** 把 `start` 处开始、到光标为止的 @ 片段换成 `@handle `，返回新文本和光标位置。 */
export function insertMention(
  text: string,
  start: number,
  caret: number,
  handle: string,
): { text: string; caret: number } {
  const inserted = `@${handle} `;
  const next = text.slice(0, start) + inserted + text.slice(caret).replace(/^ /, "");
  return { text: next, caret: start + inserted.length };
}

/** 把一段文本拆成普通文字和 @ 提及，用来高亮显示。 */
export function splitMentions(
  text: string,
  handles: readonly string[],
): Array<{ text: string; mention: boolean }> {
  const known = new Set(handles.map((handle) => handle.toLowerCase()));
  const parts: Array<{ text: string; mention: boolean }> = [];
  let last = 0;
  for (const match of text.matchAll(MENTION_RE)) {
    const handle = match[1]!.toLowerCase();
    if (!known.has(handle) && handle !== "all" && handle !== "everyone") continue;
    const index = match.index ?? 0;
    if (index > last) parts.push({ text: text.slice(last, index), mention: false });
    parts.push({ text: match[0], mention: true });
    last = index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), mention: false });
  return parts;
}
