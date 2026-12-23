import { z } from "zod";

/** `session.context_inventory`（Core P-151）：上下文窗口里每一项占多少。未知的分类和字段原样放过。 */
export const ContextInventoryItem = z.object({
  id: z.string(),
  kind: z.string(),
  name: z.string(),
  tokens: z.number(),
  has_text: z.boolean().default(false),
  count: z.number().nullish(),
  category: z.string().nullish(),
  on_demand_tokens: z.number().nullish(),
  path: z.string().nullish(),
  status: z.string().nullish(),
  tools: z.array(z.object({ id: z.string(), name: z.string(), tokens: z.number() })).nullish(),
});
export type ContextInventoryItem = z.infer<typeof ContextInventoryItem>;

export const ContextInventoryGroup = z.object({
  id: z.string(),
  tokens: z.number(),
  items: z.array(ContextInventoryItem),
});
export type ContextInventoryGroup = z.infer<typeof ContextInventoryGroup>;

export const ContextInventoryResult = z.object({
  /** ready；building：内核还在准备，稍后再问；empty：还没有可看的内容。 */
  status: z.string(),
  groups: z.array(ContextInventoryGroup).default([]),
  deferred: z.array(ContextInventoryItem).default([]),
  estimated_total: z.number().default(0),
  context_max: z.number().default(0),
  context_percent: z.number().default(0),
  context_used: z.number().default(0),
  context_estimated: z.boolean().default(true),
  model: z.string().default(""),
  compression: z.object({
    enabled: z.boolean(),
    threshold_tokens: z.number(),
    min_threshold_percent: z.number(),
    count: z.number(),
    last_at: z.number().nullish(),
  }).nullish(),
  item: z.object({ id: z.string(), text: z.string(), masked: z.boolean() }).nullish(),
});
export type ContextInventoryResult = z.infer<typeof ContextInventoryResult>;

/** `session.context_breakdown`：更早的内核只有分类合计，没有明细。 */
export const ContextBreakdownResult = z.object({
  categories: z.array(z.object({ id: z.string(), tokens: z.number() })).default([]),
  estimated_total: z.number().default(0),
  context_max: z.number().default(0),
  context_percent: z.number().default(0),
  context_used: z.number().default(0),
  context_estimated: z.boolean().default(true),
  model: z.string().default(""),
});
export type ContextBreakdownResult = z.infer<typeof ContextBreakdownResult>;
