// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteErrorHintEntry } from "@hermes/protocol";
import {
  ErrorHintsCard,
  extractHttpStatusCode,
  inferRemoteErrorSource,
} from "./error-hints-card";
import { ErrorNotice } from "@/components/chat/timeline/message-system-notices";
import { ModelProbeRow } from "@/components/onboarding/step-model-extra-paths";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
  setRemoteConfigState,
} from "@/lib/remote-config";

const mockOpenExternalUrl = vi.fn();

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: (...args: unknown[]) => mockOpenExternalUrl(...args),
}));

const NOW = Date.parse("2026-12-31T08:00:00Z");

const SAMPLE_HINTS: RemoteErrorHintEntry[] = [
  {
    id: "hint-billing-402",
    match: {
      source: "provider",
      statusCodes: [402],
      substrings: ["insufficient_quota", "余额不足"],
    },
    title: "服务商账户余额或额度不足",
    steps: [
      "前往服务商控制台检查账户余额或套餐额度。",
      "也可在模型设置中切换到其他已配置服务商。",
    ],
    routeAction: { label: "前往模型设置", target: "/models" },
    links: [{ label: "查看排查文档", url: "https://hermesagent.org.cn/docs/billing" }],
    priority: 900,
  },
  {
    id: "hint-rate-limit-429",
    match: {
      source: "provider",
      statusCodes: [429],
      substrings: ["rate limit", "too many requests"],
    },
    title: "触发模型服务限流（429）",
    steps: ["等待 30 秒后重试。", "在模型页面开启备用模型链避免中断。"],
    routeAction: { label: "配置模型链", target: "/models" },
    priority: 800,
  },
  {
    id: "hint-mcp-connect",
    match: {
      source: "mcp",
      substrings: ["mcp", "connection refused"],
    },
    title: "MCP 服务无法连接",
    steps: ["确认目标服务已启动且地址可访问。", "检查防火墙或代理设置。"],
    routeAction: { label: "前往 MCP 页面", target: "/mcp" },
    priority: 700,
  },
  {
    id: "hint-expired",
    match: { source: "any", statusCodes: [503] },
    title: "已过期规则不应显示",
    steps: ["不应出现"],
    priority: 999,
    expiresAt: new Date(NOW - 1000).toISOString(),
  },
];

function seedVerifiedHints(entries: RemoteErrorHintEntry[] = SAMPLE_HINTS) {
  __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: true });
  setRemoteConfigState((prev) => ({
    ...prev,
    extensions: {
      scopeKey: "test",
      revision: "2026.12.31.1",
      verified: true,
      mcpDirectory: null,
      errorHints: {
        schemaVersion: 1,
        version: "2026.12.31.1",
        updatedAt: new Date(NOW).toISOString(),
        entries,
      },
    },
  }));
}

beforeEach(() => {
  mockOpenExternalUrl.mockReset();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
});

