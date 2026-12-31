import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { CONFIG_GC_TIME_MS } from "@/lib/query-client";
import { isRouteUnsupportedError } from "@/lib/http-error";
import { wireProfile, withProfileQuery } from "@/lib/session-profile";
import { fetchJSON, postJSON, putJSON } from "@/lib/transport";

export const McpToolAnnotationsSchema = z
  .object({
    readOnlyHint: z.boolean().optional(),
    destructiveHint: z.boolean().optional(),
    idempotentHint: z.boolean().optional(),
    openWorldHint: z.boolean().optional(),
    read_only_hint: z.boolean().optional(),
    destructive_hint: z.boolean().optional(),
    idempotent_hint: z.boolean().optional(),
    open_world_hint: z.boolean().optional(),
  })
  .passthrough()
  .transform((raw) => ({
    readOnlyHint: raw.readOnlyHint ?? raw.read_only_hint,
    destructiveHint: raw.destructiveHint ?? raw.destructive_hint,
    idempotentHint: raw.idempotentHint ?? raw.idempotent_hint,
    openWorldHint: raw.openWorldHint ?? raw.open_world_hint,
  }));

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export const McpRichToolInfoSchema = z
  .object({
    name: z.string(),
    description: z
      .string()
      .nullable()
      .optional()
      .transform((v) => v ?? ""),
    schema_chars: z.number().int().nonnegative().optional(),
    annotations: McpToolAnnotationsSchema.nullable().optional(),
  })
  .passthrough();

export type McpRichToolInfo = {
  name: string;
  description: string;
  schema_chars?: number;
  annotations?: McpToolAnnotations | null;
};

export const McpRichTestResultSchema = z
  .object({
    ok: z.boolean(),
    error: z.string().nullable().optional(),
    tools: z.array(McpRichToolInfoSchema).optional().default([]),
    prompts: z.number().int().nonnegative().optional(),
    resources: z.number().int().nonnegative().optional(),
  })
  .passthrough();

export type McpRichTestResult = z.infer<typeof McpRichTestResultSchema>;

export const McpToolsFilterObjectSchema = z
  .object({
    include: z.array(z.string()).nullable().optional(),
    exclude: z.array(z.string()).nullable().optional(),
    disabled_tools: z.array(z.string()).nullable().optional(),
  })
  .passthrough();

export const McpToolsConfigFieldSchema = z
  .union([z.array(z.string()), McpToolsFilterObjectSchema])
  .nullable()
  .optional();

export type McpToolsConfigField = z.infer<typeof McpToolsConfigFieldSchema>;

export const McpRichServerSchema = z
  .object({
    name: z.string(),
    transport: z.string(),
    url: z.string().nullable().optional(),
    command: z.string().nullable().optional(),
    args: z.array(z.string()).optional().default([]),
    env: z.record(z.string()).optional().default({}),
    auth: z.string().nullable().optional(),
    enabled: z.boolean(),
    tools: McpToolsConfigFieldSchema,
    disabled_tools: z.array(z.string()).nullable().optional(),
    source: z.string().nullable().optional(),
    plugin: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
  })
  .passthrough();

export type McpRichServer = z.infer<typeof McpRichServerSchema>;

export const McpRichServersResponseSchema = z.object({
  servers: z.array(McpRichServerSchema),
});

export const McpToolsUpdateResponseSchema = z
  .object({
    ok: z.boolean(),
    name: z.string().optional(),
    tools: McpToolsConfigFieldSchema,
  })
  .passthrough();

export type McpToolsUpdateResponse = z.infer<typeof McpToolsUpdateResponseSchema>;

export interface NormalizedMcpToolFilter {
  mode: "all" | "include" | "exclude";
  include: string[];
  exclude: string[];
}

export type McpToolRole = "readonly" | "write" | "destructive";

export interface McpToolsStats {
  total: number;
  enabledCount: number;
  disabledCount: number;
  readonlyEnabled: number;
  writeEnabled: number;
  activeTokens: number;
  savedTokens: number;
  totalTokens: number;
  usedPct: number;
}

export interface McpServerToolSummary {
  total?: number;
  enabledCount?: number;
  disabledCount?: number;
  activeTokens?: number;
  savedTokens?: number;
  filter: NormalizedMcpToolFilter;
}

export interface McpToolsUpdatePayload {
  include: string[] | null;
  exclude: string[] | null;
  profile?: string;
}

const READONLY_NAME_PATTERN =
  /(?:^|_)(?:get|list|read|search|find|fetch|query|describe|inspect|show|view|check|count|status|diff|tree|snapshot|screenshot|logs|messages|requests|tabs|navigate|wait)(?:_|$)/i;

