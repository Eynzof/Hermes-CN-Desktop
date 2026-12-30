import type { ExternalAccessPlatform } from "./external-access-bridge";

export type McpClientId = "agy" | "claude" | "cursor" | "codex" | "generic";
export type AcpEditorId = "zed" | "jetbrains" | "vscode";

export interface McpCoreToolMeta {
  name: string;
  label: string;
  readOnly: boolean;
}

export const MCP_CORE_TOOLS: readonly McpCoreToolMeta[] = [
  { name: "hermes_status", label: "内核状态", readOnly: true },
  { name: "hermes_memory_search", label: "记忆检索", readOnly: true },
  { name: "hermes_skills_list", label: "技能清单", readOnly: true },
  { name: "hermes_sessions_list", label: "会话摘要", readOnly: true },
  { name: "hermes_ask", label: "执行任务", readOnly: false },
];

export const MCP_CLIENT_OPTIONS: readonly { value: McpClientId; label: string }[] = [
  { value: "agy", label: "Gemini AGY" },
  { value: "claude", label: "Claude Code" },
  { value: "cursor", label: "Cursor" },
  { value: "codex", label: "Codex" },
  { value: "generic", label: "通用 JSON" },
];

export const ACP_EDITOR_OPTIONS: readonly { value: AcpEditorId; label: string }[] = [
  { value: "zed", label: "Zed" },
  { value: "jetbrains", label: "JetBrains" },
  { value: "vscode", label: "VS Code" },
];

export interface GeneratedSnippet {
  pathLabel: string;
  format: "json" | "toml";
  code: string;
}

function normalizeProfile(profile: string | undefined): string {
  const trimmed = profile?.trim();
  return trimmed || "default";
}

export function escapeTomlString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

