// @vitest-environment jsdom
import { getDefaultStore } from "jotai";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { feedbackCategories } from "@/lib/feedback";
import { feedbackPanelAtom } from "@/stores/feedback";
import {
  buildErrorNoticeFeedbackSeed,
  ErrorNotice,
  FoldedErrorNoticeList,
  foldConsecutiveErrorNotices,
} from "./message-system-notices";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getDefaultStore().set(feedbackPanelAtom, null);
});

describe("ErrorNotice — zero-dead-end actions, stale auto-settlement & ×N folding (H247 1.8)", () => {
  it("renders at most 1 solid primary button + 1 secondary link and navigates to /models for 401 errors", () => {
    render(
      <MemoryRouter initialEntries={["/tasks/s1"]}>
        <Routes>
          <Route
            path="/tasks/:id"
            element={<ErrorNotice text="401 invalid_api_key" isLatest />}
          />
          <Route path="/models" element={<div data-testid="models-route">模型设置页</div>} />
          <Route path="/subscriptions" element={<div data-testid="subs-route">订阅页</div>} />
        </Routes>
      </MemoryRouter>,
    );

    const actionsWrap = screen.getByTestId("error-notice-actions");
    const primaryButtons = actionsWrap.querySelectorAll('[data-action-role="primary"]');
    const secondaryButtons = actionsWrap.querySelectorAll('[data-action-role="secondary"]');
    expect(primaryButtons).toHaveLength(1);
    expect(secondaryButtons).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "检查 API Key" }));
    expect(screen.getByTestId("models-route")).toBeTruthy();
  });

  it("triggers /compress callback or provides clipboard guidance for context length errors", () => {
    const onCompress = vi.fn();
    const { rerender } = render(
      <ErrorNotice
        text="This model's maximum context length is 128000 tokens"
        isLatest
        onCompress={onCompress}
        onRetry={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "压缩上下文 (/compress)" }));
    expect(onCompress).toHaveBeenCalledTimes(1);

    // Without onCompress callback, still never a dead end: shows actionable guidance.
    rerender(
      <ErrorNotice
        text="This model's maximum context length is 128000 tokens"
        isLatest
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "压缩上下文 (/compress)" }));
    expect(screen.getByTestId("error-compress-feedback").textContent).toContain("/compress");
  });

  it("hides all interactive action buttons on historical/settled error notices while keeping factual text", () => {
    render(
      <ErrorNotice
        text="401 invalid_api_key"
        settled
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getByText("模型服务拒绝了 API Key")).toBeTruthy();
    expect(screen.queryByTestId("error-notice-actions")).toBeNull();
    expect(screen.queryByRole("button", { name: "检查 API Key" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("folds consecutive identical error signatures into ×N while breaking runs on non-error or different errors", () => {
    const folded = foldConsecutiveErrorNotices([
      { id: "e1", error: true, text: "429 Too Many Requests" },
      { id: "e2", error: true, text: "rate_limit exceeded" },
      { id: "e3", error: true, text: "429 quota exceeded" },
      { id: "e4", error: true, text: "401 invalid_api_key" },
      { id: "u1", error: false, text: "normal message" },
      { id: "e5", error: true, text: "401 invalid_api_key" },
    ]);

    expect(folded).toHaveLength(4);
    expect(folded[0]).toMatchObject({ repeatCount: 3, signature: "rate_limit", foldedIds: ["e1", "e2", "e3"] });
    expect(folded[1]).toMatchObject({ repeatCount: 1, signature: "invalid_api_key", foldedIds: ["e4"] });
    expect(folded[2]).toMatchObject({ repeatCount: 1, signature: null });
    expect(folded[3]).toMatchObject({ repeatCount: 1, signature: "invalid_api_key", foldedIds: ["e5"] });

    render(
      <MemoryRouter>
        <FoldedErrorNoticeList
          items={[
            { id: "r1", error: true, text: "429 Too Many Requests" },
            { id: "r2", error: true, text: "429 rate limit" },
            { id: "r3", error: true, text: "503 Service Unavailable" },
          ]}
          onRetry={vi.fn()}
        />
      </MemoryRouter>,
    );

    // First folded entry (429 ×2) is historical (not tail) -> shows ×2 badge, NO action buttons!
    expect(screen.getByTestId("error-repeat-badge").textContent).toBe("×2");
    // Only the latest tail entry (503) keeps interactive action buttons!
    expect(screen.getAllByTestId("error-notice-actions")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("keeps non-retry CTAs visible when onRetry is undefined unless explicitly settled, and preserves 新开对话 on context_length_exceeded (P1-1)", () => {
    const { rerender } = render(
      <MemoryRouter>
        <ErrorNotice text="401 invalid_api_key" />
      </MemoryRouter>,
    );

    // Without explicit settled/isLatest=false, non-retry CTA stays visible even when onRetry is undefined.
    expect(screen.getByRole("button", { name: "检查 API Key" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "账号订阅" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();

    // Context length keeps primary /compress + secondary 新开对话 even when onRetry is passed!
    rerender(
      <MemoryRouter>
        <ErrorNotice
          text="This model's maximum context length is 128000 tokens"
          onRetry={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole("button", { name: "压缩上下文 (/compress)" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "新开对话" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();

    // Explicit isLatest={false} settles and hides ALL actions cleanly.
    rerender(
      <MemoryRouter>
        <ErrorNotice text="401 invalid_api_key" isLatest={false} />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId("error-notice-actions")).toBeNull();
  });

  it("uses Monoid Collapsible with aria-expanded for raw error detail instead of native <details> (H252 P0-3)", () => {
    const { container } = render(
      <MemoryRouter>
        <ErrorNotice text="503 Service Unavailable: upstream pool drained" isLatest />
      </MemoryRouter>,
    );

    expect(container.querySelector("details")).toBeNull();
    const toggle = screen.getByRole("button", { name: "详情" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("503 Service Unavailable: upstream pool drained")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelector('[data-collapsible="true"]')).toBeTruthy();
    expect(screen.getByText("503 Service Unavailable: upstream pool drained")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("P1-3: hides compress_session primary CTA without clipboard fallback when compressDisabled is true while preserving 新开对话", () => {
    render(
      <MemoryRouter>
        <ErrorNotice
          text="This model's maximum context length is 128000 tokens"
          isLatest
          compressDisabled
        />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("button", { name: "压缩上下文 (/compress)" })).toBeNull();
    expect(screen.queryByTestId("error-compress-feedback")).toBeNull();
    expect(screen.getByRole("button", { name: "新开对话" })).toBeTruthy();
  });
});

describe("ErrorNotice one-click feedback routing (H361 Fix 2)", () => {
  it.each([
    ["gateway disconnect", "连接已断开", "model_connection", "gateway_disconnected", "连接异常，"],
    ["network unreachable", "ECONNREFUSED 127.0.0.1:11434", "model_connection", "network_connection_failed", "模型连接异常，"],
    ["request timeout", "request timed out after 30s", "model_connection", "request_timeout", "模型连接异常，"],
    ["TLS cert error", "SSL_CERT_VERIFICATION failed", "model_connection", "ssl_cert_error", "模型连接异常，"],
  ])("routes %s to model_connection with accurate Chinese summary", (_label, rawText, expectedCategory, expectedSig, expectedPrefix) => {
    vi.stubGlobal("hermesDesktop", { prepareFeedbackPreview: vi.fn() });
    render(<ErrorNotice text={rawText} isLatest />);
    fireEvent.click(screen.getByRole("button", { name: "一键反馈" }));

    const panel = getDefaultStore().get(feedbackPanelAtom);
    expect(panel).toMatchObject({
      view: "submit",
      seed: { category: expectedCategory },
    });
    const seed = panel?.view === "submit" ? panel.seed : undefined;
    expect(seed?.category && Object.hasOwn(feedbackCategories, seed.category)).toBe(true);
    expect(seed?.description?.startsWith(expectedPrefix)).toBe(true);
    expect(seed?.description).toContain(`（${expectedSig}）`);
    expect([...(seed?.description ?? "")].length).toBeGreaterThanOrEqual(10);
  });

  it.each([
    ["HTTP 400 invalid request", "HTTP 400 bad request: invalid_request_error", "invalid_request_format", "对话回复异常，"],
    ["HTTP 401 revoked API key", "401 invalid_api_key private-token", "invalid_api_key", "模型配置或鉴权异常，"],
    ["HTTP 404 model not found", "404 model_not_found: ghost-model", "model_not_found", "模型配置或鉴权异常，"],
    ["HTTP 429 rate limit", "429 Too Many Requests", "rate_limit", "对话回复异常，"],
    ["context overflow", "This model's maximum context length is 128000 tokens", "context_length_exceeded", "对话回复异常，"],
    ["upstream 503", "503 Service Unavailable", "server_unavailable", "对话回复异常，"],
    ["missing credentials", "no api key configured", "missing_credentials", "模型配置或鉴权异常，"],
    ["session storage corrupt", "session store is corrupt", "session_store_corrupt", "会话异常，"],
    ["generic upstream failure", "private upstream failure payload", "generic", "对话回复异常，"],
  ])("routes non-connection error (%s) to ui_freeze_or_bug instead of model_connection", (_label, rawText, expectedSig, expectedPrefix) => {
    vi.stubGlobal("hermesDesktop", { prepareFeedbackPreview: vi.fn() });
    render(<ErrorNotice text={rawText} isLatest />);
    fireEvent.click(screen.getByRole("button", { name: "一键反馈" }));

    const panel = getDefaultStore().get(feedbackPanelAtom);
    expect(panel).toMatchObject({
      view: "submit",
      seed: { category: "ui_freeze_or_bug" },
    });
    const seed = panel?.view === "submit" ? panel.seed : undefined;
    expect(seed?.category && Object.hasOwn(feedbackCategories, seed.category)).toBe(true);
    expect(seed?.description?.startsWith(expectedPrefix)).toBe(true);
    expect(seed?.description).not.toContain("模型连接异常");
    expect(seed?.description).toContain(`（${expectedSig}）`);
    expect(seed?.description).not.toContain("private");
    expect([...(seed?.description ?? "")].length).toBeGreaterThanOrEqual(10);
  });

  it("maps macOS local network permission errors to model_connection without forwarding generic text", () => {
    const macSeed = buildErrorNoticeFeedbackSeed({
      signature: "macos_local_network_permission",
      title: "本地网络权限未开启",
    });
    expect(macSeed).toEqual({
      category: "model_connection",
      description: "连接异常，本地网络权限未开启（macos_local_network_permission）",
    });
    const genericSeed = buildErrorNoticeFeedbackSeed({
      signature: "generic:secret user prompt text",
      title: "这次回复出错了",
    });
    expect(genericSeed).toEqual({
      category: "ui_freeze_or_bug",
      description: "对话回复异常，这次回复出错了（generic）",
    });
  });
});
