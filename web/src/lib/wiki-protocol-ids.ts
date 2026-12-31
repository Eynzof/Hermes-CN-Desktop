/**
 * Single centralized wire-protocol identifier map for the local graph-memory
 * plugin (`providerId`, `wikiPluginId`, `apiBase`, `maintainTaskKey`).
 * Keeps protocol identifiers separate from brand-neutral UI copy and symbols.
 */

export const GRAPH_MEMORY_PROTOCOL = {
  providerId: "wander_memory_core",
  wikiPluginId: "wander_wiki",
  apiBase: "/api/plugins/wander_wiki/v1",
  maintainTaskKey: "wander_wiki_maintain",
} as const;
