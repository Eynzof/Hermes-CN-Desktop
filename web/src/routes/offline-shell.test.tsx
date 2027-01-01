// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import ReactDOMServer from "react-dom/server";
import { HashRouter, MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { applyThemeToDOM, themeAtom } from "@hermes/shared-ui";
import { __resetRemoteConfigClientForTests, setRemoteConfigState } from "@/lib/remote-config";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import styles from "./offline-shell.module.css";
import { OfflineShell } from "./offline-shell";

function renderRecovery(reason: "external-backend-unreachable" | "external-backend-auth-required") {
  vi.stubGlobal("window", {
    __HERMES_RUNTIME__: {
      platform: "tauri",
      connectionMode: "remote",
      backendReady: false,
      backendRecoveryReason: reason,
      dashboardApiBaseUrl: "https://remote.example.com",
    },
    location: { hash: "#/" },
  });

  return ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter initialEntries={["/"]}>
      <OfflineShell />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  __resetRemoteConfigClientForTests();
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.style.removeProperty("color-scheme");
  localStorage.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("explains how to repair an unreachable external backend", () => {
  const html = renderRecovery("external-backend-unreachable");

  expect(html).toContain("外部 Hermes 暂时无法连接");
  expect(html).toContain("https://remote.example.com");
  expect(html).toContain("检查连接");
});

it("explains how to repair external backend authentication", () => {
  const html = renderRecovery("external-backend-auth-required");

  expect(html).toContain("外部 Hermes 需要重新登录");
  expect(html).toContain("需要重新登录");
  expect(html).toContain("重新登录");
});

it("renders calm V2 consumer recovery home without leaking raw error detail on managed startup failure", () => {
  vi.stubGlobal("window", {
    __HERMES_RUNTIME__: {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: false,
      backendRecoveryReason: "managed-backend-unreachable",
      backendRecoveryDetail: "切换失败：目标档案配置无效 TypeError 退出码 0",
    },
    location: { hash: "#/" },
  });

  const html = ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter initialEntries={["/"]}>
      <OfflineShell />
    </MemoryRouter>,
  );

  expect(html).toContain("Hermes 暂时没能打开");
  expect(html).toContain("自动修复并重新打开");
  expect(html).toContain("复制排查说明给 AI");
  expect(html).not.toContain("TypeError");
  expect(html).not.toContain("退出码");
});

it("renders calm offline PE home when managed kernel is intentionally stopped", () => {
  vi.stubGlobal("window", {
    __HERMES_RUNTIME__: {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: false,
      backendRecoveryReason: "managed-runtime-offline",
    },
    location: { hash: "#/" },
  });

  const html = ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter initialEntries={["/"]}>
      <OfflineShell />
    </MemoryRouter>,
  );

  expect(html).toContain("Hermes 当前未运行");
  expect(html).toContain("打开新手引导");
});

const rescue = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  rollback: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/lib/use-confirm", () => ({
  useConfirm: () => ({ confirm: rescue.confirm }),
  useOptionalConfirm: () => ({ confirm: rescue.confirm }),
}));
vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({ state: INITIAL_UPDATE_STATE, supported: true, busy: false, refresh: rescue.refresh, rollback: rescue.rollback }),
}));
vi.mock("./settings-webapp-access-section", () => ({ WebappAccessSection: () => <div>在线访问管理</div> }));

function mountPage(path: string, info: object = {}, runtime: object = {}) {
  window.history.replaceState(null, "", `#${path}`);
  vi.stubGlobal("__HERMES_RUNTIME__", {
    platform: "tauri", connectionMode: "managed", backendReady: false, ...runtime,
  });
  const bridge = {
    getConnectionConfig: vi.fn(async () => ({ mode: "managed", effectiveMode: "managed", remoteUrl: "" })),
    openBrowserCompanion: vi.fn(),
    openWorkspacePath: vi.fn(async (_input: { path: string }) => ({ ok: true })),
    prepareFeedbackPreview: vi.fn(),
    softwareUpdateRollback: vi.fn(),
  };
  vi.stubGlobal("hermesDesktop", bridge);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["desktop-runtime-info"], { mode: "managed", ...info });
  const view = render(<QueryClientProvider client={client}><HashRouter><OfflineShell /></HashRouter></QueryClientProvider>);
  return { bridge, ...view };
}

