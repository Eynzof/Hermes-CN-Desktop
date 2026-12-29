import { z } from "zod";

// ── Analytics (/api/analytics/usage) ──────────────────────────────────

const analyticsNumber = (fallback = 0) =>
  z.number().nullable().optional().transform((value) => (
    typeof value === "number" && Number.isFinite(value) ? value : fallback
  ));

const AnalyticsTotalsRaw = z.object({
  total_input: analyticsNumber(0),
  total_output: analyticsNumber(0),
  total_tokens: z.number().nullable().optional(),
  total_cache_read: analyticsNumber(0),
  total_cache_write: analyticsNumber(0),
  total_reasoning: analyticsNumber(0),
  total_sessions: analyticsNumber(0),
  total_api_calls: analyticsNumber(0),
  avg_tokens_per_session: z.number().nullable().optional(),
}).passthrough();

export const AnalyticsTotals = AnalyticsTotalsRaw.transform((raw) => {
  const total_tokens =
    typeof raw.total_tokens === "number" && Number.isFinite(raw.total_tokens)
      ? raw.total_tokens
      : raw.total_input + raw.total_output;
  const avg_tokens_per_session =
    typeof raw.avg_tokens_per_session === "number" && Number.isFinite(raw.avg_tokens_per_session)
      ? raw.avg_tokens_per_session
      : raw.total_sessions > 0
        ? total_tokens / raw.total_sessions
        : 0;
  return {
    ...raw,
    total_tokens,
    avg_tokens_per_session,
  };
});
export type AnalyticsTotals = z.infer<typeof AnalyticsTotals>;

const ZERO_ANALYTICS_TOTALS: AnalyticsTotals = {
  total_input: 0,
  total_output: 0,
  total_tokens: 0,
  total_cache_read: 0,
  total_cache_write: 0,
  total_reasoning: 0,
  total_sessions: 0,
  total_api_calls: 0,
  avg_tokens_per_session: 0,
};

export const AnalyticsDay = z.object({
  day: z.string(),
  input_tokens: analyticsNumber(0),
  output_tokens: analyticsNumber(0),
  cache_read_tokens: analyticsNumber(0),
  cache_write_tokens: analyticsNumber(0),
  reasoning_tokens: analyticsNumber(0),
  sessions: analyticsNumber(0),
  api_calls: analyticsNumber(0),
}).passthrough();
export type AnalyticsDay = z.infer<typeof AnalyticsDay>;

export const AnalyticsModelBreakdown = z.object({
  model: z.string(),
  provider: z.string().nullable().optional(),
  billing_provider: z.string().nullable().optional(),
  input_tokens: analyticsNumber(0),
  output_tokens: analyticsNumber(0),
  cache_read_tokens: analyticsNumber(0),
  cache_write_tokens: analyticsNumber(0),
  reasoning_tokens: analyticsNumber(0),
  sessions: analyticsNumber(0),
  api_calls: analyticsNumber(0),
}).passthrough().transform(({ billing_provider, provider, ...rest }) => ({
  ...rest,
  provider: provider ?? billing_provider ?? "",
}));
export type AnalyticsModelBreakdown = z.infer<typeof AnalyticsModelBreakdown>;

export const AnalyticsTopSession = z.object({
  session_id: z.string(),
  title: z.string().nullable().optional().transform((value) => value ?? null),
  model: z.string().nullable().optional().transform((value) => value ?? null),
  provider: z.string().nullable().optional(),
  billing_provider: z.string().nullable().optional(),
  started_at: z.number(),
  ended_at: z.number().nullable().optional().transform((value) => value ?? null),
  input_tokens: analyticsNumber(0),
  output_tokens: analyticsNumber(0),
  cache_read_tokens: analyticsNumber(0),
  cache_write_tokens: analyticsNumber(0),
  reasoning_tokens: analyticsNumber(0),
  api_calls: analyticsNumber(0),
}).passthrough().transform(({ billing_provider, provider, ...rest }) => ({
  ...rest,
  provider: provider ?? billing_provider ?? "",
}));
export type AnalyticsTopSession = z.infer<typeof AnalyticsTopSession>;

const AnalyticsSkills = z.object({
  summary: z.object({
    total_skill_loads: analyticsNumber(0),
    total_skill_edits: analyticsNumber(0),
    total_skill_actions: analyticsNumber(0),
    distinct_skills_used: analyticsNumber(0),
  }).passthrough(),
  top_skills: z.array(z.object({
    skill: z.string(),
    view_count: analyticsNumber(0),
    manage_count: analyticsNumber(0),
    total_count: analyticsNumber(0),
    percentage: analyticsNumber(0),
    last_used_at: z.number().nullable().optional().transform((value) => value ?? null),
  }).passthrough()),
}).passthrough();

const EMPTY_ANALYTICS_SKILLS: z.infer<typeof AnalyticsSkills> = {
  summary: {
    total_skill_loads: 0,
    total_skill_edits: 0,
    total_skill_actions: 0,
    distinct_skills_used: 0,
  },
  top_skills: [],
};

export const AnalyticsResponse = z.object({
  daily: z.array(AnalyticsDay),
  by_model: z.array(AnalyticsModelBreakdown),
  top_sessions: z.array(AnalyticsTopSession).optional().default([]),
  totals: AnalyticsTotals,
  comparison: z.object({
    previous_totals: AnalyticsTotals.optional().default(ZERO_ANALYTICS_TOTALS),
  }).passthrough().optional().default({ previous_totals: ZERO_ANALYTICS_TOTALS }),
  period_days: z.number(),
  skills: AnalyticsSkills.optional().default(EMPTY_ANALYTICS_SKILLS),
}).passthrough();
export type AnalyticsResponse = z.infer<typeof AnalyticsResponse>;
