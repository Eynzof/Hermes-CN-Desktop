import { z } from "zod";

// ── Skills (/api/skills) ──────────────────────────────────────────────

export const SkillInfo = z.object({
  name: z.string(),
  description: z.string(),
  category: z.string().nullable(),
  enabled: z.boolean(),
  required: z.boolean().optional(),
  locked: z.boolean().optional(),
  pinned: z.boolean().optional(),
  provenance: z.enum(["bundled", "hub", "external", "agent"]).optional(),
  usage: z.number().int().nonnegative().optional(),
  opt_out_bundled_skills: z.boolean().optional(),
  // Legacy CN Desktop fields. Current Core reports provenance and exposes
  // the authenticated /api/skills/content endpoint for source + markdown.
  origin: z.enum(["builtin", "user", "external"]).optional(),
  source_path: z.string().optional(),
  skill_file: z.string().optional(),
});
export type SkillInfo = z.infer<typeof SkillInfo>;

/** GET/PUT /api/skills/bundled（Core P-150）：内置技能的总开关。旧内核没有这个接口（404）。 */
export const BundledSkillsStatus = z.object({
  /** 处于「全部关闭」：以后同步进来的新内置技能也保持关闭。 */
  off: z.boolean(),
  total: z.number().int().nonnegative(),
  enabled: z.number().int().nonnegative(),
  /** 关闭之前用户自己关掉的，恢复后仍然是关的。 */
  restore_disabled: z.array(z.string()),
  /** 内核必需、不能关闭的。 */
  essential: z.array(z.string()),
});
export type BundledSkillsStatus = z.infer<typeof BundledSkillsStatus>;

export type BundledSkillsAction = "off" | "restore" | "on" | "enable" | "disable";

export const SkillsResponse = z.array(SkillInfo);
export type SkillsResponse = z.infer<typeof SkillsResponse>;

/** GET /api/skills?include_meta=true（Core P-245）：同时返回技能列表与档案内置技能停用标记。 */
export const SkillsWithMetaObject = z.object({
  skills: z.array(SkillInfo),
  opt_out_bundled_skills: z.boolean().optional().default(false),
});
export type SkillsWithMetaObject = z.infer<typeof SkillsWithMetaObject>;

export const SkillsWithMetaResponse = z.union([SkillsWithMetaObject, SkillsResponse]);
export type SkillsWithMetaResponse = z.infer<typeof SkillsWithMetaResponse>;

const SkillSyncCountOrList = z.union([
  z.array(z.string()),
  z.number().int().nonnegative(),
]);

/** POST /api/skills/sync（Core P-245）：按档案同步内置技能，可选清除初始停用标记。 */
export const SkillSyncResponse = z.object({
  ok: z.boolean().optional().default(true),
  profile: z.string().optional(),
  copied: SkillSyncCountOrList.optional().default(0),
  updated: SkillSyncCountOrList.optional().default(0),
  skipped: z.number().int().nonnegative().optional().default(0),
  opt_out_bundled_skills: z.boolean().optional().default(false),
});
export type SkillSyncResponse = z.infer<typeof SkillSyncResponse>;

/** Tauri 命令 seed_profile_curated_skills 返回值。 */
export const SeedProfileCuratedSkillsResult = z.object({
  seeded: z.number().int().nonnegative(),
  updated: z.number().int().nonnegative().optional().default(0),
  skipped: z.boolean(),
});
export type SeedProfileCuratedSkillsResult = z.infer<typeof SeedProfileCuratedSkillsResult>;

export const SkillContentResponse = z.object({
  name: z.string(),
  content: z.string(),
  path: z.string(),
});
export type SkillContentResponse = z.infer<typeof SkillContentResponse>;

/** PUT /api/skills/content（Core cn.16）：覆盖写入指定技能的 SKILL.md。 */
export const SkillContentUpdateRequest = z.object({
  name: z.string(),
  content: z.string(),
  profile: z.string().optional(),
});
export type SkillContentUpdateRequest = z.infer<typeof SkillContentUpdateRequest>;

/** PUT /api/skills/lock（Core cn.16）：锁定/解锁技能以防助手自动改写（仍允许用户手动编辑）。 */
export const SkillLockRequest = z.object({
  name: z.string(),
  locked: z.boolean(),
  profile: z.string().optional(),
});
export type SkillLockRequest = z.infer<typeof SkillLockRequest>;

export const SkillLockResponse = z.object({
  ok: z.boolean(),
  name: z.string(),
  locked: z.boolean(),
});
export type SkillLockResponse = z.infer<typeof SkillLockResponse>;

export const SkillWriteResponse = z.object({
  success: z.boolean(),
  message: z.string().optional(),
  path: z.string().optional(),
  skill_md: z.string().optional(),
  category: z.string().optional(),
  system_prompt_preview: z.string().optional(),
}).passthrough();
export type SkillWriteResponse = z.infer<typeof SkillWriteResponse>;

