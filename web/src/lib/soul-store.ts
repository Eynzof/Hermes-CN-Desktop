// 人格（SOUL.md）的版本历史、命名预设与草稿。
//
// 存储位置：当前档案目录下的 soul/（default 档案即 HERMES_HOME 根目录）：
//   soul/index.json         版本与预设的元数据（本文件定义格式）
//   soul/versions/<id>.md   每个版本的完整内容
//   soul/presets/<id>.md    每个预设的完整内容
//   soul/draft.json         编辑中未保存的草稿
// 文件读写走 Rust 命令 soul_store_*（只允许上面这几种路径）；纯浏览器 / 远程连接 /
// 旧版外壳（UI 热更新先到、Rust 还没有这些命令）时退回 localStorage。
// SOUL.md 本身仍由内核 PUT /api/profiles/{name}/soul 写入，位置和读取方式不变。

import { runtime } from "@/lib/runtime";

export const SOUL_STORE_SCHEMA = 1;
/** 每个档案最多保留的版本数，超出后自动清理最旧的。 */
export const SOUL_MAX_VERSIONS = 50;
export const SOUL_PRESET_NAME_MAX = 40;

export type SoulVersionSource =
  | "manual"
  | "market"
  | "preset"
  | "restore"
  | "external"
  | "initial"
  | "profile-dialog";

export interface SoulVersionMeta {
  id: string;
  createdAt: number;
  source: SoulVersionSource;
  note?: string;
  hash: string;
  chars: number;
}

export interface SoulPresetOrigin {
  kind: "market";
  personaId: string;
  personaName: string;
}

export interface SoulPresetMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  hash: string;
  chars: number;
  origin?: SoulPresetOrigin;
}

export interface SoulStoreIndex {
  schema: number;
  /** 新的在前。 */
  versions: SoulVersionMeta[];
  presets: SoulPresetMeta[];
  /** 桌面端最后一次确认过的 SOUL.md 内容哈希，用来发现外部修改。 */
  lastKnownHash?: string;
}

export interface SoulDraft {
  content: string;
  /** 草稿是基于哪个 SOUL.md 内容改的。 */
  baseHash: string;
  updatedAt: number;
}

export interface SoulStoreBackend {
  readonly kind: "native" | "local";
  read(profile: string, name: string): Promise<string | null>;
  write(profile: string, name: string, content: string): Promise<void>;
  remove(profile: string, name: string): Promise<void>;
}

export const SOUL_SOURCE_LABELS: Record<SoulVersionSource, string> = {
  manual: "手动保存",
  market: "人格市场",
  preset: "切换预设",
  restore: "恢复版本",
  external: "外部修改",
  initial: "原有内容",
  "profile-dialog": "档案页编辑",
};

// ── 哈希 ─────────────────────────────────────────────────────

/** cyrb53：同步、稳定，只用于判断内容是否变化，不用于安全场景。 */
export function hashSoul(content: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `${value.toString(36)}-${content.length.toString(36)}`;
}

// ── 后端 ─────────────────────────────────────────────────────

interface NativeSoulBridge {
  soulStoreRead?(input: { profile: string; name: string }): Promise<string | null>;
  soulStoreWrite?(input: { profile: string; name: string; content: string }): Promise<boolean>;
  soulStoreRemove?(input: { profile: string; name: string }): Promise<boolean>;
}

function nativeBridge(): NativeSoulBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return window.hermesDesktop as NativeSoulBridge | undefined;
}

export function createNativeBackend(bridge: NativeSoulBridge): SoulStoreBackend {
  return {
    kind: "native",
    async read(profile, name) {
      const value = await bridge.soulStoreRead!({ profile, name });
      return value ?? null;
    },
    async write(profile, name, content) {
      await bridge.soulStoreWrite!({ profile, name, content });
    },
    async remove(profile, name) {
      await bridge.soulStoreRemove!({ profile, name });
    },
  };
}

