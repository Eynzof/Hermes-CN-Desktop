import { describe, expect, it } from "vitest";
import {
  buildAcpSnippet,
  buildCliExampleCommand,
  buildLocalApiCurlSnippet,
  buildManualPathCommand,
  buildMcpArgs,
  buildMcpSnippet,
  escapeTomlString,
  quoteShellToken,
  type AcpEditorId,
  type McpClientId,
} from "./external-access-snippets";

describe("external-access-snippets", () => {
  it("builds MCP args with --read-only by default and --allow-ask when enabled", () => {
    expect(buildMcpArgs("default", false)).toEqual([
      "mcp",
      "serve",
      "--profile",
      "default",
      "--read-only",
    ]);
    expect(buildMcpArgs("work", true)).toEqual([
      "mcp",
      "serve",
      "--profile",
      "work",
      "--allow-ask",
    ]);
  });

  it("generates valid JSON for all JSON MCP clients and TOML for Codex with zero bare tilde", () => {
    const commandPath = "/Users/jane doe/.local/bin/hermes";
    const jsonClients: McpClientId[] = ["agy", "claude", "cursor", "generic"];

    for (const client of jsonClients) {
      const snip = buildMcpSnippet({
        client,
        commandPath,
        profile: "work",
        allowAsk: false,
        platform: "macos",
        hermesHome: "/Users/jane doe/.hermes",
        zedConfigPath: "/Users/jane doe/.config/zed/settings.json",
        installDir: "/Users/jane doe/.local/bin",
      });
      expect(snip.format).toBe("json");
      expect(snip.code).not.toContain("~");
      expect(snip.pathLabel).not.toContain("~");
      const parsed = JSON.parse(snip.code) as {
        mcpServers: { hermes: { command: string; args: string[] } };
      };
      expect(parsed.mcpServers.hermes.command).toBe(commandPath);
      expect(parsed.mcpServers.hermes.args).toEqual([
        "mcp",
        "serve",
        "--profile",
        "work",
        "--read-only",
      ]);
    }

    const codex = buildMcpSnippet({
      client: "codex",
      commandPath,
      profile: "work",
      allowAsk: true,
      platform: "macos",
      hermesHome: "/Users/jane doe/.hermes",
      zedConfigPath: "/Users/jane doe/.config/zed/settings.json",
      installDir: "/Users/jane doe/.local/bin",
    });
    expect(codex.format).toBe("toml");
    expect(codex.pathLabel).toBe("/Users/jane doe/.codex/config.toml");
    expect(codex.code).toBe(
      [
        "[mcp_servers.hermes]",
        'command = "/Users/jane doe/.local/bin/hermes"',
        'args = ["mcp", "serve", "--profile", "work", "--allow-ask"]',
      ].join("\n"),
    );
    expect(codex.code).not.toContain("~");
  });

  it("properly escapes Windows backslashes and spaces in JSON, TOML, CLI, PATH, and curl snippets", () => {
    const winCmd = 'C:\\Program Files\\Hermes CN\\bin\\hermes.cmd';
    const winZed = "C:\\Users\\Jane Doe\\AppData\\Roaming\\Zed\\settings.json";
    const winInstallDir = "C:\\Program Files\\Hermes CN\\bin";

    const agyWin = buildMcpSnippet({
      client: "agy",
      commandPath: winCmd,
      profile: "default",
      allowAsk: false,
      platform: "windows",
      zedConfigPath: winZed,
      installDir: winInstallDir,
    });
    expect(agyWin.code).toContain('C:\\\\Program Files\\\\Hermes CN\\\\bin\\\\hermes.cmd');
    expect(JSON.parse(agyWin.code).mcpServers.hermes.command).toBe(winCmd);
    expect(agyWin.pathLabel).toBe("C:\\Users\\Jane Doe\\.gemini\\antigravity\\mcp_config.json");
    expect(agyWin.pathLabel).not.toContain("~");

    const codexWin = buildMcpSnippet({
      client: "codex",
      commandPath: winCmd,
      profile: "default",
      allowAsk: true,
      platform: "windows",
      zedConfigPath: winZed,
      installDir: winInstallDir,
    });
    expect(codexWin.code).toContain(
      'command = "C:\\\\Program Files\\\\Hermes CN\\\\bin\\\\hermes.cmd"',
    );
    expect(codexWin.code).toContain('"--allow-ask"');

    const cliWin = buildCliExampleCommand({
      platform: "windows",
      commandName: null,
      shimPath: winCmd,
      inPath: false,
      installed: false,
      profile: "work",
    });
    expect(cliWin).toBe('& "C:\\Program Files\\Hermes CN\\bin\\hermes.cmd" chat --profile work -q "总结当前状态"');

    const pathWin = buildManualPathCommand(winInstallDir, "windows");
    expect(pathWin).toBe('$env:PATH = "C:\\Program Files\\Hermes CN\\bin;$env:PATH"');

    const curlWin = buildLocalApiCurlSnippet({
      baseUrl: "http://127.0.0.1:8642/v1",
      profile: "work",
      platform: "windows",
    });
    expect(curlWin).toContain("curl.exe -s http://127.0.0.1:8642/v1/chat/completions `");
    expect(curlWin).toContain("Authorization: Bearer $env:HERMES_API_KEY");
    expect(curlWin).toContain('hermes:work');
  });

  it("generates valid ACP JSON snippets for Zed, JetBrains, and VS Code using real absolute paths", () => {
    const commandPath = "/Users/enzo/.local/bin/hermes-desktop";
    const zedConfigPath = "/Users/enzo/.config/zed/settings.json";
    const editors: AcpEditorId[] = ["zed", "jetbrains", "vscode"];

    for (const editor of editors) {
      const snip = buildAcpSnippet({
        editor,
        commandPath,
        profile: "coding",
        platform: "macos",
        zedConfigPath,
      });
      expect(snip.format).toBe("json");
      expect(snip.code).not.toContain("~");
      expect(snip.pathLabel).not.toContain("~");
      const parsed = JSON.parse(snip.code);
      if (editor === "zed") {
        expect(snip.pathLabel).toBe(zedConfigPath);
        expect(parsed.agent_servers.Hermes).toEqual({
          command: commandPath,
          args: ["acp", "--profile", "coding"],
        });
      } else if (editor === "jetbrains") {
        expect(snip.pathLabel).toBe("/Users/enzo/.jetbrains/acp.json");
        expect(parsed.agent_servers["Hermes CN Desktop"]).toEqual({
          command: commandPath,
          args: ["acp", "--profile", "coding"],
        });
      } else {
        expect(parsed.acp.agents.hermes).toEqual({
          transport: "stdio",
          command: commandPath,
          args: ["acp", "--profile", "coding"],
        });
      }
    }
  });

  it("quotes Unix paths with spaces and generates safe Unix PATH and curl snippets", () => {
    expect(escapeTomlString('a\\b"c\nd')).toBe('a\\\\b\\"c\\nd');
    expect(quoteShellToken("/Users/Jane Doe/bin/hermes", "macos")).toBe(
      "'/Users/Jane Doe/bin/hermes'",
    );

    const cliInstalled = buildCliExampleCommand({
      platform: "macos",
      commandName: "hermes",
      shimPath: "/Users/enzo/.local/bin/hermes",
      inPath: true,
      installed: true,
      profile: "default",
    });
    expect(cliInstalled).toBe('hermes chat -q "总结当前状态"');

    const cliSpaceFallback = buildCliExampleCommand({
      platform: "macos",
      commandName: null,
      shimPath: "/Users/Jane Doe/.local/bin/hermes",
      inPath: false,
      installed: false,
      profile: "lab",
      fallbackCommandPath: "/Users/Jane Doe/Library/Application Support/Hermes/bin/hermes",
    });
    expect(cliSpaceFallback).toBe(
      `'/Users/Jane Doe/Library/Application Support/Hermes/bin/hermes' chat --profile lab -q "总结当前状态"`,
    );

    const unixPath = buildManualPathCommand("/Users/Jane Doe/.local/bin", "macos");
    expect(unixPath).toBe('export PATH="/Users/Jane Doe/.local/bin:$PATH"');

    const curlUnixMasked = buildLocalApiCurlSnippet({
      baseUrl: "http://127.0.0.1:8642/v1/",
      profile: "default",
      platform: "macos",
    });
    expect(curlUnixMasked).toContain("curl -s http://127.0.0.1:8642/v1/chat/completions \\");
    expect(curlUnixMasked).toContain('Authorization: Bearer $HERMES_API_KEY');
    expect(curlUnixMasked).not.toContain("hms_");

    const curlUnixRevealed = buildLocalApiCurlSnippet({
      baseUrl: "http://127.0.0.1:8642/v1",
      profile: "work",
      platform: "linux",
      apiKey: "hms_secret_token",
    });
    expect(curlUnixRevealed).toContain('Authorization: Bearer hms_secret_token');
    expect(curlUnixRevealed).toContain('"model":"hermes:work"');
  });
});
