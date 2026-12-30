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

  it("generates valid JSON for all JSON MCP clients and TOML for Codex with HERMES_HOME and zero bare tilde", () => {
    const commandPath = "/Users/jane doe/.local/bin/hermes";
    const hermesHome = "/Users/jane doe/Library/Application Support/cn.org.hermesagent.desktop/runtime/hermes-home/profiles/work";
    const jsonClients: McpClientId[] = ["agy", "claude", "cursor", "generic"];

    for (const client of jsonClients) {
      const snip = buildMcpSnippet({
        client,
        commandPath,
        profile: "work",
        allowAsk: false,
        platform: "macos",
        hermesHome,
        zedConfigPath: "/Users/jane doe/.config/zed/settings.json",
        installDir: "/Users/jane doe/.local/bin",
      });
      expect(snip.format).toBe("json");
      expect(snip.code).not.toContain("~");
      expect(snip.pathLabel).not.toContain("~");
      const parsed = JSON.parse(snip.code) as {
        mcpServers: {
          hermes: {
            command: string;
            args: string[];
            env: { HERMES_HOME: string; HERMES_DESKTOP_MANAGED: string };
          };
        };
      };
      expect(parsed.mcpServers.hermes.command).toBe(commandPath);
      expect(parsed.mcpServers.hermes.args).toEqual([
        "mcp",
        "serve",
        "--profile",
        "work",
        "--read-only",
      ]);
      expect(parsed.mcpServers.hermes.env).toEqual({
        HERMES_HOME: hermesHome,
        HERMES_DESKTOP_MANAGED: "1",
      });
    }

    const codex = buildMcpSnippet({
      client: "codex",
      commandPath,
      profile: "work",
      allowAsk: true,
      platform: "macos",
      hermesHome,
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
        "",
        "[mcp_servers.hermes.env]",
        `HERMES_HOME = "${hermesHome}"`,
        'HERMES_DESKTOP_MANAGED = "1"',
      ].join("\n"),
    );
    expect(codex.code).not.toContain("~");
  });

  it("properly escapes Windows backslashes, spaces, and non-ASCII usernames in JSON, TOML, CLI, PATH, and curl snippets", () => {
    const winCmd = "C:\\Program Files\\Hermes CN\\bin\\hermes.cmd";
    const winHome = "C:\\Users\\Jane Doe\\AppData\\Roaming\\Hermes\\runtime\\hermes-home";
    const winZed = "C:\\Users\\Jane Doe\\AppData\\Roaming\\Zed\\settings.json";
    const winInstallDir = "C:\\Program Files\\Hermes CN\\bin";

    const agyWin = buildMcpSnippet({
      client: "agy",
      commandPath: winCmd,
      profile: "default",
      allowAsk: false,
      platform: "windows",
      hermesHome: winHome,
      zedConfigPath: winZed,
      installDir: winInstallDir,
    });
    expect(agyWin.code).toContain("C:\\\\Program Files\\\\Hermes CN\\\\bin\\\\hermes.cmd");
    const agyParsed = JSON.parse(agyWin.code);
    expect(agyParsed.mcpServers.hermes.command).toBe(winCmd);
    expect(agyParsed.mcpServers.hermes.env).toEqual({
      HERMES_HOME: winHome,
      HERMES_DESKTOP_MANAGED: "1",
    });
    expect(agyWin.pathLabel).toBe("C:\\Users\\Jane Doe\\.gemini\\antigravity\\mcp_config.json");
    expect(agyWin.pathLabel).not.toContain("~");

    const codexWin = buildMcpSnippet({
      client: "codex",
      commandPath: winCmd,
      profile: "default",
      allowAsk: true,
      platform: "windows",
      hermesHome: winHome,
      zedConfigPath: winZed,
      installDir: winInstallDir,
    });
    expect(codexWin.code).toContain(
      'command = "C:\\\\Program Files\\\\Hermes CN\\\\bin\\\\hermes.cmd"',
    );
    expect(codexWin.code).toContain('"--allow-ask"');
    expect(codexWin.code).toContain("[mcp_servers.hermes.env]");
    expect(codexWin.code).toContain(
      'HERMES_HOME = "C:\\\\Users\\\\Jane Doe\\\\AppData\\\\Roaming\\\\Hermes\\\\runtime\\\\hermes-home"',
    );
    expect(codexWin.code).toContain('HERMES_DESKTOP_MANAGED = "1"');

    // Direct binary invocation (not installed) injects HERMES_HOME and places --profile before chat.
    const cliWin = buildCliExampleCommand({
      platform: "windows",
      commandName: null,
      shimPath: winCmd,
      inPath: false,
      installed: false,
      profile: "work",
      hermesHome: `${winHome}\\profiles\\work`,
    });
    expect(cliWin).toBe(
      '$env:HERMES_HOME = "C:\\Users\\Jane Doe\\AppData\\Roaming\\Hermes\\runtime\\hermes-home\\profiles\\work"; & "C:\\Program Files\\Hermes CN\\bin\\hermes.cmd" --profile work chat -q "总结当前状态"',
    );

    // Windows Chinese username with NO spaces still gets quoted and MUST prepend `& ` for PowerShell.
    const cliWinChinese = buildCliExampleCommand({
      platform: "windows",
      commandName: null,
      shimPath: "C:\\Users\\张三\\AppData\\Local\\HermesCN\\bin\\hermes.cmd",
      inPath: false,
      installed: true,
      profile: "work",
    });
    expect(cliWinChinese).toBe(
      '& "C:\\Users\\张三\\AppData\\Local\\HermesCN\\bin\\hermes.cmd" --profile work chat -q "总结当前状态"',
    );

    const pathWin = buildManualPathCommand(winInstallDir, "windows");
    expect(pathWin).toBe('$env:PATH = "C:\\Program Files\\Hermes CN\\bin;$env:PATH"');

    // PowerShell 5.1 & 7+ safe stdin piping (no nested double-quote argv mangling).
    const curlWin = buildLocalApiCurlSnippet({
      baseUrl: "http://127.0.0.1:8642/v1",
      profile: "work",
      platform: "windows",
    });
    expect(curlWin).toContain(
      `'{"model":"hermes:work","messages":[{"role":"user","content":"ping"}]}' | \``,
    );
    expect(curlWin).toContain("curl.exe -s http://127.0.0.1:8642/v1/chat/completions `");
    expect(curlWin).toContain('Authorization: Bearer $env:HERMES_API_KEY');
    expect(curlWin).toContain('--data-binary "@-"');
  });

  it("generates ACP JSON snippets aligned with zed.rs (args: ['acp'] + env.HERMES_HOME)", () => {
    const commandPath = "/Users/enzo/.local/bin/hermes-desktop";
    const hermesHome = "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/runtime/hermes-home/profiles/coding";
    const zedConfigPath = "/Users/enzo/.config/zed/settings.json";
    const editors: AcpEditorId[] = ["zed", "jetbrains", "vscode"];

    for (const editor of editors) {
      const snip = buildAcpSnippet({
        editor,
        commandPath,
        profile: "coding",
        platform: "macos",
        hermesHome,
        zedConfigPath,
      });
      expect(snip.format).toBe("json");
      expect(snip.code).not.toContain("~");
      expect(snip.pathLabel).not.toContain("~");
      const parsed = JSON.parse(snip.code);
      if (editor === "zed") {
        expect(snip.pathLabel).toBe(zedConfigPath);
        expect(parsed.agent_servers.Hermes).toEqual({
          type: "custom",
          command: commandPath,
          args: ["acp"],
          env: { HERMES_HOME: hermesHome, HERMES_DESKTOP_MANAGED: "1" },
        });
      } else if (editor === "jetbrains") {
        expect(snip.pathLabel).toBe("/Users/enzo/.jetbrains/acp.json");
        expect(parsed.agent_servers["Hermes CN Desktop"]).toEqual({
          command: commandPath,
          args: ["acp"],
          env: { HERMES_HOME: hermesHome, HERMES_DESKTOP_MANAGED: "1" },
        });
      } else {
        expect(parsed.acp.agents.hermes).toEqual({
          transport: "stdio",
          command: commandPath,
          args: ["acp"],
          env: { HERMES_HOME: hermesHome, HERMES_DESKTOP_MANAGED: "1" },
        });
      }
    }
  });

  it("quotes Unix paths with spaces, injects HERMES_HOME for direct binary, and places --profile before chat", () => {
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

    const cliInstalledProfile = buildCliExampleCommand({
      platform: "macos",
      commandName: "hermes",
      shimPath: "/Users/enzo/.local/bin/hermes",
      inPath: true,
      installed: true,
      profile: "work",
    });
    expect(cliInstalledProfile).toBe('hermes --profile work chat -q "总结当前状态"');

    const cliSpaceFallback = buildCliExampleCommand({
      platform: "macos",
      commandName: null,
      shimPath: "/Users/Jane Doe/.local/bin/hermes",
      inPath: false,
      installed: false,
      profile: "lab",
      hermesHome: "/Users/Jane Doe/Library/Application Support/Hermes/hermes-home/profiles/lab",
      fallbackCommandPath: "/Users/Jane Doe/Library/Application Support/Hermes/bin/hermes",
    });
    expect(cliSpaceFallback).toBe(
      `HERMES_HOME='/Users/Jane Doe/Library/Application Support/Hermes/hermes-home/profiles/lab' '/Users/Jane Doe/Library/Application Support/Hermes/bin/hermes' --profile lab chat -q "总结当前状态"`,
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
