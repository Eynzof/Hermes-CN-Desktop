import { MODEL_BRAND_LABELS, resolveModelBrand } from "@hermes/icons";
import type { SessionSummary } from "@hermes/protocol";
import {
  formatMoaCompactBadge,
  formatMoaPresetLabel,
  isMoaSession,
} from "@/lib/moa-display";
import type { SessionVisualState } from "@/lib/session-activity";
import { sessionDisplayTitle } from "@/lib/session-title";
import { lastActivitySec } from "@/lib/sidebar-session-lists";
import { readUiValue, writeUiValue } from "@/lib/ui-store";

export type WorkbenchRailView = "chats" | "agents" | "groups";
export type WorkbenchStatusFilter = "all" | "active" | "needs_human" | "archived";
export type WorkbenchSessionTypeFilter = "all" | "regular" | "bot";
export type WorkbenchOriginFilter = "all" | "local" | "im";

export interface WorkbenchChannelOption {
  key: string;
  label: string;
  count: number;
  isMobile?: boolean;
}

export const WORKBENCH_RECENT_LIMIT = 50;
const COLLAPSED_PROJECTS_KEY = "hermes.workbench-collapsed-projects";

/**
 * Core persists unused GUI drafts after detach (old prewarm or a cancelled
 * model selection). This is a display filter only. Never delete history
 * based on message_count, which can also be zero after a rewind.
 */
export function isClosedHomeDraft(session: SessionSummary): boolean {
  return (
    session.source === "gui" && session.id.startsWith("local-") &&
    session.end_reason === "client_close" && session.ended_at != null &&
    !session.is_active && session.message_count === 0 &&
    !session.title?.trim() && !session.preview?.trim() &&
    !session.parent_session_id && !session.archived &&
    !session.input_tokens && !session.output_tokens && !session.tool_call_count && !session.api_call_count
  );
}