const LOCAL_PREFIX = "hermes.soul-store.v1";

export function createLocalBackend(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">): SoulStoreBackend {
  const key = (profile: string, name: string) => `${LOCAL_PREFIX}:${profile}:${name}`;
  return {
    kind: "local",
    async read(profile, name) {
      return storage.getItem(key(profile, name));
    },
    async write(profile, name, content) {
      storage.setItem(key(profile, name), content);
    },
    async remove(profile, name) {
      storage.removeItem(key(profile, name));
    },
  };
}

export function createMemoryBackend(): SoulStoreBackend & { files: Map<string, string> } {
  const files = new Map<string, string>();
  const key = (profile: string, name: string) => `${profile}/${name}`;
  return {
    kind: "local",
    files,
    async read(profile, name) {
      return files.get(key(profile, name)) ?? null;
    },
    async write(profile, name, content) {
      files.set(key(profile, name), content);
    },
    async remove(profile, name) {
      files.delete(key(profile, name));
    },
  };
}

export function isMissingCommandError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /command\s+\S*\s*not found|unknown command|not allowed|did not find/i.test(message);
}

/**
 * 首选本机文件；外壳还没有 soul_store 命令（UI 先热更新到新版）时
 * 整体退回 secondary，之后不再尝试，避免数据在两处来回分裂。
 */
export function createFallbackBackend(primary: SoulStoreBackend, secondary: SoulStoreBackend): SoulStoreBackend {
  let active: SoulStoreBackend = primary;
  const run = async <T,>(op: (backend: SoulStoreBackend) => Promise<T>): Promise<T> => {
    try {
      return await op(active);
    } catch (error) {
      if (active === primary && isMissingCommandError(error)) {
        active = secondary;
        return op(active);
      }
      throw error;
    }
  };
  return {
    get kind() {
      return active.kind;
    },
    read: (profile, name) => run((b) => b.read(profile, name)),
    write: (profile, name, content) => run((b) => b.write(profile, name, content)),
    remove: (profile, name) => run((b) => b.remove(profile, name)),
  };
}

function browserStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
  } catch {
    // 隐私模式等场景 localStorage 可能直接抛错。
  }
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, v),
    removeItem: (k) => void mem.delete(k),
  };
}

let defaultBackend: SoulStoreBackend | null = null;

export function getSoulStoreBackend(): SoulStoreBackend {
  if (defaultBackend) return defaultBackend;
  const local = createLocalBackend(browserStorage());
  const bridge = nativeBridge();
  const canUseNative =
    runtime.platform === "tauri" &&
    !runtime.isRemote() &&
    typeof bridge?.soulStoreRead === "function" &&
    typeof bridge?.soulStoreWrite === "function" &&
    typeof bridge?.soulStoreRemove === "function";
  defaultBackend = canUseNative ? createFallbackBackend(createNativeBackend(bridge!), local) : local;
  return defaultBackend;
}

/** 仅测试用。 */
export function setSoulStoreBackendForTests(backend: SoulStoreBackend | null): void {
  defaultBackend = backend;
}

// ── 索引 ─────────────────────────────────────────────────────

export function emptyIndex(): SoulStoreIndex {
  return { schema: SOUL_STORE_SCHEMA, versions: [], presets: [] };
}

const VERSION_SOURCES = new Set<string>(Object.keys(SOUL_SOURCE_LABELS));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanVersion(raw: unknown): SoulVersionMeta | null {
  if (!isRecord(raw)) return null;
  const { id, createdAt, source, note, hash, chars } = raw;
  if (typeof id !== "string" || !ID_RE.test(id)) return null;
  if (typeof createdAt !== "number" || typeof hash !== "string") return null;
  return {
    id,
    createdAt,
    source: typeof source === "string" && VERSION_SOURCES.has(source) ? (source as SoulVersionSource) : "manual",
    note: typeof note === "string" && note ? note : undefined,
    hash,
    chars: typeof chars === "number" ? chars : 0,
  };
}