it("renders V2 streamlined PE sidebar and replays onboarding without changing first-run state", () => {
  mountPage("/");
  expect(screen.getByText("PE 修复模式")).toBeTruthy();
  for (const label of ["快速修复", "版本与更新", "数据备份", "社区交流群", "连接方式", "高级排障", "关于与支持"]) {
    expect(screen.getByRole("link", { name: label })).toBeTruthy();
  }
  expect(screen.queryByRole("link", { name: "外观与关于" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Hermes 当前未运行" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开新手引导" }));
  expect(window.location.hash).toBe("#/guide?replay=1");
});

it("locks PE mode to pure white light theme without overwriting saved dark-modern preference and restores on unmount", async () => {
  const store = getDefaultStore();
  const darkConfig = { theme: "dark-modern" as const, density: "comfortable" as const, scale: "md" as const };
  localStorage.setItem("hermes-theme", JSON.stringify(darkConfig));
  store.set(themeAtom, darkConfig);
  applyThemeToDOM(darkConfig);
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark-modern");
  expect(localStorage.getItem("hermes-theme-paint")).toBe("dark-modern");

  const { unmount } = mountPage("/about");

  expect(document.documentElement.getAttribute("data-theme")).toBe("light-modern");
  expect(document.documentElement.style.colorScheme).toBe("light");
  expect(localStorage.getItem("hermes-theme")).toBe(JSON.stringify(darkConfig));
  expect(localStorage.getItem("hermes-theme-paint")).toBe("dark-modern");
  expect(store.get(themeAtom).theme).toBe("dark-modern");

  // Re-applying dark-modern while PE is mounted (e.g. App hydration effect) must immediately re-lock light-modern.
  document.documentElement.setAttribute("data-theme", "dark-modern");
  await waitFor(() => {
    expect(document.documentElement.getAttribute("data-theme")).toBe("light-modern");
  });

  unmount();
  expect(document.documentElement.getAttribute("data-theme")).toBe("dark-modern");
  expect(document.documentElement.style.colorScheme).toBe("");
  expect(localStorage.getItem("hermes-theme")).toBe(JSON.stringify(darkConfig));
  expect(store.get(themeAtom).theme).toBe("dark-modern");
});

it("removes theme customization card from /about and redirects /theme to home", () => {
  mountPage("/about");
  expect(screen.getByRole("heading", { name: "关于与支持" })).toBeTruthy();
  expect(screen.queryByText("外观与主题")).toBeNull();
  expect(screen.queryByRole("button", { name: "调整外观设置" })).toBeNull();
  expect(document.body.textContent).not.toContain("调整外观");

  cleanup();
  mountPage("/theme");
  expect(screen.getByRole("heading", { name: "Hermes 当前未运行" })).toBeTruthy();
  expect(screen.queryByText("外观设置")).toBeNull();
});

