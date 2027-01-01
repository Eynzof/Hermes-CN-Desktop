// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { useAboutConfig } from "@/hooks/use-about-config";
import { BUNDLED_ABOUT_CONFIG } from "@/lib/about-config";
import { openExternalUrl } from "@/lib/external-links";
import { DebugRoute } from "./debug";

vi.mock("@/components/top-bar/top-bar", () => ({ TopBar: () => null }));
vi.mock("./settings-debug-section", () => ({ DebugSection: () => null }));
vi.mock("@/hooks/use-about-config", () => ({ useAboutConfig: vi.fn() }));
vi.mock("@/lib/external-links", () => ({ openExternalUrl: vi.fn() }));

afterEach(() => {
  cleanup();
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  vi.clearAllMocks();
});

it("uses the bundled developer link until the About feed supplies a fresh issue link", () => {
  const community = BUNDLED_ABOUT_CONFIG.community;
  const updated = "https://github.com/example/desktop/issues";
  vi.mocked(useAboutConfig).mockReturnValue({
    ...BUNDLED_ABOUT_CONFIG,
    community: { ...community, feedbackLinks: [] },
  });
  const view = render(<DebugRoute />);
  const issueButton = screen.getByRole("button", { name: /让你的 AI 向 GitHub 仓库上报 Issue/ });
  expect(issueButton.getAttribute("title")).toContain("已脱敏");
  expect(issueButton.getAttribute("title")).toContain("GitHub");
  fireEvent.click(issueButton);
  expect(openExternalUrl).toHaveBeenLastCalledWith(community.feedbackLinks[0].href);

  vi.mocked(useAboutConfig).mockReturnValue({
    ...BUNDLED_ABOUT_CONFIG,
    community: {
      ...community,
      bugFeedbackUrl: "https://example.org/form",
      feedbackLinks: [{ text: "桌面端", href: updated }],
    },
  });
  view.rerender(<DebugRoute />);
  fireEvent.click(screen.getByRole("button", { name: /让你的 AI 向 GitHub 仓库上报 Issue/ }));
  expect(openExternalUrl).toHaveBeenLastCalledWith(updated);
});

it("renders DiagnosticsTabs by default, hides them when showHubTabs=false (PE mode), and details H248 redaction scope", () => {
  vi.mocked(useAboutConfig).mockReturnValue(BUNDLED_ABOUT_CONFIG);
  (window as { hermesDesktop?: unknown }).hermesDesktop = {
    exportDebugBundle: vi.fn(),
    prepareFeedbackPreview: vi.fn(),
  };

  render(
    <MemoryRouter initialEntries={["/debug"]}>
      <DebugRoute />
    </MemoryRouter>,
  );

  expect(screen.getByRole("tab", { name: "调试与排障" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tab", { name: "健康检查" }).querySelector("svg")).not.toBeNull();
  const feedbackBtn = screen.getByRole("button", { name: "应用内反馈与诊断上报" });
  const exportBtn = screen.getByRole("button", { name: "导出诊断包" });
  expect(feedbackBtn.parentElement).toBe(exportBtn.parentElement);
  const issueBtn = screen.getByRole("button", { name: /让你的 AI 向 GitHub 仓库上报 Issue/ });
  expect(issueBtn.parentElement).not.toBe(feedbackBtn.parentElement);
  expect(issueBtn.parentElement?.textContent).toContain("导出后自动打开文件夹");
  const bodyText = screen.getByTestId("debug-route").textContent ?? "";
  expect(bodyText).toContain("密钥凭据");
  expect(bodyText).toContain("邮箱");
  expect(bodyText).toContain("用户主目录用户名");
  expect(bodyText).toContain("外部 URL 查询参数");

  cleanup();
  render(
    <MemoryRouter initialEntries={["/debug"]}>
      <DebugRoute showHubTabs={false} />
    </MemoryRouter>,
  );
  expect(screen.queryByRole("tab")).toBeNull();
});
