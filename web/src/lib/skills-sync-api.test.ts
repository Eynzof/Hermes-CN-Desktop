// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "@/lib/http-error";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: transportMocks.postJSON,
}));

import {
  __resetSkillsOptOutMetaForTests,
  countSyncEntries,
  fetchSkillsWithMeta,
  formatBundledSkillsSyncError,
  formatBundledSkillsSyncFeedback,
  isSkillsSyncEndpointUnsupportedError,
  parseSkillsWithMetaPayload,
  skillsListMetaPath,
  skillsSyncPath,
  syncProfileSkillsWithDesktop,
} from "./skills-sync-api";

const originalDesktop = window.hermesDesktop;

beforeEach(() => {
  vi.clearAllMocks();
  __resetSkillsOptOutMetaForTests();
  window.hermesDesktop = undefined;
});

afterEach(() => {
  window.hermesDesktop = originalDesktop;
});

describe("skills-sync-api", () => {
  it("parses include_meta object payloads including empty opted-out profiles", () => {
    expect(
      parseSkillsWithMetaPayload({
        skills: [
          {
            name: "hermes-agent",
            description: "Self guide",
            category: "autonomous-ai-agents",
            enabled: true,
            provenance: "bundled",
          },
        ],
        opt_out_bundled_skills: true,
      }),
    ).toEqual({
      skills: [expect.objectContaining({ name: "hermes-agent" })],
      optOutBundledSkills: true,
    });

    expect(
      parseSkillsWithMetaPayload({
        skills: [],
        opt_out_bundled_skills: true,
      }),
    ).toEqual({
      skills: [],
      optOutBundledSkills: true,
    });
  });

  it("falls back seamlessly on legacy Core raw Skill[] arrays and honors per-item opt_out flag", () => {
    expect(
      parseSkillsWithMetaPayload([
        {
          name: "maps",
          description: "Maps",
          category: "productivity",
          enabled: true,
        },
      ]),
    ).toEqual({
      skills: [expect.objectContaining({ name: "maps" })],
      optOutBundledSkills: false,
    });

    expect(
      parseSkillsWithMetaPayload([
        {
          name: "hermes-agent",
          description: "Self guide",
          category: "autonomous-ai-agents",
          enabled: true,
          opt_out_bundled_skills: true,
        },
      ]),
    ).toEqual({
      skills: [expect.objectContaining({ name: "hermes-agent" })],
      optOutBundledSkills: true,
    });
  });

  it("builds include_meta and sync paths with profile scoping", () => {
    expect(skillsListMetaPath("default")).toBe("/api/skills?include_meta=true");
    expect(skillsListMetaPath("researcher", "researcher")).toBe(
      "/api/skills?profile=researcher&include_meta=true",
    );
    expect(skillsSyncPath("researcher")).toBe("/api/skills/sync?profile=researcher");
    expect(skillsSyncPath("default")).toBe("/api/skills/sync?profile=default");
  });

  it("counts both array and numeric copied/updated fields", () => {
    expect(countSyncEntries(["artifacts", "maps"])).toBe(2);
    expect(countSyncEntries(3)).toBe(3);
    expect(countSyncEntries(undefined)).toBe(0);
  });

  it("fetches GET /api/skills with include_meta=true via transport", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      skills: [],
      opt_out_bundled_skills: true,
    });
    const res = await fetchSkillsWithMeta("/api/skills?profile=researcher&include_meta=true");
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills?profile=researcher&include_meta=true",
      { signal: undefined },
      expect.anything(),
    );
    expect(res).toEqual({ skills: [], optOutBundledSkills: true });
  });

  it("runs Core POST /api/skills/sync followed by Desktop seed_profile_curated_skills", async () => {
    const order: string[] = [];
    transportMocks.postJSON.mockImplementationOnce(async () => {
      order.push("core");
      return {
        ok: true,
        profile: "researcher",
        copied: ["artifacts", "maps"],
        updated: ["hermes-agent"],
        skipped: 0,
        opt_out_bundled_skills: false,
      };
    });
    const seedMock = vi.fn(async () => {
      order.push("desktop");
      return { seeded: 26, updated: 0, skipped: false };
    });
    window.hermesDesktop = {
      seedProfileCuratedSkills: seedMock,
    } as unknown as Window["hermesDesktop"];

    const outcome = await syncProfileSkillsWithDesktop({
      profile: "researcher",
      clearOptOut: true,
    });

    expect(order).toEqual(["core", "desktop"]);
    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/skills/sync?profile=researcher",
      { clear_opt_out: true },
      expect.anything(),
    );
    expect(seedMock).toHaveBeenCalledWith("researcher");
    expect(outcome).toEqual({
      profile: "researcher",
      clearOptOut: true,
      coreUnsupported: false,
      coreCopied: 2,
      coreUpdated: 1,
      curatedSeeded: 26,
      curatedUpdated: 0,
      curatedSkipped: false,
      optOutBundledSkills: false,
    });
    expect(formatBundledSkillsSyncFeedback(outcome)).toEqual({
      tone: "success",
      text: "已恢复内置与精选技能（新增 28 项、更新 1 项）。",
    });
  });

  it("falls back cleanly on older Core 404/405 while still running Desktop curated seed", async () => {
    for (const status of [404, 405] as const) {
      transportMocks.postJSON.mockRejectedValueOnce(
        new HttpError({
          status,
          method: "POST",
          path: "/api/skills/sync?profile=default",
          rawBody: JSON.stringify({ detail: status === 404 ? "Not Found" : "Method Not Allowed" }),
        }),
      );
      const seedMock = vi.fn(async () => ({ seeded: 0, updated: 0, skipped: true }));
      window.hermesDesktop = {
      seedProfileCuratedSkills: seedMock,
    } as unknown as Window["hermesDesktop"];

      const outcome = await syncProfileSkillsWithDesktop({
        profile: "default",
        clearOptOut: false,
      });

      expect(seedMock).toHaveBeenCalledWith("default");
      expect(outcome.coreUnsupported).toBe(true);
      expect(formatBundledSkillsSyncFeedback(outcome)).toEqual({
        tone: "info",
        text: "已刷新内置技能列表。",
      });
    }
  });

  it("does not misclassify a missing-profile 404 as unsupported endpoint", async () => {
    const missingProfileErr = new HttpError({
      status: 404,
      method: "POST",
      path: "/api/skills/sync?profile=retired",
      rawBody: JSON.stringify({ detail: "Profile no longer exists." }),
    });
    expect(isSkillsSyncEndpointUnsupportedError(missingProfileErr)).toBe(false);

    transportMocks.postJSON.mockRejectedValueOnce(missingProfileErr);
    await expect(
      syncProfileSkillsWithDesktop({ profile: "retired", clearOptOut: false }),
    ).rejects.toThrow();

    expect(formatBundledSkillsSyncError(missingProfileErr, false)).toEqual({
      tone: "error",
      text: "找不到当前档案，请刷新档案列表后重试。",
    });
  });

  it("formats 409 lock conflicts and survives older Desktop shell lacking curated seed IPC", async () => {
    const busyErr = new HttpError({
      status: 409,
      method: "POST",
      path: "/api/skills/sync?profile=researcher",
      rawBody: JSON.stringify({ detail: "Another skill installation is in progress." }),
    });
    expect(formatBundledSkillsSyncError(busyErr, true)).toEqual({
      tone: "error",
      text: "当前档案正在安装其他技能，请稍后再试。",
    });

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      profile: "default",
      copied: [],
      updated: [],
      skipped: 10,
      opt_out_bundled_skills: false,
    });
    window.hermesDesktop = {
      seedProfileCuratedSkills: vi.fn(async () => {
        throw new Error("Command seed_profile_curated_skills not found");
      }),
    } as unknown as Window["hermesDesktop"];

    const outcome = await syncProfileSkillsWithDesktop({
      profile: "default",
      clearOptOut: false,
    });
    warnSpy.mockRestore();

    expect(outcome.curatedSkipped).toBe(true);
    expect(formatBundledSkillsSyncFeedback(outcome)).toEqual({
      tone: "success",
      text: "内置技能已是最新。",
    });
  });
});
