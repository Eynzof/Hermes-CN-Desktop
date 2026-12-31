import { MutationOkResponse } from "@hermes/protocol";
import { withProfileQuery } from "@/lib/session-profile";
import { putJSON } from "@/lib/transport";
import {
  estimateToolTokens,
  isToolEnabledByFilter,
  type McpRichToolInfo,
  type NormalizedMcpToolFilter,
} from "./mcp-tools";

export type ExposureMode = "direct" | "deferred" | "codemode" | "hidden";

export interface ToolSearchPinningConfig {
  /** Valid exposure overrides parsed identically to Core `ToolSearchConfig.from_raw`. */
  exposure: Record<string, ExposureMode>;
  /** Raw exposure mapping as present in config.yaml (used for clean null-clearing). */
  rawExposure: Record<string, unknown>;
  /** Ordered, deduplicated `tools.tool_search.always_load` list. */
  alwaysLoad: string[];
}

export interface McpServerPinSummary {
  /** True when the whole server is exposed directly (`exposure[name] === "direct"`). */
  serverDirect: boolean;
  /** Number of enabled single tools pinned via `always_load` (or prefix-matched when unprobed). */
  pinnedCount: number;
  /** Estimated fixed context tokens for pinned tools when tools have been probed. */
  pinnedTokens?: number;
  /** Effective server exposure override if any. */
  exposureMode: ExposureMode | null;
}

export interface PinnedToolsStats {
  pinnedCount: number;
  pinnedTokens: number;
}

export interface DrawerPinningUpdateInput {
  serverName: string;
  tools: readonly McpRichToolInfo[];
  baselineEnabledMap?: Record<string, boolean>;
  enabledDraftMap: Record<string, boolean>;
  pinnedDraftMap: Record<string, boolean>;
  serverDirectDraft: boolean;
  currentPinning: ToolSearchPinningConfig;
}

export const EMPTY_TOOL_SEARCH_PINNING_CONFIG: ToolSearchPinningConfig = Object.freeze({
  exposure: Object.freeze({}),
  rawExposure: Object.freeze({}),
  alwaysLoad: Object.freeze([]) as unknown as string[],
});

const MCP_TOOL_NAME_PREFIX = "mcp__";
const MCP_TOOL_NAME_MAX_LENGTH = 64;
const MCP_TOOL_NAME_HASH_LENGTH = 8;
const VALID_EXPOSURE_MODES = new Set<ExposureMode>(["direct", "deferred", "codemode", "hidden"]);

// FIPS 180-4 SHA-256 round constants (first 32 bits of fractional parts of cube roots of first 64 primes)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

/**
 * Pure synchronous UTF-8 SHA-256 hex digest (FIPS 180-4).
 * Matches Python `hashlib.sha256(s.encode("utf-8")).hexdigest()` without WebCrypto async races.
 */
export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const len = bytes.length;
  const totalLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const view = new DataView(padded.buffer);
  const bitLen = len * 8;
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, "0"))
    .join("");
}

/**
 * Mirrors Core `tools/mcp/schema.py:sanitize_mcp_name_component`.
 * Uses `/u` so non-BMP codepoints map 1:1 with Python's `re.sub(r"[^A-Za-z0-9_]", "_", ...)`.
 */
export function sanitizeMcpNameComponent(value: string): string {
  return String(value ?? "").replace(/[^A-Za-z0-9_]/gu, "_");
}

/**
 * Mirrors Core `tools/mcp/schema.py:mcp_prefixed_tool_name`:
 * `mcp__<sanitizedServer>__<sanitizedTool>`, clamped to 64 chars with `_<sha256[:8]>` when longer.
 */
export function mcpPrefixedToolName(serverName: string, toolName: string): string {
  const fullName = `${MCP_TOOL_NAME_PREFIX}${sanitizeMcpNameComponent(serverName)}__${sanitizeMcpNameComponent(toolName)}`;
  if (fullName.length <= MCP_TOOL_NAME_MAX_LENGTH) {
    return fullName;
  }
  const suffix = `_${sha256HexSync(fullName).slice(0, MCP_TOOL_NAME_HASH_LENGTH)}`;
  return fullName.slice(0, MCP_TOOL_NAME_MAX_LENGTH - suffix.length) + suffix;
}

