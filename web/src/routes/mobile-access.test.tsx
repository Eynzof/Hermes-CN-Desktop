// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QRCode from "qrcode";
import * as transport from "@/lib/transport";
import * as webappApi from "@/lib/webapp-access-api";
import {
  buildMobileAccessReport,
  parseSemverTriplet,
  type MobileAccessRawSnapshot,
} from "@/components/mobile-access/mobile-access-diagnostics";
import { MOBILE_GUIDE_STEPS } from "@/components/mobile-access/mobile-guide-steps";
import { MobileAccessRoute } from "./mobile-access";
import { OfflineShell } from "./offline-shell";

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async (url: string) => `data:image/png;base64,QR(${url})`),
  },
}));

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

function renderMobileAccess() {
  return render(
    <MemoryRouter initialEntries={["/mobile-access"]}>
      <LocationProbe />
      <Routes>
        <Route path="/mobile-access" element={<MobileAccessRoute />} />
        <Route path="/webapp-access" element={<div data-testid="webapp-access-target">WEBAPP</div>} />
        <Route path="/connection" element={<div data-testid="connection-target">CONNECTION</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function publicHttpsStatus(): webappApi.WebappAccessStatus {
  return {
    enabled: true,
    mode: "public",
    port: 9121,
    gateway: {
      state: "serving",
      url: "http://127.0.0.1:9121",
      bind_host: "127.0.0.1",
      public_url: "https://hermes.example.com",
      auth_required: true,
      auth_providers: ["basic"],
      auth_verified: true,
    },
    lan_address: "192.168.50.108",
    public_url: "https://hermes.example.com",
    nous_signed_in: false,
    basic_auth_configured: true,
    basic_auth_username: "enzo",
    managed_by_desktop: true,
  };
}

function lanHttpStatus(): webappApi.WebappAccessStatus {
  return {
    enabled: true,
    mode: "lan",
    port: 9121,
    gateway: {
      state: "serving",
      url: "http://127.0.0.1:9121",
      bind_host: "0.0.0.0",
      public_url: "",
      auth_required: true,
      auth_providers: ["basic"],
      auth_verified: true,
    },
    lan_address: "192.168.50.108",
    public_url: "",
    nous_signed_in: false,
    basic_auth_configured: true,
    basic_auth_username: "admin",
    managed_by_desktop: true,
  };
}

function offWebappStatus(): webappApi.WebappAccessStatus {
  return {
    enabled: false,
    mode: null,
    port: 9120,
    gateway: { state: "off", url: null, reason: null },
    lan_address: "192.168.50.108",
    public_url: "",
    nous_signed_in: false,
    basic_auth_configured: false,
    basic_auth_username: "",
    managed_by_desktop: true,
  };
}

beforeEach(() => {
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    nativeGateway: true,
    backendReady: true,
  };
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  delete window.__HERMES_UI_SURFACE__;
  vi.restoreAllMocks();
});

describe("mobile-access diagnostics pure evaluator", () => {
  it("parses valid semver strings and rejects unknown or malformed versions", () => {
    expect(parseSemverTriplet("1.0.3")).toEqual([1, 0, 3]);
    expect(parseSemverTriplet("v1.0.8-cn.15")).toEqual([1, 0, 8]);
    expect(parseSemverTriplet("unknown")).toBeNull();
    expect(parseSemverTriplet("")).toBeNull();
  });

  it("flags Core < 1.0.3 as fail and degrades gracefully on 404 plugins hub and 503 auth providers", () => {
    const raw: MobileAccessRawSnapshot = {
      webappAccess: offWebappStatus(),
      webappAccessError: null,
      health: { ok: true, version: "1.0.2" },
      status: { version: "1.0.2", gateway_running: true, auth_required: false, auth_providers: [] },
      authProviders: [],
      authProvidersStatus: "unconfigured",
      profiles: ["default"],
      pluginsHub: null,
      pluginsHubState: "not_found",
    };
    const report = buildMobileAccessReport(raw, 1000);
    const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));

    expect(byId["core-version"].level).toBe("fail");
    expect(byId["core-version"].summary).toContain("1.0.2");
    expect(byId["auth-provider"].level).toBe("warn");
    expect(byId["auth-provider"].badge).toBe("未配置");
    expect(byId["address-tls"].level).toBe("warn");
    expect(byId["address-tls"].summary).toContain("未自动开放公网端口");
    expect(byId["push-plugin"].level).toBe("info");
    expect(byId["push-plugin"].badge).toBe("旧版内核未提供");
    expect(byId["push-plugin"].summary).toContain("插件查询接口");
    expect(byId["push-plugin"].summary).toContain("聊天与审批仍可正常使用，暂不支持手机后台推送");
    expect(byId["push-plugin"].detail).not.toContain("hermes plugins install");
  });

  it("reports installed push plugin honestly without overclaiming end-to-end delivery", () => {
    const raw: MobileAccessRawSnapshot = {
      webappAccess: publicHttpsStatus(),
      webappAccessError: null,
      health: { ok: true, version: "1.0.8" },
      status: { version: "1.0.8", gateway_running: true, auth_required: true, auth_providers: ["basic"] },
      authProviders: [{ name: "basic", supports_password: true }],
      authProvidersStatus: "ok",
      profiles: ["default"],
      pluginsHub: {
        plugins: [{ name: "hermes-mobile-app-connector", runtime_status: "enabled" }],
      },
      pluginsHubState: "ok",
    };
    const report = buildMobileAccessReport(raw, 2000);
    const push = report.items.find((item) => item.id === "push-plugin")!;
    expect(report.pushPluginInstalled).toBe(true);
    expect(report.pushPluginEnabled).toBe(true);
    expect(push.level).toBe("info");
    expect(push.badge).toBe("已安装");
    expect(push.detail).toContain("设备配对");
  });
});