const DESTRUCTIVE_NAME_PATTERN =
  /(?:^|_)(?:delete|remove|destroy|drop|purge|wipe|reset|kill|terminate|merge|evaluate|upload)(?:_|$)/i;

function dedupeNonEmpty(items: readonly string[] | null | undefined): string[] {
  if (!items) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

/**
 * Normalizes MCP per-server tool filter config from all Core shapes:
 * - `null` / `undefined` -> all enabled
 * - `string[]` (legacy allowlist) -> include mode
 * - `{ include?: string[], exclude?: string[], disabled_tools?: string[] }`
 * - top-level `disabled_tools?: string[]`
 * Mirrors Core `normalize_mcp_tools_filter`: `include` takes precedence over `exclude`.
 */
export function normalizeMcpToolFilter(server: {
  tools?: unknown;
  disabled_tools?: readonly string[] | null;
}): NormalizedMcpToolFilter {
  const rawTools = server.tools;
  if (Array.isArray(rawTools)) {
    return {
      mode: "include",
      include: dedupeNonEmpty(rawTools.filter((item): item is string => typeof item === "string")),
      exclude: [],
    };
  }
  if (rawTools && typeof rawTools === "object") {
    const obj = rawTools as Record<string, unknown>;
    if (Array.isArray(obj.include)) {
      return {
        mode: "include",
        include: dedupeNonEmpty(
          obj.include.filter((item): item is string => typeof item === "string"),
        ),
        exclude: [],
      };
    }
    const excludeSource = Array.isArray(obj.exclude)
      ? obj.exclude
      : Array.isArray(obj.disabled_tools)
        ? obj.disabled_tools
        : null;
    if (excludeSource) {
      const cleaned = dedupeNonEmpty(
        excludeSource.filter((item): item is string => typeof item === "string"),
      );
      if (cleaned.length > 0) {
        return { mode: "exclude", include: [], exclude: cleaned };
      }
    }
  }
  if (Array.isArray(server.disabled_tools)) {
    const cleaned = dedupeNonEmpty(server.disabled_tools);
    if (cleaned.length > 0) {
      return { mode: "exclude", include: [], exclude: cleaned };
    }
  }
  return { mode: "all", include: [], exclude: [] };
}

export function isToolEnabledByFilter(
  toolName: string,
  filter: NormalizedMcpToolFilter,
): boolean {
  if (filter.mode === "include") {
    return filter.include.includes(toolName);
  }
  if (filter.mode === "exclude") {
    return !filter.exclude.includes(toolName);
  }
  return true;
}

export function buildInitialToolDraftMap(
  tools: readonly McpRichToolInfo[],
  filter: NormalizedMcpToolFilter,
): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const tool of tools) {
    map[tool.name] = isToolEnabledByFilter(tool.name, filter);
  }
  return map;
}

/**
 * Classifies an MCP tool into `readonly` / `write` / `destructive`.
 * Core MCP `annotations` always take precedence when present.
 */
export function classifyMcpToolRole(tool: McpRichToolInfo): McpToolRole {
  const ann = tool.annotations;
  if (ann) {
    if (ann.readOnlyHint === true) return "readonly";
    if (ann.destructiveHint === true) return "destructive";
    if (ann.readOnlyHint === false) return "write";
  }
  if (DESTRUCTIVE_NAME_PATTERN.test(tool.name)) return "destructive";
  if (READONLY_NAME_PATTERN.test(tool.name)) return "readonly";
  return "write";
}

/**
 * Estimates per-turn prompt tokens consumed by a tool's JSON schema.
 * Uses real Core `schema_chars` (~4 chars/token) when available.
 */
export function estimateToolTokens(tool: McpRichToolInfo): number {
  if (typeof tool.schema_chars === "number" && tool.schema_chars > 0) {
    return Math.max(1, Math.round(tool.schema_chars / 4));
  }
  const fallbackChars = tool.name.length + tool.description.length + 120;
  return Math.max(24, Math.round(fallbackChars / 4));
}

export function computeMcpToolsStats(
  tools: readonly McpRichToolInfo[],
  draftMap: Record<string, boolean>,
): McpToolsStats {
  let enabledCount = 0;
  let readonlyEnabled = 0;
  let writeEnabled = 0;
  let activeTokens = 0;
  let savedTokens = 0;
  let totalTokens = 0;

  for (const tool of tools) {
    const enabled = Boolean(draftMap[tool.name]);
    const tokens = estimateToolTokens(tool);
    totalTokens += tokens;
    if (enabled) {
      enabledCount += 1;
      activeTokens += tokens;
      if (classifyMcpToolRole(tool) === "readonly") {
        readonlyEnabled += 1;
      } else {
        writeEnabled += 1;
      }
    } else {
      savedTokens += tokens;
    }
  }

  const total = tools.length;
  const disabledCount = total - enabledCount;
  const usedPct = totalTokens > 0 ? Math.round((activeTokens / totalTokens) * 100) : 0;

  return {
    total,
    enabledCount,
    disabledCount,
    readonlyEnabled,
    writeEnabled,
    activeTokens,
    savedTokens,
    totalTokens,
    usedPct,
  };
}

