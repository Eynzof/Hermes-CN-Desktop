// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";
import { OAuthProvidersSection } from "./settings-oauth-section";

const {
  transportFetch,
  transportPost,
  transportDelete,
  openExternalUrl,
  refreshModelOptions,
  invalidateModelOptionsCache,
} = vi.hoisted(() => ({
  transportFetch: vi.fn(),
  transportPost: vi.fn(),
  transportDelete: vi.fn(),
  openExternalUrl: vi.fn().mockResolvedValue(undefined),
  refreshModelOptions: vi.fn().mockResolvedValue(undefined),
  invalidateModelOptionsCache: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(async (path: string, _init?: RequestInit, parser?: { parse: (v: unknown) => unknown }) => {
    const raw = await transportFetch(path);
    return parser ? parser.parse(raw) : raw;
  }),
  postJSON: vi.fn(async (path: string, body?: unknown, parser?: { parse: (v: unknown) => unknown }) => {
    const raw = await transportPost(path, body);
    return parser ? parser.parse(raw) : raw;
  }),
  deleteJSON: vi.fn(async (path: string, body?: unknown, parser?: { parse: (v: unknown) => unknown }) => {
    const raw = await transportDelete(path, body);
    return parser ? parser.parse(raw) : raw;
  }),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/lib/model-options-cache", () => ({
  refreshModelOptions,
  invalidateModelOptionsCache,
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePkceProvider(loggedIn: boolean, extraStatus: Record<string, unknown> = {}) {
  return {
    id: "google-ai-ultra",
    name: "Google AI Ultra",
    flow: "pkce" as const,
    status: {
      logged_in: loggedIn,
      ...extraStatus,
    },
  };
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(client, "invalidateQueries");
  const resetSpy = vi.spyOn(client, "resetQueries");
  const view = render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <OAuthProvidersSection />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  return { client, invalidateSpy, resetSpy, ...view };
}

async function flush(ms = 0) {
  if (ms > 0) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }
  // TanStack Query's notifyManager schedules notifications via setTimeout(fn, 0),
  // which jsdom/fake-timers clamps to 1ms. Drain 3 waves so start -> poll -> notify settles.
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  transportFetch.mockReset();
  transportPost.mockReset();
  transportDelete.mockReset();
  openExternalUrl.mockClear();
  refreshModelOptions.mockClear();
  invalidateModelOptionsCache.mockClear();
  transportDelete.mockResolvedValue({ ok: true });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("OAuthProvidersSection PKCE loopback flow", () => {
  it("auto-polls PKCE sessions, completes without pasting a code, refreshes caches, and auto-closes without cancelling", async () => {
    let loggedIn = false;
    let pollCalls = 0;

    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth") {
        return {
          providers: [
            makePkceProvider(loggedIn, loggedIn ? { account_email: "ultra@example.com" } : {}),
          ],
        };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-pkce-1") {
        pollCalls += 1;
        if (pollCalls === 1) {
          return { session_id: "sid-pkce-1", status: "pending", error_message: null };
        }
        loggedIn = true;
        return {
          session_id: "sid-pkce-1",
          status: "approved",
          error_message: null,
          account_email: "ultra@example.com",
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportPost.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth/google-ai-ultra/start") {
        return {
          session_id: "sid-pkce-1",
          flow: "pkce",
          auth_url: "https://accounts.example.com/o/oauth2/v2/auth?state=xyz",
          expires_in: 600,
          poll_interval: 3,
        };
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const { invalidateSpy, resetSpy } = renderSection();
    await flush();

    expect(screen.getByText("Google AI Ultra")).toBeTruthy();
    expect(screen.getByText("未连接")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();

    // Primary loopback guidance is shown; manual paste input is collapsed by default.
    expect(openExternalUrl).toHaveBeenCalledWith(
      "https://accounts.example.com/o/oauth2/v2/auth?state=xyz",
    );
    expect(
      screen.getByText("已在浏览器中打开授权页面，请完成登录。授权完成后会自动完成登录，无需手动复制授权码。"),
    ).toBeTruthy();
    expect(screen.getByText("等待浏览器完成授权…")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重新打开授权页" })).toBeTruthy();
    expect(screen.queryByPlaceholderText(/粘贴授权码/)).toBeNull();

    // First poll happened immediately upon entering awaiting_user.
    expect(pollCalls).toBe(1);

    // Respects poll_interval (3s): still 1 call after 2s, then 2nd call at 3s approves login.
    await flush(2000);
    expect(pollCalls).toBe(1);

    await flush(1000);
    expect(pollCalls).toBe(2);
    expect(screen.getByText("登录成功（ultra@example.com），正在关闭…")).toBeTruthy();
    expect(screen.getByText(/浏览器授权\s*·\s*ultra@example\.com/)).toBeTruthy();

    // Cache invalidations ran upon approval.
    expect(invalidateModelOptionsCache).toHaveBeenCalled();
    expect(refreshModelOptions).toHaveBeenCalledTimes(1);
    expect(resetSpy).toHaveBeenCalledWith({ queryKey: ["nous-portal-models"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["oauth-providers"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["config"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["model-info"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["model-options"] });

    // Modal auto-closes after 1.5s, never cancels the approved session, and shows connected status.
    await flush(1500);
    expect(screen.queryByText("登录 Google AI Ultra")).toBeNull();
    expect(transportDelete).not.toHaveBeenCalled();
    expect(screen.getByText("已连接")).toBeTruthy();
  });

  it("supports expanding manual code/callback URL fallback, avoids polling race while submitting, and refreshes state", async () => {
    let loggedIn = false;
    let pollCalls = 0;
    const submitGate = deferred<Record<string, unknown>>();

    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth" || path === "/api/providers/oauth?refresh=true") {
        return {
          providers: [
            makePkceProvider(loggedIn, loggedIn ? { account_email: "remote@example.com" } : {}),
          ],
        };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-pkce-2") {
        pollCalls += 1;
        return { session_id: "sid-pkce-2", status: "pending", error_message: null };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportPost.mockImplementation(async (path: string, body: unknown) => {
      if (path === "/api/providers/oauth/google-ai-ultra/start") {
        return {
          session_id: "sid-pkce-2",
          flow: "pkce",
          auth_url: "https://accounts.example.com/auth",
          expires_in: 600,
          poll_interval: 2,
        };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/submit") {
        expect(body).toEqual({
          session_id: "sid-pkce-2",
          code: "http://127.0.0.1:43210/oauth2callback?code=abc&state=xyz",
        });
        return submitGate.promise;
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    const { invalidateSpy } = renderSection();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();
    expect(pollCalls).toBe(1);

    // Expand collapsed secondary manual paste fallback.
    const toggle = screen.getByRole("button", { name: /无法自动回调/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const input = screen.getByPlaceholderText(/粘贴授权码或回调链接/);
    fireEvent.change(input, {
      target: { value: "  http://127.0.0.1:43210/oauth2callback?code=abc&state=xyz  " },
    });
    fireEvent.click(screen.getByRole("button", { name: /提交/ }));
    await flush();

    // While submit is in flight, polling is paused so it cannot race the submission.
    const pollsWhenSubmitting = pollCalls;
    await flush(6000);
    expect(pollCalls).toBe(pollsWhenSubmitting);

    // Resolve submission as approved.
    loggedIn = true;
    submitGate.resolve({
      ok: true,
      status: "approved",
      account_email: "remote@example.com",
    });
    await flush();

    expect(screen.getByText(/登录成功/)).toBeTruthy();
    expect(transportFetch).toHaveBeenCalledWith("/api/providers/oauth?refresh=true");
    expect(invalidateModelOptionsCache).toHaveBeenCalled();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["oauth-providers"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["model-info"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["model-options"] });
    expect(refreshModelOptions).toHaveBeenCalledTimes(1);

    await flush(1500);
    expect(screen.queryByText("登录 Google AI Ultra")).toBeNull();
    expect(transportDelete).not.toHaveBeenCalled();
    expect(screen.getByText("已连接")).toBeTruthy();
  });

  it("displays backend error details when PKCE polling returns denied, expired, or error", async () => {
    let pollStatus: "denied" | "expired" | "error" = "denied";
    let pollMessage: string | null = "User declined Google consent";
    let pollCalls = 0;

    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth") {
        return { providers: [makePkceProvider(false)] };
      }
      if (path.startsWith("/api/providers/oauth/google-ai-ultra/poll/")) {
        pollCalls += 1;
        return {
          session_id: path.split("/").pop(),
          status: pollStatus,
          error_message: pollMessage,
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    let startSeq = 0;
    transportPost.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth/google-ai-ultra/start") {
        startSeq += 1;
        return {
          session_id: `sid-err-${startSeq}`,
          flow: "pkce",
          auth_url: "https://accounts.example.com/auth",
          expires_in: 600,
          poll_interval: 2,
        };
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderSection();
    await flush();

    // Case 1: denied with custom error_message
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();
    expect(screen.getByText("User declined Google consent")).toBeTruthy();
    const callsAfterDenied = pollCalls;
    await flush(5000);
    expect(pollCalls).toBe(callsAfterDenied);

    // Case 2: retry and receive expired without error_message
    pollStatus = "expired";
    pollMessage = null;
    fireEvent.click(screen.getByRole("button", { name: "重新登录" }));
    await flush();
    expect(screen.getByText(/授权已过期/)).toBeTruthy();

    // Case 3: retry and receive error with backend detail
    pollStatus = "error";
    pollMessage = "Token exchange failed: invalid_grant";
    fireEvent.click(screen.getByRole("button", { name: "重新登录" }));
    await flush();
    expect(screen.getByText("Token exchange failed: invalid_grant")).toBeTruthy();

    // Closing an error modal closes cleanly.
    fireEvent.click(screen.getByText("关闭"));
    await flush();
    expect(screen.queryByText("登录 Google AI Ultra")).toBeNull();
  });

  it("times out cleanly when local countdown reaches zero and stops polling", async () => {
    let pollCalls = 0;

    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth") {
        return { providers: [makePkceProvider(false)] };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-timeout") {
        pollCalls += 1;
        return { session_id: "sid-timeout", status: "pending", error_message: null };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportPost.mockResolvedValue({
      session_id: "sid-timeout",
      flow: "pkce",
      auth_url: "https://accounts.example.com/auth",
      expires_in: 3,
      poll_interval: 2,
    });

    renderSection();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();
    expect(pollCalls).toBe(1);

    await flush(3000);
    expect(screen.getByText("授权已超时，请重新登录")).toBeTruthy();

    const callsAtTimeout = pollCalls;
    await flush(6000);
    expect(pollCalls).toBe(callsAtTimeout);
  });

  it("cancels pending PKCE session when modal is closed before completion", async () => {
    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth") {
        return { providers: [makePkceProvider(false)] };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-cancel") {
        return { session_id: "sid-cancel", status: "pending", error_message: null };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportPost.mockResolvedValue({
      session_id: "sid-cancel",
      flow: "pkce",
      auth_url: "https://accounts.example.com/auth",
      expires_in: 600,
      poll_interval: 2,
    });

    renderSection();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await flush();

    expect(transportDelete).toHaveBeenCalledWith("/api/providers/oauth/sessions/sid-cancel", undefined);
    expect(screen.queryByText("登录 Google AI Ultra")).toBeNull();
  });

  it("surfaces backend error when manual paste submission fails and handles HTTP 404 poll failure", async () => {
    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth") {
        return { providers: [makePkceProvider(false)] };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-manual-err") {
        return { session_id: "sid-manual-err", status: "pending", error_message: null };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-404") {
        throw new Error('HTTP 404: {"detail":"Session not found or expired"}');
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    let startCount = 0;
    transportPost.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth/google-ai-ultra/start") {
        startCount += 1;
        return {
          session_id: startCount === 1 ? "sid-manual-err" : "sid-404",
          flow: "pkce",
          auth_url: "https://accounts.example.com/auth",
          expires_in: 600,
          poll_interval: 2,
        };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/submit") {
        return {
          ok: false,
          status: "error",
          message: "Invalid authorization code",
        };
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderSection();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();

    fireEvent.click(screen.getByRole("button", { name: /无法自动回调/ }));
    fireEvent.change(screen.getByPlaceholderText(/粘贴授权码或回调链接/), {
      target: { value: "bad-code" },
    });
    fireEvent.click(screen.getByRole("button", { name: /提交/ }));
    await flush();

    expect(screen.getByText("Invalid authorization code")).toBeTruthy();

    // Retry into a session whose poll returns HTTP 404.
    fireEvent.click(screen.getByRole("button", { name: "重新登录" }));
    await flush();

    expect(screen.getByText("授权会话已失效或已过期，请重新登录")).toBeTruthy();
  });

  it("ignores stale poll results that settle while a manual submit is in flight", async () => {
    let loggedIn = false;
    const pollGate = deferred<Record<string, unknown>>();
    const submitGate = deferred<Record<string, unknown>>();

    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth" || path === "/api/providers/oauth?refresh=true") {
        return { providers: [makePkceProvider(loggedIn)] };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/poll/sid-race") {
        return pollGate.promise;
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportPost.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth/google-ai-ultra/start") {
        return {
          session_id: "sid-race",
          flow: "pkce",
          auth_url: "https://accounts.example.com/auth",
          expires_in: 600,
          poll_interval: 2,
        };
      }
      if (path === "/api/providers/oauth/google-ai-ultra/submit") {
        return submitGate.promise;
      }
      throw new Error(`Unexpected POST ${path}`);
    });

    renderSection();
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await flush();

    fireEvent.click(screen.getByRole("button", { name: /无法自动回调/ }));
    fireEvent.change(screen.getByPlaceholderText(/粘贴授权码或回调链接/), {
      target: { value: "valid-code" },
    });
    fireEvent.click(screen.getByRole("button", { name: /提交/ }));
    await flush();
    expect(screen.getByText("正在验证授权码…")).toBeTruthy();

    // An earlier poll settles with an error while submit is in flight; submit still owns the UI.
    pollGate.resolve({
      session_id: "sid-race",
      status: "error",
      error_message: "Stale callback error",
    });
    await flush();
    expect(screen.queryByText("Stale callback error")).toBeNull();
    expect(screen.getByText("正在验证授权码…")).toBeTruthy();

    // Submit completes with approved -> cleanly closes without cancelling.
    loggedIn = true;
    submitGate.resolve({
      ok: true,
      status: "approved",
      account_email: "winner@example.com",
    });
    await flush();
    expect(screen.getByText(/登录成功（winner@example\.com）/)).toBeTruthy();

    await flush(1500);
    expect(screen.queryByText("登录 Google AI Ultra")).toBeNull();
    expect(transportDelete).not.toHaveBeenCalled();
  });

  it("shows 自动续期 instead of 59 分钟后过期 for google-ai-ultra with 1h access token TTL", async () => {
    const in59Minutes = new Date(Date.now() + 59.5 * 60_000).toISOString();
    transportFetch.mockResolvedValue({
      providers: [
        makePkceProvider(true, {
          account_email: "ultra@example.com",
          expires_at: in59Minutes,
          has_refresh_token: true,
          expired: false,
        }),
      ],
    });

    renderSection();
    await flush();

    expect(screen.getByText("已连接")).toBeTruthy();
    expect(screen.getByText(/自动续期/)).toBeTruthy();
    expect(screen.queryByText(/分钟后过期/)).toBeNull();
    expect(screen.queryByText("已过期")).toBeNull();
  });

  it("keeps google-ai-ultra connected with 自动续期 after 1h access token expires unless refresh grant expires", async () => {
    const expiredAccessToken = new Date(Date.now() - 65 * 60_000).toISOString();
    transportFetch.mockResolvedValue({
      providers: [
        makePkceProvider(true, {
          account_email: "ultra@example.com",
          expires_at: expiredAccessToken,
          has_refresh_token: true,
          expired: false,
        }),
      ],
    });

    renderSection();
    await flush();

    expect(screen.getByText("已连接")).toBeTruthy();
    expect(screen.getByText(/自动续期/)).toBeTruthy();
    expect(screen.queryByText("已过期")).toBeNull();
  });

  it("marks google-ai-ultra expired when Core reports expired=true or refresh_token_expires_at is past", async () => {
    const expiredRefresh = new Date(Date.now() - 10 * 60_000).toISOString();
    transportFetch.mockResolvedValue({
      providers: [
        makePkceProvider(true, {
          account_email: "ultra@example.com",
          expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          refresh_token_expires_at: expiredRefresh,
          expired: true,
        }),
      ],
    });

    renderSection();
    await flush();

    expect(screen.getByText("已过期")).toBeTruthy();
    expect(screen.queryByText("已连接")).toBeNull();
    expect(screen.queryByText(/自动续期/)).toBeNull();
  });

  it("separates sign_out (local) vs disconnect (remote revoke) with explicit mode and surfaces revoked=false warning", async () => {
    let loggedIn = true;
    transportFetch.mockImplementation(async (path: string) => {
      if (path === "/api/providers/oauth") {
        return {
          providers: [
            {
              ...makePkceProvider(loggedIn, loggedIn ? { account_email: "ultra@example.com" } : {}),
              split_sign_out: true,
              disconnectable: true,
              connections_url: "https://myaccount.google.com/connections",
            },
          ],
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportDelete.mockImplementation(async (path: string) => {
      loggedIn = false;
      if (path.includes("mode=sign_out")) {
        return { ok: true, provider: "google-ai-ultra", mode: "sign_out", revoked: false };
      }
      return {
        ok: true,
        provider: "google-ai-ultra",
        mode: "disconnect",
        revoked: false,
        revoke_error: "network offline",
        connections_url: "https://myaccount.google.com/connections",
      };
    });

    // 1. Clicking 退出登录 sends explicit mode=sign_out (never bare DELETE that revokes all accounts).
    const first = renderSection();
    await flush();
    expect(screen.getByRole("button", { name: "退出登录" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "撤销授权" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
    await flush();
    const confirmSignOut = screen.getAllByRole("button", { name: "退出登录" }).at(-1)!;
    fireEvent.click(confirmSignOut);
    await flush();

    expect(transportDelete).toHaveBeenCalledWith(
      "/api/providers/oauth/google-ai-ultra?mode=sign_out",
      undefined,
    );
    expect(screen.queryByText(/远端授权未能吊销/)).toBeNull();

    // 2. Clicking 撤销授权 sends mode=disconnect and surfaces honest warning when revoked=false.
    first.unmount();
    loggedIn = true;
    transportDelete.mockClear();

    renderSection();
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "撤销授权" }));
    await flush();
    const confirmRevoke = screen.getAllByRole("button", { name: "撤销授权" }).at(-1)!;
    fireEvent.click(confirmRevoke);
    await flush();

    expect(transportDelete).toHaveBeenCalledWith(
      "/api/providers/oauth/google-ai-ultra?mode=disconnect",
      undefined,
    );
    expect(
      screen.getByText(/已清除本地登录，但远端授权未能吊销，请联网后或在服务商后台手动撤销/),
    ).toBeTruthy();

    const manageBtn = screen.getByRole("button", { name: /前往服务商后台|打开服务商授权管理/ });
    fireEvent.click(manageBtn);
    expect(openExternalUrl).toHaveBeenCalledWith("https://myaccount.google.com/connections");
  });
});
