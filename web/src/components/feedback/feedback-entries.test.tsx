// @vitest-environment jsdom
import { getDefaultStore } from "jotai";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { feedbackPanelAtom } from "@/stores/feedback";
import { OfflineShell } from "@/routes/offline-shell";
import { HelpMenu } from "../app-shell/help-menu";
import { ErrorNotice } from "../chat/timeline/message-system-notices";
import { ErrorBoundary } from "../error-boundary";

vi.mock("@/components/command-palette", () => ({ useCommandPalette: () => ({ openCommandPalette: vi.fn() }) }));
vi.mock("@/hooks/use-about-config", async () => {
  const { BUNDLED_ABOUT_CONFIG } = await import("@/lib/about-config");
  return { useAboutConfig: () => BUNDLED_ABOUT_CONFIG };
});
vi.mock("@/hooks/use-community-feed", () => ({ useCommunityFeed: () => ({ groupsPageUrl: "", channels: [] }) }));
vi.mock("@/components/app-shell/software-update-status", () => ({ SoftwareUpdateStatus: () => null }));

function panel() {
  return getDefaultStore().get(feedbackPanelAtom);
}

beforeEach(() => {
  vi.stubGlobal("hermesDesktop", { prepareFeedbackPreview: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  getDefaultStore().set(feedbackPanelAtom, null);
});

it.each(["/", "/about"])("opens the feedback form from offline %s without sending recovery details", (path) => {
  vi.stubGlobal("__HERMES_RUNTIME__", {
    connectionMode: "managed", backendReady: false, backendRecoveryReason: "managed-backend-unreachable",
    backendRecoveryDetail: "private runtime details",
  });
  render(<MemoryRouter initialEntries={[path]}><OfflineShell /></MemoryRouter>);
  fireEvent.click(screen.getByText("一键反馈"));
  expect(panel()).toMatchObject({ view: "submit", seed: { category: "startup_failure" } });
  expect(JSON.stringify(panel())).not.toContain("private");
});

it.each([["反馈问题", "submit"], ["查看进度 · 我的反馈", "receipts"]])("opens %s from Help", (label, view) => {
  render(<MemoryRouter><HelpMenu /></MemoryRouter>);
  fireEvent.keyDown(screen.getByTestId("topbar-help-trigger"), { key: "Enter" });
  fireEvent.click(screen.getByText(label));
  expect(panel()?.view).toBe(view);
});

it.each(["private user prompt", "401 invalid_api_key private assistant content"])("never copies raw error details into a model report", (message) => {
  render(<ErrorNotice text={message} />);
  fireEvent.click(screen.getByText("一键反馈"));
  expect(panel()).toMatchObject({ view: "submit", seed: { category: "model_connection" } });
  expect(JSON.stringify(panel())).not.toContain("private");
});

it("opens from the error boundary with only a known error name and safe route", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  function Broken(): never { throw new TypeError("private details"); }
  render(<ErrorBoundary resetKey="/chat/private"><Broken /></ErrorBoundary>);
  fireEvent.click(screen.getByText("上报此崩溃"));
  expect(panel()).toMatchObject({ view: "submit", seed: { category: "ui_freeze_or_bug", description: "页面崩溃，错误类型 TypeError，所在页面 /chat" } });
});
