// Closed-enum Schema v3 telemetry catalog constants (Layer 0 leaf, zero imports).
// Strict 1:1 parity with `hermes-hub-infra/internal/telemetry/{catalog,report}.go`.

export type TelemetryFeatureGroup =
  | "workbench"
  | "collab"
  | "im"
  | "extensions"
  | "capabilities"
  | "system";

export type ItemCountBucket = "0" | "1" | "2-5" | "6+";
export type ProfileCountBucket = "1" | "2-3" | "4+";

export const VALID_ITEM_COUNT_BUCKETS: ReadonlySet<string> = new Set(["0", "1", "2-5", "6+"]);
export const VALID_PROFILE_COUNT_BUCKETS: ReadonlySet<string> = new Set(["1", "2-3", "4+"]);
export const VALID_INSTALL_KINDS: ReadonlySet<string> = new Set(["installed", "portable", "unknown"]);
export const VALID_CONNECTION_MODES: ReadonlySet<string> = new Set(["local", "remote", "unknown"]);

/**
 * Exact 51-item closed-enum catalog matching `hermes-hub-infra/internal/telemetry/catalog.go`.
 * - workbench: 15, collab: 6, im: 7, extensions: 5, capabilities: 10, system: 8
 */
export const TELEMETRY_FEATURE_GROUPS = {
  chat_standard: "workbench",
  chat_btw: "workbench",
  chat_model_switch: "workbench",
  chat_slash_cmd: "workbench",
  chat_attachment: "workbench",
  chat_voice_stt: "workbench",
  chat_voice_tts: "workbench",
  chat_preview_files: "workbench",
  chat_preview_artifacts: "workbench",
  chat_preview_trace: "workbench",
  chat_preview_subagents: "workbench",
  chat_cmd_k: "workbench",
  chat_history: "workbench",
  chat_export: "workbench",
  chat_folders: "workbench",
  agents_multi: "collab",
  groups_chat: "collab",
  swarm_zerg: "collab",
  kanban: "collab",
  artifacts_hub: "collab",
  projects: "collab",
  im_feishu: "im",
  im_weixin: "im",
  im_dingtalk: "im",
  im_wecom: "im",
  im_qq: "im",
  im_home_channel: "im",
  mobile_web_access: "im",
  skills: "extensions",
  mcp: "extensions",
  plugins: "extensions",
  cron: "extensions",
  coding_agents: "extensions",
  model_oauth_sub: "capabilities",
  model_local_llm: "capabilities",
  model_speed_test: "capabilities",
  model_moa: "capabilities",
  model_context: "capabilities",
  web_search: "capabilities",
  browser_auto: "capabilities",
  image_gen: "capabilities",
  memory_builtin: "capabilities",
  memory_external: "capabilities",
  profiles_multi: "system",
  soul_persona: "system",
  backup_migration: "system",
  background_daemon: "system",
  demo_mode: "system",
  feedback_in_app: "system",
  analytics_local: "system",
  pe_console: "system",
} as const satisfies Record<string, TelemetryFeatureGroup>;

export type TelemetryFeatureId = keyof typeof TELEMETRY_FEATURE_GROUPS;

export const TELEMETRY_FEATURE_IDS = Object.freeze(
  Object.keys(TELEMETRY_FEATURE_GROUPS) as TelemetryFeatureId[],
);

export function isTelemetryFeatureId(value: unknown): value is TelemetryFeatureId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TELEMETRY_FEATURE_GROUPS, value);
}

export type StabilityCategory =
  | "rust_panic"
  | "frontend_boundary"
  | "core_crash"
  | "ws_disconnect"
  | "turn_error";

export const VALID_STABILITY_CATEGORIES: ReadonlySet<string> = new Set([
  "rust_panic",
  "frontend_boundary",
  "core_crash",
  "ws_disconnect",
  "turn_error",
]);

export const UPDATE_ERROR_CODES: ReadonlySet<string> = new Set([
  "update_check_failed",
  "update_download_failed",
  "update_verify_failed",
  "update_install_failed",
  "update_bridge_error",
  "update_draft_save_failed",
  "update_unknown_error",
]);

export const STABILITY_ERROR_CODES: ReadonlySet<string> = new Set([
  "render_error",
  "type_error",
  "range_error",
  "reference_error",
  "syntax_error",
  "chunk_load_error",
  "ws_connection_lost",
  "ws_dial_failed",
  "ws_protocol_error",
  "ws_auth_failed",
  "ws_connect_failed",
  "turn_stream_error",
  "turn_rate_limit",
  "turn_timeout",
  "turn_auth_error",
  "turn_network_error",
  "turn_context_overflow",
  "turn_provider_error",
  "turn_unknown_error",
  "core_unreachable",
  "core_crash_exit",
  ...UPDATE_ERROR_CODES,
  "unknown_error",
]);