// 技能 hub 搜索（GET /api/skills/hub/search?q=&source=&limit=&profile=）。
// profile builder 的「从 hub 添加」与中文社区技能市场共用；identifier 是安装时的唯一键。
export const SkillHubResult = z.object({
  name: z.string(),
  description: z.string().optional().default(""),
  source: z.string(),
  identifier: z.string(),
  trust_level: z.string().optional().default(""),
  repo: z.string().nullable().optional().default(null),
  tags: z.array(z.string()).optional().default([]),
  title_zh: z.string().optional(),
  summary_zh: z.string().optional(),
  category: z.string().optional(),
  bundled: z.boolean().optional(),
  version: z.string().optional(),
  license: z.string().optional(),
  stale_expired: z.boolean().optional(),
});
export type SkillHubResult = z.infer<typeof SkillHubResult>;

export const SkillsHubSearchResponse = z.object({
  results: z.array(SkillHubResult).optional().default([]),
  source_counts: z.record(z.number()).optional().default({}),
  timed_out: z.array(z.string()).optional().default([]),
  installed: z.record(z.unknown()).optional().default({}),
});
export type SkillsHubSearchResponse = z.infer<typeof SkillsHubSearchResponse>;

export const SkillHubRevokedWarning = z.object({
  identifier: z.string(),
  name: z.string().optional(),
  action: z.string().optional().default("disable"),
  reason_zh: z.string().optional().default(""),
  issued_at: z.string().optional(),
});
export type SkillHubRevokedWarning = z.infer<typeof SkillHubRevokedWarning>;

export const SkillHubSourceInfo = z.object({
  id: z.string(),
  label: z.string().optional().default(""),
  available: z.boolean().optional(),
  searchable: z.boolean().optional(),
  count: z.number().int().nonnegative().optional(),
  stale_expired: z.boolean().optional(),
  revoked: z.array(SkillHubRevokedWarning).optional().default([]),
  rate_limited: z.boolean().optional(),
}).passthrough();
export type SkillHubSourceInfo = z.infer<typeof SkillHubSourceInfo>;

export const SkillsHubSourcesResponse = z.object({
  sources: z.array(SkillHubSourceInfo).optional().default([]),
  index_available: z.boolean().optional().default(false),
  featured: z.array(SkillHubResult).optional().default([]),
  installed: z.record(z.unknown()).optional().default({}),
});
export type SkillsHubSourcesResponse = z.infer<typeof SkillsHubSourcesResponse>;

export const SkillHubInstallResponse = z.object({
  ok: z.boolean().optional().default(true),
  pid: z.number().int().optional(),
  name: z.string().optional(),
  message: z.string().optional(),
  error: z.string().optional(),
}).passthrough();
export type SkillHubInstallResponse = z.infer<typeof SkillHubInstallResponse>;

// 离线官方可选技能目录（GET /api/skills/hub/official?offline_only=true&profile=）。
// Core P-215 (#334)：offline_available=true 的条目随内核打包，支持零联网同步安装。
export const OfficialSkillItem = z.object({
  name: z.string(),
  description: z.string().optional().default(""),
  source: z.string().optional().default("official"),
  identifier: z.string(),
  trust_level: z.string().optional().default("builtin"),
  repo: z.string().nullable().optional().default(null),
  tags: z.array(z.string()).optional().default([]),
  category: z.string().optional().default("general"),
  installed: z.boolean().optional().default(false),
  offline_available: z.boolean().optional(),
});
export type OfficialSkillItem = z.infer<typeof OfficialSkillItem>;

export const OfficialSkillsCatalogResponse = z.object({
  skills: z.array(OfficialSkillItem).optional().default([]),
});
export type OfficialSkillsCatalogResponse = z.infer<typeof OfficialSkillsCatalogResponse>;

// POST /api/skills/hub/official/install（Core P-215）：严格离线同步安装单个官方可选技能。
export const OfficialSkillInstallResponse = z.object({
  ok: z.boolean(),
  name: z.string(),
  identifier: z.string(),
  install_path: z.string().optional().default(""),
  already_installed: z.boolean().optional().default(false),
  message: z.string().optional().default(""),
});
export type OfficialSkillInstallResponse = z.infer<typeof OfficialSkillInstallResponse>;

// DELETE /api/skills?name=&profile=（Core P-215）：同步删除用户自建或 Hub 安装的技能。
export const SkillDeleteResponse = z.object({
  ok: z.boolean(),
  name: z.string(),
  provenance: z.enum(["hub", "agent"]).optional(),
  message: z.string().optional().default(""),
});
export type SkillDeleteResponse = z.infer<typeof SkillDeleteResponse>;
