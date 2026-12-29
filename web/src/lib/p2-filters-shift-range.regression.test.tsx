// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary, StatusResponse } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";

const transport = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  patchJSON: vi.fn(),
}));
vi.mock("@/lib/transport", () => transport);

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({
    data: [
      { name: "default", is_default: true, is_active: true },
      { name: "alpha", is_default: false, is_active: false },
    ],
    isSuccess: true,
    isLoading: false,
  }),
  useProfileDisplay: () => ({
    resolve: (name?: string | null) => ({
      label: name || "default",
      emoji: "",
      avatar: null,
    }),
  }),
}));

import { WorkbenchSidebar } from "@/components/app-shell/workbench-sidebar";
import { HistoryRoute } from "@/routes/history";

function makeSession(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    profile: "default",
    title: `会话 ${id}`,
    source: "web",
    model: "claude-opus-4-6",
    started_at: 1_700_000_000,
    ended_at: null,
    last_active: 1_700_000_500,
    message_count: 2,
    input_tokens: 100,
    output_tokens: 50,
    estimated_cost_usd: null,
    ...overrides,
  };
}

function setManagedRuntime() {
  (window as Window & { __HERMES_RUNTIME__?: Record<string, unknown> }).__HERMES_RUNTIME__ = {
    connectionMode: "managed",
    backendReady: true,
  };
}

