import { z } from "zod";

const count = z.number().int().nonnegative();
const position = z.number().int().positive();
const source = z.enum(["auto", "gateway", "errors", "agent", "desktop"]);
const mode = z.enum(["local_agent", "redacted_share"]);

export const ReadOfflineLogTailInputSchema = z.object({
  source: source.optional(),
  maxLines: count.optional(),
  redactPaths: z.boolean().optional(),
}).strict();
export type ReadOfflineLogTailInput = z.infer<typeof ReadOfflineLogTailInputSchema>;

export const OfflineLogTailResultSchema = z.object({
  ok: z.boolean(),
  source,
  fileName: z.string(),
  displayPath: z.string(),
  lineCount: count.max(200),
  truncated: z.boolean(),
  content: z.string(),
  updatedAt: z.string().nullable(),
});
export type OfflineLogTailResult = z.infer<typeof OfflineLogTailResultSchema>;

export const ConfigContextLineSchema = z.object({
  lineNumber: position,
  text: z.string(),
  isErrorLine: z.boolean(),
});
export type ConfigContextLine = z.infer<typeof ConfigContextLineSchema>;

export const ConfigInspectResultSchema = z.object({
  configExists: z.boolean(),
  configValid: z.boolean(),
  configLineCount: count,
  errorLine: position.nullable(),
  errorColumn: position.nullable(),
  errorMessage: z.string().nullable(),
  errorContext: z.array(ConfigContextLineSchema).max(5),
  envExists: z.boolean(),
  envValid: z.boolean(),
  envProblems: z.array(z.string()),
  envNulKeyCount: count,
});
export type ConfigInspectResult = z.infer<typeof ConfigInspectResultSchema>;

export const ResetConfigResultSchema = z.object({
  ok: z.boolean(),
  backupFileName: z.string(),
  backupPath: z.string(),
  configPath: z.string(),
  preservedItems: z.tuple([
    z.literal("state.db"), z.literal("memory"), z.literal("skills"),
    z.literal(".env"), z.literal("profiles"),
  ]),
});
export type ResetConfigResult = z.infer<typeof ResetConfigResultSchema>;

export const BuildRescuePromptInputSchema = z.object({
  mode,
  frontendError: z.string().optional(),
  logLines: count.optional(),
}).strict();
export type BuildRescuePromptInput = z.infer<typeof BuildRescuePromptInputSchema>;

export const RescuePromptResultSchema = z.object({
  mode,
  prompt: z.string(),
  charCount: count.max(12000),
  pathsPreserved: z.boolean(),
  logLinesIncluded: count.max(60),
  configHasError: z.boolean(),
});
export type RescuePromptResult = z.infer<typeof RescuePromptResultSchema>;

export const RuntimeClearQuarantinedVersionInputSchema = z.object({
  version: z.string().trim().min(1),
}).strict();
export type RuntimeClearQuarantinedVersionInput = z.infer<typeof RuntimeClearQuarantinedVersionInputSchema>;
export const RuntimeClearQuarantinedVersionResultSchema = z.null();
export type RuntimeClearQuarantinedVersionResult = z.infer<typeof RuntimeClearQuarantinedVersionResultSchema>;

// Keys are the exact Tauri invoke names. Structured command inputs live
// under "input", while the single version argument is a top-level string.
const empty = z.object({}).strict();
export const PeRescueCommands = {
  read_offline_log_tail: {
    args: z.object({ input: ReadOfflineLogTailInputSchema }).strict(),
    result: OfflineLogTailResultSchema,
  },
  inspect_config_yaml: { args: empty, result: ConfigInspectResultSchema },
  reset_config_yaml_with_backup: { args: empty, result: ResetConfigResultSchema },
  build_external_ai_rescue_prompt: {
    args: z.object({ input: BuildRescuePromptInputSchema }).strict(),
    result: RescuePromptResultSchema,
  },
  runtime_clear_quarantined_version: {
    args: RuntimeClearQuarantinedVersionInputSchema,
    result: RuntimeClearQuarantinedVersionResultSchema,
  },
} as const;

export const LastGoodRuntimeRecordSchema = z.object({
  schemaVersion: count,
  runtimeVersion: z.string(),
  kernelVersion: z.string(),
  runtimeFlavor: z.string(),
  runtimeRevision: count,
  platform: z.string(),
  arch: z.string(),
  promotedAt: z.string(),
  artifactSha256: z.string().optional(),
});
export type LastGoodRuntimeRecord = z.infer<typeof LastGoodRuntimeRecordSchema>;

export const BadRuntimeVersionEntrySchema = z.object({
  runtimeVersion: z.string(),
  quarantinedAt: z.string(),
  reason: z.string(),
});
export type BadRuntimeVersionEntry = z.infer<typeof BadRuntimeVersionEntrySchema>;

// The demo bridge and older shells may omit the entire recovery snapshot.
export const RuntimeRecoverySchema = z.object({
  lastGood: LastGoodRuntimeRecordSchema.optional(),
  badVersions: z.array(BadRuntimeVersionEntrySchema).default([]),
  supervisorPaused: z.boolean().default(false),
  autoRestartCount: count.default(0),
  lastExitCode: z.number().int().min(-2147483648).max(2147483647).optional(),
});
export type RuntimeRecoveryInfo = z.input<typeof RuntimeRecoverySchema>;

export const RuntimeInfoSchema = RuntimeRecoverySchema.extend({
  mode: z.string(),
  packaged: z.boolean(),
  platform: z.string(),
  arch: z.string(),
  current: LastGoodRuntimeRecordSchema.omit({ promotedAt: true }).extend({
    path: z.string(),
    executablePath: z.string(),
    source: z.string(),
    installedAt: z.string(),
    sourceRepo: z.string().optional(),
    sourceCommit: z.string().optional(),
    localDirtyHash: z.string().nullish(),
    previousRuntimeVersion: z.string().optional(),
  }).optional(),
  runtimeRoot: z.string(),
  currentRecordPath: z.string(),
  versionsDir: z.string(),
  downloadsDir: z.string(),
  gatewayRuntimeDir: z.string(),
  updateManifestUrl: z.string().optional(),
  updatesConfigured: z.boolean(),
  executableSha256: z.string().optional(),
  source: z.object({
    repo: z.string(),
    headCommit: z.string().optional(),
    headShortCommit: z.string().optional(),
    dirty: z.boolean().optional(),
    recentCommits: z.array(z.object({
      hash: z.string(), shortHash: z.string(), author: z.string(), date: z.string(), subject: z.string(),
    })),
  }).optional(),
  process: z.object({
    apiBaseUrl: z.string(),
    gatewayUrl: z.string(),
    hermesHome: z.string(),
    hermesHomeBase: z.string(),
    currentProfile: z.string(),
    ownsProcess: z.boolean(),
    pid: count.optional(),
    commandProgram: z.string().optional(),
    commandArgs: z.array(z.string()),
    commandLine: z.string().optional(),
    gatewayRuntimeDir: z.string().optional(),
    gatewayLockDir: z.string().optional(),
    ownershipMarkerPath: z.string().optional(),
    ownershipState: z.string().optional(),
    sessionTokenPresent: z.boolean(),
    gatewayWsRelayActive: z.boolean(),
  }).optional(),
  lastError: z.string().optional(),
  guideState: z.enum(["pending", "deferred", "completed"]).optional(),
  managedRuntimeDesiredState: z.enum(["running", "stopped", "uninstalled"]).optional(),
  managedRuntimeLifecycleState: z.enum([
    "installing", "starting", "running", "stopping", "stopped", "uninstalling", "uninstalled", "error",
  ]).optional(),
});
