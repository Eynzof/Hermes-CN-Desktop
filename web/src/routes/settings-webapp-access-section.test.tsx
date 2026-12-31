// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import QRCode from "qrcode";
import * as api from "@/lib/webapp-access-api";
import { ConfirmProvider } from "@/lib/use-confirm";
import { WebappAccessSection } from "./settings-webapp-access-section";

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async (url: string) => `data:image/png;base64,QR(${url})`),
  },
}));

function offStatus(overrides: Partial<api.WebappAccessStatus> = {}): api.WebappAccessStatus {
  return {
    enabled: false,
    mode: null,
    port: 9120,
    gateway: { state: "off", url: null, reason: null },
    lan_address: "192.168.1.42",
    public_url: "",
    nous_signed_in: false,
    basic_auth_configured: false,
    basic_auth_username: "",
    managed_by_desktop: true,
    ...overrides,
  };
}

function servingLanStatus(port = 9121): api.WebappAccessStatus {
  return {
    enabled: true,
    mode: "lan",
    port,
    gateway: {
      state: "serving",
      url: `http://127.0.0.1:${port}`,
      bind_host: "0.0.0.0",
      auth_required: true,
      auth_providers: ["basic"],
    },
    lan_address: "192.168.1.42",
    public_url: "",
    nous_signed_in: false,
    basic_auth_configured: true,
    basic_auth_username: "admin",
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
  window.hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
    backgroundStatus: vi.fn().mockResolvedValue({ activeTurns: 0 }),
    restartManagedRuntime: vi.fn().mockResolvedValue({ ok: true, backendReady: true }),
  } as unknown as Window["hermesDesktop"];
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_UI_SURFACE__;
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  vi.restoreAllMocks();
});

