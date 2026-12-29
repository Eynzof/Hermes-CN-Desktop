import { peekUiValue, readUiValue, writeUiValue } from "@/lib/ui-store";
import { sessionStorageKey, sessionOwnerKey } from "@/lib/connection-scope";

const STORAGE_KEY = "hermes:gateway-session-map";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 200;

interface SessionEntry {
  persistentId: string;
  ts: number;
}

type SessionMap = Record<string, SessionEntry>;

// Persisted aliases identify history, but do not prove a handle exists in the
// current Core process. Revalidate after every transport disconnect.
interface SessionAttachment {
  persistentId: string;
  owner?: string;
  subscriptionId?: string;
  replayEpoch?: string;
}

// A display bucket has one selected owner. Other profiles may have live
// subscriptions for the same id and must retain their independent fences.
const attachedSessions = new Map<string, SessionAttachment>();
const selected = new Map<string, string>();
let connectionGeneration = 0;

export function attachmentGeneration(): number { return connectionGeneration; }
export function sessionAttachment(id: string, profile?: string): SessionAttachment | undefined {
  const key = profile ? sessionOwnerKey(profile, id) : selected.get(sessionOwnerKey("", id));
  return key ? attachedSessions.get(key) : undefined;
}
export function isGatewaySessionAttached(id: string): boolean { return Boolean(sessionAttachment(id)); }
export function detachGatewaySession(id: string, owner?: string): void {
  const display = sessionOwnerKey("", id);
  const key = owner ? sessionOwnerKey(owner, id) : selected.get(display);
  if (key) attachedSessions.delete(key);
  if (key === selected.get(display) || !sessionAttachment(id)?.owner) {
    selected.delete(display);
    attachedSessions.delete(display);
  }
}
export function invalidateAttachedSessions(): void {
  attachedSessions.clear();
  selected.clear();
  connectionGeneration++;
}

let parsedCache: { raw: unknown; map: Readonly<SessionMap> } | null = null;

/**
 * 侧栏每次重渲染都会按「会话 × 运行时」逐个查别名，而整张表一次拷贝加校验的开销随对话数增长，
 * 每查一次就重来一遍会让长时间不刷新的窗口越来越慢。存储里的那份没换就直接用上次的结果。
 */
function readMap(): Readonly<SessionMap> {
  const raw = peekUiValue(sessionStorageKey(STORAGE_KEY));
  if (raw !== undefined && parsedCache?.raw === raw) return parsedCache.map;
  const map = parseMap();
  // 旧格式迁移时 parseMap 会写回新表，raw 已经过期，下次读按新表重新缓存。
  parsedCache = { raw, map };
  return map;
}

function parseMap(): SessionMap {
  const parsed = readUiValue<unknown>(sessionStorageKey(STORAGE_KEY), {});
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {};
  }

  if (typeof Object.values(parsed)[0] === "string") {
    const migrated: SessionMap = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") {
        migrated[key] = { persistentId: value, ts: Date.now() };
      }
    }
    writeMap(migrated);
    return migrated;
  }

  const clean: SessionMap = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!key || !value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    if (typeof entry.persistentId !== "string" || !entry.persistentId) continue;
    if (typeof entry.ts !== "number" || !Number.isFinite(entry.ts)) continue;
    clean[key] = { persistentId: entry.persistentId, ts: entry.ts };
  }
  return clean;
}

function writeMap(map: SessionMap) {
  writeUiValue(sessionStorageKey(STORAGE_KEY), map);
}

function pruneExpired(map: Readonly<SessionMap>): SessionMap {
  const now = Date.now();
  const entries = Object.entries(map).filter(
    ([, entry]) => now - entry.ts < MAX_AGE_MS,
  );

  if (entries.length <= MAX_ENTRIES) {
    return Object.fromEntries(entries);
  }

  entries.sort((a, b) => b[1].ts - a[1].ts);
  return Object.fromEntries(entries.slice(0, MAX_ENTRIES));
}