function escapeDoubleQuotedUnix(value: string): string {
  return value.replace(/([\\"$`])/g, "\\$1");
}

function escapeDoubleQuotedPowerShell(value: string): string {
  return value.replace(/`/g, "``").replace(/"/g, '`"').replace(/\$/g, "`$");
}

export function quoteShellToken(value: string, platform: ExternalAccessPlatform): string {
  if (!value) return '""';
  if (platform === "windows") {
    if (/^[A-Za-z0-9_./:\\-]+$/.test(value)) return value;
    return `"${escapeDoubleQuotedPowerShell(value)}"`;
  }
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function formatCompactJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(
    /\[\n([\s\S]*?)\n\s*\]/g,
    (match, inner: string) => {
      const items = inner
        .split(/\r?\n/)
        .map((line) => line.trim().replace(/,$/, ""))
        .filter(Boolean);
      if (items.length > 0 && items.every((item) => item.startsWith('"') && item.endsWith('"'))) {
        return `[${items.join(", ")}]`;
      }
      return match;
    },
  );
}

function inferUserHomeDir(options: {
  platform: ExternalAccessPlatform;
  zedConfigPath?: string | null;
  installDir?: string | null;
  hermesHome?: string | null;
}): string | null {
  const { platform, zedConfigPath, installDir, hermesHome } = options;

  const extract = (raw: string | null | undefined, patterns: readonly RegExp[]): string | null => {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed.startsWith("~")) return null;
    for (const pattern of patterns) {
      const match = trimmed.match(pattern);
      const candidate = match?.[1]?.trim();
      if (candidate && !candidate.startsWith("~")) return candidate;
    }
    return null;
  };

  if (platform === "windows") {
    return (
      extract(zedConfigPath, [/^(.*)\\AppData\\Roaming\\Zed\\settings\.json$/i]) ??
      extract(installDir, [/^(.*)\\AppData\\Local\\.+$/i, /^(.*)\\\.local\\bin$/i]) ??
      extract(hermesHome, [/^(.*)\\\.hermes(?:\\.*)?$/i])
    );
  }

  return (
    extract(zedConfigPath, [/^(.*)\/\.config\/zed\/settings\.json$/]) ??
    extract(installDir, [/^(.*)\/\.local\/bin$/]) ??
    extract(hermesHome, [/^(.*)\/\.hermes(?:\/.*)?$/])
  );
}

function joinHomePath(
  homeDir: string | null,
  platform: ExternalAccessPlatform,
  segments: readonly string[],
  fallbackLabel: string,
): string {
  if (!homeDir) return fallbackLabel;
  const sep = platform === "windows" ? "\\" : "/";
  const base = homeDir.replace(/[\\/]+$/, "");
  return `${base}${sep}${segments.join(sep)}`;
}

export function buildMcpArgs(profile: string, allowAsk: boolean): string[] {
  const target = normalizeProfile(profile);
  return ["mcp", "serve", "--profile", target, allowAsk ? "--allow-ask" : "--read-only"];
}

interface ExternalAccessSnippetEnv {
  HERMES_HOME?: string;
  HERMES_DESKTOP_MANAGED: "1";
}

function buildEnvRecord(hermesHome: string | null | undefined): ExternalAccessSnippetEnv {
  const trimmed = hermesHome?.trim();
  return trimmed
    ? { HERMES_HOME: trimmed, HERMES_DESKTOP_MANAGED: "1" }
    : { HERMES_DESKTOP_MANAGED: "1" };
}

export function buildMcpSnippet(options: {
  client: McpClientId;
  commandPath: string;
  profile: string;
  allowAsk: boolean;
  platform: ExternalAccessPlatform;
  hermesHome?: string | null;
  zedConfigPath?: string | null;
  installDir?: string | null;
}): GeneratedSnippet {
  const { client, commandPath, profile, allowAsk, platform, hermesHome, zedConfigPath, installDir } =
    options;
  const args = buildMcpArgs(profile, allowAsk);
  const homeDir = inferUserHomeDir({ platform, zedConfigPath, installDir, hermesHome });
  const env = buildEnvRecord(hermesHome);

  if (client === "codex") {
    const encodedArgs = args.map((item) => `"${escapeTomlString(item)}"`).join(", ");
    const lines = [
      "[mcp_servers.hermes]",
      `command = "${escapeTomlString(commandPath)}"`,
      `args = [${encodedArgs}]`,
      "",
      "[mcp_servers.hermes.env]",
    ];
    if (env.HERMES_HOME) {
      lines.push(`HERMES_HOME = "${escapeTomlString(env.HERMES_HOME)}"`);
    }
    lines.push(`HERMES_DESKTOP_MANAGED = "${env.HERMES_DESKTOP_MANAGED}"`);
    return {
      pathLabel: joinHomePath(homeDir, platform, [".codex", "config.toml"], ".codex/config.toml"),
      format: "toml",
      code: lines.join("\n"),
    };
  }

  const pathByClient: Record<Exclude<McpClientId, "codex">, string> = {
    agy: joinHomePath(
      homeDir,
      platform,
      [".gemini", "antigravity", "mcp_config.json"],
      "mcp_config.json",
    ),
    claude: joinHomePath(homeDir, platform, [".claude.json"], ".claude.json / .mcp.json"),
    cursor: joinHomePath(homeDir, platform, [".cursor", "mcp.json"], ".cursor/mcp.json"),
    generic: "MCP stdio JSON",
  };

  const serverEntry = {
    command: commandPath,
    args,
    env,
  };

  const payload = {
    mcpServers: {
      hermes: serverEntry,
    },
  };

  return {
    pathLabel: pathByClient[client],
    format: "json",
    code: formatCompactJson(payload),
  };
}

export function buildAcpArgs(): string[] {
  return ["acp"];
}

export function buildAcpSnippet(options: {
  editor: AcpEditorId;
  commandPath: string;
  profile: string;
  platform: ExternalAccessPlatform;
  zedConfigPath?: string | null;
  hermesHome?: string | null;
  installDir?: string | null;
}): GeneratedSnippet {
  const { editor, commandPath, platform, zedConfigPath, hermesHome, installDir } = options;
  const args = buildAcpArgs();
  const homeDir = inferUserHomeDir({ platform, zedConfigPath, installDir, hermesHome });
  const env = buildEnvRecord(hermesHome);

  if (editor === "zed") {
    const cleanZedPath =
      zedConfigPath && !zedConfigPath.trim().startsWith("~")
        ? zedConfigPath.trim()
        : joinHomePath(
            homeDir,
            platform,
            platform === "windows"
              ? ["AppData", "Roaming", "Zed", "settings.json"]
              : [".config", "zed", "settings.json"],
            "zed/settings.json",
          );
    return {
      pathLabel: cleanZedPath,
      format: "json",
      code: formatCompactJson({
        agent_servers: {
          Hermes: {
            type: "custom",
            command: commandPath,
            args,
            env,
          },
        },
      }),
    };
  }

  if (editor === "jetbrains") {
    return {
      pathLabel: joinHomePath(homeDir, platform, [".jetbrains", "acp.json"], ".jetbrains/acp.json"),
      format: "json",
      code: formatCompactJson({
        agent_servers: {
          "Hermes CN Desktop": {
            command: commandPath,
            args,
            env,
          },
        },
      }),
    };
  }

  return {
    pathLabel: "VS Code ACP JSON",
    format: "json",
    code: formatCompactJson({
      acp: {
        agents: {
          hermes: {
            transport: "stdio",
            command: commandPath,
            args,
            env,
          },
        },
      },
    }),
  };
}

export function buildCliExampleCommand(options: {
  platform: ExternalAccessPlatform;
  commandName: string | null;
  shimPath: string;
  inPath: boolean;
  installed: boolean;
  profile: string;
  hermesHome?: string | null;
  fallbackCommandPath?: string | null;
}): string {
  const {
    platform,
    commandName,
    shimPath,
    inPath,
    installed,
    profile,
    hermesHome,
    fallbackCommandPath,
  } = options;
  const targetProfile = normalizeProfile(profile);
  const rawBinary =
    installed && inPath && commandName?.trim()
      ? commandName.trim()
      : installed
        ? shimPath
        : fallbackCommandPath?.trim() || shimPath;

  const quotedBinary = quoteShellToken(rawBinary, platform);
  const invocation =
    platform === "windows" && quotedBinary.startsWith('"')
      ? `& ${quotedBinary}`
      : quotedBinary;

  const profileArgs =
    targetProfile === "default" ? "" : ` --profile ${quoteShellToken(targetProfile, platform)}`;
  const command = `${invocation}${profileArgs} chat -q "总结当前状态"`;

  const trimmedHome = hermesHome?.trim();
  if (!installed && trimmedHome) {
    if (platform === "windows") {
      return `$env:HERMES_HOME = "${escapeDoubleQuotedPowerShell(trimmedHome)}"; ${command}`;
    }
    return `HERMES_HOME=${quoteShellToken(trimmedHome, platform)} ${command}`;
  }

  return command;
}

export function buildManualPathCommand(
  installDir: string,
  platform: ExternalAccessPlatform,
): string {
  const cleanDir = installDir.trim();
  if (platform === "windows") {
    return `$env:PATH = "${escapeDoubleQuotedPowerShell(cleanDir)};$env:PATH"`;
  }
  return `export PATH="${escapeDoubleQuotedUnix(cleanDir)}:$PATH"`;
}

export function buildLocalApiCurlSnippet(options: {
  baseUrl: string;
  profile: string;
  platform: ExternalAccessPlatform;
  apiKey?: string | null;
}): string {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const profile = normalizeProfile(options.profile);
  const endpoint = `${baseUrl}/chat/completions`;
  const payload = JSON.stringify({
    model: `hermes:${profile}`,
    messages: [{ role: "user", content: "ping" }],
  });

  if (options.platform === "windows") {
    const authValue = options.apiKey
      ? escapeDoubleQuotedPowerShell(options.apiKey)
      : "$env:HERMES_API_KEY";
    const psSingleQuotedBody = `'${payload.replace(/'/g, "''")}'`;
    return [
      `${psSingleQuotedBody} | \``,
      `  curl.exe -s ${endpoint} \``,
      `  -H "Authorization: Bearer ${authValue}" \``,
      `  -H "Content-Type: application/json" \``,
      `  --data-binary "@-"`,
    ].join("\n");
  }

  const authValue = options.apiKey ? escapeDoubleQuotedUnix(options.apiKey) : "$HERMES_API_KEY";
  const bodySingleQuoted = `'${payload.replace(/'/g, `'\\''`)}'`;
  return [
    `curl -s ${endpoint} \\`,
    `  -H "Authorization: Bearer ${authValue}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d ${bodySingleQuoted}`,
  ].join("\n");
}
