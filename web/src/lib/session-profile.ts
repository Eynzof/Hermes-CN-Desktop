import { atom, getDefaultStore, useAtomValue } from "jotai";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import { resolveSessionIdAliases } from "@/lib/session-map";
import { activeProfileAtom } from "@/stores/ui";

/**
 * 每个对话属于哪个档案。
 *
 * 内核（dashboard）启动时绑定一个档案，就是「当前档案」，设置页都按它。1.0 内核的会话 RPC 和
 * `/api/sessions*` 都能带 `profile`：同一个内核里就能打开别的档案的对话，不用切换档案、不用重启。
 *
 * 这里记下见过的「对话 → 档案」：会话列表的每一行（内核会标上 `profile`）、新建对话时选的档案、
 * 链接里的 `?profile=`。发请求时，只有对话的档案和当前档案不一样才带上 `profile`，
 * 所以只用一个档案的用户，请求和以前完全一样。
 *
 * 记录放在内存里，同时写进 UI 存储（刷新页面后重连时还要知道该按哪个档案恢复对话）。
 * 切换当前档案时 UI 存储会换成新档案的那份，内存里的记录不丢；会话 id 全局唯一，混放没关系。
 */
const STORAGE_KEY = "hermes.session-profiles";
const MAX_ENTRIES = 2000;

let memory: Record<string, string> | null = null;
const versionAtom = atom(0);

function cleanName(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function registry(): Record<string, string> {
  if (memory) return memory;
  const stored = readUiValue<unknown>(STORAGE_KEY, {});
  const clean: Record<string, string> = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [id, profile] of Object.entries(stored as Record<string, unknown>)) {
      const name = cleanName(profile);
      if (id.trim() && name) clean[id.trim()] = name;
    }
  }
  memory = clean;
  return memory;
}

/** 记下若干「对话 id → 档案」。id 可以是持久 id，也可以是网关会话 id。 */
export function rememberSessionProfiles(
  entries: Iterable<readonly [string | null | undefined, string | null | undefined]>,
): void {
  const map = registry();
  let changed = false;
  for (const [rawId, rawProfile] of entries) {
    const id = cleanName(rawId);
    const profile = cleanName(rawProfile);
    if (!id || !profile || map[id] === profile) continue;
    delete map[id]; // 重新插入，让最近见过的排在后面，裁剪时先丢最旧的
    map[id] = profile;
    changed = true;
  }
  if (!changed) return;
  const ids = Object.keys(map);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_ENTRIES))) delete map[id];
  writeUiValue(STORAGE_KEY, map);
  getDefaultStore().set(versionAtom, (version) => version + 1);
}

export function rememberSessionProfile(id: string | null | undefined, profile: string | null | undefined): void {
  rememberSessionProfiles([[id, profile]]);
}

/** 这个对话属于哪个档案；没记录过就返回 undefined（当作当前档案）。会顺着网关 id / 持久 id 的别名找。 */
export function sessionProfileOf(id: string | null | undefined): string | undefined {
  const map = registry();
  for (const alias of resolveSessionIdAliases(id ?? undefined, { includeExpired: true })) {
    const profile = map[alias];
    if (profile) return profile;
  }
  return undefined;
}

/** 内核启动时绑定的档案（设置页按它）。 */
export function launchProfile(): string {
  return getDefaultStore().get(activeProfileAtom) || "default";
}

/** 发请求时要不要带 `profile`：只有和当前档案不同才带。 */
export function wireProfile(profile: string | null | undefined): string | undefined {
  const name = cleanName(profile);
  return name && name !== launchProfile() ? name : undefined;
}

/** 给 REST 路径追加 `profile=`（和当前档案相同时不加）。 */
export function withProfileQuery(path: string, profile: string | null | undefined): string {
  const wire = wireProfile(profile);
  if (!wire) return path;
  return `${path}${path.includes("?") ? "&" : "?"}profile=${encodeURIComponent(wire)}`;
}

/** 打开一个对话的路由。别的档案的对话带上 `?profile=`，换了当前档案、刷新页面后也找得到。 */
export function sessionRoute(id: string, profile?: string | null): string {
  const wire = wireProfile(profile ?? sessionProfileOf(id));
  return `/tasks/${encodeURIComponent(id)}${wire ? `?profile=${encodeURIComponent(wire)}` : ""}`;
}

/** 对话所属的档案；不知道时就是当前档案。记录变了会重新渲染。 */
export function useSessionProfile(id: string | null | undefined): string {
  useAtomValue(versionAtom);
  const active = useAtomValue(activeProfileAtom);
  return sessionProfileOf(id) ?? active;
}

/** 新对话发给哪个档案；null 表示当前档案。不持久化：每次打开 App 都从当前档案开始。 */
export const newChatProfileAtom = atom<string | null>(null);

export function __resetSessionProfilesForTests(): void {
  memory = null;
  getDefaultStore().set(versionAtom, 0);
  getDefaultStore().set(newChatProfileAtom, null);
}