describe("MobileAccessRoute", () => {
  it("renders verified HTTPS status, live diagnostics, honest push/sign-out copy, browser-only QR, and offline 4-step visual guide", async () => {
    vi.spyOn(webappApi, "fetchWebappAccessStatus").mockResolvedValue(publicHttpsStatus());
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "1.0.8" } as never;
      if (path === "/api/status") {
        return {
          version: "1.0.8",
          gateway_running: true,
          auth_required: true,
          auth_providers: ["basic"],
          auth_flows: ["cookie", "native_pkce"],
          profiles: ["default", "work"],
        } as never;
      }
      if (path === "/api/auth/providers") {
        return {
          providers: [{ name: "basic", display_name: "Username & Password", supports_password: true }],
        } as never;
      }
      if (path === "/api/profiles") {
        return { profiles: [{ name: "default" }, { name: "work" }] } as never;
      }
      if (path === "/api/dashboard/plugins/hub") {
        return { plugins: [{ name: "kanban", runtime_status: "enabled" }], orphan_dashboard_plugins: [] } as never;
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();

    expect((await screen.findByTestId("mobile-access-live-url")).textContent).toBe(
      "https://hermes.example.com",
    );

    // Copy address copies the verified HTTPS address.
    fireEvent.click(screen.getByRole("button", { name: "复制地址" }));
    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith("https://hermes.example.com");
    });

    // Live diagnostics verify all 5 items honestly.
    expect(screen.getByTestId("mobile-diagnostic-core-version").textContent).toContain("1.0.8");
    expect(screen.getByTestId("mobile-diagnostic-auth-provider").textContent).toContain("enzo");
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("VPN 或代理");
    expect(screen.getByTestId("mobile-diagnostic-profiles").textContent).toContain("default、work");

    const pushRow = screen.getByTestId("mobile-diagnostic-push-plugin");
    expect(pushRow.textContent).toContain(
      "当前未安装手机后台推送插件，聊天与审批仍可正常使用，暂不支持手机后台推送",
    );
    expect(pushRow.textContent).not.toMatch(/hermes\s+plugins\s+install/i);

    // Prominent Chinese Webapp fallback reveals browser-only QR that explicitly disclaims App auto-pairing.
    fireEvent.click(screen.getAllByRole("button", { name: "在手机浏览器打开中文网页版" })[0]!);
    const qrBox = await screen.findByTestId("mobile-webapp-browser-qr");
    expect(qrBox.textContent).toContain("不是官方手机 App 的自动配对码");
    expect(QRCode.toDataURL).toHaveBeenCalledWith("https://hermes.example.com", expect.any(Object));

    // Honest sign-out & Choose Agents security copy.
    const securityNotes = screen.getByTestId("mobile-security-notes");
    expect(securityNotes.textContent).toContain("Password");
    expect(securityNotes.textContent).toContain("不会清除手机本地已缓存的历史标题");
    expect(securityNotes.textContent).toContain("单独退出");
    expect(securityNotes.textContent).toContain("Choose Agents");
    expect(securityNotes.textContent).toContain("不会撤销账号访问权限");

    // Download guidance & mainland zero-store-barrier fallback.
    const downloadBanner = screen.getByTestId("mobile-app-download-guidance");
    expect(downloadBanner.textContent).toContain("Nous Research");
    expect(downloadBanner.textContent).toContain("海外区 App Store");
    expect(downloadBanner.textContent).not.toContain("仅上架美区");
    expect(downloadBanner.textContent).toContain("ai.nousresearch.hermes.mobile");

    // All 4 real screenshots are offline static imports with exact English UI callouts.
    expect(MOBILE_GUIDE_STEPS).toHaveLength(4);
    for (const step of MOBILE_GUIDE_STEPS) {
      expect(step.imageSrc).toBeTruthy();
      expect(step.imageSrc).not.toMatch(/^https?:\/\//i);
      const card = screen.getByTestId(`mobile-guide-step-${step.stepNumber}`);
      const img = within(card).getByRole("img");
      expect(img.getAttribute("src")).toBe(step.imageSrc);
    }
    const guideText = screen.getByTestId("mobile-guide-section").textContent ?? "";
    for (const label of [
      "Connect to a Self-Hosted Server",
      "Direct",
      "Address",
      "Password",
      "Connect",
      "Choose Agents",
      "Continue",
      "New Session",
      "Writing...",
    ]) {
      expect(guideText).toContain(label);
    }

    // Clicking a step screenshot opens the zoom dialog, supports stepping, and restores focus on close (R2 P2).
    const step2OpenBtn = screen.getByRole("button", { name: /放大查看步骤 2/ });
    step2OpenBtn.focus();
    fireEvent.click(step2OpenBtn);
    const dialog = await screen.findByTestId("mobile-guide-zoom-dialog");
    expect(dialog.textContent).toContain("步骤 2 / 4");
    fireEvent.click(within(dialog).getByRole("button", { name: "下一步" }));
    expect(dialog.textContent).toContain("步骤 3 / 4");
    fireEvent.click(within(dialog).getByRole("button", { name: "上一步" }));
    expect(dialog.textContent).toContain("步骤 2 / 4");
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭大图预览" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-guide-zoom-dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(step2OpenBtn);

    // Thumbnail opener also restores focus cleanly on Escape dismissal.
    const step2ThumbBtn = screen.getByRole("button", { name: /点击放大步骤 2 截图/ });
    step2ThumbBtn.focus();
    fireEvent.click(step2ThumbBtn);
    const thumbDialog = await screen.findByTestId("mobile-guide-zoom-dialog");
    fireEvent.keyDown(thumbDialog, { key: "Escape", code: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-guide-zoom-dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(step2ThumbBtn);
  });

  it("warns about LAN HTTP VPN/tun0 drops and gracefully handles older Core + 404 plugins hub + 503 auth providers", async () => {
    vi.spyOn(webappApi, "fetchWebappAccessStatus").mockResolvedValue(lanHttpStatus());
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "unknown" } as never;
      if (path === "/api/status") return { version: "unknown", gateway_running: true } as never;
      if (path === "/api/auth/providers") throw new Error("HTTP 503: no auth providers registered");
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") throw new Error("HTTP 404: Not Found");
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();

    expect((await screen.findByTestId("mobile-access-live-url")).textContent).toBe(
      "http://192.168.50.108:9121",
    );
    expect(screen.getByTestId("mobile-diagnostic-core-version").textContent).toContain("unknown");
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("VPN 或代理");
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("Tailscale Serve");
    expect(screen.getByTestId("mobile-diagnostic-push-plugin").textContent).toContain("旧版内核未提供");
    expect(screen.getByTestId("mobile-diagnostic-push-plugin").textContent).toContain(
      "聊天与审批仍可正常使用，暂不支持手机后台推送",
    );

    // Quick link navigates to /webapp-access without mutating any port or relay config.
    fireEvent.click(screen.getByRole("button", { name: "前往远程网页访问设置" }));
    expect(await screen.findByTestId("webapp-access-target")).toBeTruthy();
    expect(screen.getByTestId("loc").textContent).toBe("/webapp-access");
  });

  it("re-runs read-only diagnostics on demand when clicking 重新检测", async () => {
    vi.spyOn(webappApi, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(offWebappStatus())
      .mockResolvedValueOnce(publicHttpsStatus());
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "1.0.8" } as never;
      if (path === "/api/status") return { version: "1.0.8", gateway_running: true, auth_required: false } as never;
      if (path === "/api/auth/providers") throw new Error("HTTP 503: no auth providers registered");
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") return { plugins: [] } as never;
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();

    await screen.findByTestId("mobile-diagnostics-list");
    expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    expect((await screen.findByTestId("mobile-access-live-url")).textContent).toBe(
      "https://hermes.example.com",
    );
  });

  it("never displays, copies, or encodes loopback 127.0.0.1 when lan_address is null, and rejects non-HTTPS public URLs (R2 P0-2)", async () => {
    const lanNoAddress: webappApi.WebappAccessStatus = {
      ...lanHttpStatus(),
      lan_address: null,
      gateway: {
        state: "serving",
        url: "http://127.0.0.1:9121",
        bind_host: "0.0.0.0",
        public_url: "",
        auth_required: true,
        auth_providers: ["basic"],
        auth_verified: true,
      },
    };
    const publicPlainHttp: webappApi.WebappAccessStatus = {
      ...publicHttpsStatus(),
      public_url: "http://hermes.example",
      gateway: {
        state: "serving",
        url: "http://127.0.0.1:9121",
        bind_host: "127.0.0.1",
        public_url: "http://hermes.example",
        auth_required: true,
        auth_providers: ["basic"],
        auth_verified: true,
      },
    };
    vi.spyOn(webappApi, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(lanNoAddress)
      .mockResolvedValueOnce(publicPlainHttp);
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "1.0.3" } as never;
      if (path === "/api/status") return { version: "1.0.3", gateway_running: true, auth_required: true, auth_providers: ["basic"] } as never;
      if (path === "/api/auth/providers") return { providers: [{ name: "basic", supports_password: true }] } as never;
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") return { plugins: [], orphan_dashboard_plugins: [] } as never;
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();
    await screen.findByTestId("mobile-diagnostics-list");

    // Loopback URL must NEVER appear in the address panel, copy button, or QR.
    expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();
    expect(screen.queryByRole("button", { name: "复制地址" })).toBeNull();
    expect(screen.queryByTestId("mobile-webapp-browser-qr")).toBeNull();
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("未检测到可用");
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).not.toContain("局域网 HTTP");

    // Refresh with non-HTTPS public URL -> must NOT be mislabeled as LAN HTTP or offered as shareable URL.
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => {
      expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("https://");
    });
    expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).not.toContain("局域网 HTTP");
  });

  it("clears stale verified URL and QR on malformed HTTP 200 refresh without throwing, while keeping static guide (R2 P1-2)", async () => {
    vi.spyOn(webappApi, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(publicHttpsStatus())
      // Malformed HTTP 200: missing `gateway` object.
      .mockResolvedValueOnce({ enabled: true, mode: "lan", port: 9121 } as unknown as webappApi.WebappAccessStatus);
    vi.spyOn(transport, "fetchJSON")
      .mockImplementation(async (path: string) => {
        if (path === "/api/health") return { ok: true, version: "1.0.3" } as never;
        if (path === "/api/status") return { version: "1.0.3", gateway_running: true, auth_required: true, auth_providers: ["basic"] } as never;
        if (path === "/api/auth/providers") return { providers: [null] } as never;
        if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
        if (path === "/api/dashboard/plugins/hub") return { plugins: [] } as never;
        throw new Error(`Unexpected path: ${path}`);
      });

    renderMobileAccess();
    expect((await screen.findByTestId("mobile-access-live-url")).textContent).toBe("https://hermes.example.com");

    // Expand QR while valid.
    fireEvent.click(screen.getAllByRole("button", { name: "在手机浏览器打开中文网页版" })[0]!);
    expect(await screen.findByTestId("mobile-webapp-browser-qr")).toBeTruthy();

    // Refresh returns malformed HTTP 200 responses -> must NOT throw and MUST clear stale URL & QR.
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();
    });
    expect(screen.queryByTestId("mobile-webapp-browser-qr")).toBeNull();
    expect(screen.getByTestId("mobile-guide-step-1")).toBeTruthy();
    expect(screen.getByTestId("mobile-guide-step-4")).toBeTruthy();
  });

  it("distinguishes hub 401/500/404 from confirmed absence, ignores orphan dashboard manifests, and prefers parseable status.version over health unknown (R2 P1-3)", async () => {
    vi.spyOn(webappApi, "fetchWebappAccessStatus").mockResolvedValue(publicHttpsStatus());
    const hubErr = vi.fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("HTTP 500: internal error"))
      .mockResolvedValueOnce({
        plugins: [],
        orphan_dashboard_plugins: [{ name: "hermes-mobile-app-connector" }],
      });
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "unknown" } as never;
      if (path === "/api/status") return { version: "1.0.3", gateway_running: true, auth_required: true, auth_providers: ["basic"] } as never;
      if (path === "/api/auth/providers") return { providers: [{ name: "basic", supports_password: true }] } as never;
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") return (await hubErr()) as never;
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();
    await screen.findByTestId("mobile-diagnostics-list");

    // status.version ("1.0.3") must not be masked by health.version ("unknown").
    expect(screen.getByTestId("mobile-diagnostic-core-version").textContent).toContain("v1.0.3");
    expect(screen.getByTestId("mobile-diagnostic-core-version").textContent).not.toContain("未能解析");

    // Hub HTTP 500 must say 暂时无法核查 and MUST NOT claim 当前未安装手机后台推送插件.
    const pushOn500 = screen.getByTestId("mobile-diagnostic-push-plugin").textContent ?? "";
    expect(pushOn500).toContain("暂时无法核查");
    expect(pushOn500).not.toContain("当前未安装手机后台推送插件");

    // Refresh returns orphan dashboard manifest only -> must NOT count as installed runtime plugin.
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    await waitFor(() => {
      expect(screen.getByTestId("mobile-diagnostic-push-plugin").textContent).toContain("当前未安装手机后台推送插件");
    });
    expect(screen.getByTestId("mobile-diagnostic-push-plugin").textContent).not.toContain("已检测到手机后台推送插件");
  });

  it("renders built-in offline 4-step guide directly inside OfflineShell at /mobile-access when backendReady is false (R2 P1-1)", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      nativeGateway: true,
      backendReady: false,
      guideState: "completed",
      backendRecoveryReason: "managed-runtime-offline",
    };

    function OfflineLoc() {
      const loc = useLocation();
      return <div data-testid="offline-loc">{loc.pathname}</div>;
    }

    render(
      <MemoryRouter initialEntries={["/mobile-access"]}>
        <OfflineLoc />
        <OfflineShell />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId("mobile-guide-section")).toBeTruthy();
    expect(screen.getByTestId("offline-loc").textContent).toBe("/mobile-access");
    const offlineBanner = screen.getByTestId("mobile-offline-banner");
    expect(offlineBanner).toBeTruthy();
    expect(offlineBanner.textContent).toContain("PE 模式");
    expect(offlineBanner.textContent).not.toContain("离线模式");
    expect(screen.getByTestId("mobile-guide-step-1")).toBeTruthy();
    expect(screen.getByTestId("mobile-guide-step-4")).toBeTruthy();
    // Online-only hub tabs must not leak into OfflineShell.
    expect(screen.queryByRole("tab", { name: "连接与访问" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "连接目标" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "手机访问" })).toBeNull();
  });

  it("renders as an independent Config page without ConnectionAccessTabs while keeping showHubTabs prop compatibility (H270c)", async () => {
    vi.spyOn(webappApi, "fetchWebappAccessStatus").mockResolvedValue(publicHttpsStatus());
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "1.0.8" } as never;
      if (path === "/api/status") return { version: "1.0.8", gateway_running: true, auth_required: true, auth_providers: ["basic"] } as never;
      if (path === "/api/auth/providers") return { providers: [{ name: "basic", supports_password: true }] } as never;
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") return { plugins: [] } as never;
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();
    await screen.findByTestId("mobile-access-live-url");
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("tab", { name: "连接目标" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "远程网页访问" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "手机访问" })).toBeNull();
    expect(screen.getByRole("button", { name: "前往远程网页访问设置" })).toBeTruthy();

    cleanup();
    render(
      <MemoryRouter initialEntries={["/mobile-access"]}>
        <MobileAccessRoute showHubTabs={false} />
      </MemoryRouter>,
    );
    await screen.findByTestId("mobile-access-live-url");
    expect(screen.queryByRole("tab")).toBeNull();
  });

  it("rejects trailing-dot localhost and IPv4-mapped IPv6 loopback/unspecified hosts in public and lan modes (R3-1)", () => {
    const baseRaw = (webappAccess: webappApi.WebappAccessStatus): MobileAccessRawSnapshot => ({
      webappAccess,
      webappAccessError: null,
      health: { ok: true, version: "1.0.3" },
      status: { version: "1.0.3", gateway_running: true, auth_required: true, auth_providers: ["basic"] },
      authProviders: [{ name: "basic", supports_password: true }],
      authProvidersStatus: "ok",
      profiles: ["default"],
      pluginsHub: { plugins: [] },
      pluginsHubState: "ok",
    });

    for (const badPublicUrl of [
      "https://localhost.:9121",
      "https://sub.localhost.:9121",
      "https://[::ffff:127.0.0.1]:9121",
      "https://[::ffff:7f00:1]:9121",
      "https://[::ffff:7f01:0203]:9121",
      "https://[::ffff:0.0.0.0]:9121",
      "https://[::ffff:0:0]:9121",
      "https://[0:0:0:0:0:ffff:7f00:1]:9121",
    ]) {
      const status: webappApi.WebappAccessStatus = {
        ...publicHttpsStatus(),
        public_url: badPublicUrl,
        gateway: {
          ...publicHttpsStatus().gateway,
          public_url: badPublicUrl,
        },
      };
      const report = buildMobileAccessReport(baseRaw(status), 3000);
      expect(report.liveUrl, `expected ${badPublicUrl} to be rejected`).toBeNull();
      expect(report.isHttpsUrl, `expected ${badPublicUrl} not isHttpsUrl`).toBe(false);
      expect(report.addressIssue, `expected public-non-https for ${badPublicUrl}`).toBe("public-non-https");
    }

    for (const badLanHost of [
      "localhost.",
      "demo.localhost.",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:0.0.0.0",
      "::ffff:0:0",
      "0.0.0.0",
      "::",
    ]) {
      const status: webappApi.WebappAccessStatus = {
        ...lanHttpStatus(),
        lan_address: badLanHost,
      };
      const report = buildMobileAccessReport(baseRaw(status), 3000);
      expect(report.liveUrl, `expected LAN host ${badLanHost} to be rejected`).toBeNull();
      expect(report.addressIssue, `expected lan-missing for ${badLanHost}`).toBe("lan-missing");
    }
  });

  it("immediately revokes stale URL, copy button, and QR during refresh while plugins/hub is still pending (R3-3)", async () => {
    let releaseSlowHub!: () => void;
    const slowHubPromise = new Promise<{ plugins: unknown[] }>((resolve) => {
      releaseSlowHub = () => resolve({ plugins: [] });
    });

    vi.spyOn(webappApi, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(publicHttpsStatus())
      .mockResolvedValueOnce({ enabled: true, mode: "lan", port: 9121 } as unknown as webappApi.WebappAccessStatus);

    let callRound = 0;
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "1.0.3" } as never;
      if (path === "/api/status") return { version: "1.0.3", gateway_running: true, auth_required: true, auth_providers: ["basic"] } as never;
      if (path === "/api/auth/providers") {
        return (callRound === 0
          ? { providers: [{ name: "basic", supports_password: true }] }
          : { providers: [null] }) as never;
      }
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") {
        if (callRound === 0) return { plugins: [] } as never;
        return (await slowHubPromise) as never;
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();
    expect((await screen.findByTestId("mobile-access-live-url")).textContent).toBe(
      "https://hermes.example.com",
    );

    // Expand QR while valid.
    fireEvent.click(screen.getAllByRole("button", { name: "在手机浏览器打开中文网页版" })[0]!);
    expect(await screen.findByTestId("mobile-webapp-browser-qr")).toBeTruthy();

    // Start refresh with malformed webapp-access/status and a hung plugins/hub.
    callRound = 1;
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));

    // BEFORE plugins/hub resolves, stale URL, copy button, verified badge, QR, and address
    // diagnostic text/badge MUST already be revoked across the entire page (R3-3 + R4).
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();
    });
    expect(screen.queryByRole("button", { name: "复制地址" })).toBeNull();
    expect(screen.queryByTestId("mobile-webapp-browser-qr")).toBeNull();
    expect(screen.queryByText("HTTPS 已核验（电脑端）")).toBeNull();
    const wholePageDuringPending = screen.getByTestId("mobile-access-page").textContent ?? "";
    expect(wholePageDuringPending).not.toContain("https://hermes.example.com");
    expect(wholePageDuringPending).not.toContain("HTTPS 已核验");
    expect(wholePageDuringPending).not.toContain("局域网 HTTP 已核验");
    const diagDuringPending = screen.getByTestId("mobile-diagnostic-address-tls").textContent ?? "";
    expect(diagDuringPending).not.toContain("https://hermes.example.com");
    expect(diagDuringPending).not.toContain("HTTPS 已核验");
    // Static 4-step guide stays mounted throughout refresh.
    expect(screen.getByTestId("mobile-guide-step-1")).toBeTruthy();
    expect(screen.getByTestId("mobile-guide-step-4")).toBeTruthy();

    // Releasing the slow hub settles cleanly with malformed address state.
    releaseSlowHub();
    await waitFor(() => {
      expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("状态异常");
    });
    expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();
    expect(screen.queryByTestId("mobile-webapp-browser-qr")).toBeNull();
    expect(screen.getByTestId("mobile-access-page").textContent ?? "").not.toContain(
      "https://hermes.example.com",
    );
  });

  it("clears obsolete LAN URL and badge from diagnostics list immediately when refresh starts while hub is pending (R4)", async () => {
    let releaseSlowHub!: () => void;
    const slowHubPromise = new Promise<{ plugins: unknown[] }>((resolve) => {
      releaseSlowHub = () => resolve({ plugins: [] });
    });

    vi.spyOn(webappApi, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(lanHttpStatus())
      .mockResolvedValueOnce({ ...lanHttpStatus(), lan_address: null });

    let callRound = 0;
    vi.spyOn(transport, "fetchJSON").mockImplementation(async (path: string) => {
      if (path === "/api/health") return { ok: true, version: "1.0.3" } as never;
      if (path === "/api/status") return { version: "1.0.3", gateway_running: true, auth_required: true, auth_providers: ["basic"] } as never;
      if (path === "/api/auth/providers") return { providers: [{ name: "basic", supports_password: true }] } as never;
      if (path === "/api/profiles") return { profiles: [{ name: "default" }] } as never;
      if (path === "/api/dashboard/plugins/hub") {
        if (callRound === 0) return { plugins: [] } as never;
        return (await slowHubPromise) as never;
      }
      throw new Error(`Unexpected path: ${path}`);
    });

    renderMobileAccess();
    expect((await screen.findByTestId("mobile-access-live-url")).textContent).toBe(
      "http://192.168.50.108:9121",
    );
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain(
      "http://192.168.50.108:9121",
    );

    callRound = 1;
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));

    await waitFor(() => {
      expect(screen.queryByTestId("mobile-access-live-url")).toBeNull();
    });
    const wholePageDuringPending = screen.getByTestId("mobile-access-page").textContent ?? "";
    expect(wholePageDuringPending).not.toContain("http://192.168.50.108:9121");
    expect(wholePageDuringPending).not.toContain("HTTPS 已核验");
    expect(wholePageDuringPending).not.toContain("局域网 HTTP 已核验");
    const diagDuringPending = screen.getByTestId("mobile-diagnostic-address-tls").textContent ?? "";
    expect(diagDuringPending).not.toContain("http://192.168.50.108:9121");
    expect(diagDuringPending).not.toContain("局域网 HTTP");

    releaseSlowHub();
    await waitFor(() => {
      expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain(
        "局域网地址不可用",
      );
    });
    expect(screen.getByTestId("mobile-access-page").textContent ?? "").not.toContain(
      "http://192.168.50.108:9121",
    );
  });
});
