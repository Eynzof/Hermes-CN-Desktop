// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import { HttpError } from "@/lib/http-error";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillsOptOutMetaForTests } from "@/lib/skills-sync-api";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

const profileMocks = vi.hoisted(() => ({
  active: "default",
  mgmt: null as string | null,
  profiles: [
    { name: "default", path: "/home/u/.hermes", active: true },
    { name: "researcher", path: "/home/u/.hermes/profiles/researcher", active: false },
  ],
  setMgmt: vi.fn((next: string | null) => {
    profileMocks.mgmt = next;
  }),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: transportMocks.postJSON,
  putJSON: transportMocks.putJSON,
  deleteJSON: transportMocks.deleteJSON,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => profileMocks.active,
  useManagementProfile: () => profileMocks.mgmt,
  useSetManagementProfile: () => profileMocks.setMgmt,
  useProfiles: () => ({ data: profileMocks.profiles, isSuccess: true }),
}));

import { SkillsRoute } from "./skills";

const originalDesktop = window.hermesDesktop;
const activeQueryClients: QueryClient[] = [];

function renderSkillsRoute(initialPath = "/skills?profile=researcher") {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000 },
      mutations: { retry: false },
    },
  });
  activeQueryClients.push(qc);
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialPath]}>
          <ConfirmProvider>
            <SkillsRoute />
          </ConfirmProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSkillsOptOutMetaForTests();
  profileMocks.active = "default";
  profileMocks.mgmt = "researcher";
  window.hermesDesktop = undefined;
});

afterEach(() => {
  cleanup();
  while (activeQueryClients.length > 0) {
    activeQueryClients.pop()?.clear();
  }
  window.hermesDesktop = originalDesktop;
});

