import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  LOCAL_NETWORK_PERMISSION_HINT,
  isLocalNetworkHost,
  localNetworkPermissionHint,
  withLocalNetworkHint,
} from "./local-network-hint";

describe("isLocalNetworkHost", () => {
  it.each([
    "http://192.168.50.2:18080/v1",
    "http://10.0.0.8:11434",
    "http://172.16.1.1/v1",
    "http://172.31.255.1/v1",
    "http://169.254.10.20:8080",
    "http://[fd7a:115c:a1e0::53]:11434",
    "http://[fe80::1]:11434",
    "http://studio.local:11434/v1",
  ])("treats %s as a local-network address", (url) => {
    expect(isLocalNetworkHost(url)).toBe(true);
  });

  it.each([
    "https://api.deepseek.com/v1",
    "http://172.32.0.1/v1",
    "http://127.0.0.1:11434",
    "http://localhost:11434",
    "http://8.8.8.8",
    "not a url",
    "",
    undefined,
  ])("does not treat %s as a local-network address", (url) => {
    expect(isLocalNetworkHost(url)).toBe(false);
  });
});

describe("localNetworkPermissionHint", () => {
  const lan = "http://192.168.50.2:18080/v1";

  it.each([
    "Connection error: [Errno 65] No route to host",
    "httpx.ConnectError: [Errno 65] No route to host",
    "connect EHOSTUNREACH 192.168.50.2:18080",
    "tcp connect error: No route to host (os error 65)",
  ])("points macOS users to the Local Network setting for %s", (message) => {
    expect(localNetworkPermissionHint(message, lan, "macos")).toBe(LOCAL_NETWORK_PERMISSION_HINT);
  });

  it("stays quiet on other platforms", () => {
    expect(localNetworkPermissionHint("No route to host", lan, "windows")).toBeNull();
    expect(localNetworkPermissionHint("No route to host", lan, "linux")).toBeNull();
  });

  it("stays quiet for public hosts and unrelated errors", () => {
    expect(localNetworkPermissionHint("No route to host", "https://api.openai.com/v1", "macos")).toBeNull();
    expect(localNetworkPermissionHint("Connection refused", lan, "macos")).toBeNull();
    expect(localNetworkPermissionHint(undefined, lan, "macos")).toBeNull();
  });

  it("appends the hint to an existing error text", () => {
    expect(withLocalNetworkHint("网络不通", "[Errno 65] No route to host", lan, "macos"))
      .toBe(`网络不通。${LOCAL_NETWORK_PERMISSION_HINT}`);
    expect(withLocalNetworkHint("网络不通", "timeout", lan, "macos")).toBe("网络不通");
  });
});

describe("macOS Info.plist", () => {
  // Tauri merges the repo-root Info.plist into the bundle. Without this key
  // macOS 15+ shows the Local Network prompt with no explanation, and a
  // denial surfaces only as "No route to host".
  const plist = readFileSync(new URL("../../../Info.plist", import.meta.url), "utf8");

  it("explains local network access", () => {
    expect(plist).toMatch(
      /<key>NSLocalNetworkUsageDescription<\/key>\s*<string>[^<]*局域网[^<]*<\/string>/,
    );
  });

  it("keeps the microphone usage description", () => {
    expect(plist).toContain("<key>NSMicrophoneUsageDescription</key>");
  });
});
