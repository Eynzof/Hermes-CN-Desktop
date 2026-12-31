import { describe, expect, it } from "vitest";
import { NETWORK_PROXY_PROBE_STATUSES } from "@hermes/protocol";
import {
  CORE_STACK_DESCRIPTORS,
  DEFAULT_NETWORK_PROXY_CONFIG,
  buildNetworkProxyConfig,
  describeProxyIpcError,
  describeProbeRoute,
  describeProbeStatus,
  isCorruptProxyConfigError,
  networkProxyConfigsEqual,
  parseBypassInput,
  parseSmartProxyAddress,
  validateManualProxyDraft,
} from "./network-proxy-model";

describe("network-proxy-model validation & parsing", () => {
  it("extracts scheme, host, and port from pasted proxy URLs and host:port strings", () => {
    expect(parseSmartProxyAddress("http://127.0.0.1:7890")).toEqual({
      ok: true,
      scheme: "http",
      host: "127.0.0.1",
      port: "7890",
    });
    expect(parseSmartProxyAddress("https://proxy.office.local:8443")).toEqual({
      ok: true,
      scheme: "https",
      host: "proxy.office.local",
      port: "8443",
    });
    expect(parseSmartProxyAddress("socks5h://127.0.0.1:10808")).toEqual({
      ok: true,
      scheme: "socks5",
      host: "127.0.0.1",
      port: "10808",
    });
    expect(parseSmartProxyAddress("[::1]:7897")).toEqual({
      ok: true,
      scheme: undefined,
      host: "[::1]",
      port: "7897",
    });
    expect(parseSmartProxyAddress("127.0.0.1:7890")).toEqual({
      ok: true,
      scheme: undefined,
      host: "127.0.0.1",
      port: "7890",
    });
  });

  it("blocks credentials / userinfo (@) without echoing the secret", () => {
    const secretUrl = "http://alice:super-secret-pass@127.0.0.1:7890";
    const parsed = parseSmartProxyAddress(secretUrl);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.code).toBe("proxy_auth_unsupported");
      expect(parsed.message).not.toContain("alice");
      expect(parsed.message).not.toContain("super-secret-pass");
    }

    const draftCheck = validateManualProxyDraft({
      scheme: "http",
      host: "bob:secret@127.0.0.1",
      port: "7890",
    });
    expect(draftCheck.ok).toBe(false);
    if (!draftCheck.ok) {
      expect(draftCheck.field).toBe("host");
      expect(draftCheck.code).toBe("proxy_auth_unsupported");
      expect(draftCheck.message).not.toContain("secret");
    }
  });

  it("rejects whitespace, control characters, paths, non-canonical IPv4, and invalid ports", () => {
    for (const badHost of [
      "",
      "127.0.0.1/path",
      "127.0.0.1?a=1",
      "127.0.0.1#frag",
      "127.0.0.1 ",
      "127.0.0.1\n",
      "0177.0.0.1",
      "127.1",
      "[::1%en0]",
      "-bad.example.com",
    ]) {
      const result = validateManualProxyDraft({ scheme: "http", host: badHost, port: "7890" });
      expect(result.ok, `expected host "${badHost}" to be rejected`).toBe(false);
    }

    for (const badPort of ["", "0", "65536", "-1", "78.9", "abc", "7890 "]) {
      const result = validateManualProxyDraft({ scheme: "http", host: "127.0.0.1", port: badPort });
      expect(result.ok, `expected port "${badPort}" to be rejected`).toBe(false);
      if (!result.ok) expect(result.field).toBe("port");
    }
  });

  it("normalizes and validates bypass rules with deduplication and limits", () => {
    const ok = parseBypassInput("*.corp.local, .internal\n192.168.1.23\n::1\n.corp.local");
    expect(ok).toEqual({
      ok: true,
      entries: [".corp.local", ".internal", "192.168.1.23", "::1"],
    });

    const badIpSuffix = parseBypassInput("*.192.168.1.1");
    expect(badIpSuffix.ok).toBe(false);

    const badAuth = parseBypassInput("user:pass@example.com");
    expect(badAuth.ok).toBe(false);

    const tooMany = parseBypassInput(
      Array.from({ length: 129 }, (_, idx) => `h${idx}.example.com`).join("\n"),
    );
    expect(tooMany.ok).toBe(false);
  });

  it("builds valid config in system/direct mode using fallback manual values when manual draft is incomplete", () => {
    const res = buildNetworkProxyConfig({
      mode: "direct",
      manualDraft: { scheme: "http", host: "", port: "" },
      bypassText: "",
      fallbackManual: DEFAULT_NETWORK_PROXY_CONFIG.manual,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.config.mode).toBe("direct");
      expect(res.config.manual).toEqual(DEFAULT_NETWORK_PROXY_CONFIG.manual);
      expect(res.config.schemaVersion).toBe(1);
      expect(res.config.manual.credentialRef).toBeNull();
    }
  });

  it("falls back hidden invalid bypass rules in direct/system modes while still blocking manual mode (P1-2)", () => {
    const manualInvalid = buildNetworkProxyConfig({
      mode: "manual",
      manualDraft: { scheme: "http", host: "127.0.0.1", port: "7890" },
      bypassText: "*.192.168.1.1",
      fallbackManual: DEFAULT_NETWORK_PROXY_CONFIG.manual,
      fallbackBypass: [".corp.local"],
    });
    expect(manualInvalid.ok).toBe(false);
    if (!manualInvalid.ok) {
      expect(manualInvalid.field).toBe("bypass");
    }

    for (const nonManualMode of ["direct", "system"] as const) {
      const res = buildNetworkProxyConfig({
        mode: nonManualMode,
        manualDraft: { scheme: "http", host: "bad@host", port: "99999" },
        bypassText: "*.192.168.1.1",
        fallbackManual: DEFAULT_NETWORK_PROXY_CONFIG.manual,
        fallbackBypass: [".corp.local"],
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.config.mode).toBe(nonManualMode);
        expect(res.config.manual).toEqual(DEFAULT_NETWORK_PROXY_CONFIG.manual);
        expect(res.config.bypass).toEqual([".corp.local"]);
      }
    }
  });

  it("maps all 9 probe statuses and all 3 routes cleanly", () => {
    for (const status of NETWORK_PROXY_PROBE_STATUSES) {
      const desc = describeProbeStatus(status, status === "target_responded_auth_or_limit" ? 429 : 200);
      expect(desc.label.length).toBeGreaterThan(0);
      expect(desc.detail.length).toBeGreaterThan(0);
      expect(["success", "info", "warning", "danger"]).toContain(desc.tone);
    }

    const authLimit = describeProbeStatus("target_responded_auth_or_limit", 429);
    expect(authLimit.detail).toContain("429");
    expect(authLimit.detail).toContain("代理");

    expect(describeProbeRoute("proxy")).toBe("经代理");
    expect(describeProbeRoute("direct")).toBe("直连");
    expect(describeProbeRoute("none")).toBe("未发送请求");
  });

  it("recognizes corrupt config IPC errors and maps fixed codes safely", () => {
    expect(isCorruptProxyConfigError("proxy_invalid_config")).toBe(true);
    expect(isCorruptProxyConfigError(new Error("proxy_invalid_host"))).toBe(true);
    expect(isCorruptProxyConfigError("proxy_gateway_busy")).toBe(false);

    expect(describeProxyIpcError("proxy_auth_unsupported")).toContain("无鉴权");
    expect(describeProxyIpcError("proxy_gateway_rolled_back")).toContain("回退");
    expect(describeProxyIpcError("proxy_gateway_recovery_failed")).toContain("恢复");
  });

  it("compares NetworkProxyConfig equality accurately", () => {
    const a = DEFAULT_NETWORK_PROXY_CONFIG;
    const b = { ...a, manual: { ...a.manual }, bypass: [...a.bypass] };
    expect(networkProxyConfigsEqual(a, b)).toBe(true);
    expect(networkProxyConfigsEqual(a, { ...b, mode: "direct" })).toBe(false);
    expect(networkProxyConfigsEqual(a, { ...b, bypass: [".corp.local"] })).toBe(false);
  });

  it("H281b: keeps CORE_STACK_DESCRIPTORS free of IM terminology, camelCase mcpHttp, and raw library names in primary copy", () => {
    for (const item of CORE_STACK_DESCRIPTORS) {
      const visible = `${item.label} ${item.scope} ${item.unsupportedNote ?? ""}`;
      expect(visible).not.toMatch(/\bIM\b/);
      expect(visible).not.toContain("mcpHttp");
      expect(visible).not.toMatch(/\b(?:httpx|requests|ddgs|aiohttp)\b/);
    }
    const aiohttp = CORE_STACK_DESCRIPTORS.find((d) => d.key === "aiohttp");
    expect(aiohttp?.scope).toBe("消息平台接入与异步插件会话");
    const mcp = CORE_STACK_DESCRIPTORS.find((d) => d.key === "mcpHttp");
    expect(mcp?.label).toBe("远程 MCP 服务");
  });
});
