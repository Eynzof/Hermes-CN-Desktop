// perf-contract-v1 §§1.2–1.4. The only strings admitted to a histogram are
// dictionary members. Neither the storage nor the wire format has a path field.
import {
  isPlainObj, validateBatchWindow, withinStoredSizeLimit, type PendingBatchBounds,
} from "./telemetry-pending";

export const B_STARTUP = [200, 500, 1000, 1500, 2000, 3000, 4000, 5000, 7000, 10000, 15000, 20000, 30000, 45000, 60000, 90000, 120000, 180000] as const;
export const B_UI = [16, 33, 50, 100, 150, 200, 300, 500, 750, 1000, 1500, 1800, 2500, 4000, 7000, 15000, 30000] as const;
export const B_MEM = [128, 256, 384, 512, 768, 1024, 1536, 2048, 3072, 4096, 6144] as const;
export const MAX_PERF_METRICS = 80;
const MAX_N = 1_000_000;
const MAX_SUM = 10_000_000_000;

const startup = {
  edges: B_STARTUP,
  scopes: ["cold_start", "upgrade_install", "warm_attach", "failed", "cold_after_update"],
};
export const ROUTE_SCOPES = [
  "panel", "detail", "history", "projects", "kanban", "artifacts", "groups", "agents",
  "capabilities", "skills", "plugins", "mcp", "models", "memory", "wiki", "cron",
  "im_onboarding", "console", "analytics", "advanced", "other",
];
const apiScopes = [
  "api_version", "api_sessions_list", "api_session_detail", "api_skills", "api_models",
  "api_memory", "api_mcp", "api_plugins", "api_kanban", "api_artifacts", "api_projects",
  "api_profiles", "api_ws_connect", "api_other",
];
const vital = { edges: B_UI, scopes: ["main"] };
export const PERF_METRICS = {
  startup_total_ms: startup,
  startup_rust_env_ms: startup,
  startup_rust_install_ms: startup,
  startup_rust_core_ms: startup,
  startup_bridge_gate_ms: startup,
  startup_web_screen_ms: startup,
  route_load_ms: { edges: B_UI, scopes: ROUTE_SCOPES },
  chat_open_ms: { edges: B_UI, scopes: ["first_open", "switch"] },
  api_latency_ms: { edges: B_UI, scopes: apiScopes },
  frame_jank_ms: { edges: B_UI, scopes: ["active"] },
  web_vital_fcp_ms: vital,
  web_vital_lcp_ms: vital,
  web_vital_inp_ms: vital,
  webview_mem_mb: { edges: B_MEM, scopes: ["main"] },
};
export type PerfId = keyof typeof PERF_METRICS;
export interface PerfMetric {
  m: PerfId;
  s: string;
  n: number;
  sum: number;
  b: [number, number][];
}
export interface StoredPendingPerfBatch {
  batchId: string;
  periodStartMs: number;
  periodEndMs: number;
  metrics: PerfMetric[];
}

export function bucketIndex(scheme: readonly number[], value: number): number {
  let i = 0;
  while (i < scheme.length && value >= scheme[i]!) i++;
  return i;
}

export function normalizePerfApiScope(path: string): string {
  const clean = path.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
  if (clean === "/api/version") return "api_version";
  if (clean === "/api/sessions") return "api_sessions_list";
  if (clean.startsWith("/api/sessions/")) return "api_session_detail";
  if (clean.startsWith("/v1/") || clean === "/v1") return "api_memory";
  const group = /^\/api\/(skills|models|memory|mcp|plugins|kanban|artifacts|projects|profiles)/.exec(clean);
  return group ? `api_${group[1]}` : "api_other";
}

function allowed(m: unknown, s: unknown): m is PerfId {
  return typeof m === "string" && typeof s === "string" &&
    Object.hasOwn(PERF_METRICS, m) && PERF_METRICS[m as PerfId].scopes.includes(s);
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function validatePerfMetrics(raw: unknown): PerfMetric[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PERF_METRICS) return null;
  const seen = new Set<string>();
  const out: PerfMetric[] = [];
  for (const item of raw) {
    if (!isPlainObj(item) || Object.keys(item).length !== 5) return null;
    const { m, s, n, sum, b } = item;
    if (typeof s !== "string" || !allowed(m, s) || !integer(n, 1, MAX_N) || !integer(sum, 0, MAX_SUM)) return null;
    const key = `${m}:${s}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const last = PERF_METRICS[m].edges.length;
    if (!Array.isArray(b) || !b.length || b.length > last + 1) return null;
    let previous = -1;
    let count = 0;
    const buckets: PerfMetric["b"] = [];
    for (const pair of b) {
      if (!Array.isArray(pair) || pair.length !== 2 || !integer(pair[0], previous + 1, last)
          || !integer(pair[1], 1, MAX_N)) return null;
      previous = pair[0];
      count += pair[1];
      buckets.push([previous, pair[1]]);
    }
    if (count !== n) return null;
    out.push({ m, s, n, sum, b: buckets });
  }
  return out;
}

export function validatePendingPerfBatch(raw: unknown, bounds?: PendingBatchBounds): StoredPendingPerfBatch | null {
  if (!isPlainObj(raw) || Object.keys(raw).length !== 4) return null;
  const window = validateBatchWindow(raw, bounds);
  const metrics = validatePerfMetrics(raw.metrics);
  if (!window || !metrics || !withinStoredSizeLimit(raw)) return null;
  return { ...window, metrics };
}

function increment(row: PerfMetric, idx: number, count: number): void {
  const i = row.b.findIndex(([index]) => index >= idx);
  if (i < 0) row.b.push([idx, count]);
  else if (row.b[i]![0] === idx) row.b[i]![1] += count;
  else row.b.splice(i, 0, [idx, count]);
}

export function addPerfSample(rows: PerfMetric[], m: PerfId, s: string, value: number): void {
  if (!allowed(m, s) || !Number.isFinite(value) || value < 0 || value > MAX_SUM) return;
  let row = rows.find(r => r.m === m && r.s === s);
  if (!row) {
    if (rows.length >= MAX_PERF_METRICS) return;
    row = { m, s, n: 0, sum: 0, b: [] };
    rows.push(row);
  }
  const rounded = Math.round(value);
  if (row.n >= MAX_N || row.sum + rounded > MAX_SUM) return;
  row.n++;
  row.sum += rounded;
  // Preserve fractional rAF intervals at the 16/33/50ms boundaries.
  increment(row, bucketIndex(PERF_METRICS[m].edges, value), 1);
}

// Both inputs have already passed the contract. Never clip n or sum alone.
export function mergePerf(rows: PerfMetric[] = [], deltas: PerfMetric[]): PerfMetric[] {
  for (const delta of deltas) {
    const row = rows.find(r => r.m === delta.m && r.s === delta.s);
    if (!row) rows.push(delta);
    else if (row.n + delta.n <= MAX_N && row.sum + delta.sum <= MAX_SUM) {
      row.n += delta.n;
      row.sum += delta.sum;
      for (const [idx, count] of delta.b) increment(row, idx, count);
    }
  }
  return rows;
}
