import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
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

it("renders managed startup recovery detail when the managed kernel fails to start", () => {
  vi.stubGlobal("window", {
    __HERMES_RUNTIME__: {
      platform: "tauri",
      connectionMode: "managed",
      backendReady: false,
      backendRecoveryReason: "managed-backend-unreachable",
      backendRecoveryDetail: "切换失败：目标档案配置无效",
    },
    location: { hash: "#/" },
  });

  const html = ReactDOMServer.renderToStaticMarkup(
    <MemoryRouter initialEntries={["/"]}>
      <OfflineShell />
    </MemoryRouter>,
  );

  expect(html).toContain("无法连接内置内核");
  expect(html).toContain("切换失败：目标档案配置无效");
  expect(html).toContain("重新启动内核");
});

it("renders intentional offline shell when managed kernel is stopped", () => {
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

  expect(html).toContain("还没有可用的 Hermes");
  expect(html).toContain("打开新手引导");
});
