// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Provider as JotaiProvider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildFallbackExternalAccessStatus,
  type ExternalAccessStatus,
} from "@/lib/external-access-bridge";
import { ExternalAccessSection } from "./settings-external-access-section";

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

function makeStatus(overrides: Partial<ExternalAccessStatus> = {}): ExternalAccessStatus {
  const profile = overrides.profile ?? "default";
  const baseHome = "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/runtime/hermes-home";
  return {
    platform: "macos",
    profile,
    availableProfiles: ["default", "work"],
    hermesHome: profile === "default" ? baseHome : `${baseHome}/profiles/${profile}`,
    runtimeReady: true,
    runtimeVersion: "1.1.0",
    runtimeBinPath: "/Users/enzo/Library/Application Support/cn.org.hermesagent.desktop/runtime/bin/hermes",
    shim: {
      state: "installed",
      commandName: "hermes",
      shimPath: "/Users/enzo/.local/bin/hermes",
      installDir: "/Users/enzo/.local/bin",
      inPath: true,
      conflictPath: null,
      suggestedCommandName: "hermes",
    },
    mcp: {
      commandPath: "/Users/enzo/.local/bin/hermes",
      usingFallbackBinary: false,
      defaultReadOnly: true,
    },
    acp: {
      commandPath: "/Users/enzo/.local/bin/hermes",
      zedConfigPath: "/Users/enzo/.config/zed/settings.json",
      zedInstalled: true,
      zedConfigured: false,
    },
    localApi: {
      enabled: true,
      host: "127.0.0.1",
      port: 8642,
      baseUrl: "http://127.0.0.1:8642/v1",
      hasKey: true,
      keyMasked: "hms_••••••••a9f2",
      reachable: true,
    },
    ...overrides,
  };
}

function installMockIpc(handler: (cmd: string, args: Record<string, unknown>) => Promise<unknown>) {
  const invoke = vi.fn(handler);
  (window as any).__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
    currentProfile: "default",
  };
  (window as any).__TAURI_INTERNALS__ = { invoke };
  return invoke;
}

function renderSection() {
  return render(
    <JotaiProvider>
      <ExternalAccessSection />
    </JotaiProvider>,
  );
}

beforeEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: vi.fn().mockResolvedValue(undefined),
    },
  });
});

afterEach(() => {
  cleanup();
  delete (window as any).__TAURI_INTERNALS__;
  delete (window as any).__HERMES_RUNTIME__;
  vi.clearAllMocks();
});