it("renders hot-configurable QQ community group page at /community with copy feedback", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const openExternal = vi.fn(async () => ({ ok: true }));

  const { bridge } = mountPage("/community");
  (bridge as Record<string, unknown>).openExternalUrl = openExternal;

  expect(screen.getByRole("heading", { name: "社区交流群" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "QQ 四群" })).toBeTruthy();
  expect(screen.getByText("1126919837")).toBeTruthy();
  expect(screen.getByText(/在群里发报错或截图并 @ 管理员/)).toBeTruthy();
  expect(screen.getByRole("img", { name: /QQ 四群二维码/ })).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "复制群号" }));
  });
  expect(writeText).toHaveBeenCalledWith("1126919837");
  expect(screen.getByRole("button", { name: "已复制群号" })).toBeTruthy();

  // Hot-config push updates QR, label and group number live in PE mode.
  const hotQr = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
  act(() => {
    setRemoteConfigState((prev) => ({
      ...prev,
      community: {
        updatedAt: "2027-01-01",
        groupsPageUrl: "https://hermesagent.org.cn/groups",
        channels: [
          {
            id: "qq-5",
            platform: "qq",
            recommended: true,
            label: "QQ 五群",
            meta: "开放加入",
            groupNumber: "99887766",
            note: "扫码加入 QQ 五群。",
            image: hotQr,
          },
        ],
      },
    }));
  });

  expect(await screen.findByRole("heading", { name: "QQ 五群" })).toBeTruthy();
  expect(screen.getByText("99887766")).toBeTruthy();
  expect(screen.getByRole("img", { name: /QQ 五群二维码/ }).getAttribute("src")).toBe(hotQr);
});

it("mounts the offline export-only backup view at /backup", async () => {
  const { bridge } = mountPage("/backup");
  const exportBackup = vi.fn(async () => ({
    ok: true,
    canceled: false,
    profileName: "default",
    backupPath: "/Users/demo/Downloads/backup.zip",
    fileCount: 12,
    totalBytes: 4096,
    warnings: [],
  }));
  (bridge as Record<string, unknown>).exportProfileBackup = exportBackup;
  expect(screen.getByRole("heading", { name: "数据备份" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "导出当前档案备份" }));
  await waitFor(() => expect(exportBackup).toHaveBeenCalledOnce());
});

it("links diagnostics from both the rail and the PE feedback card", async () => {
  mountPage("/about");
  expect(screen.getByRole("link", { name: "高级排障" }).getAttribute("href")).toBe("#/debug");
  fireEvent.click(screen.getByRole("button", { name: "前往调试与排障" }));
  expect(await screen.findByTestId("debug-route")).toBeTruthy();
});

it.each(["/updates", "/mobile-access", "/debug"])("keeps %s in a bounded column separate from the update footer", (path) => {
  mountPage(path);
  const main = screen.getByRole("main");
  const footer = screen.getByRole("contentinfo");
  expect(main.parentElement?.classList.contains(styles.route!)).toBe(true);
  expect(main.parentElement?.nextElementSibling).toBe(footer);
  expect(footer.parentElement?.tagName).toBe("DIV");
  expect(footer.parentElement?.classList.contains(styles.main!)).toBe(true);
  expect(footer.querySelector('a[href="#/updates"]')).toBeTruthy();
});

it("constrains route scrolling and preserves PE drag regions", () => {
  const css = readFileSync(resolve(__dirname, "offline-shell.module.css"), "utf8");
  for (const selector of [".main", ".route"]) {
    const rule = css.split(selector + " {")[1]?.split("}")[0] ?? "";
    expect(rule).toMatch(/display:\s*flex/);
    expect(rule).toMatch(/flex-direction:\s*column/);
    expect(rule).toMatch(/min-height:\s*0/);
    if (selector === ".route") expect(rule).toMatch(/flex:\s*1/);
  }
  expect(css).toContain("--h-floating-toolbar-w: 0px");
  expect(css).toContain("-webkit-app-region: drag");
  expect(css).toContain("-webkit-app-region: no-drag");
  expect(css).not.toMatch(/\b9px\b/);
});

it.each([false, true])("hides unusable web access and reports a stopped kernel (native=%s)", async (nativeGateway) => {
  mountPage("/connection", { current: { runtimeVersion: "1" } }, { nativeGateway });
  await screen.findByRole("heading", { name: "当前配置为内置内核（未运行）" });
  expect(screen.queryByText("网页访问")).toBeNull();
  expect(screen.queryByText("在线访问管理")).toBeNull();
  const strip = screen.getByTestId("managed-kernel-summary-strip");
  expect(strip.textContent).toContain("内置内核已停止");
  expect(strip.querySelector('[data-tone="ok"]')).toBeNull();
});

