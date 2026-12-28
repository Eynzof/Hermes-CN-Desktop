import { atom, getDefaultStore, useAtomValue } from "jotai";
import { readUiValue, uiStoreGeneration, writeUiValue } from "@/lib/ui-store";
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
 * 同一个 id 可能出现在几个档案里：「导入备份」会把 state.db 原样恢复成新档案。所以每个 id 记的是
 * 一组档案，最近用过的（打开、新建、续聊）排在最后：
 * - 列表只补上没见过的档案，不改顺序；
 * - 只认 id 的地方（续聊、重连）取最近用过的那个；
 * - 归档、删除、重命名、链接用列表行自带的档案；有重名的 id，链接总是带上 `?profile=`，当前档案也带。
 *
 * 记录放在内存里，同时写进 UI 存储（刷新页面后重连时还要知道该按哪个档案恢复对话）。
 * UI 存储按当前档案分开放，切换档案后会换成新档案的那份：内存里的记录不丢，新档案那份并进来。
 */
const STORAGE_KEY = "hermes.session-profiles";
const MAX_ENTRIES = 2000;

let memory: Record<string, string[]> | null = null;
let memoryStoreGeneration = -1;
let explicitProfileRoutingOverride: boolean | null = null;
const versionAtom = atom(0);

function cleanName(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** 存储里的一条：老版本是一个档案名，现在有重名 id 时是一组。 */
function storedProfiles(value: unknown): string[] {
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.map(cleanName).filter(Boolean))];
}

function readStored(): Record<string, string[]> {
  const stored = readUiValue<unknown>(STORAGE_KEY, {});
  const clean: Record<string, string[]> = {};
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const [id, value] of Object.entries(stored as Record<string, unknown>)) {
      const profiles = storedProfiles(value);
      if (id.trim() && profiles.length) clean[id.trim()] = profiles;
    }
  }
  return clean;
}

function registry(): Record<string, string[]> {
  const generation = uiStoreGeneration();
  if (memory && memoryStoreGeneration === generation) return memory;
  const stored = readStored();
  if (memory) {
    // UI 存储换过了（切换档案、导入备份后重新加载）：把那份里有、内存里没有的并进来。
    for (const [id, profiles] of Object.entries(stored)) {
      const known = memory[id] ?? [];
      const added = profiles.filter((profile) => !known.includes(profile));
      if (added.length) memory[id] = [...added, ...known];
    }
  } else {
    memory = stored;
  }
  memoryStoreGeneration = generation;
  return memory;
}

function persist(map: Record<string, string[]>): void {
  const ids = Object.keys(map);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_ENTRIES))) delete map[id];
  const stored: Record<string, string | string[]> = {};
  for (const [id, profiles] of Object.entries(map)) stored[id] = profiles.length === 1 ? profiles[0]! : profiles;
  writeUiValue(STORAGE_KEY, stored);
  memoryStoreGeneration = uiStoreGeneration();
  getDefaultStore().set(versionAtom, (version) => version + 1);
}

/**
 * 记下若干「对话 id → 档案」，当作最近用过的：打开、新建、续聊、恢复时用。
 * id 可以是持久 id，也可以是网关会话 id。
 */
export function rememberSessionProfiles(
  entries: Iterable<readonly [string | null | undefined, string | null | undefined]>,
): void {
  const map = registry();
  let changed = false;
  for (const [rawId, rawProfile] of entries) {
    const id = cleanName(rawId);
    const profile = cleanName(rawProfile);
    if (!id || !profile) continue;
    const known = map[id] ?? [];
    if (known.at(-1) === profile) continue;
    delete map[id]; // 重新插入，让最近见过的排在后面，裁剪时先丢最旧的
    map[id] = [...known.filter((name) => name !== profile), profile];
    changed = true;
  }
  if (changed) persist(map);
}

export function rememberSessionProfile(id: string | null | undefined, profile: string | null | undefined): void {
  rememberSessionProfiles([[id, profile]]);
}

/** 某个档案的会话列表里出现过这些 id。只补上没记过的档案，不当作最近用过。 */
export function noteListedSessions(profile: string | null | undefined, ids: Iterable<string | null | undefined>): void {
  const name = cleanName(profile);
  if (!name) return;
  const map = registry();
  let changed = false;
  for (const rawId of ids) {
    const id = cleanName(rawId);
    if (!id) continue;
    const known = map[id];
    if (known?.includes(name)) continue;
    if (known) delete map[id];
    // 新见到的档案当作最久没用过的；只有当前档案排到最后：没打开过的重名 id 默认按当前档案。
    map[id] = !known ? [name] : name === launchProfile() ? [...known, name] : [name, ...known];
    changed = true;
  }
  if (changed) persist(map);
}

/** 始终优先采用调用方显式捕获的 ownerProfile；仅在未传时回退查询全局会话注册表。 */
export function resolveExplicitOwnerProfile(
  explicitProfile: string | null | undefined,
  ...sessionIds: Array<string | null | undefined>
): string | undefined {
  const explicit = cleanName(explicitProfile);
  if (explicit) return explicit;
  for (const id of sessionIds) {
    const owner = sessionProfileOf(id);
    if (owner) return owner;
  }
  return undefined;
}

/**
 * 这个对话属于哪个档案；没记录过就返回 undefined（当作当前档案）。会顺着网关 id / 持久 id 的别名找。
 * 同一个 id 在几个档案里都有时，取最近用过的那个。
 */
export function sessionProfileOf(id: string | null | undefined): string | undefined {
  const map = registry();
  for (const alias of resolveSessionIdAliases(id ?? undefined, { includeExpired: true })) {
    const profile = map[alias]?.at(-1);
    if (profile) return profile;
  }
  return undefined;
}