function cleanPreset(raw: unknown): SoulPresetMeta | null {
  if (!isRecord(raw)) return null;
  const { id, name, createdAt, updatedAt, hash, chars, origin } = raw;
  if (typeof id !== "string" || !ID_RE.test(id) || typeof name !== "string") return null;
  if (typeof hash !== "string") return null;
  const created = typeof createdAt === "number" ? createdAt : 0;
  return {
    id,
    name,
    createdAt: created,
    updatedAt: typeof updatedAt === "number" ? updatedAt : created,
    hash,
    chars: typeof chars === "number" ? chars : 0,
    origin:
      isRecord(origin) && origin.kind === "market" && typeof origin.personaId === "string"
        ? { kind: "market", personaId: origin.personaId, personaName: String(origin.personaName ?? "") }
        : undefined,
  };
}

/** 宽松解析：字段缺失或损坏的条目直接跳过，不让一条坏数据拖垮整页。 */
export function parseIndex(raw: string | null): SoulStoreIndex {
  if (!raw) return emptyIndex();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyIndex();
  }
  if (!isRecord(data)) return emptyIndex();
  const versions = Array.isArray(data.versions)
    ? data.versions.map(cleanVersion).filter((v): v is SoulVersionMeta => v !== null)
    : [];
  versions.sort((a, b) => b.createdAt - a.createdAt);
  const presets = Array.isArray(data.presets)
    ? data.presets.map(cleanPreset).filter((p): p is SoulPresetMeta => p !== null)
    : [];
  return {
    schema: SOUL_STORE_SCHEMA,
    versions,
    presets,
    lastKnownHash: typeof data.lastKnownHash === "string" ? data.lastKnownHash : undefined,
  };
}