export function relTime(unixSec: number, now: Date): string {
  const diffMs = Math.max(0, now.getTime() - unixSec * 1000);
  if (diffMs < 60_000) return "刚刚";
  const d = new Date(unixSec * 1000);
  if (d.toDateString() === now.toDateString()) {
    return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
  }
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function elapsed(unixSec: number, now: Date): string {
  const ms = Math.max(0, now.getTime() - unixSec * 1000);
  if (ms < 60_000) return `${Math.floor(ms / 1000)}s`;
  if (ms < 3_600_000) {
    const m = Math.floor(ms / 60_000);
    const s = Math.floor((ms % 60_000) / 1000);
    return `${m}m ${s.toString().padStart(2, "0")}s`;
  }
  return `${Math.floor(ms / 3_600_000)}h`;
}

export function modelShort(model: string | null | undefined): string {
  if (!model) return "—";
  return model.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

export interface CompactModelBadgeOptions {
  provider?: string | null;
  modelConfig?: unknown;
  sessionId?: string | null;
  moaPresetNames?: ReadonlySet<string>;
}

/** Concise badge text paired with `<ModelBrandIcon />` inside a Rail 2 session row. */
export function compactModelBadge(
  model: string | null | undefined,
  options?: CompactModelBadgeOptions,
): string {
  if (!model) return "";
  if (
    isMoaSession(
      {
        id: options?.sessionId,
        model,
        provider: options?.provider,
        model_config: options?.modelConfig,
      },
      options?.moaPresetNames,
    )
  ) {
    return formatMoaCompactBadge(model);
  }
  const cleaned = model
    .trim()
    .replace(/^[^/]+\//, "")
    .replace(/-\d{8}$/, "")
    .replace(/-preview$/i, "")
    .replace(/-latest$/i, "");
  if (!cleaned) return "";

  const lower = cleaned.toLowerCase();
  const claude = lower.match(/^claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?/);
  if (claude) {
    const tier = claude[1][0].toUpperCase() + claude[1].slice(1);
    return claude[3] ? `${tier} ${claude[2]}.${claude[3]}` : `${tier} ${claude[2]}`;
  }
  if (lower.includes("deepseek")) {
    if (lower.includes("flash")) return "DS-Flash";
    if (lower.includes("pro")) return "DS-Pro";
    if (lower.includes("reasoner") || /\br1\b/.test(lower)) return "DS-R1";
    if (lower.includes("v3")) return "DS-V3";
    return "DeepSeek";
  }
  const gpt = lower.match(/^(gpt-\d+(?:\.\d+)?)/);
  if (gpt) return gpt[1].toUpperCase();
  const gemini = lower.match(/^gemini-(\d+(?:\.\d+)?)(?:-(pro|flash|neon))?/);
  if (gemini) {
    const tag = gemini[2] ? ` ${gemini[2][0].toUpperCase()}${gemini[2].slice(1)}` : "";
    return `Gemini ${gemini[1]}${tag}`;
  }
  const qwen = lower.match(/qwen(\d+(?:\.\d+)?)(?:[-_](\d+b))?/);
  if (qwen) return `Qwen${qwen[1]}${qwen[2] ? `-${qwen[2].toUpperCase()}` : ""}`;
  const glm = lower.match(/^(glm-\d+(?:\.\d+)?)/);
  if (glm) return glm[1].toUpperCase();
  const kimi = lower.match(/^(kimi[-_]?k\d+(?:\.\d+)?)/);
  if (kimi) return kimi[1].replace("_", "-").replace(/^kimi/i, "Kimi").replace(/k/i, "K");
  const minimax = lower.match(/^(minimax[-_]?m\d+(?:\.\d+)?)/);
  if (minimax) return minimax[1].replace("_", "-").replace(/^minimax/i, "MiniMax");

  return cleaned.length > 14 ? `${cleaned.slice(0, 13)}…` : cleaned;
}

export function sidebarSessionMeta(
  session: SessionSummary,
  visualState: SessionVisualState,
  now: Date,
): string {
  switch (visualState.status) {
    case "needs_human":
      return visualState.pendingApprovalCount > 0
        ? `待人工确认 · ${visualState.pendingApprovalCount} 项审批`
        : "待人工确认 · 待确认";
    case "running": {
      const modelText = isMoaSession(session)
        ? formatMoaCompactBadge(session.model)
        : modelShort(session.model);
      return `进行中 · ${modelText} · ${elapsed(session.started_at, now)}`;
    }
    case "waiting":
      if (visualState.waitingTaskCount > 0) {
        return `后台等待中 · ${visualState.waitingTaskCount} 个子任务`;
      }
      if (visualState.waitingKind === "provider_retry") {
        return "后台等待中 · 重试中";
      }
      if (visualState.waitingKind === "moa_aggregating") {
        return "后台等待中 · 汇总中";
      }
      return "后台等待中";
    case "error":
      return visualState.interrupted ? "已中断" : "执行失败";
    case "completed":
      return session.archived ? "已归档" : "";
  }
}

export interface SessionFilterContext {
  folderName?: string;
  projectName?: string;
  profileLabel?: string;
  profileSlug?: string;
  agentLabel?: string;
  agentHandle?: string;
  moaPresetNames?: ReadonlySet<string>;
}

export function matchesSessionQuery(
  session: SessionSummary,
  query: string,
  context: SessionFilterContext = {},
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const moa = isMoaSession(session, context.moaPresetNames);
  const brand = moa ? "unknown" : resolveModelBrand({ model: session.model });
  const brandLabel = moa ? "MoA Mixture of Agents" : brand !== "unknown" ? MODEL_BRAND_LABELS[brand] : "";
  const badge = compactModelBadge(session.model, {
    sessionId: session.id,
    provider: session.provider,
    modelConfig: session.model_config,
    moaPresetNames: context.moaPresetNames,
  });
  const haystack = [
    sessionDisplayTitle(session),
    session.title ?? "",
    session.id,
    session.model ?? "",
    moa ? formatMoaPresetLabel(session.model) : "",
    badge,
    brandLabel,
    context.folderName ?? "",
    context.projectName ?? "",
    context.profileLabel ?? "",
    context.profileSlug ?? "",
    context.agentLabel ?? "",
    context.agentHandle ? `@${context.agentHandle}` : "",
    context.agentHandle ?? "",
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(needle);
}

export function matchesStatusFilter(
  session: SessionSummary,
  visualState: SessionVisualState,
  filter: WorkbenchStatusFilter,
): boolean {
  switch (filter) {
    case "archived":
      return Boolean(session.archived);
    case "needs_human":
      return !session.archived && visualState.status === "needs_human";
    case "active":
      return !session.archived && (visualState.status === "running" || visualState.status === "waiting");
    case "all":
      return !session.archived;
  }
}

export interface ProjectSessionGroup {
  key: string;
  projectId: string | null;
  name: string;
  sessions: SessionSummary[];
  latestActivity: number;
}

export function groupSessionsByProject(
  sessions: readonly SessionSummary[],
  projectBySessionId: ReadonlyMap<string, { id: string | null; name: string }>,
): { projectGroups: ProjectSessionGroup[]; ungrouped: SessionSummary[] } {
  const groups = new Map<string, ProjectSessionGroup>();
  const ungrouped: SessionSummary[] = [];

  for (const session of sessions) {
    const project = projectBySessionId.get(session.id);
    if (!project || !project.name) {
      ungrouped.push(session);
      continue;
    }
    const key = project.id ?? `name:${project.name}`;
    const activity = lastActivitySec(session);
    const existing = groups.get(key);
    if (existing) {
      existing.sessions.push(session);
      if (activity > existing.latestActivity) existing.latestActivity = activity;
    } else {
      groups.set(key, {
        key,
        projectId: project.id,
        name: project.name,
        sessions: [session],
        latestActivity: activity,
      });
    }
  }

  const projectGroups = Array.from(groups.values()).sort(
    (a, b) => b.latestActivity - a.latestActivity || a.name.localeCompare(b.name),
  );
  return { projectGroups, ungrouped };
}

export function readCollapsedProjectKeys(): Set<string> {
  const raw = readUiValue<unknown>(COLLAPSED_PROJECTS_KEY, []);
  if (!Array.isArray(raw)) return new Set();
  return new Set(raw.filter((item): item is string => typeof item === "string" && item.length > 0));
}

export function writeCollapsedProjectKeys(keys: ReadonlySet<string>): void {
  writeUiValue(COLLAPSED_PROJECTS_KEY, Array.from(keys));
}
