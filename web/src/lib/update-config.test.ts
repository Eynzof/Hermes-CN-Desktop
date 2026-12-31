import { describe, expect, it } from "vitest";
import {
  defaultUpdateConfig,
  normalizeUpdateConfig,
  parseUpdateInvitation,
  validateUpdateConfig,
} from "./update-config";

const FORBIDDEN_JARGON = [
  "shellUpdaterEndpoint",
  "releaseManifestUrl",
  "runtimeBaseUrl",
  "runtimeManifestUrl",
  "timeoutSeconds",
  "deviceId",
  "schemaVersion",
  "Cloudflare",
  "prototype",
  "canary",
];

describe("defaultUpdateConfig", () => {
  it("points at the CN landing source with stable channel", () => {
    const cfg = defaultUpdateConfig();
    expect(cfg.schemaVersion).toBe(2);
    expect(cfg.channel).toBe("stable");
    expect(cfg.shellUpdaterEndpoint).toBe("");
    expect(cfg.releaseManifestUrl).toBe("https://desktop.hermesagent.org.cn/latest.json");
    expect(cfg.runtimeBaseUrl).toBe("https://desktop.hermesagent.org.cn/runtime");
    expect(cfg.timeoutSeconds).toBe(10);
    expect(cfg.verifySha256).toBe(true);
    expect(cfg.verifySignature).toBe(true);
  });
});

describe("normalizeUpdateConfig", () => {
  it("returns defaults for garbage input", () => {
    expect(normalizeUpdateConfig(null)).toEqual(defaultUpdateConfig());
    expect(normalizeUpdateConfig("nope")).toEqual(defaultUpdateConfig());
  });

  it("fills missing fields from defaults", () => {
    const cfg = normalizeUpdateConfig({ channel: "beta" });
    expect(cfg.channel).toBe("beta");
    expect(cfg.releaseManifestUrl).toBe(defaultUpdateConfig().releaseManifestUrl);
    expect(cfg.mirrors).toEqual([]);
  });
});

describe("parseUpdateInvitation", () => {
  it("accepts a restricted-ring invitation", () => {
    expect(parseUpdateInvitation(JSON.stringify({
      schemaVersion: 1,
      endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}",
      channel: "prototype",
      deviceId: "demo-device-win",
      token: "one-time-secret",
    }))).toMatchObject({ channel: "prototype", deviceId: "demo-device-win" });
  });

  it("rejects stable invitations with localized Chinese copy and zero jargon", () => {
    expect(() => parseUpdateInvitation(JSON.stringify({
      schemaVersion: 1,
      endpoint: "https://staging.example/v1/check/x",
      channel: "stable",
      deviceId: "device",
      token: "secret",
    }))).toThrow(/测试版或内测版/);
  });

  it("rejects unsupported schema version and missing fields without internal keys", () => {
    let schemaErr = "";
    try {
      parseUpdateInvitation(JSON.stringify({
        schemaVersion: 9,
        endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/a/b/c/d",
        channel: "beta",
        deviceId: "device",
        token: "secret",
      }));
    } catch (error) {
      schemaErr = (error as Error).message;
    }
    expect(schemaErr).toContain("邀请配置");
    for (const term of FORBIDDEN_JARGON) expect(schemaErr).not.toContain(term);

    let missingErr = "";
    try {
      parseUpdateInvitation(JSON.stringify({
        schemaVersion: 1,
        endpoint: "https://hot-update-staging.hermesagent.org.cn/v1/check/a/b/c/d",
        channel: "beta",
        deviceId: "",
        token: "",
      }));
    } catch (error) {
      missingErr = (error as Error).message;
    }
    expect(missingErr).toContain("设备标识");
    for (const term of FORBIDDEN_JARGON) expect(missingErr).not.toContain(term);
  });
});

describe("validateUpdateConfig", () => {
  it("accepts a valid config", () => {
    expect(validateUpdateConfig(defaultUpdateConfig())).toBeNull();
  });

  it("rejects unknown channels without raw field names", () => {
    const cfg = defaultUpdateConfig();
    cfg.channel = "nightly";
    const err = validateUpdateConfig(cfg);
    expect(err).toContain("更新渠道");
    expect(err).not.toContain("channel");
    for (const term of FORBIDDEN_JARGON) expect(err).not.toContain(term);
  });

  it("rejects http URLs and untrusted updater hosts with localized copy", () => {
    const httpCfg = defaultUpdateConfig();
    httpCfg.shellUpdaterEndpoint = "http://insecure.example/check";
    const httpErr = validateUpdateConfig(httpCfg);
    expect(httpErr).toContain("HTTPS");
    for (const term of FORBIDDEN_JARGON) expect(httpErr).not.toContain(term);

    const evilCfg = defaultUpdateConfig();
    evilCfg.shellUpdaterEndpoint = "https://evil.example/v1/check/{{channel}}/{{target}}/{{arch}}/{{current_version}}";
    const evilErr = validateUpdateConfig(evilCfg);
    expect(evilErr).toContain("受信任的 HTTPS 更新服务地址");
    for (const term of FORBIDDEN_JARGON) expect(evilErr).not.toContain(term);
  });

  it("validates releaseManifestUrl in Chinese and does not expose legacy runtime URL validation errors", () => {
    const badManifest = defaultUpdateConfig();
    badManifest.releaseManifestUrl = "http://mirror.example/latest.json";
    const manifestErr = validateUpdateConfig(badManifest);
    expect(manifestErr).toContain("备用发布清单地址");
    for (const term of FORBIDDEN_JARGON) expect(manifestErr).not.toContain(term);

    const legacyRuntimeUrl = defaultUpdateConfig();
    legacyRuntimeUrl.runtimeBaseUrl = "http://legacy-unused.example/runtime";
    legacyRuntimeUrl.runtimeManifestUrl = "http://legacy-unused.example/runtime.json";
    expect(validateUpdateConfig(legacyRuntimeUrl)).toBeNull();
  });

  it("rejects out-of-range and non-integer timeouts in Chinese", () => {
    const cfg = defaultUpdateConfig();
    cfg.timeoutSeconds = 9999;
    const err = validateUpdateConfig(cfg);
    expect(err).toBe("超时时间必须在 1 到 300 秒之间");
    for (const term of FORBIDDEN_JARGON) expect(err).not.toContain(term);

    const floatCfg = defaultUpdateConfig();
    floatCfg.timeoutSeconds = 10.5;
    const floatErr = validateUpdateConfig(floatCfg);
    expect(floatErr).toContain("整数");
    for (const term of FORBIDDEN_JARGON) expect(floatErr).not.toContain(term);
  });
});