describe("P2-1 & P2-2 regressions: channel namespace/api_server filtering, history web count parity, and Shift range selection", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    localStorage.clear();
    delete (window as Window & { __HERMES_RUNTIME__?: unknown }).__HERMES_RUNTIME__;
  });

  it("P2-1 sidebar: excludes non-IM api_server from IM bar and parses namespaced alpha:weixin into wechat without duplicate raw keys", async () => {
    setManagedRuntime();
    const store = createStore();
    store.set(activeProfileAtom, "default");

    // Case 1: Only api_server in gateway_platforms + only web sessions -> NO IM filter bar
    const qc1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc1.setQueryData<StatusResponse>(["status", "default"], {
      gateway_platforms: {
        api_server: { state: "running", error: null },
        "alpha:api_server": { state: "running", error: null },
      },
    } as unknown as StatusResponse);
    transport.fetchJSON.mockResolvedValue({
      sessions: [makeSession("local-only", { source: "web" })],
      total: 1,
      limit: 50,
      offset: 0,
    });

    const first = render(
      <Provider store={store}>
        <QueryClientProvider client={qc1}>
          <MemoryRouter initialEntries={["/"]}>
            <WorkbenchSidebar />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await screen.findByText("会话 local-only");
    expect(screen.queryByTestId("workbench-origin-filter")).toBeNull();
    first.unmount();

    // Case 2: Namespaced alpha:weixin in gateway_platforms + weixin session -> merges into single 「微信」 channel, never raw "alpha:weixin"
    const qc2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc2.setQueryData<StatusResponse>(["status", "default"], {
      gateway_platforms: {
        "alpha:weixin": { state: "running", error: null },
        api_server: { state: "running", error: null },
      },
    } as unknown as StatusResponse);
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("profile=alpha")) {
        return {
          sessions: [makeSession("wx-1", { profile: "alpha", source: "weixin", title: "微信咨询" })],
          total: 1,
          limit: 50,
          offset: 0,
        };
      }
      return {
        sessions: [makeSession("web-1", { profile: "default", source: "web", title: "网页对话" })],
        total: 1,
        limit: 50,
        offset: 0,
      };
    });

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc2}>
          <MemoryRouter initialEntries={["/"]}>
            <WorkbenchSidebar />
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await screen.findByText("微信咨询");
    expect(screen.getByTestId("workbench-origin-filter")).toBeTruthy();
    fireEvent.click(screen.getByTestId("workbench-filter-trigger"));

    // Must show canonical "微信" option and MUST NOT leak "alpha:weixin" or "api_server"
    await waitFor(() => {
      expect(screen.getByRole("radio", { name: /微信/ })).toBeTruthy();
    });
    expect(screen.queryByText(/alpha:weixin/i)).toBeNull();
    expect(screen.queryByText(/api_server/i)).toBeNull();
  });

  it("P2-1 history: 「网页」 chip count equals the rows shown when clicking 「网页」 even when one web session is mobile-initiated", async () => {
    setManagedRuntime();
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const nowSec = Math.floor(Date.now() / 1000);
    transport.fetchJSON.mockResolvedValue({
      sessions: [
        makeSession("web-desktop", { source: "web", title: "桌面发起网页", last_active: nowSec - 10 }),
        makeSession("web-mobile", {
          source: "web",
          title: "手机发起网页",
          initiated_client_kind: "mobile",
          last_active: nowSec - 20,
        }),
      ],
      total: 2,
      limit: 200,
      offset: 0,
    });

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/history"]}>
            <Routes>
              <Route path="/history" element={<HistoryRoute />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await screen.findByText("桌面发起网页");
    await screen.findByText("手机发起网页");

    const webChip = screen.getByRole("radio", { name: /网页/ });
    expect(webChip.textContent).toContain("2");

    fireEvent.click(webChip);
    expect(screen.getByText("桌面发起网页")).toBeTruthy();
    expect(screen.getByText("手机发起网页")).toBeTruthy();

    const mobileChip = screen.getByRole("radio", { name: /手机端/ });
    expect(mobileChip.textContent).toContain("1");
    fireEvent.click(mobileChip);
    expect(screen.queryByText("桌面发起网页")).toBeNull();
    expect(screen.getByText("手机发起网页")).toBeTruthy();
  });

  it("P2-2 history: Shift+click selects contiguous visible range including colliding cross-profile IDs", async () => {
    setManagedRuntime();
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const nowSec = Math.floor(Date.now() / 1000);
    transport.fetchJSON.mockImplementation(async (path: string) => {
      if (path.includes("profile=alpha")) {
        return {
          sessions: [
            makeSession("dup", { profile: "alpha", title: "Alpha 重复行", last_active: nowSec - 20 }),
          ],
          total: 1,
          limit: 200,
          offset: 0,
        };
      }
      return {
        sessions: [
          makeSession("dup", { profile: "default", title: "Default 第一行", last_active: nowSec - 10 }),
          makeSession("third", { profile: "default", title: "Default 第三行", last_active: nowSec - 30 }),
          makeSession("fourth", { profile: "default", title: "Default 第四行", last_active: nowSec - 40 }),
        ],
        total: 3,
        limit: 200,
        offset: 0,
      };
    });

    render(
      <Provider store={store}>
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={["/history"]}>
            <Routes>
              <Route path="/history" element={<HistoryRoute />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </Provider>,
    );

    await screen.findByText("Default 第一行");

    // Switch to all profiles so colliding "dup" rows sit next to each other
    fireEvent.click(screen.getByRole("tab", { name: "全部档案" }));
    await screen.findByText("Alpha 重复行");

    fireEvent.click(screen.getByRole("button", { name: "批量操作" }));

    const cb1 = screen.getByRole("checkbox", { name: "选择对话 Default 第一行" }) as HTMLInputElement;
    const cb2 = screen.getByRole("checkbox", { name: "选择对话 Alpha 重复行" }) as HTMLInputElement;
    const cb3 = screen.getByRole("checkbox", { name: "选择对话 Default 第三行" }) as HTMLInputElement;
    const cb4 = screen.getByRole("checkbox", { name: "选择对话 Default 第四行" }) as HTMLInputElement;

    // Click first checkbox -> sets anchor
    fireEvent.click(cb1);
    expect(cb1.checked).toBe(true);
    expect(cb2.checked).toBe(false);
    expect(cb3.checked).toBe(false);

    // Shift+click third checkbox -> selects contiguous range [cb1, cb2, cb3], leaves cb4 unchecked
    fireEvent.click(cb3, { shiftKey: true });
    expect(cb1.checked).toBe(true);
    expect(cb2.checked).toBe(true);
    expect(cb3.checked).toBe(true);
    expect(cb4.checked).toBe(false);
  });
});