it.each([
  [{}, "内置内核未安装", null],
  [{ lastError: "启动失败" }, "内置内核异常", "warn"],
  [{ process: { pid: 123 } }, "内置内核运行中", "ok"],
] as const)("reports the actual kernel state for %j", async (info, label, tone) => {
  mountPage("/connection", info);
  const strip = screen.getByTestId("managed-kernel-summary-strip");
  expect(strip.textContent).toContain(label);
  expect(strip.querySelector('[aria-hidden="true"]')?.getAttribute("data-tone")).toBe(tone);
  await screen.findByRole("heading", { name: "当前配置为内置内核（未运行）" });
});

it.each([false, true])("keeps online access controls (native=%s)", async (nativeGateway) => {
  mountPage("/connection", {}, { backendReady: true, nativeGateway });
  await screen.findByText("正在使用内置内核");
  expect(screen.getByText(nativeGateway ? "在线访问管理" : "网页访问")).toBeTruthy();
});

it("opens both local PE directories and confirms the previous runtime rollback", async () => {
  rescue.rollback.mockResolvedValue({ phase: "completed" });
  const { bridge } = mountPage("/kernel", {
    runtimeRoot: "C:\\Hermes",
    lastError: "网关启动失败",
    current: { previousRuntimeVersion: "1.0.3-cn.16" },
  });
  expect(screen.getByText(/网关启动失败/)).toBeTruthy();
  for (const label of ["打开数据目录", "打开内核目录"]) {
    fireEvent.click(screen.getByRole("button", { name: label }));
  }
  expect(bridge.openWorkspacePath.mock.calls).toEqual([[{ path: "C:\\Hermes\\hermes-home" }], [{ path: "C:\\Hermes" }]]);
  fireEvent.click(screen.getByRole("button", { name: "恢复上一版内核" }));
  expect(rescue.confirm).toHaveBeenCalledOnce();
  await waitFor(() => expect(rescue.rollback).toHaveBeenCalledWith("runtime"));
});

it("opens the actual managed home and omits rollback without a previous version", () => {
  const { bridge } = mountPage("/kernel", { runtimeRoot: "/opt/runtime", process: { hermesHome: "/work/custom" } });
  fireEvent.click(screen.getByRole("button", { name: "打开数据目录" }));
  expect(bridge.openWorkspacePath).toHaveBeenCalledWith({ path: "/work/custom" });
  expect(screen.queryByRole("button", { name: "恢复上一版内核" })).toBeNull();
});

it("does not roll back on cancel or show recovery actions in the workbench", async () => {
  const info = { runtimeRoot: "/opt/runtime", current: { previousRuntimeVersion: "1.0.3-cn.16" } };
  rescue.confirm.mockResolvedValueOnce(false);
  mountPage("/kernel", info);
  fireEvent.click(screen.getByRole("button", { name: "恢复上一版内核" }));
  await waitFor(() => expect(rescue.confirm).toHaveBeenCalledOnce());
  expect(rescue.rollback).not.toHaveBeenCalled();
  cleanup();
  mountPage("/kernel", info, { backendReady: true });
  expect(screen.queryByRole("button", { name: "恢复上一版内核" })).toBeNull();
  expect(screen.queryByRole("button", { name: "打开数据目录" })).toBeNull();
});

it("shows a redacted rollback error instead of claiming success", async () => {
  rescue.rollback.mockResolvedValueOnce({ phase: "idle", error: { message: "回滚未完成 token=private" } });
  mountPage("/kernel", { current: { previousRuntimeVersion: "1.0.3-cn.16" } });
  fireEvent.click(screen.getByRole("button", { name: "恢复上一版内核" }));
  expect((await screen.findByText(/回滚未完成/)).textContent).not.toContain("private");
  expect(screen.queryByText(/已恢复到内核/)).toBeNull();
});
