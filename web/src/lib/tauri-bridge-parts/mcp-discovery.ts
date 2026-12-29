import { invokeCommand } from "./ipc-helpers";

export type DiscoveredMcpTransport = "stdio" | "http";

export interface DiscoveredMcpEnvPreview {
  key: string;
  sensitive: boolean;
  preview: string;
}

export interface DiscoveredMcpServerPreview {
  id: string;
  name: string;
  sourceTool: string;
  sourceTools: string[];
  sourcePath: string;
  transport: DiscoveredMcpTransport;
  command?: string;
  args: string[];
  url?: string;
  auth?: string;
  envKeys: DiscoveredMcpEnvPreview[];
  headerKeys: DiscoveredMcpEnvPreview[];
  hasUnsupportedCustomHeaders?: boolean;
}

export interface DiscoverLocalMcpResult {
  enabled: boolean;
  isolated: boolean;
  generatedAtMs: number;
  servers: DiscoveredMcpServerPreview[];
  warnings: string[];
}

export interface ResolvedMcpServerPayload {
  id: string;
  name: string;
  sourceTool: string;
  transport: DiscoveredMcpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  auth?: string;
  bearerToken?: string;
  warnings?: string[];
}

export interface ResolveDiscoveredMcpResult {
  servers: ResolvedMcpServerPayload[];
  missingIds: string[];
}

export const mcpDiscovery = {
  discover: (forceRefresh = false) =>
    invokeCommand<DiscoverLocalMcpResult>("discover_local_mcp_servers", { forceRefresh }),
  resolve: (ids: string[]) =>
    invokeCommand<ResolveDiscoveredMcpResult>("resolve_discovered_mcp_servers", { ids }),
};

export type McpDiscoveryBridge = typeof mcpDiscovery;