/**
 * 断线重连、刷新页面后恢复对话时，这个对话属于哪个档案：先按断开前连着的网关会话找。
 * 同一个持久 id 可能在几个档案里（导入备份），持久 id 记的是最近打开的那一份，
 * 可能只是点开看了一眼另一份；网关会话 id 只属于一个档案。
 */
export function attachedSessionOwner(
  attachedGatewaySessionId: string | null | undefined,
  persistentSessionId: string | null | undefined,
): string | undefined {
  return sessionProfileOf(attachedGatewaySessionId) ?? sessionProfileOf(persistentSessionId);
}

/**
 * 这个网关会话是不是这个档案的。恢复、新建对话时会记下网关会话属于哪个档案；没记过的当作是。
 * 同一个持久 id 在几个档案里时，各自恢复出来的网关会话不一样，靠这个分开。
 */
export function gatewaySessionMatchesProfile(
  gatewaySessionId: string | null | undefined,
  profile: string | null | undefined,
): boolean {
  const name = cleanName(profile);
  const id = cleanName(gatewaySessionId);
  if (!name || !id) return true;
  const owner = registry()[id]?.at(-1);
  return !owner || owner === name;
}

/** 记录变了就加一，按记录算东西的 hook 用它重新算。 */
export function useSessionProfilesVersion(): number {
  return useAtomValue(versionAtom);
}

/** 这个 id 是不是在不止一个档案里出现过（导入备份恢复出来的档案和原档案）。 */
export function isSharedSessionId(id: string | null | undefined): boolean {
  const clean = cleanName(id);
  return !!clean && (registry()[clean]?.length ?? 0) > 1;
}

/** 内核启动时绑定的档案（设置页按它）。 */
export function launchProfile(): string {
  return getDefaultStore().get(activeProfileAtom) || "default";
}

/** The registry may still be loading other profiles. Legacy UI keys belong only to the active one. */
export function canUseBareSessionKey(id: string, profile: string): boolean {
  return profile === launchProfile() && !isSharedSessionId(id);
}

let profileSwitchGeneration = 0;
const profileSwitchGenerationAtom = atom(0);

/** 当前档案软切换代次（单调递增，用于围栏过滤切档前的迟到响应）。 */
export function getProfileSwitchGeneration(): number {
  return profileSwitchGeneration;
}

/** React 订阅当前档案软切换代次，确保保留型组件在软切后重算草稿与预热会话。 */
export function useProfileSwitchGeneration(): number {
  return useAtomValue(profileSwitchGenerationAtom);
}

/** 软切换档案时推进代次，并返回新代次。 */
export function advanceProfileSwitchGeneration(): number {
  profileSwitchGeneration += 1;
  getDefaultStore().set(profileSwitchGenerationAtom, profileSwitchGeneration);
  return profileSwitchGeneration;
}

/** 判断异步回调捕获的代次是否仍为当前活跃档案代次。 */
export function isCurrentProfileGeneration(generation: number): boolean {
  return generation === profileSwitchGeneration;
}

/**
 * 是否处于多档案规范网关显式路由模式：
 * - 规范多档案 Gateway 下，不省略与 activeProfile 相同的 `profile`，确保每次请求都携带
 *   不可变档案归属（软切档案时不会误落回网关启动档案）。
 * - 旧版单档案 `hermes dashboard` 下保持历史省略行为。
 */
export function isExplicitProfileRouting(): boolean {
  if (explicitProfileRoutingOverride !== null) return explicitProfileRoutingOverride;
  if (typeof window === "undefined") return false;
  return (
    window.__HERMES_RUNTIME__?.nativeGateway === true ||
    (window as Window & { __HERMES_UI_SURFACE__?: string }).__HERMES_UI_SURFACE__ === "webapp"
  );
}

export function setExplicitProfileRouting(enabled: boolean | null): void {
  explicitProfileRoutingOverride = enabled;
}

/** 始终返回非空的显式档案名（用于上传、Cron、规范网关请求）。 */
export function explicitProfile(profile?: string | null): string {
  return cleanName(profile) || launchProfile();
}

/** 侧栏合并多档案列表时，行和延迟归档队列都按所属档案区分同名对话。 */
export function sessionRowKey(row: { id: string; profile?: string | null }): string {
  return `${explicitProfile(row.profile)}:${row.id}`;
}

/** 发请求时要不要带 `profile`：规范多档案网关下始终显式携带；旧单档案模式仅在异于当前档案时携带。 */
export function wireProfile(profile: string | null | undefined): string | undefined {
  const name = cleanName(profile);
  if (isExplicitProfileRouting()) {
    return name || launchProfile();
  }
  return name && name !== launchProfile() ? name : undefined;
}

/** 给 REST 路径追加 `profile=`（和当前档案相同时不加）。 */
export function withProfileQuery(path: string, profile: string | null | undefined): string {
  const wire = wireProfile(profile);
  if (!wire) return path;
  return `${path}${path.includes("?") ? "&" : "?"}profile=${encodeURIComponent(wire)}`;
}

/**
 * 打开一个对话的路由。别的档案的对话带上 `?profile=`，换了当前档案、刷新页面后也找得到。
 * 同一个 id 在几个档案里都有时，当前档案的也带上，打开的一定是点的那一份。
 */
export function sessionRoute(id: string, profile?: string | null): string {
  const owner = cleanName(profile) || sessionProfileOf(id);
  const wire = wireProfile(owner) ?? (owner && isSharedSessionId(id) ? owner : undefined);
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
  memoryStoreGeneration = -1;
  explicitProfileRoutingOverride = null;
  profileSwitchGeneration = 0;
  getDefaultStore().set(profileSwitchGenerationAtom, 0);
  getDefaultStore().set(versionAtom, 0);
  getDefaultStore().set(newChatProfileAtom, null);
}