describe("WebappAccessSection", () => {
  it("blocks LAN enablement until a password is set and displays the plain-HTTP caveat", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(offStatus());
    const startSpy = vi.spyOn(api, "startWebappAccess");

    render(<WebappAccessSection pollDelayMs={1} />);

    expect(await screen.findByTestId("webapp-lan-http-caveat")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "启用远程网页访问" }));

    expect(await screen.findByText(/必须先设置登录密码/)).toBeTruthy();
    expect(startSpy).not.toHaveBeenCalled();
  });

  it("starts Basic Auth LAN access without Nous, restarts managed gateway, verifies live provider, and renders QR", async () => {
    const fetchSpy = vi
      .spyOn(api, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(offStatus())
      .mockResolvedValueOnce(servingLanStatus(9121));

    const startSpy = vi.spyOn(api, "startWebappAccess").mockResolvedValue({
      ...offStatus({ enabled: true, mode: "lan", port: 9121, basic_auth_configured: true, basic_auth_username: "admin" }),
      restart_required: true,
    });

    render(<WebappAccessSection pollDelayMs={1} />);
    await screen.findByTestId("webapp-lan-http-caveat");

    fireEvent.change(screen.getByPlaceholderText("设置访问密码"), { target: { value: "lan-pass-1" } });
    fireEvent.change(screen.getByPlaceholderText("再次输入密码"), { target: { value: "lan-pass-1" } });
    fireEvent.click(screen.getByRole("button", { name: "启用远程网页访问" }));

    await waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "lan",
          authMode: "basic",
          username: "admin",
          password: "lan-pass-1",
          skipRestart: true,
        }),
      );
    });
    expect(window.hermesDesktop!.restartManagedRuntime).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect((await screen.findByTestId("webapp-access-live-url")).textContent).toBe(
      "http://192.168.1.42:9121",
    );
    expect(await screen.findByTestId("webapp-access-qr")).toBeTruthy();
    expect(QRCode.toDataURL).toHaveBeenCalledWith("http://192.168.1.42:9121", expect.any(Object));
  });

  it("supports immediate sign-out revocation and stop verification", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(servingLanStatus(9121))
      .mockResolvedValueOnce(offStatus({ basic_auth_configured: true, basic_auth_username: "admin" }));

    vi.spyOn(api, "signOutWebappAccess").mockResolvedValue({
      ...servingLanStatus(9121),
      ok: true,
      revoked: { signed_out: true, serving: true, sign_in_gate: true, connections_closed: 2 },
    });
    const stopSpy = vi.spyOn(api, "stopWebappAccess").mockResolvedValue({
      ...offStatus({ basic_auth_configured: true, basic_auth_username: "admin" }),
      restart_required: true,
    });

    render(<WebappAccessSection pollDelayMs={1} />);
    await screen.findByTestId("webapp-access-live-panel");

    fireEvent.click(screen.getByRole("button", { name: "强制全部设备下线" }));
    expect(await screen.findByText(/断开 2 条活动连接/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "停用远程访问" }));
    await waitFor(() => {
      expect(stopSpy).toHaveBeenCalledWith({ skipRestart: true, revokeSessions: true });
    });
    expect(await screen.findByText(/远程网页访问已停用/)).toBeTruthy();
  });

  it("refuses management when rendered inside a browser Webapp tab", () => {
    window.__HERMES_UI_SURFACE__ = "webapp";
    render(<WebappAccessSection />);
    expect(screen.getByText(/仅允许在本机原生桌面端中修改/)).toBeTruthy();
  });

  it("shows warning instead of green success when password-change restart is cancelled (F-15a)", async () => {
    const live = servingLanStatus(9121);
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(live);
    vi.spyOn(api, "setWebappAccessPassword").mockResolvedValue({
      ...live,
      ok: true,
      restart_required: true,
    });
    const restartSpy = vi.fn(async () => ({ ok: true }));
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      backgroundStatus: vi.fn(async () => ({ activeTurns: 1 })),
      restartManagedRuntime: restartSpy,
    } as unknown as typeof window.hermesDesktop;
    vi.spyOn(window, "confirm").mockReturnValue(false);

    render(<WebappAccessSection pollDelayMs={1} />);
    await screen.findByTestId("webapp-access-live-panel");

    fireEvent.change(screen.getByPlaceholderText("输入新密码以更新"), {
      target: { value: "new-pass-456" },
    });
    fireEvent.change(screen.getByPlaceholderText("再次输入密码"), {
      target: { value: "new-pass-456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "仅更新密码" }));

    expect(await screen.findByText(/取消了重启；当前仍按旧密码验证/)).toBeTruthy();
    expect(restartSpy).not.toHaveBeenCalled();
  });

  it("fails closed when auth status is unverified while keeping recovery stop/sign-out/reset controls visible (#12)", async () => {
    const unverified: api.WebappAccessStatus = {
      ...servingLanStatus(9121),
      gateway: {
        state: "serving",
        url: "http://127.0.0.1:9121",
        bind_host: "0.0.0.0",
        auth_verified: false,
      },
    };
    expect(api.verifyWebappServing(unverified, "basic")).toBe(false);
    // Omitted auth_required / auth_providers must also fail closed for LAN/public.
    expect(
      api.verifyWebappServing(
        {
          ...servingLanStatus(9121),
          gateway: { state: "serving", url: "http://127.0.0.1:9121" },
        },
        "basic",
      ),
    ).toBe(false);
    // verifyWebappStopped must reject starting / unavailable / unknown.
    for (const state of ["starting", "unavailable", "unknown", "serving"]) {
      expect(
        api.verifyWebappStopped({
          ...offStatus(),
          gateway: { state },
        }),
      ).toBe(false);
    }
    expect(api.verifyWebappStopped(offStatus())).toBe(true);

    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(unverified);
    render(<WebappAccessSection pollDelayMs={1} />);

    // URL and QR must NOT be shown, but recovery actions MUST remain accessible.
    expect(await screen.findByTestId("webapp-access-recovery-actions")).toBeTruthy();
    expect(screen.queryByTestId("webapp-access-live-url")).toBeNull();
    expect(screen.getByRole("button", { name: "停用远程访问" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "强制全部设备下线" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "重置密码并停用" })).toBeTruthy();
  });

  it("warns instead of green success when reset cannot confirm listener stopped (#12)", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(servingLanStatus(9121))
      .mockResolvedValue({
        ...offStatus(),
        gateway: { state: "unavailable" },
      });
    vi.spyOn(api, "resetWebappAccess").mockResolvedValue({
      ...offStatus(),
      ok: true,
      restart_required: true,
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);

    render(<WebappAccessSection pollDelayMs={1} />);
    await screen.findByTestId("webapp-access-live-panel");

    fireEvent.click(screen.getByRole("button", { name: "重置密码并停用" }));
    expect(await screen.findByText(/网关监听状态尚未确认关闭/)).toBeTruthy();
  });

  it("prompts fail-closed when backgroundStatus rejects before restarting (#12/#11)", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(servingLanStatus(9121));
    const stopSpy = vi.spyOn(api, "stopWebappAccess");
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      backgroundStatus: vi.fn().mockRejectedValue(new Error("probe failed")),
      restartManagedRuntime: vi.fn(),
    } as unknown as Window["hermesDesktop"];
    const confirmMock = vi.spyOn(window, "confirm").mockReturnValue(false);

    render(<WebappAccessSection pollDelayMs={1} />);
    await screen.findByTestId("webapp-access-live-panel");

    fireEvent.click(screen.getByRole("button", { name: "停用远程访问" }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(confirmMock.mock.calls[0]?.[0]).toContain("无法确认");
    expect(stopSpy).not.toHaveBeenCalled();
  });

  it("keeps recovery controls visible on initial status fetch failure and clears stale live URL on refresh failure (#12)", async () => {
    // verifyWebappServing must reject non-remote modes (`local` / `null`).
    expect(
      api.verifyWebappServing(
        {
          ...servingLanStatus(9121),
          mode: "local",
        },
        "basic",
      ),
    ).toBe(false);
    expect(
      api.verifyWebappServing(
        {
          ...servingLanStatus(9121),
          mode: null,
        },
        "basic",
      ),
    ).toBe(false);

    // 1. Initial fetch fails -> status is null, must show "状态未核验" (NOT "未启用") and expose recovery actions.
    vi.spyOn(api, "fetchWebappAccessStatus").mockRejectedValueOnce(new Error("gateway restarting"));
    render(<WebappAccessSection pollDelayMs={1} />);

    expect(await screen.findByTestId("webapp-access-recovery-actions")).toBeTruthy();
    expect(screen.getByText("状态未核验")).toBeTruthy();
    expect(screen.queryByText("未启用")).toBeNull();
    expect(screen.queryByTestId("webapp-access-live-url")).toBeNull();
    expect(screen.getByRole("button", { name: "停用远程访问" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "强制全部设备下线" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "重置密码并停用" })).toBeTruthy();

    cleanup();

    // 2. Subsequent refresh failure after live status -> must clear stale live URL/QR and show recovery controls.
    vi.spyOn(api, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(servingLanStatus(9121))
      .mockRejectedValueOnce(new Error("connection lost"));

    render(<WebappAccessSection pollDelayMs={1} />);
    expect(await screen.findByTestId("webapp-access-live-url")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
    expect(await screen.findByTestId("webapp-access-recovery-actions")).toBeTruthy();
    expect(screen.queryByTestId("webapp-access-live-url")).toBeNull();
    expect(screen.getByText("状态未核验")).toBeTruthy();
  });

  it("prompts fail-closed when activeTurnsUnknown is true even with activeTurns=0 (#11/#12)", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(servingLanStatus(9121));
    const stopSpy = vi.spyOn(api, "stopWebappAccess");
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      backgroundStatus: vi.fn().mockResolvedValue({ activeTurns: 0, activeTurnsUnknown: true }),
      restartManagedRuntime: vi.fn(),
    } as unknown as Window["hermesDesktop"];
    const confirmMock = vi.spyOn(window, "confirm").mockReturnValue(false);

    render(<WebappAccessSection pollDelayMs={1} />);
    await screen.findByTestId("webapp-access-live-panel");

    fireEvent.click(screen.getByRole("button", { name: "停用远程访问" }));
    await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(confirmMock.mock.calls[0]?.[0]).toContain("无法确认");
    expect(stopSpy).not.toHaveBeenCalled();
  });

  it("rejects stale same-port lan->public bind_host or restart_required, normalizes default HTTP port 80, and appends trailing slash to subpath public URLs", () => {
    // 1. Same-port lan -> public switch while old listener is still on 0.0.0.0 must NOT verify as serving.
    const stalePublicOverLan: api.WebappAccessStatus = {
      ...servingLanStatus(9121),
      mode: "public",
      public_url: "https://hermes.example.com/hermes",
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
    expect(api.verifyWebappServing(stalePublicOverLan, "basic")).toBe(false);
    expect(api.resolveLiveWebappUrl(stalePublicOverLan)).toBeNull();

    // 2. restart_required === true must also prevent showing the pending target URL as live.
    expect(
      api.verifyWebappServing(
        {
          ...servingLanStatus(9121),
          restart_required: true,
        },
        "basic",
      ),
    ).toBe(false);

    // 3. Default HTTP port 80 omits `:80` in URL.port; verifyWebappServing must recognize it as port 80.
    const port80Lan: api.WebappAccessStatus = {
      ...servingLanStatus(80),
      gateway: {
        state: "serving",
        url: "http://127.0.0.1",
        bind_host: "0.0.0.0",
        public_url: "",
        auth_required: true,
        auth_providers: ["basic"],
        auth_verified: true,
      },
    };
    expect(api.verifyWebappServing(port80Lan, "basic")).toBe(true);
    expect(api.resolveLiveWebappUrl(port80Lan)).toBe("http://192.168.1.42");

    // 4. Verified public mode with slashless subpath root appends `/` so `./assets/...` resolves under `/hermes/`.
    const livePublicSubpath: api.WebappAccessStatus = {
      ...servingLanStatus(9121),
      mode: "public",
      public_url: "https://hermes.example.com/hermes",
      gateway: {
        state: "serving",
        url: "http://127.0.0.1:9121",
        bind_host: "127.0.0.1",
        public_url: "https://hermes.example.com/hermes",
        auth_required: true,
        auth_providers: ["basic"],
        auth_verified: true,
      },
    };
    expect(api.verifyWebappServing(livePublicSubpath, "basic")).toBe(true);
    expect(api.resolveLiveWebappUrl(livePublicSubpath)).toBe("https://hermes.example.com/hermes/");
  });

  it("exposes the /mobile-access entry button and aligns honest sign-out & browser-only QR copy (H224)", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(servingLanStatus(9121));

    function LocationProbe() {
      const loc = useLocation();
      return <div data-testid="webapp-loc">{loc.pathname}</div>;
    }

    render(
      <MemoryRouter initialEntries={["/webapp-access"]}>
        <LocationProbe />
        <Routes>
          <Route path="/webapp-access" element={<WebappAccessSection pollDelayMs={1} />} />
          <Route path="/mobile-access" element={<div data-testid="mobile-access-dest">MOBILE_ACCESS</div>} />
        </Routes>
      </MemoryRouter>,
    );

    await screen.findByTestId("webapp-access-live-panel");

    // Honest sign-out copy clarifies web + Password mobile sessions, cached titles, browser auth, and Choose Agents.
    const honesty = screen.getByTestId("webapp-access-signout-honesty").textContent ?? "";
    expect(honesty).toContain("Password");
    expect(honesty).toContain("不会清除手机本地缓存的历史标题");
    expect(honesty).toContain("单独退出");
    expect(honesty).toContain("Choose Agents");

    // QR caption never pretends to be an App auto-pairing code.
    expect(await screen.findByText(/非 App 自动配对码/)).toBeTruthy();

    // Entry CTA navigates directly to /mobile-access.
    fireEvent.click(screen.getByRole("button", { name: "连接官方手机 App（含中文图文教程）" }));
    expect(await screen.findByTestId("mobile-access-dest")).toBeTruthy();
    expect(screen.getByTestId("webapp-loc").textContent).toBe("/mobile-access");
  });

  it("hides copy button and phone QR when mode=lan has lan_address=null instead of encoding 127.0.0.1 (R3-2)", async () => {
    vi.mocked(QRCode.toDataURL).mockClear();
    const lanWithoutIp: api.WebappAccessStatus = {
      ...servingLanStatus(9121),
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
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(lanWithoutIp);

    render(<WebappAccessSection pollDelayMs={1} />);

    // Listener health stays visible and recovery/sign-out controls remain usable.
    expect(await screen.findByText("已启用 · 密码鉴权运行中")).toBeTruthy();
    expect(await screen.findByTestId("webapp-access-unshareable-hint")).toBeTruthy();
    expect(screen.getByRole("button", { name: "强制全部设备下线" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "停用远程访问" })).toBeTruthy();

    // Loopback 127.0.0.1 must NEVER be displayed, copied, or QR-encoded for a phone.
    expect(screen.queryByTestId("webapp-access-live-url")).toBeNull();
    expect(screen.queryByRole("button", { name: "复制地址" })).toBeNull();
    expect(screen.queryByTestId("webapp-access-qr")).toBeNull();
    expect(QRCode.toDataURL).not.toHaveBeenCalled();
  });

  it("H307-1: uses in-app ConfirmDialog instead of window.confirm on start/stop/reset even when WKWebView window.confirm returns false", async () => {
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
    vi.spyOn(api, "fetchWebappAccessStatus")
      .mockResolvedValueOnce(offStatus())
      .mockResolvedValueOnce(servingLanStatus(9121));
    const startSpy = vi.spyOn(api, "startWebappAccess").mockResolvedValue({
      ...offStatus({
        enabled: true,
        mode: "lan",
        port: 9121,
        basic_auth_configured: true,
        basic_auth_username: "admin",
      }),
      restart_required: true,
    });
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      backgroundStatus: vi.fn().mockResolvedValue({ activeTurns: 0, activeTurnsUnknown: true }),
      restartManagedRuntime: vi.fn().mockResolvedValue({ ok: true, backendReady: true }),
    } as unknown as Window["hermesDesktop"];

    render(
      <ConfirmProvider>
        <WebappAccessSection pollDelayMs={1} />
      </ConfirmProvider>,
    );
    await screen.findByTestId("webapp-lan-http-caveat");

    fireEvent.change(screen.getByPlaceholderText("设置访问密码"), { target: { value: "secret-123" } });
    fireEvent.change(screen.getByPlaceholderText("再次输入密码"), { target: { value: "secret-123" } });
    fireEvent.click(screen.getByRole("button", { name: "启用远程网页访问" }));

    // In-app dialog opens instead of calling window.confirm
    expect(await screen.findByRole("heading", { name: "确认重启网关" })).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "继续并重启" }));
    await waitFor(() => {
      expect(startSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: "lan",
          authMode: "basic",
          password: "secret-123",
        }),
      );
    });
    expect(await screen.findByTestId("webapp-access-live-panel")).toBeTruthy();

    // Reset also uses in-app ConfirmDialog (never window.confirm)
    const resetSpy = vi.spyOn(api, "resetWebappAccess").mockResolvedValue({
      ...offStatus(),
      ok: true,
      restart_required: false,
    });
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      backgroundStatus: vi.fn().mockResolvedValue({ activeTurns: 1 }),
      restartManagedRuntime: vi.fn().mockResolvedValue({ ok: true, backendReady: true }),
    } as unknown as Window["hermesDesktop"];

    fireEvent.click(screen.getByRole("button", { name: "重置密码并停用" }));
    expect(await screen.findByRole("heading", { name: "重置密码并停用远程访问" })).toBeTruthy();
    expect(confirmSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认重置" }));
    expect(await screen.findByRole("heading", { name: "确认重启网关" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续并重启" }));
    await waitFor(() => {
      expect(resetSpy).toHaveBeenCalledTimes(1);
    });
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("H307-1: scrolls notice banner into view when validation error occurs", async () => {
    vi.spyOn(api, "fetchWebappAccessStatus").mockResolvedValue(offStatus());
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    render(
      <ConfirmProvider>
        <WebappAccessSection pollDelayMs={1} />
      </ConfirmProvider>,
    );
    await screen.findByTestId("webapp-lan-http-caveat");

    fireEvent.click(screen.getByRole("button", { name: "启用远程网页访问" }));
    expect(await screen.findByText(/必须先设置登录密码/)).toBeTruthy();
    await waitFor(() => {
      expect(scrollIntoViewMock).toHaveBeenCalled();
    });
  });
});