describe("SkillsRoute bundled sync and opt-out recovery (H357)", () => {
  it("shows the restrained restore banner for opted-out profiles and clears it after one-click restore", async () => {
    let optedOut = true;
    let currentSkills: SkillInfo[] = [
      {
        name: "hermes-agent",
        description: "Self guide",
        category: "autonomous-ai-agents",
        enabled: true,
        required: true,
        provenance: "bundled",
        opt_out_bundled_skills: true,
      },
    ];

    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/bundled")) {
        return {
          off: false,
          total: currentSkills.length,
          enabled: currentSkills.length,
          restore_disabled: [],
          essential: ["hermes-agent"],
        };
      }
      if (path.startsWith("/api/skills/content")) {
        return { name: "hermes-agent", content: "# hermes-agent\n", path: "/skills/hermes-agent/SKILL.md" };
      }
      if (path.startsWith("/api/skills")) {
        return { skills: currentSkills, opt_out_bundled_skills: optedOut };
      }
      return {};
    });

    const seedCuratedMock = vi.fn(async () => {
      currentSkills = [
        ...currentSkills,
        {
          name: "evidence-gate",
          description: "Curated verification skill",
          category: "software-development",
          enabled: true,
          provenance: "bundled",
          opt_out_bundled_skills: false,
        },
      ];
      return { seeded: 26, updated: 0, skipped: false };
    });
    window.hermesDesktop = {
      seedProfileCuratedSkills: seedCuratedMock,
    } as unknown as Window["hermesDesktop"];

    transportMocks.postJSON.mockImplementationOnce(async (path: string, body: unknown) => {
      expect(path).toBe("/api/skills/sync?profile=researcher");
      expect(body).toEqual({ clear_opt_out: true });
      optedOut = false;
      currentSkills = [
        {
          name: "hermes-agent",
          description: "Self guide",
          category: "autonomous-ai-agents",
          enabled: true,
          required: true,
          provenance: "bundled",
          opt_out_bundled_skills: false,
        },
        {
          name: "artifacts",
          description: "Publish artifacts",
          category: "productivity",
          enabled: true,
          required: true,
          provenance: "bundled",
          opt_out_bundled_skills: false,
        },
      ];
      return {
        ok: true,
        profile: "researcher",
        copied: ["artifacts"],
        updated: [],
        skipped: 1,
        opt_out_bundled_skills: false,
      };
    });

    renderSkillsRoute("/skills?profile=researcher");

    const banner = await screen.findByTestId("skills-opt-out-banner");
    expect(banner.textContent).toContain(
      "当前档案创建时未开启内置与精选技能。你可以随时一键恢复全部内置与精选技能，不影响已有自建技能。",
    );
    expect(banner.textContent).not.toContain(".no-bundled-skills");

    // Switching away from builtin tab hides the restore banner.
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    expect(screen.queryByTestId("skills-opt-out-banner")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /内置技能/ }));
    expect(await screen.findByTestId("skills-opt-out-banner")).toBeTruthy();

    // Click one-click restore.
    fireEvent.click(screen.getByTestId("skills-restore-bundled-btn"));

    await waitFor(() => {
      expect(screen.queryByTestId("skills-opt-out-banner")).toBeNull();
    });
    expect(seedCuratedMock).toHaveBeenCalledWith("researcher");
    expect(await screen.findByText("产物库发布规范")).toBeTruthy();
    expect(await screen.findByText("evidence-gate")).toBeTruthy();
    const feedback = await screen.findByTestId("skills-sync-feedback");
    expect(feedback.textContent).toContain("已恢复内置与精选技能（新增 27 项）");
  });

  it("shows restore banner even when opted-out profile has 0 skills", async () => {
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/bundled")) {
        throw new HttpError({ status: 404, method: "GET", path });
      }
      if (path.startsWith("/api/skills")) {
        return { skills: [], opt_out_bundled_skills: true };
      }
      return {};
    });

    renderSkillsRoute("/skills?profile=researcher");
    expect(await screen.findByTestId("skills-opt-out-banner")).toBeTruthy();
  });

  it("wires 同步内置技能 to real POST /api/skills/sync + curated seed and degrades gracefully on older Core", async () => {
    // Older Core returns raw Skill[] array for GET /api/skills?include_meta=true and 405 for POST /api/skills/sync.
    const legacyList: SkillInfo[] = [
      {
        name: "hermes-agent",
        description: "Self guide",
        category: "autonomous-ai-agents",
        enabled: true,
        provenance: "bundled",
      },
    ];
    let getCount = 0;
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/bundled")) {
        throw new HttpError({ status: 404, method: "GET", path });
      }
      if (path.startsWith("/api/skills/content")) {
        return { name: "hermes-agent", content: "# hermes-agent\n", path: "/skills/hermes-agent/SKILL.md" };
      }
      if (path.startsWith("/api/skills")) {
        getCount += 1;
        return legacyList;
      }
      return {};
    });
    transportMocks.postJSON.mockRejectedValueOnce(
      new HttpError({
        status: 405,
        method: "POST",
        path: "/api/skills/sync?profile=researcher",
        rawBody: JSON.stringify({ detail: "Method Not Allowed" }),
      }),
    );
    const seedCuratedMock = vi.fn(async () => ({ seeded: 0, updated: 0, skipped: true }));
    window.hermesDesktop = {
      seedProfileCuratedSkills: seedCuratedMock,
    } as unknown as Window["hermesDesktop"];

    renderSkillsRoute("/skills?profile=researcher");

    await waitFor(() => {
      expect(getCount).toBe(1);
      expect((screen.getByTestId("skills-sync-bundled-btn") as HTMLButtonElement).disabled).toBe(false);
    });
    expect(screen.queryByTestId("skills-opt-out-banner")).toBeNull();

    fireEvent.click(screen.getByTestId("skills-sync-bundled-btn"));

    await waitFor(() => expect(getCount).toBe(2));
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/skills/sync?profile=researcher",
      { clear_opt_out: false },
      expect.anything(),
    );
    expect(seedCuratedMock).toHaveBeenCalledWith("researcher");
    const feedback = await screen.findByTestId("skills-sync-feedback");
    expect(feedback.textContent).toContain("已刷新内置技能列表");
  });
});