export function parseDraft(raw: string | null): SoulDraft | null {
  if (!raw) return null;
  try {
    const data: unknown = JSON.parse(raw);
    if (!isRecord(data) || typeof data.content !== "string") return null;
    return {
      content: data.content,
      baseHash: typeof data.baseHash === "string" ? data.baseHash : "",
      updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;

let idCounter = 0;
export function newSoulId(prefix: "v" | "p", now: number): string {
  idCounter = (idCounter + 1) % 1_000_000;
  const rand = Math.random().toString(36).slice(2, 8) || "0";
  return `${prefix}-${now.toString(36)}-${idCounter.toString(36)}${rand}`;
}

export function normalizePresetName(name: string): string {
  return name.replace(/\s+/g, " ").trim().slice(0, SOUL_PRESET_NAME_MAX);
}

function uniquePresetName(presets: readonly SoulPresetMeta[], wanted: string, exceptId?: string): string {
  const taken = new Set(presets.filter((p) => p.id !== exceptId).map((p) => p.name));
  if (!taken.has(wanted)) return wanted;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${wanted} (${i})`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${wanted} (${Date.now()})`;
}

// ── 串行化：同一档案的索引读改写排队执行 ─────────────────────

const queues = new Map<string, Promise<unknown>>();

function serialize<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  queues.set(
    key,
    next.catch(() => undefined),
  );
  return next;
}

// ── SoulStore ────────────────────────────────────────────────

export interface SoulStoreOptions {
  backend?: SoulStoreBackend;
  now?: () => number;
  maxVersions?: number;
}

export class SoulStore {
  readonly profile: string;
  private readonly backend: SoulStoreBackend;
  private readonly now: () => number;
  private readonly maxVersions: number;

  constructor(profile: string, options: SoulStoreOptions = {}) {
    this.profile = profile;
    this.backend = options.backend ?? getSoulStoreBackend();
    this.now = options.now ?? Date.now;
    this.maxVersions = options.maxVersions ?? SOUL_MAX_VERSIONS;
  }

  get backendKind(): "native" | "local" {
    return this.backend.kind;
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    return serialize(`${this.backend.kind}:${this.profile}`, task);
  }

  async loadIndex(): Promise<SoulStoreIndex> {
    return parseIndex(await this.backend.read(this.profile, "index.json"));
  }

  private async saveIndex(index: SoulStoreIndex): Promise<void> {
    await this.backend.write(this.profile, "index.json", `${JSON.stringify(index, null, 2)}\n`);
  }

  private async mutate<T>(fn: (index: SoulStoreIndex) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const index = await this.loadIndex();
      const before = JSON.stringify(index);
      const result = await fn(index);
      // 没变化就不写：只打开页面、从未用过这些功能的档案不会多出 soul/ 目录。
      if (JSON.stringify(index) !== before) await this.saveIndex(index);
      return result;
    });
  }

  async readVersion(id: string): Promise<string | null> {
    if (!ID_RE.test(id)) return null;
    return this.backend.read(this.profile, `versions/${id}.md`);
  }

  async readPreset(id: string): Promise<string | null> {
    if (!ID_RE.test(id)) return null;
    return this.backend.read(this.profile, `presets/${id}.md`);
  }

  /** 在已加锁的 index 上追加版本；与最新版本内容相同则不重复记录。 */
  private async pushVersion(
    index: SoulStoreIndex,
    content: string,
    source: SoulVersionSource,
    note?: string,
  ): Promise<SoulVersionMeta> {
    const hash = hashSoul(content);
    const latest = index.versions[0];
    if (latest && latest.hash === hash) return latest;
    const createdAt = Math.max(this.now(), (latest?.createdAt ?? 0) + 1);
    const meta: SoulVersionMeta = {
      id: newSoulId("v", createdAt),
      createdAt,
      source,
      note: note?.trim() ? note.trim().slice(0, 200) : undefined,
      hash,
      chars: content.length,
    };
    await this.backend.write(this.profile, `versions/${meta.id}.md`, content);
    index.versions.unshift(meta);
    const dropped = index.versions.splice(this.maxVersions);
    for (const old of dropped) {
      try {
        await this.backend.remove(this.profile, `versions/${old.id}.md`);
      } catch {
        // 清理失败不影响主流程，文件留着也无害。
      }
    }
    return meta;
  }

  async addVersion(content: string, source: SoulVersionSource, note?: string): Promise<SoulVersionMeta> {
    return this.mutate((index) => this.pushVersion(index, content, source, note));
  }

  /**
   * 写入 SOUL.md 之前调用：确保即将被覆盖的内容已经在历史里。
   * 首次使用时把原有内容记为「原有内容」，此后与历史对不上就记为「外部修改」。
   */
  async preserveBeforeWrite(current: string, exists: boolean): Promise<void> {
    if (!exists || current.trim().length === 0) return;
    await this.mutate(async (index) => {
      const hash = hashSoul(current);
      if (index.versions[0]?.hash === hash) return;
      await this.pushVersion(index, current, index.versions.length === 0 ? "initial" : "external");
    });
  }

  /** SOUL.md 写入成功后调用：记录新内容并更新 lastKnownHash。 */
  async recordWrite(content: string, source: SoulVersionSource, note?: string): Promise<SoulVersionMeta> {
    return this.mutate(async (index) => {
      const meta = await this.pushVersion(index, content, source, note);
      index.lastKnownHash = meta.hash;
      return meta;
    });
  }

  /**
   * 打开页面或重新拉取时调用。桌面端写过 SOUL.md、而现在内容对不上，
   * 说明被别处改过（手工编辑、CLI、其他工具）：把新内容记一个版本。
   */
  async noteServerContent(content: string, exists: boolean): Promise<boolean> {
    return this.mutate(async (index) => {
      if (!index.lastKnownHash) return false;
      const hash = hashSoul(content);
      if (hash === index.lastKnownHash) return false;
      index.lastKnownHash = hash;
      if (!exists) return true;
      await this.pushVersion(index, content, "external");
      return true;
    });
  }

  // ── 预设 ──

  async createPreset(input: { name: string; content: string; origin?: SoulPresetOrigin }): Promise<SoulPresetMeta> {
    const name = normalizePresetName(input.name);
    if (!name) throw new Error("请给预设起个名字");
    return this.mutate(async (index) => {
      const now = this.now();
      const meta: SoulPresetMeta = {
        id: newSoulId("p", now),
        name: uniquePresetName(index.presets, name),
        createdAt: now,
        updatedAt: now,
        hash: hashSoul(input.content),
        chars: input.content.length,
        origin: input.origin,
      };
      await this.backend.write(this.profile, `presets/${meta.id}.md`, input.content);
      index.presets.push(meta);
      return meta;
    });
  }

  async updatePresetContent(id: string, content: string): Promise<SoulPresetMeta> {
    return this.mutate(async (index) => {
      const preset = index.presets.find((p) => p.id === id);
      if (!preset) throw new Error("预设不存在或已被删除");
      await this.backend.write(this.profile, `presets/${id}.md`, content);
      preset.hash = hashSoul(content);
      preset.chars = content.length;
      preset.updatedAt = this.now();
      return { ...preset };
    });
  }

  async renamePreset(id: string, name: string): Promise<SoulPresetMeta> {
    const clean = normalizePresetName(name);
    if (!clean) throw new Error("预设名称不能为空");
    return this.mutate(async (index) => {
      const preset = index.presets.find((p) => p.id === id);
      if (!preset) throw new Error("预设不存在或已被删除");
      preset.name = uniquePresetName(index.presets, clean, id);
      preset.updatedAt = this.now();
      return { ...preset };
    });
  }

  async duplicatePreset(id: string): Promise<SoulPresetMeta> {
    return this.mutate(async (index) => {
      const source = index.presets.find((p) => p.id === id);
      if (!source) throw new Error("预设不存在或已被删除");
      const content = await this.backend.read(this.profile, `presets/${id}.md`);
      if (content === null) throw new Error("预设内容丢失，无法复制");
      const now = this.now();
      const meta: SoulPresetMeta = {
        ...source,
        id: newSoulId("p", now),
        name: uniquePresetName(index.presets, normalizePresetName(`${source.name} 副本`)),
        createdAt: now,
        updatedAt: now,
      };
      await this.backend.write(this.profile, `presets/${meta.id}.md`, content);
      const at = index.presets.findIndex((p) => p.id === id);
      index.presets.splice(at + 1, 0, meta);
      return meta;
    });
  }

  async deletePreset(id: string): Promise<void> {
    await this.mutate(async (index) => {
      index.presets = index.presets.filter((p) => p.id !== id);
      await this.backend.remove(this.profile, `presets/${id}.md`);
    });
  }

  // ── 草稿 ──

  async readDraft(): Promise<SoulDraft | null> {
    return parseDraft(await this.backend.read(this.profile, "draft.json"));
  }

  async writeDraft(draft: SoulDraft): Promise<void> {
    await this.exclusive(() => this.backend.write(this.profile, "draft.json", JSON.stringify(draft)));
  }

  async clearDraft(): Promise<void> {
    await this.exclusive(() => this.backend.remove(this.profile, "draft.json"));
  }
}

const stores = new Map<string, SoulStore>();

export function soulStoreFor(profile: string): SoulStore {
  const backend = getSoulStoreBackend();
  const key = `${backend.kind}:${profile}`;
  let store = stores.get(key);
  if (!store) {
    store = new SoulStore(profile, { backend });
    stores.set(key, store);
  }
  return store;
}

/** 仅测试用。 */
export function resetSoulStoresForTests(): void {
  stores.clear();
  queues.clear();
  defaultBackend = null;
}