export function rememberSessionMapping(
  gatewaySessionId: string,
  persistentSessionId: string,
  owner?: string,
  result?: Record<string, unknown>,
) {
  if (!gatewaySessionId || !persistentSessionId) return;
  const key = sessionOwnerKey(owner ?? "", gatewaySessionId);
  selected.set(sessionOwnerKey("", gatewaySessionId), key);
  attachedSessions.set(key, {
    persistentId: persistentSessionId,
    owner,
    subscriptionId: typeof result?.subscription_id === "string" ? result.subscription_id : undefined,
    replayEpoch: typeof result?.replay_epoch === "string" ? result.replay_epoch : undefined,
  });
  rememberSessionAlias(gatewaySessionId, persistentSessionId);
}

export function rememberSessionAlias(gatewaySessionId: string, persistentSessionId: string) {
  if (!gatewaySessionId || !persistentSessionId || gatewaySessionId === persistentSessionId) return;
  const map = pruneExpired(readMap());
  map[gatewaySessionId] = { persistentId: persistentSessionId, ts: Date.now() };
  writeMap(map);
}

export function resolvePersistentSessionId(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined;
  if (sessionAttachment(sessionId)?.persistentId === sessionId) return sessionId;
  const entry = readMap()[sessionId];
  if (!entry) return sessionId;
  if (Date.now() - entry.ts > MAX_AGE_MS) return sessionId;
  return entry.persistentId;
}

/** 网关 id 对应的存档 id（不管记录多旧）；本身就是存档 id 或查不到时原样返回。 */
export function persistentSessionIdOf(sessionId: string): string {
  return readMap()[sessionId]?.persistentId ?? sessionId;
}

export function resolveGatewaySessionId(
  sessionId: string | undefined,
  accept?: (gatewayId: string) => boolean,
): string | undefined {
  if (!sessionId) return undefined;
  if (sessionAttachment(sessionId)?.persistentId === sessionId && (!accept || accept(sessionId))) return sessionId;
  const map = readMap();
  const now = Date.now();
  // Several gateway ids can point at one persistent id (a map persisted across
  // an app relaunch, a reconnect / re-resume minting a fresh id). Object
  // iteration order is insertion order, so returning the first match hands back
  // the *oldest* (dead) id — detail then renders an empty runtime bucket while
  // the live one keeps streaming. Pick the newest live mapping instead.
  let bestId: string | undefined;
  let bestTs = -Infinity;
  for (const [gatewayId, entry] of Object.entries(map)) {
    if (entry.persistentId === sessionId && now - entry.ts < MAX_AGE_MS && entry.ts > bestTs && (!accept || accept(gatewayId))) {
      bestId = gatewayId;
      bestTs = entry.ts;
    }
  }
  return bestId;
}

interface ResolveSessionIdAliasOptions {
  includeExpired?: boolean;
}

export function resolveSessionIdAliases(
  sessionId: string | undefined,
  options: ResolveSessionIdAliasOptions = {},
): string[] {
  if (!sessionId) return [];
  const normalized = sessionId.trim();
  if (!normalized) return [];

  const aliases = new Set<string>([normalized]);
  const map = readMap();
  const now = Date.now();
  const isFresh = (entry: SessionEntry) => now - entry.ts <= MAX_AGE_MS;
  const isUsable = (entry: SessionEntry) => options.includeExpired || isFresh(entry);

  const direct = map[normalized];
  if (direct && isUsable(direct)) {
    aliases.add(direct.persistentId);
  }

  for (const [gatewayId, entry] of Object.entries(map)) {
    if (!isUsable(entry)) continue;
    if (gatewayId === normalized || entry.persistentId === normalized) {
      aliases.add(gatewayId);
      aliases.add(entry.persistentId);
    }
  }

  return Array.from(aliases);
}
