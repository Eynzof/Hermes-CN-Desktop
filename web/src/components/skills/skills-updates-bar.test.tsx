// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateCommandsCatalogCache } from "@/hooks/use-commands-catalog";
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
  vi.mocked(invalidateCommandsCatalogCache).mockReset();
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

  it("P1-4: banner uninstall invalidates skills/skills-hub/commands caches and isolates state & feedback by profile", async () => {
    let resolveUninstall!: (val: unknown) => void;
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
      if (path.includes("/api/skills/hub/preview")) {
        return {
          name: "github-pr-review",
          identifier: "official/dev/github-pr-review",
          skill_md: "# PR Review",
          files: ["SKILL.md"],
        };
      }
      if (path.includes("/api/skills/hub/scan")) {
        return {
          name: "github-pr-review",
          identifier: "official/dev/github-pr-review",
          source: "official",
          trust_level: "builtin",
          verdict: "safe",
          summary: "clean",
          policy: "allow",
          policy_reason: "Allowed",
          findings: [],
          severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
        };
      }
      if (path.startsWith("/api/actions/skills-uninstall/status")) {
        return { name: "skills-uninstall", running: false, exit_code: 0, lines: ["Uninstalled"] };
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    transportMocks.postJSON.mockImplementation(
      () => new Promise((resolve) => { resolveUninstall = resolve; }),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const onUninstalled = vi.fn();

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <SkillsUpdatesTrigger profile="work" />
        <SkillsUpdatesBanner profile="work" onUninstalled={onUninstalled} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("skills-check-updates-btn"));
    expect(await screen.findByTestId("skills-updates-banner")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "审查更新" }));
    expect(await screen.findByRole("button", { name: "卸载技能" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "卸载技能" }));
    fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));

    // Switch to "default" mid-uninstall -> work's uninstalling modal/feedback must stay hidden
    rerender(
      <QueryClientProvider client={qc}>
        <SkillsUpdatesTrigger profile="default" />
        <SkillsUpdatesBanner profile="default" onUninstalled={onUninstalled} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("skill-review-modal")).toBeNull();

    await act(async () => {
      resolveUninstall({ ok: true, pid: 7, name: "skills-uninstall" });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(invalidateCommandsCatalogCache).toHaveBeenCalledTimes(1);
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["skills"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["skills-hub"] });

    // Under "default", work's uninstall feedback must NOT bleed!
    expect(screen.queryByTestId("skills-updates-feedback")).toBeNull();

    // Switching back to "work" shows the uninstall feedback directly in SkillsUpdatesBanner
    rerender(
      <QueryClientProvider client={qc}>
        <SkillsUpdatesTrigger profile="work" />
        <SkillsUpdatesBanner profile="work" onUninstalled={onUninstalled} />
      </QueryClientProvider>,
    );
    const fb = await screen.findByTestId("skills-updates-feedback");
    expect(fb.textContent).toContain("已从档案「work」卸载「github-pr-review」");
  });
});
