// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetSkillHubUpdatesStoreForTests,
  SkillsUpdatesBanner,
  SkillsUpdatesTrigger,
} from "./skills-updates-bar";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
}));

vi.mock("@/hooks/use-commands-catalog", () => ({
  invalidateCommandsCatalogCache: vi.fn(),
}));

beforeEach(() => {
  __resetSkillHubUpdatesStoreForTests();
  transportMocks.fetchJSON.mockReset();
  transportMocks.postJSON.mockReset();
});

afterEach(() => {
  cleanup();
  __resetSkillHubUpdatesStoreForTests();
});

describe("SkillsUpdatesTrigger & SkillsUpdatesBanner", () => {
  it("checks updates, displays profile-scoped banner & count, applies one-click update, and isolates across profiles", async () => {
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path === "/api/skills/hub/updates?profile=work") {
        return {
          updates: [
            {
              name: "github-pr-review",
              identifier: "official/dev/github-pr-review",
              source: "official",
              installed_version: "2.2.1",
              latest_version: "2.3.0",
            },
          ],
        };
      }
      if (path.startsWith("/api/actions/skills-update/status")) {
        return { name: "skills-update", running: false, exit_code: 0, lines: ["Updated"] };
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      pid: 42,
      name: "skills-update",
    });

    const { rerender } = render(
      <div>
        <SkillsUpdatesTrigger profile="work" />
        <SkillsUpdatesBanner profile="work" />
      </div>,
    );

    fireEvent.click(screen.getByTestId("skills-check-updates-btn"));
    expect(await screen.findByTestId("skills-updates-count")).toBeTruthy();
    expect(screen.getByTestId("skills-updates-banner").textContent).toContain("github-pr-review");

    // Cross-profile isolation: switching to "default" must show ZERO "work" updates
    rerender(
      <div>
        <SkillsUpdatesTrigger profile="default" />
        <SkillsUpdatesBanner profile="default" />
      </div>,
    );
    expect(screen.queryByTestId("skills-updates-count")).toBeNull();
    expect(screen.queryByTestId("skills-updates-banner")).toBeNull();

    // Switch back to "work" and click 一键更新
    rerender(
      <div>
        <SkillsUpdatesTrigger profile="work" />
        <SkillsUpdatesBanner profile="work" />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "一键更新" }));
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledWith(
        "/api/skills/hub/update?profile=work",
        { profile: "work" },
        expect.anything(),
      );
    });
    expect(await screen.findByTestId("skills-updates-feedback")).toBeTruthy();
    expect(screen.queryByTestId("skills-updates-count")).toBeNull();
  });

  it("degrades calmly when older Core returns 404 for /api/skills/hub/updates", async () => {
    transportMocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));

    render(
      <div>
        <SkillsUpdatesTrigger profile="default" />
        <SkillsUpdatesBanner profile="default" />
      </div>,
    );

    fireEvent.click(screen.getByTestId("skills-check-updates-btn"));
    const fb = await screen.findByTestId("skills-updates-feedback");
    expect(fb.textContent).toContain("当前内核版本暂不支持在线检查技能更新");
  });
});