export function mcpServerToolPrefix(serverName: string): string {
  return `${MCP_TOOL_NAME_PREFIX}${sanitizeMcpNameComponent(serverName)}__`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeExposureMode(value: unknown): ExposureMode | null {
  if (value === null || value === undefined) return null;
  const mode = String(value).trim().toLowerCase() as ExposureMode;
  return VALID_EXPOSURE_MODES.has(mode) ? mode : null;
}

/**
 * Extracts `tools.tool_search.exposure` and `tools.tool_search.always_load`
 * from `GET /api/config` matching Core `ToolSearchConfig.from_raw`.
 */
export function readToolSearchPinningConfig(
  config: Record<string, unknown> | null | undefined,
): ToolSearchPinningConfig {
  if (!isPlainRecord(config)) return EMPTY_TOOL_SEARCH_PINNING_CONFIG;
  const tools = isPlainRecord(config.tools) ? config.tools : null;
  const toolSearch = tools && isPlainRecord(tools.tool_search) ? tools.tool_search : null;
  if (!toolSearch) return EMPTY_TOOL_SEARCH_PINNING_CONFIG;

  const exposure: Record<string, ExposureMode> = {};
  const rawExposure: Record<string, unknown> = {};
  if (isPlainRecord(toolSearch.exposure)) {
    for (const [rawKey, rawVal] of Object.entries(toolSearch.exposure)) {
      rawExposure[rawKey] = rawVal;
      const key = rawKey.trim();
      if (!key) continue;
      const mode = normalizeExposureMode(rawVal);
      if (mode) {
        exposure[key] = mode;
      }
    }
  }

  const alwaysLoad: string[] = [];
  if (Array.isArray(toolSearch.always_load)) {
    const seen = new Set<string>();
    for (const item of toolSearch.always_load) {
      if (typeof item !== "string" && typeof item !== "number") continue;
      const clean = String(item).trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      alwaysLoad.push(clean);
    }
  }

  return { exposure, rawExposure, alwaysLoad };
}

/**
 * Effective server exposure mode matching Core `exposure_for_tool` precedence:
 * `mcp-<serverName>` toolset key takes precedence over `<serverName>`.
 */
export function getServerExposureMode(
  serverName: string,
  pinning: ToolSearchPinningConfig,
): ExposureMode | null {
  const toolsetKey = `mcp-${serverName}`;
  if (Object.prototype.hasOwnProperty.call(pinning.exposure, toolsetKey)) {
    return pinning.exposure[toolsetKey] ?? null;
  }
  if (Object.prototype.hasOwnProperty.call(pinning.exposure, serverName)) {
    return pinning.exposure[serverName] ?? null;
  }
  return null;
}

export function isServerPinnedDirect(
  serverName: string,
  pinning: ToolSearchPinningConfig,
): boolean {
  return getServerExposureMode(serverName, pinning) === "direct";
}

function unprobedPrefixMatchLength(serverName: string, entry: string): number {
  const prefix = mcpServerToolPrefix(serverName);
  if (entry.startsWith(prefix) && entry.length > prefix.length) {
    return prefix.length;
  }
  const clampedLimit = MCP_TOOL_NAME_MAX_LENGTH - (MCP_TOOL_NAME_HASH_LENGTH + 1);
  if (prefix.length > clampedLimit) {
    const truncated = prefix.slice(0, clampedLimit);
    if (
      entry.length === MCP_TOOL_NAME_MAX_LENGTH &&
      entry.startsWith(truncated) &&
      /^_[0-9a-f]{8}$/.test(entry.slice(clampedLimit))
    ) {
      return truncated.length;
    }
  }
  return 0;
}

function isShadowedBySibling(
  serverName: string,
  matchLen: number,
  entry: string,
  siblings: readonly string[],
): boolean {
  const selfExact = sanitizeMcpNameComponent(serverName) === serverName;
  return siblings.some((other) => {
    if (other === serverName) return false;
    const otherLen = unprobedPrefixMatchLength(other, entry);
    if (otherLen > matchLen) return true;
    if (otherLen === matchLen) {
      const otherExact = sanitizeMcpNameComponent(other) === other;
      if (otherExact !== selfExact) return otherExact;
      return other < serverName;
    }
    return false;
  });
}

export function countServerPinnedTools(
  serverName: string,
  pinning: ToolSearchPinningConfig,
  options?: {
    tools?: readonly McpRichToolInfo[];
    filter?: NormalizedMcpToolFilter;
    allServerNames?: readonly string[];
    claimedWireNames?: ReadonlySet<string>;
  },
): McpServerPinSummary {
  const exposureMode = getServerExposureMode(serverName, pinning);
  const serverDirect = exposureMode === "direct";
  const alwaysLoadSet = new Set(pinning.alwaysLoad);

  if (options?.tools && options.tools.length > 0) {
    let pinnedCount = 0;
    let pinnedTokens = 0;
    for (const tool of options.tools) {
      const enabled = options.filter
        ? isToolEnabledByFilter(tool.name, options.filter)
        : true;
      if (!enabled) continue;
      const tokens = estimateToolTokens(tool);
      if (serverDirect) {
        pinnedCount += 1;
        pinnedTokens += tokens;
      } else if (alwaysLoadSet.has(mcpPrefixedToolName(serverName, tool.name))) {
        pinnedCount += 1;
        pinnedTokens += tokens;
      }
    }
    return { serverDirect, pinnedCount, pinnedTokens, exposureMode };
  }

  const claimed = options?.claimedWireNames;
  const filter = options?.filter;
  if (filter?.mode === "include") {
    const includeWireSet = new Set(
      filter.include.map((toolName) => mcpPrefixedToolName(serverName, toolName)),
    );
    let pinnedCount = 0;
    for (const entry of pinning.alwaysLoad) {
      if (claimed?.has(entry)) continue;
      if (includeWireSet.has(entry)) {
        pinnedCount += 1;
      }
    }
    return { serverDirect, pinnedCount, exposureMode };
  }

  const excludedWireSet =
    filter?.mode === "exclude" && filter.exclude.length > 0
      ? new Set(filter.exclude.map((toolName) => mcpPrefixedToolName(serverName, toolName)))
      : null;

  let pinnedCount = 0;
  const siblings = options?.allServerNames ?? [];
  for (const entry of pinning.alwaysLoad) {
    if (claimed?.has(entry)) continue;
    if (excludedWireSet?.has(entry)) continue;
    const matchLen = unprobedPrefixMatchLength(serverName, entry);
    if (matchLen === 0) continue;
    if (!isShadowedBySibling(serverName, matchLen, entry, siblings)) {
      pinnedCount += 1;
    }
  }

  return { serverDirect, pinnedCount, exposureMode };
}

export function buildInitialPinnedDraftMap(
  serverName: string,
  tools: readonly McpRichToolInfo[],
  pinning: ToolSearchPinningConfig,
): Record<string, boolean> {
  const alwaysLoadSet = new Set(pinning.alwaysLoad);
  const map: Record<string, boolean> = {};
  for (const tool of tools) {
    map[tool.name] = alwaysLoadSet.has(mcpPrefixedToolName(serverName, tool.name));
  }
  return map;
}

export function computePinnedToolsStats(
  tools: readonly McpRichToolInfo[],
  enabledDraftMap: Record<string, boolean>,
  pinnedDraftMap: Record<string, boolean>,
  serverDirectDraft: boolean,
): PinnedToolsStats {
  let pinnedCount = 0;
  let pinnedTokens = 0;
  for (const tool of tools) {
    if (!enabledDraftMap[tool.name]) continue;
    if (serverDirectDraft || pinnedDraftMap[tool.name]) {
      pinnedCount += 1;
      pinnedTokens += estimateToolTokens(tool);
    }
  }
  return { pinnedCount, pinnedTokens };
}

/**
 * Builds a sparse `PUT /api/config` patch toggling whole-server direct exposure.
 *
 * Core contract notes (verified against `hermes_cli/web_models.py` & `tools/deferral.py`):
 * - `ConfigUpdate.unset` rejects any path outside `personalities` / `agent.personalities` with 422.
 * - Writing `"deferred"` shadows `always_load` in `classify_tool_name` (breaking per-tool pins).
 * - Writing `null` replaces `"direct"` via `_deep_merge` (safe for dotted server names, leaves all
 *   sibling servers untouched, passes `validate_config_structure`, and is ignored by
 *   `ToolSearchConfig.from_raw` so `always_load` continues working).
 */
export function buildServerDirectPinPatch(
  serverName: string,
  direct: boolean,
  currentPinning: ToolSearchPinningConfig,
): Record<string, unknown> | null {
  const toolsetKey = `mcp-${serverName}`;
  const exposurePatch: Record<string, string | null> = {};

  if (direct) {
    if (isServerPinnedDirect(serverName, currentPinning)) {
      return null;
    }
    exposurePatch[serverName] = "direct";
    if (
      Object.prototype.hasOwnProperty.call(currentPinning.rawExposure, toolsetKey) &&
      currentPinning.exposure[toolsetKey] !== "direct"
    ) {
      exposurePatch[toolsetKey] = null;
    }
  } else {
    if (!isServerPinnedDirect(serverName, currentPinning)) {
      return null;
    }
    if (currentPinning.exposure[serverName] === "direct") {
      exposurePatch[serverName] = null;
    }
    if (currentPinning.exposure[toolsetKey] === "direct") {
      exposurePatch[toolsetKey] = null;
    }
    // Also clear any shadowed deferred/codemode on the paired key so turning off
    // `mcp-<server>: direct` does not uncover `<server>: deferred` and break `always_load`.
    if (
      currentPinning.exposure[serverName] === "deferred" ||
      currentPinning.exposure[serverName] === "codemode"
    ) {
      exposurePatch[serverName] = null;
    }
    if (
      currentPinning.exposure[toolsetKey] === "deferred" ||
      currentPinning.exposure[toolsetKey] === "codemode"
    ) {
      exposurePatch[toolsetKey] = null;
    }
    if (Object.keys(exposurePatch).length === 0) {
      exposurePatch[serverName] = null;
    }
  }

  return {
    tools: {
      tool_search: {
        exposure: exposurePatch,
      },
    },
  };
}

function stringArrayEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function countDirtyDrawerChanges(
  tools: readonly McpRichToolInfo[],
  baselineEnabledMap: Record<string, boolean>,
  draftEnabledMap: Record<string, boolean>,
  baselinePinnedMap: Record<string, boolean>,
  draftPinnedMap: Record<string, boolean>,
  baselineServerDirect: boolean,
  draftServerDirect: boolean,
): number {
  let diff = baselineServerDirect !== draftServerDirect ? 1 : 0;
  for (const tool of tools) {
    const enabledBefore = Boolean(baselineEnabledMap[tool.name]);
    const enabledAfter = Boolean(draftEnabledMap[tool.name]);
    const pinBefore = Boolean(baselinePinnedMap[tool.name]);
    const pinAfter = Boolean(draftPinnedMap[tool.name]);
    const enabledChanged = enabledBefore !== enabledAfter;
    const effectivePinChanged = (enabledBefore && pinBefore) !== (enabledAfter && pinAfter);
    const pendingDisabledUnpin = !enabledBefore && !enabledAfter && pinBefore && !pinAfter;
    if (enabledChanged || effectivePinChanged || pendingDisabledUnpin) {
      diff += 1;
    }
  }
  return diff;
}

/**
 * Builds a single sparse `PUT /api/config` patch for drawer pinning changes
 * (`exposure` and/or `always_load`), preserving all unrelated services and built-in tools.
 * Returns `null` when no effective pinning changes need to be written.
 */
export function buildDrawerPinningPatch({
  serverName,
  tools,
  baselineEnabledMap,
  enabledDraftMap,
  pinnedDraftMap,
  serverDirectDraft,
  currentPinning,
}: DrawerPinningUpdateInput): Record<string, unknown> | null {
  const knownWireNames = new Set<string>();
  const desiredWireNames = new Set<string>();
  const desiredOrdered: string[] = [];
  const preserveDisabledWireNames = new Set<string>();

  for (const tool of tools) {
    const wire = mcpPrefixedToolName(serverName, tool.name);
    knownWireNames.add(wire);
    const enabled = Boolean(enabledDraftMap[tool.name]);
    const pinned = Boolean(pinnedDraftMap[tool.name]);
    if (enabled && pinned) {
      if (!desiredWireNames.has(wire)) {
        desiredWireNames.add(wire);
        desiredOrdered.push(wire);
      }
    } else if (
      !enabled &&
      pinned &&
      baselineEnabledMap &&
      baselineEnabledMap[tool.name] === false
    ) {
      // Keep pre-existing always_load entry untouched when the tool was already disabled on open
      // and the user did not newly disable it in this edit session.
      preserveDisabledWireNames.add(wire);
    }
  }

  const nextAlwaysLoad: string[] = [];
  const emitted = new Set<string>();
  for (const entry of currentPinning.alwaysLoad) {
    if (knownWireNames.has(entry)) {
      if (
        (desiredWireNames.has(entry) || preserveDisabledWireNames.has(entry)) &&
        !emitted.has(entry)
      ) {
        nextAlwaysLoad.push(entry);
        emitted.add(entry);
      }
    } else if (!emitted.has(entry)) {
      nextAlwaysLoad.push(entry);
      emitted.add(entry);
    }
  }
  for (const wire of desiredOrdered) {
    if (!emitted.has(wire)) {
      nextAlwaysLoad.push(wire);
      emitted.add(wire);
    }
  }

  const alwaysLoadChanged = !stringArrayEqual(currentPinning.alwaysLoad, nextAlwaysLoad);
  const exposurePatch: Record<string, string | null> = {};
  const toolsetKey = `mcp-${serverName}`;
  const wasServerDirect = isServerPinnedDirect(serverName, currentPinning);

  if (serverDirectDraft !== wasServerDirect) {
    const directPatch = buildServerDirectPinPatch(serverName, serverDirectDraft, currentPinning);
    const rawExp = (
      (directPatch?.tools as Record<string, unknown> | undefined)?.tool_search as
        | Record<string, unknown>
        | undefined
    )?.exposure as Record<string, string | null> | undefined;
    if (rawExp) {
      Object.assign(exposurePatch, rawExp);
    }
  }
  if (!serverDirectDraft && desiredWireNames.size > 0) {
    // Independently clear stale server-level `deferred`/`codemode` on both `mcp-<server>`
    // and `<server>` so Core does not shadow `always_load`.
    const toolsetMode = currentPinning.exposure[toolsetKey];
    if (toolsetMode === "deferred" || toolsetMode === "codemode") {
      exposurePatch[toolsetKey] = null;
    }
    const serverMode = currentPinning.exposure[serverName];
    if (serverMode === "deferred" || serverMode === "codemode") {
      exposurePatch[serverName] = null;
    }
  }

  const toolSearchPatch: Record<string, unknown> = {};
  if (Object.keys(exposurePatch).length > 0) {
    toolSearchPatch.exposure = exposurePatch;
  }
  if (alwaysLoadChanged) {
    toolSearchPatch.always_load = nextAlwaysLoad;
  }
  if (Object.keys(toolSearchPatch).length === 0) {
    return null;
  }
  return {
    tools: {
      tool_search: toolSearchPatch,
    },
  };
}

/**
 * Optimistically merges a pinning sparse patch into a cached `GET /api/config` document
 * so the MCP card badges and drawer reflect changes immediately before refetch settles.
 */
export function applyPinningPatchToConfig(
  prevConfig: Record<string, unknown> | undefined,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const base = isPlainRecord(prevConfig) ? { ...prevConfig } : {};
  const patchTools = isPlainRecord(patch.tools) ? patch.tools : null;
  const patchToolSearch =
    patchTools && isPlainRecord(patchTools.tool_search) ? patchTools.tool_search : null;
  if (!patchToolSearch) return base;

  const prevTools = isPlainRecord(base.tools) ? { ...base.tools } : {};
  const prevToolSearch = isPlainRecord(prevTools.tool_search) ? { ...prevTools.tool_search } : {};

  if (isPlainRecord(patchToolSearch.exposure)) {
    const prevExposure = isPlainRecord(prevToolSearch.exposure)
      ? { ...prevToolSearch.exposure }
      : {};
    for (const [key, val] of Object.entries(patchToolSearch.exposure)) {
      prevExposure[key] = val;
    }
    prevToolSearch.exposure = prevExposure;
  }

  if (Array.isArray(patchToolSearch.always_load)) {
    prevToolSearch.always_load = [...patchToolSearch.always_load];
  }

  prevTools.tool_search = prevToolSearch;
  base.tools = prevTools;
  return base;
}

export function mergePreservingDirtyDraft(
  tools: readonly McpRichToolInfo[],
  prevDraft: Record<string, boolean>,
  prevBaseline: Record<string, boolean>,
  nextBaseline: Record<string, boolean>,
  treatMissingBaselineAsDirty: boolean,
): Record<string, boolean> {
  const merged: Record<string, boolean> = {};
  for (const tool of tools) {
    const hasPrevDraft = Object.prototype.hasOwnProperty.call(prevDraft, tool.name);
    const hasPrevBase = Object.prototype.hasOwnProperty.call(prevBaseline, tool.name);
    const wasDirty =
      hasPrevDraft &&
      ((treatMissingBaselineAsDirty && !hasPrevBase) ||
        (hasPrevBase && Boolean(prevDraft[tool.name]) !== Boolean(prevBaseline[tool.name])));
    merged[tool.name] = wasDirty ? Boolean(prevDraft[tool.name]) : Boolean(nextBaseline[tool.name]);
  }
  return merged;
}

export function patchMcpPinningConfig(
  patch: Record<string, unknown>,
  profile?: string,
): Promise<{ ok?: boolean }> {
  return putJSON(
    withProfileQuery("/api/config", profile),
    { config: patch },
    MutationOkResponse,
  );
}
