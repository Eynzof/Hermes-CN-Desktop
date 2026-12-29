// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  fireEvent.click(screen.getByText(/开发者可前往 GitHub/));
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
  fireEvent.click(screen.getByText(/开发者可前往 GitHub/));
  expect(openExternalUrl).toHaveBeenLastCalledWith(updated);
});
