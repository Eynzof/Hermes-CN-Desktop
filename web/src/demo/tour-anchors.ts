/**
 * Canonical cross-repo registry of stable `data-tour="<key>"` selectors used by
 * the interactive `/learn` tutorials on hermesagent.org.cn.
 *
 * `scripts/build-web-demo.mjs` reads this array at build time and emits
 * `tour-anchors.json` at the root of the static demo bundle, while unit tests
 * verify every entry stays mounted in TSX source.
 */
export const TOUR_ANCHORS = [
  // Track 1: Models & fallback chain
  "models-provider-list",
  "models-default-picker",
  "models-fallback-chain",

  // Track 2: Chat workspace, composer & right preview rail
  "chat-workspace-bar",
  "chat-composer",
  "chat-model-picker",
  "chat-right-rail",

  // Track 3: Git review & Artifacts
  "git-review-panel",
  "artifacts-rail-panel",
  "artifacts-library",

  // Track 4: Approval, full-permission & analytics
  "approval-mode-selector",
  "full-permission-toggle",
  "analytics-overview",

  // Track 5: WanderMemory (/knowledge)
  "knowledge-star-map",
  "knowledge-search",
  "knowledge-conflict-tab",
  "knowledge-conflict-inbox",

  // Track 6: Official Skills Hub & MCP per-tool controls
  "skills-tabs",
  "skills-official-hub",
  "skills-review-modal",
  "skills-lock-control",
  "mcp-server-list",
  "mcp-tools-drawer",

  // Track 7: Doubao Voice
  "voice-doubao-live",
  "voice-probe-action",
  "voice-stt-section",
  "voice-tts-section",

  // Track 8: Six-platform IM
  "im-platform-tabs",
  "im-hero-status",
  "im-access-control",

  // Track 9: Cron & Computer Use
  "cron-job-list",
  "computer-use-status",
  "computer-use-permissions",

  // Track 10: Connection (proxy / LAN) & multi-agent collaboration
  "connection-network-proxy",
  "connection-lan-access",
  "agents-roster",
  "groups-workspace",
  "kanban-board",

  // Track 11: Health Doctor & Updates
  "health-doctor-panel",
  "updates-panel",
] as const;

export type TourAnchorId = (typeof TOUR_ANCHORS)[number];