export function countDirtyTools(
  tools: readonly McpRichToolInfo[],
  baselineMap: Record<string, boolean>,
  draftMap: Record<string, boolean>,
): number {
  let diff = 0;
  for (const tool of tools) {
    if (Boolean(baselineMap[tool.name]) !== Boolean(draftMap[tool.name])) {
      diff += 1;
    }
  }
  return diff;
}

/**
 * Builds the `PUT /api/mcp/servers/{name}/tools` request body for Core:
 * - All enabled -> `{ include: null, exclude: null }` (clears filter so future tools stay enabled)
 * - None enabled -> `{ include: [], exclude: null }` (explicit empty allowlist)
 * - Partial -> `{ include: null, exclude: disabledNames }` (blocklist disabled tools)
 */
export function buildMcpToolsUpdatePayload(
  tools: readonly McpRichToolInfo[],
  draftMap: Record<string, boolean>,
  profile?: string,
): McpToolsUpdatePayload {
  const enabledNames: string[] = [];
  const disabledNames: string[] = [];
  for (const tool of tools) {
    if (draftMap[tool.name]) enabledNames.push(tool.name);
    else disabledNames.push(tool.name);
  }
  const wired = wireProfile(profile);
  const profileField = wired ? { profile: wired } : {};

  if (disabledNames.length === 0) {
    return { include: null, exclude: null, ...profileField };
  }
  if (enabledNames.length === 0) {
    return { include: [], exclude: null, ...profileField };
  }
  return { include: null, exclude: disabledNames, ...profileField };
}

export function formatTokenCount(tokens: number): string {
  return Math.max(0, Math.round(tokens)).toLocaleString("zh-CN");
}

/**
 * Detects when legacy `@hermes/protocol` `McpServer` schema rejects Core's
 * `{ include, exclude }` dict shape on `GET /api/mcp/servers`.
 */
export function isMcpToolsSchemaError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ZodError") return true;
  return /Expected array, received object/i.test(error.message) && /tools/i.test(error.message);
}

export function isUnsupportedMcpToolsEndpointError(error: unknown): boolean {
  return isRouteUnsupportedError(error);
}

export function fetchMcpServersRich(
  profile?: string,
  signal?: AbortSignal,
): Promise<McpRichServer[]> {
  return fetchJSON(
    withProfileQuery("/api/mcp/servers", profile),
    { signal },
    McpRichServersResponseSchema,
  ).then((res) => res.servers);
}

export function probeMcpServerTools(
  name: string,
  profile?: string,
  options?: { refresh?: boolean },
): Promise<McpRichTestResult> {
  const suffix = options?.refresh ? "/test?refresh=true" : "/test";
  const path = withProfileQuery(`/api/mcp/servers/${encodeURIComponent(name)}${suffix}`, profile);
  return postJSON(path, {}, McpRichTestResultSchema);
}

export function saveMcpServerToolsFilter(
  name: string,
  payload: McpToolsUpdatePayload,
  profile?: string,
): Promise<McpToolsUpdateResponse> {
  const path = withProfileQuery(`/api/mcp/servers/${encodeURIComponent(name)}/tools`, profile);
  return putJSON(path, payload, McpToolsUpdateResponseSchema);
}

export function useMcpServersRich(profile: string, enabled: boolean) {
  return useQuery<McpRichServer[]>({
    queryKey: ["mcp-servers-rich", profile],
    queryFn: ({ signal }) => fetchMcpServersRich(profile, signal),
    enabled,
    retry: false,
    staleTime: 30_000,
    gcTime: CONFIG_GC_TIME_MS,
  });
}

export function useSaveMcpServerTools(profile: string) {
  const qc = useQueryClient();
  return useMutation<
    McpToolsUpdateResponse,
    Error,
    { name: string; payload: McpToolsUpdatePayload }
  >({
    mutationFn: ({ name, payload }) => saveMcpServerToolsFilter(name, payload, profile),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["mcp-servers-full"] }),
        qc.invalidateQueries({ queryKey: ["mcp-servers-rich"] }),
      ]),
  });
}
