import { z } from "zod";

// ── MCP Servers (/api/mcp-servers) ────────────────────────────────────

export const McpServerInfo = z.object({
  name: z.string(),
  enabled: z.boolean(),
});
export type McpServerInfo = z.infer<typeof McpServerInfo>;

export const McpServersResponse = z.object({
  summary: z.object({
    total: z.number(),
    enabled: z.number(),
  }),
  servers: z.array(McpServerInfo),
});
export type McpServersResponse = z.infer<typeof McpServersResponse>;

// ── MCP 服务管理（/api/mcp/* — 官方上游接口）──────────────────────────
// 官方 Dashboard 自带的完整管理面（增删改 / 启停 / 测试连接 / 目录浏览 /
// 一键安装），桌面版直接复用，不再走只读的 fork 端点 /api/mcp-servers。
// 这些 schema 对齐 hermes_cli/web_server.py 里的响应形状。

export const McpToolsFilter = z
  .object({
    include: z.array(z.string()).nullable().optional(),
    exclude: z.array(z.string()).nullable().optional(),
    disabled_tools: z.array(z.string()).nullable().optional(),
  })
  .passthrough();
export type McpToolsFilter = z.infer<typeof McpToolsFilter>;

export const McpServerTools = z
  .union([z.array(z.string()), McpToolsFilter])
  .nullable()
  .optional();
export type McpServerTools = z.infer<typeof McpServerTools>;

// GET /api/mcp/servers 的单条。transport: "http" | "stdio" | "unknown"。
// env 的值已被后端脱敏（仅用于展示键名/计数，不含真实密钥）。
export const McpServer = z.object({
  name: z.string(),
  transport: z.string(),
  url: z.string().nullable().optional(),
  command: z.string().nullable().optional(),
  args: z.array(z.string()).optional().default([]),
  env: z.record(z.string()).optional().default({}),
  auth: z.string().nullable().optional(),
  enabled: z.boolean(),
  // 工具筛选配置：兼容旧数组 allowlist、Core { include, exclude } 对象或 null（全部启用）。
  tools: McpServerTools,
  disabled_tools: z.array(z.string()).nullable().optional(),
  // 来源标记："plugin" | "config"（Core web_server_mcp._mcp_server_summary）。
  source: z.string().nullable().optional(),
  plugin: z.string().nullable().optional(),
});
export type McpServer = z.infer<typeof McpServer>;

export const McpServersFullResponse = z.object({
  servers: z.array(McpServer),
});
export type McpServersFullResponse = z.infer<typeof McpServersFullResponse>;

// POST /api/mcp/servers/{name}/test — 连接→列工具→断开。
export const McpToolInfo = z.object({
  name: z.string(),
  description: z.string().nullable().optional().transform((v) => v ?? ""),
});
export type McpToolInfo = z.infer<typeof McpToolInfo>;

export const McpTestResult = z.object({
  ok: z.boolean(),
  error: z.string().nullable().optional(),
  tools: z.array(McpToolInfo).optional().default([]),
});
export type McpTestResult = z.infer<typeof McpTestResult>;

// PUT /api/mcp/servers/{name}/enabled
export const McpEnabledResponse = z.object({
  ok: z.boolean(),
  name: z.string().optional(),
  enabled: z.boolean().optional(),
});
export type McpEnabledResponse = z.infer<typeof McpEnabledResponse>;