describe("ErrorHintsCard", () => {
  it("extracts HTTP 4xx/5xx status codes cleanly without false-matching ports or token counts", () => {
    expect(extractHttpStatusCode("HTTP 429: Too Many Requests")).toBe(429);
    expect(extractHttpStatusCode("402 Payment Required")).toBe(402);
    expect(extractHttpStatusCode("Upstream failed with status_code: 503")).toBe(503);
    expect(extractHttpStatusCode("error 401 unauthorized")).toBe(401);
    expect(extractHttpStatusCode("context length 4096 exceeded")).toBeNull();
    expect(extractHttpStatusCode("listening on port 5000")).toBeNull();
    expect(inferRemoteErrorSource("MCP server fetch failed")).toBe("mcp");
    expect(inferRemoteErrorSource("gateway websocket disconnected")).toBe("runtime");
    expect(inferRemoteErrorSource("429 Too Many Requests")).toBe("provider");
  });

  it("renders nothing when extensions are unverified or on Enterprise/Pure isolated builds", () => {
    const store = createStore();
    const { rerender } = render(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ErrorHintsCard source="provider" statusCode={429} message="rate limit" now={NOW} />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.queryByTestId("error-hints-card")).toBeNull();

    seedVerifiedHints();
    rerender(
      <JotaiProvider store={store}>
        <MemoryRouter>
          <ErrorHintsCard source="provider" statusCode={429} message="rate limit" now={NOW} />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.getByTestId("error-hints-card")).toBeTruthy();

    __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
    rerender(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <ErrorHintsCard source="provider" statusCode={429} message="rate limit" now={NOW} />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.queryByTestId("error-hints-card")).toBeNull();
  });

  it("matches verified hints via OR semantics (status OR substring), renders plain-text steps, navigates allowed routes, and opens safe HTTPS links", () => {
    seedVerifiedHints();

    render(
      <JotaiProvider store={createStore()}>
        <MemoryRouter initialEntries={["/tasks/s1"]}>
          <Routes>
            <Route
              path="/tasks/:id"
              element={
                <ErrorHintsCard
                  source="provider"
                  message="HTTP 429: insufficient_quota exceeded"
                  now={NOW}
                />
              }
            />
            <Route path="/models" element={<div data-testid="models-page">模型设置</div>} />
          </Routes>
        </MemoryRouter>
      </JotaiProvider>,
    );

    const card = screen.getByTestId("error-hints-card");
    // Priority 900 billing rule (matched by substring) ranks before priority 800 429 rule (matched by status).
    const renderedHints = card.querySelectorAll('[data-testid^="error-hint-"]');
    expect(renderedHints).toHaveLength(2);
    expect(renderedHints[0]?.getAttribute("data-testid")).toBe("error-hint-hint-billing-402");
    expect(renderedHints[1]?.getAttribute("data-testid")).toBe("error-hint-hint-rate-limit-429");

    // Plain-text numbered steps rendered inside <ol>.
    expect(screen.getByText("服务商账户余额或额度不足")).toBeTruthy();
    expect(screen.getByText("前往服务商控制台检查账户余额或套餐额度。")).toBeTruthy();

    // Safe HTTPS link opens via openExternalUrl.
    fireEvent.click(screen.getByRole("button", { name: "查看排查文档" }));
    expect(mockOpenExternalUrl).toHaveBeenCalledWith("https://hermesagent.org.cn/docs/billing");

    // Allowed internal route navigates via react-router.
    fireEvent.click(screen.getByRole("button", { name: "前往模型设置" }));
    expect(screen.getByTestId("models-page")).toBeTruthy();
  });

  it("renders strictly plain text without HTML injection and drops disallowed routes or non-HTTPS links", () => {
    seedVerifiedHints([
      {
        id: "hint-xss-defense",
        match: { source: "provider", substrings: ["boom"] },
        title: "<img src=x onerror=alert(1)>",
        steps: ["<b>step one</b>"],
        routeAction: {
          label: "非法跳转",
          target: "/evil-route" as unknown as "/models",
        },
        links: [
          { label: "非法协议", url: "javascript:alert(1)" },
          { label: "内网地址", url: "https://127.0.0.1/secret" },
        ],
        priority: 500,
      },
    ]);

    const { container } = render(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <ErrorHintsCard source="provider" message="boom" now={NOW} />
        </MemoryRouter>
      </JotaiProvider>,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(screen.getByText("<b>step one</b>")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "非法跳转" })).toBeNull();
    expect(screen.queryByRole("button", { name: "非法协议" })).toBeNull();
    expect(screen.queryByRole("button", { name: "内网地址" })).toBeNull();
  });

  it("renders inside ErrorNotice on active errors and stays hidden on settled historical errors", () => {
    seedVerifiedHints();
    const { rerender } = render(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <ErrorNotice text="HTTP 429: too many requests" isLatest />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.getByTestId("error-hint-hint-rate-limit-429")).toBeTruthy();

    rerender(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <ErrorNotice text="HTTP 429: too many requests" settled />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.queryByTestId("error-hints-card")).toBeNull();
  });

  it("renders inside ModelProbeRow when connection test fails", () => {
    seedVerifiedHints();
    render(
      <JotaiProvider store={createStore()}>
        <MemoryRouter>
          <ModelProbeRow
            probe={{ status: "error", message: "HTTP 402: 余额不足" }}
            disabled={false}
            onProbe={vi.fn()}
          />
        </MemoryRouter>
      </JotaiProvider>,
    );
    expect(screen.getByTestId("error-hint-hint-billing-402")).toBeTruthy();
  });
});