describe("ExternalAccessSection (H287-web)", () => {
  it("loads status via IPC, renders all 4 cards with expanded absolute paths, and syncs profile switches", async () => {
    const invoke = installMockIpc(async (cmd, args) => {
      if (cmd === "external_access_status") {
        const profile = typeof args.profile === "string" ? args.profile : "default";
        return makeStatus({ profile });
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    renderSection();

    await screen.findByTestId("external-access-section");
    expect(invoke).toHaveBeenCalledWith("external_access_status", { profile: "default" }, undefined);
    expect(screen.getByTestId("cli-shim-path").textContent).toBe("/Users/enzo/.local/bin/hermes");
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("/Users/enzo/.local/bin/hermes");
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("--read-only");
    expect(screen.getByTestId("mcp-code-box").textContent).not.toContain("~");
    expect(screen.getByTestId("acp-code-box").textContent).toContain("/Users/enzo/.config/zed/settings.json");

    // Switch target profile -> all cards re-sync with work profile.
    fireEvent.change(screen.getByLabelText("目标档案"), { target: { value: "work" } });

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("external_access_status", { profile: "work" }, undefined);
    });
    expect(screen.getByTestId("cli-example-cmd").textContent).toContain("--profile work chat");
    expect(screen.getByTestId("mcp-code-box").textContent).toContain('"--profile", "work"');
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("HERMES_HOME");
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("/profiles/work");
    expect(screen.getByTestId("acp-code-box").textContent).toContain('["acp"]');
    expect(screen.getByTestId("acp-code-box").textContent).toContain("HERMES_HOME");
    expect(screen.getByTestId("acp-code-box").textContent).toContain("/profiles/work");
    expect(screen.getByTestId("acp-code-box").textContent).not.toContain('"--profile"');
  });

  it("handles PATH conflict protection with hermes-desktop install and !inPath manual command", async () => {
    let current = makeStatus({
      shim: {
        state: "conflict",
        commandName: null,
        shimPath: "/Users/enzo/.local/bin/hermes-desktop",
        installDir: "/Users/enzo/.local/bin",
        inPath: false,
        conflictPath: "/opt/homebrew/bin/hermes",
        suggestedCommandName: "hermes-desktop",
      },
    });

    const invoke = installMockIpc(async (cmd, args) => {
      if (cmd === "external_access_status") return current;
      if (cmd === "external_access_install_shim") {
        current = makeStatus({
          shim: {
            state: "installed",
            commandName: "hermes-desktop",
            shimPath: "/Users/enzo/.local/bin/hermes-desktop",
            installDir: "/Users/enzo/.local/bin",
            inPath: true,
            conflictPath: null,
            suggestedCommandName: "hermes-desktop",
          },
        });
        return {
          ok: true,
          commandName: args.commandName,
          shimPath: "/Users/enzo/.local/bin/hermes-desktop",
          inPath: true,
          pathUpdated: true,
          shellProfilePath: "/Users/enzo/.zshrc",
          verifyOutput: "hermes 1.1.0",
          error: null,
        };
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    renderSection();
    await screen.findByTestId("cli-conflict-alert");

    expect(screen.getByTestId("cli-conflict-alert").textContent).toContain("/opt/homebrew/bin/hermes");
    expect(screen.getByTestId("cli-manual-path-bar").textContent).toContain(
      'export PATH="/Users/enzo/.local/bin:$PATH"',
    );

    fireEvent.click(screen.getByRole("button", { name: "改用 hermes-desktop 安装" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "external_access_install_shim",
        { commandName: "hermes-desktop", addToPath: true },
        undefined,
      );
    });
    expect(await screen.findByTestId("cli-feedback")).toBeTruthy();
    expect(screen.getByTestId("cli-shim-badge").textContent).toContain("hermes-desktop");
  });

  it("toggles MCP read-only vs allow-ask, switches to Codex TOML, and runs handshake test", async () => {
    const invoke = installMockIpc(async (cmd) => {
      if (cmd === "external_access_status") return makeStatus();
      if (cmd === "external_access_test_mcp") {
        return {
          ok: true,
          latencyMs: 31,
          mode: "allow_ask",
          tools: [
            "hermes_status",
            "hermes_memory_search",
            "hermes_skills_list",
            "hermes_sessions_list",
            "hermes_ask",
          ],
          detail: "stdio ok",
          error: null,
        };
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    renderSection();
    await screen.findByTestId("mcp-tools-capsules");

    const askCapsule = screen.getByTestId("mcp-tools-capsules").querySelector('[data-tool="hermes_ask"]');
    expect(askCapsule?.getAttribute("data-state")).toBe("locked");

    fireEvent.click(screen.getByRole("radio", { name: "允许执行任务" }));
    expect(askCapsule?.getAttribute("data-state")).toBe("unlocked");
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("--allow-ask");

    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("[mcp_servers.hermes]");

    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "external_access_test_mcp",
        { profile: "default", allowAsk: true },
        undefined,
      );
    });
    expect((await screen.findByTestId("mcp-probe-feedback")).textContent).toContain("返回 5 项工具");
    expect(screen.getByTestId("mcp-probe-feedback").textContent).toContain("31 ms");
  });

  it("tests ACP and writes Zed config with backup path", async () => {
    let zedConfigured = false;
    const invoke = installMockIpc(async (cmd) => {
      if (cmd === "external_access_status") {
        return makeStatus({
          acp: {
            commandPath: "/Users/enzo/.local/bin/hermes",
            zedConfigPath: "/Users/enzo/.config/zed/settings.json",
            zedInstalled: true,
            zedConfigured,
          },
        });
      }
      if (cmd === "external_access_test_acp") {
        return { ok: true, latencyMs: 22, detail: "ready", error: null };
      }
      if (cmd === "external_access_write_zed_config") {
        zedConfigured = true;
        return {
          ok: true,
          configPath: "/Users/enzo/.config/zed/settings.json",
          backupPath: "/Users/enzo/.config/zed/settings.json.bak.20261231",
          detail: null,
          error: null,
        };
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    renderSection();
    await screen.findByTestId("external-access-acp-card");

    fireEvent.click(screen.getByRole("button", { name: "检测" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("external_access_test_acp", { profile: "default" }, undefined);
    });
    expect(screen.getByTestId("acp-probe-strip").textContent).toContain("22 ms");

    fireEvent.click(screen.getByRole("button", { name: "备份并写入配置" }));
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "external_access_write_zed_config",
        { profile: "default" },
        undefined,
      );
    });
    expect((await screen.findByTestId("acp-zed-feedback")).textContent).toContain(
      "/Users/enzo/.config/zed/settings.json.bak.20261231",
    );
  });

  it("saves local OpenAI port with { input } contract, shows restart hint, reveals key, and probes connectivity", async () => {
    let port = 8642;
    const invoke = installMockIpc(async (cmd, args) => {
      if (cmd === "external_access_status") {
        return makeStatus({
          localApi: {
            enabled: true,
            host: "127.0.0.1",
            port,
            baseUrl: `http://127.0.0.1:${port}/v1`,
            hasKey: true,
            keyMasked: "hms_••••••••a9f2",
            reachable: true,
          },
        });
      }
      if (cmd === "external_access_save_local_api") {
        const input = args.input as { port: number; enabled: boolean };
        port = input.port;
        return {
          ok: true,
          enabled: input.enabled,
          host: "127.0.0.1",
          port,
          baseUrl: `http://127.0.0.1:${port}/v1`,
          hasKey: true,
          keyMasked: "hms_••••••••a9f2",
          needsGatewayRestart: true,
        };
      }
      if (cmd === "external_access_get_api_key") {
        return { hasKey: true, apiKey: "hms_full_secret_key_a9f2" };
      }
      if (cmd === "external_access_probe_local_api") {
        return { ok: true, statusCode: 200, latencyMs: 18, detail: "models ok" };
      }
      throw new Error(`unexpected command: ${cmd}`);
    });

    renderSection();
    await screen.findByTestId("external-access-openai-card");
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith("external_access_status", { profile: "default" }, undefined);
    });

    const portInput = screen.getByLabelText("监听端口");
    // Out-of-range ports (< 1024 or > 65535) disable Save and show immediate inline range hint.
    fireEvent.change(portInput, { target: { value: "80" } });
    expect((await screen.findByTestId("openai-port-error")).textContent).toContain("1024–65535");
    expect(screen.getByRole("button", { name: "保存" }).hasAttribute("disabled")).toBe(true);
    fireEvent.change(portInput, { target: { value: "99999" } });
    expect((await screen.findByTestId("openai-port-error")).textContent).toContain("1024–65535");
    expect(screen.getByRole("button", { name: "保存" }).hasAttribute("disabled")).toBe(true);

    fireEvent.change(portInput, { target: { value: "8742" } });
    expect(screen.queryByTestId("openai-port-error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith(
        "external_access_save_local_api",
        { input: { profile: "default", enabled: true, port: 8742, regenerateKey: undefined } },
        undefined,
      );
    });
    expect(await screen.findByTestId("openai-restart-alert")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "显示" }));
    expect(await screen.findByText("hms_full_secret_key_a9f2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "连通测试" }));
    expect((await screen.findByTestId("openai-feedback")).textContent).toContain("HTTP 200");
    expect(screen.getByTestId("openai-feedback").textContent).toContain("18 ms");
  });

  it("degrades gracefully in non-Tauri browser mode with read-only banner and copyable snippets", async () => {
    (window as any).__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "managed",
      backendReady: true,
      currentProfile: "default",
    };

    renderSection();

    const banner = await screen.findByTestId("external-access-readonly-banner");
    expect(banner.textContent).toContain("仅在桌面端本机模式下可安装与写入，以下配置仍可复制");
    expect(screen.getByRole("button", { name: "安装" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "测试连接" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "备份并写入配置" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("mcpServers");
    expect(screen.getByTestId("mcp-code-box").textContent).toContain("HERMES_HOME");
    expect(screen.getByTestId("mcp-code-box").textContent).not.toContain("~");

    const fallbackWork = buildFallbackExternalAccessStatus("work");
    expect(fallbackWork.hermesHome.replace(/\\/g, "/")).toMatch(/\.hermes\/profiles\/work$/);
  });
});
