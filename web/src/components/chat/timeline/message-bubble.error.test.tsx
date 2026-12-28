// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MACOS_LOCAL_NETWORK_SETTINGS_URL } from "@/lib/local-network-hint";
import { MessageBubble } from "./message-bubble";

const { openExternalUrlMock } = vi.hoisted(() => ({
  openExternalUrlMock: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/external-links", () => ({
  openExternalUrl: openExternalUrlMock,
}));

const originalPlatform = Object.getOwnPropertyDescriptor(window.navigator, "platform");
const originalUserAgent = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");

function setNavigator(platform: string, userAgent: string) {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: platform,
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: userAgent,
  });
}

beforeEach(() => {
  openExternalUrlMock.mockClear();
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  if (originalPlatform) Object.defineProperty(window.navigator, "platform", originalPlatform);
  if (originalUserAgent) Object.defineProperty(window.navigator, "userAgent", originalUserAgent);
});

describe("MessageBubble ErrorNotice macOS local network settings button", () => {
  it("renders 打开本地网络设置 button on macOS desktop Errno 65 error and opens macOS privacy URL", () => {
    setNavigator("MacIntel", "Mozilla/5.0 (Macintosh)");
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    const onRetry = vi.fn();

    render(
      <MessageBubble
        messageIndex={0}
        onRetry={onRetry}
        message={{
          id: "err-1",
          role: "system",
          text: "httpx.ConnectError: [Errno 65] No route to host",
          error: true,
          createdAt: Date.now(),
        }}
      />,
    );

    expect(screen.getByText(/系统设置 → 隐私与安全性 → 本地网络/)).toBeTruthy();
    expect(screen.getByText(/Hermes Agent CN Desktop/)).toBeTruthy();

    const openSettingsBtn = screen.getByRole("button", { name: "打开本地网络设置" });
    fireEvent.click(openSettingsBtn);
    expect(openExternalUrlMock).toHaveBeenCalledWith(MACOS_LOCAL_NETWORK_SETTINGS_URL);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("omits 打开本地网络设置 button on non-macOS platforms", () => {
    setNavigator("Win32", "Mozilla/5.0 (Windows NT 10.0)");
    window.__HERMES_RUNTIME__ = { platform: "tauri" };

    render(
      <MessageBubble
        messageIndex={0}
        onRetry={vi.fn()}
        message={{
          id: "err-2",
          role: "system",
          text: "httpx.ConnectError: [Errno 65] No route to host",
          error: true,
          createdAt: Date.now(),
        }}
      />,
    );

    expect(screen.queryByRole("button", { name: "打开本地网络设置" })).toBeNull();
    expect(screen.getByText("连不上模型服务")).toBeTruthy();
  });
});
