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
      pluginsHubUnavailable: true,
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
    expect(byId["push-plugin"].summary).toContain("当前未安装手机通知插件（hermes-mobile-app-connector）");
    expect(byId["push-plugin"].summary).toContain("聊天与审批仍可正常使用，暂不支持手机离线推送");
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
      pluginsHubUnavailable: false,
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
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("tun0");
    expect(screen.getByTestId("mobile-diagnostic-profiles").textContent).toContain("default、work");

    const pushRow = screen.getByTestId("mobile-diagnostic-push-plugin");
    expect(pushRow.textContent).toContain(
      "当前未安装手机通知插件（hermes-mobile-app-connector），聊天与审批仍可正常使用，暂不支持手机离线推送",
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
    expect(securityNotes.textContent).toContain("PKCE");
    expect(securityNotes.textContent).toContain("Choose Agents");
    expect(securityNotes.textContent).toContain("不会撤销账号访问权限");

    // Download guidance & mainland zero-store-barrier fallback.
    const downloadBanner = screen.getByTestId("mobile-app-download-guidance");
    expect(downloadBanner.textContent).toContain("Nous Research");
    expect(downloadBanner.textContent).toContain("美区 App Store");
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

    // Clicking a step screenshot opens the zoom dialog and supports stepping forward/back.
    fireEvent.click(screen.getByRole("button", { name: /放大查看步骤 2/ }));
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
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("tun0");
    expect(screen.getByTestId("mobile-diagnostic-address-tls").textContent).toContain("Tailscale Serve");
    expect(screen.getByTestId("mobile-diagnostic-push-plugin").textContent).toContain(
      "当前未安装手机通知插件（hermes-mobile-app-connector），聊天与审批仍可正常使用，暂不支持手机离线推送",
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
});
