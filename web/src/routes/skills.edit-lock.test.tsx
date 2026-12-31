// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillContentResponse, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  markdownByKey: {} as Record<string, SkillContentResponse | null>,
  mgmtProfile: null as string | null,
  refetch: vi.fn(),
  lockMutateAsync: vi.fn(),
  updateContentMutateAsync: vi.fn(),
  copyMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
    dataUpdatedAt: 1000,
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: state.refetch,
  }),
  useToggleSkill: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    reset: vi.fn(),
  }),
  useLockSkill: () => ({
    mutateAsync: state.lockMutateAsync,
    isPending: false,
    reset: vi.fn(),
  }),
  useUpdateSkillContent: () => ({
    mutateAsync: state.updateContentMutateAsync,
    isPending: false,
    reset: vi.fn(),
  }),
  useBundledSkills: () => ({ data: null }),
  useSwitchBundledSkills: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useCopyBuiltinSkill: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutateAsync: state.copyMutateAsync,
    reset: vi.fn(),
  }),
  useDeleteSkill: () => ({ mutateAsync: vi.fn(), isPending: false }),
  fetchSkillsFresh: vi.fn(async () => state.skills),
  fetchSkillContentFresh: vi.fn(async (name: string, profile: string) => {
    const key = `${profile}::${name}`;
    return state.markdownByKey[key] ?? state.markdownByKey[name] ?? { name, content: "", path: "" };
  }),
  useOfficialOfflineSkills: () => ({
    data: { supported: true, skills: [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useInstallOfficialSkill: () => ({ mutateAsync: vi.fn() }),
  useSkillMarkdown: (name: string | null | undefined, profileOverride?: string | null) => {
    const profile = profileOverride || "default";
    const key = `${profile}::${name ?? ""}`;
    const data = state.markdownByKey[key] ?? (name ? state.markdownByKey[name] ?? null : null);
    return {
      data,
      isLoading: false,
      isError: false,
      isFetching: false,
      refetch: vi.fn(),
    };
  },
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useManagementProfile: () => state.mgmtProfile,
  useProfiles: () => ({
    data: [
      { name: "default", path: "/tmp/hermes-default" },
      { name: "work", path: "/tmp/hermes-work" },
    ],
    isSuccess: true,
  }),
  useSetManagementProfile: () => (next: string | null) => {
    state.mgmtProfile = next;
  },
}));

import { SkillsRoute } from "./skills";

function renderSkills(initialUrl = "/skills") {
  function Harness({ tick = 0 }: { tick?: number }) {
    return (
      <MemoryRouter initialEntries={[initialUrl]}>
        <div data-tick={tick}>
          <ConfirmProvider>
            <SkillsRoute />
          </ConfirmProvider>
        </div>
      </MemoryRouter>
    );
  }
  const view = render(<Harness tick={0} />);
  return {
    ...view,
    rerenderLive: (tick: number) => view.rerender(<Harness tick={tick} />),
  };
}

const VALID_SKILL_MD =
  "---\nname: my-agent\ndescription: Custom workflow skill.\n---\n\n# My Agent\n\nFollow these steps.\n";

beforeEach(() => {
  state.refetch.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  state.skills = [];
  state.markdownByKey = {};
  state.mgmtProfile = null;
  state.refetch.mockReset();
  state.lockMutateAsync.mockReset();
  state.updateContentMutateAsync.mockReset();
  state.copyMutateAsync.mockReset();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
});

describe("SkillsRoute in-page SKILL.md editor & anti-agent-overwrite lock", () => {
  it("keeps read-only builtin skills non-editable and offers copy-to-my-skills guidance instead", async () => {
    state.skills = [
      { name: "maps", description: "Maps skill", category: "productivity", enabled: true, provenance: "bundled" },
      {
        name: "hermes-agent",
        description: "Core self guide",
        category: "autonomous-ai-agents",
        enabled: true,
        provenance: "bundled",
        required: true,
      },
    ];
    state.markdownByKey["maps"] = {
      name: "maps",
      content: "---\nname: maps\ndescription: Maps.\n---\n# Maps\n",
      path: "/tmp/.hermes/skills/maps/SKILL.md",
    };

    renderSkills();

    expect(screen.queryByRole("button", { name: /编辑 SKILL\.md/ })).toBeNull();
    const copyGuides = screen.getAllByRole("button", { name: /复制为我的技能/ });
    expect(copyGuides.length).toBeGreaterThanOrEqual(1);

    fireEvent.click(copyGuides[0]!);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("复制内置技能");
    expect((screen.getByLabelText("副本 ID") as HTMLInputElement).value).toBe("maps-custom");
  });

  it("edits a user skill (including when agent-locked), supports Cmd+S save, prevents double-submit, and returns to read mode", async () => {
    state.skills = [
      {
        name: "my-agent",
        description: "Custom workflow skill.",
        category: "devops",
        enabled: true,
        provenance: "agent",
        locked: true,
      },
    ];
    state.markdownByKey["my-agent"] = {
      name: "my-agent",
      content: VALID_SKILL_MD,
      path: "/tmp/.hermes/skills/devops/my-agent/SKILL.md",
    };

    let resolveSave!: (v: unknown) => void;
    state.updateContentMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSave = resolve;
        }),
    );

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // Locked user skill is STILL manually editable!
    const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ });
    fireEvent.click(editBtn);

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    expect(textarea.value).toBe(VALID_SKILL_MD);

    const updated = "---\nname: my-agent\ndescription: Improved workflow.\n---\n\n# My Agent\n\nNew step.\n";
    fireEvent.change(textarea, { target: { value: updated } });
    expect(screen.getByText("未保存修改")).toBeTruthy();

    // Trigger Cmd+S twice rapidly -> only 1 PUT fires, save button stays disabled while saving
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    fireEvent.keyDown(textarea, { key: "s", metaKey: true });
    fireEvent.keyDown(textarea, { key: "s", metaKey: true });
    platform.mockRestore();

    await waitFor(() => {
      expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1);
    });
    expect(state.updateContentMutateAsync).toHaveBeenCalledWith({
      name: "my-agent",
      content: updated,
      profile: "default",
    });
    expect(textarea.disabled).toBe(true);

    // Resolve save -> exits edit mode cleanly and updates feedback
    state.markdownByKey["my-agent"] = {
      name: "my-agent",
      content: updated,
      path: "/tmp/.hermes/skills/devops/my-agent/SKILL.md",
    };
    resolveSave({ success: true, message: "Skill 'my-agent' updated (full rewrite)." });

    await waitFor(() => {
      expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull();
    });
    expect(screen.getByRole("button", { name: /编辑 SKILL\.md/ })).toBeTruthy();
  });

  it("shows gentle validation hints for empty content and missing YAML frontmatter, and surfaces 400/404/500 server errors without losing draft", async () => {
    state.skills = [
      { name: "my-agent", description: "Custom skill", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["my-agent"] = {
      name: "my-agent",
      content: VALID_SKILL_MD,
      path: "/tmp/.hermes/skills/my-agent/SKILL.md",
    };
    state.updateContentMutateAsync
      .mockRejectedValueOnce(new Error('HTTP 400: {"detail":"Frontmatter must include \'description\' field."}'))
      .mockRejectedValueOnce(new Error('HTTP 500: {"detail":"disk write failed"}'))
      .mockRejectedValueOnce(new Error('HTTP 404: {"detail":"Skill \'my-agent\' not found."}'));

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;

    // Empty content -> gentle hint + blocks network request
    fireEvent.change(textarea, { target: { value: "   " } });
    expect(screen.getByText(/内容不能为空/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    expect(state.updateContentMutateAsync).not.toHaveBeenCalled();

    // Missing frontmatter -> gentle warning, server 400 surfaced while keeping draft
    fireEvent.change(textarea, { target: { value: "# Just markdown without frontmatter" } });
    expect(screen.getByText(/YAML frontmatter/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Frontmatter must include 'description' field.");
    });
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(
      "# Just markdown without frontmatter",
    );

    // Server 500 error surfaced cleanly
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("disk write failed");
    });

    // Server 404 missing skill triggers list refetch, disables save until refreshed, and keeps draft visible
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已不存在");
    });
    expect(state.refetch).toHaveBeenCalled();
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("prompts confirmation before discarding dirty draft when switching skills or tabs", async () => {
    const windowConfirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      state.skills = [
        { name: "maps", description: "Bundled", category: "productivity", enabled: true, provenance: "bundled" },
        { name: "skill-a", description: "Skill A", category: "devops", enabled: true, provenance: "agent" },
        { name: "skill-b", description: "Skill B", category: "devops", enabled: true, provenance: "external" },
      ];
      state.markdownByKey["skill-a"] = {
        name: "skill-a",
        content: "---\nname: skill-a\ndescription: A.\n---\n# A\n",
        path: "/tmp/.hermes/skills/skill-a/SKILL.md",
      };
      state.markdownByKey["skill-b"] = {
        name: "skill-b",
        content: "---\nname: skill-b\ndescription: B.\n---\n# B\n",
        path: "/tmp/external/skill-b/SKILL.md",
      };

      renderSkills();
      fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
      fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

      const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "---\nname: skill-a\ndescription: Unsaved.\n---\n# Draft\n" } });

      // Attempt to switch to skill-b -> intercepted by ConfirmDialog
      fireEvent.click(screen.getByText("skill-b"));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("未保存");
      expect(windowConfirmSpy).not.toHaveBeenCalled();

      // Cancel discard -> still editing skill-a with draft intact
      fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toContain("Unsaved.");

      // Attempt to switch Tab -> intercepted again; confirm discard -> switches tab cleanly
      fireEvent.click(screen.getByRole("tab", { name: /内置技能/ }));
      await screen.findByRole("dialog");
      fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));

      await waitFor(() => {
        expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull();
        expect(screen.getByRole("heading", { level: 1, name: "地图" })).toBeTruthy();
      });
    } finally {
      windowConfirmSpy.mockRestore();
    }
  });

  it("distinguishes agent-overwrite lock from required system lock, prevents double-clicks, and degrades gracefully on older Core 404/405", async () => {
    state.skills = [
      {
        name: "hermes-agent",
        description: "Core required",
        category: "autonomous-ai-agents",
        enabled: true,
        provenance: "bundled",
        required: true,
        locked: false,
      },
      {
        name: "my-agent",
        description: "User skill",
        category: "devops",
        enabled: true,
        provenance: "agent",
        locked: false,
      },
      {
        name: "locked-agent",
        description: "Already locked user skill",
        category: "devops",
        enabled: true,
        provenance: "agent",
        locked: true,
      },
    ];

    let resolveLock!: (v: unknown) => void;
    state.lockMutateAsync
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLock = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("HTTP 405: Method Not Allowed"));

    renderSkills();

    // Built-in required skill shows "系统必选" badge, NOT "防改写"
    expect(screen.getAllByText("系统必选").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId("skill-row-locked-hermes-agent")).toBeNull();

    // Switch to My Skills
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // locked-agent shows distinct "防改写" row badge
    expect(screen.getByTestId("skill-row-locked-locked-agent").textContent).toContain("防改写");

    // Click "锁定防改写" on my-agent -> pending disables repeat click
    const lockBtn = screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement;
    fireEvent.click(lockBtn);
    const pendingBtn = (await screen.findByRole("button", { name: /锁定中/ })) as HTMLButtonElement;
    expect(pendingBtn.disabled).toBe(true);
    fireEvent.click(pendingBtn);
    expect(state.lockMutateAsync).toHaveBeenCalledTimes(1);
    expect(state.lockMutateAsync).toHaveBeenCalledWith({
      name: "my-agent",
      locked: true,
      profile: "default",
    });

    resolveLock({ ok: true, name: "my-agent", locked: true });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /锁定中/ })).toBeNull();
    });

    // Click locked-agent -> shows "防改写已锁" pill & clear explanation + "解除锁定" button
    fireEvent.click(screen.getByText("locked-agent"));
    expect(screen.getByText("防改写已锁")).toBeTruthy();
    expect(screen.getByText(/助手不会自动修改此技能/)).toBeTruthy();

    // Older Core 405 -> degrades gracefully with clear notice and disabled lock button
    fireEvent.click(screen.getByRole("button", { name: /解除锁定/ }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("不支持防改写锁定");
    });
    const unsupportedBtn = screen.getByRole("button", { name: /防改写锁不可用/ }) as HTMLButtonElement;
    expect(unsupportedBtn.disabled).toBe(true);
  });

  it("isolates lock pending state and errors across management profiles", async () => {
    state.skills = [
      { name: "shared-skill", description: "Same name", category: "devops", enabled: true, provenance: "agent", locked: false },
    ];

    let rejectDefaultLock!: (err: Error) => void;
    state.lockMutateAsync.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectDefaultLock = reject;
        }),
    );

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // Trigger lock on default profile
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await screen.findByRole("button", { name: /锁定中/ });

    // Switch management scope to "work" -> work's same-name skill MUST NOT be pending/disabled!
    state.mgmtProfile = "work";
    rerenderLive(1);
    const workLockBtn = screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement;
    expect(workLockBtn.disabled).toBe(false);

    // Reject default profile's lock while viewing "work" -> error MUST NOT bleed into "work"!
    rejectDefaultLock(new Error('HTTP 500: {"detail":"default usage.json damaged"}'));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });

    // Switch back to "default" -> default's scoped error is shown cleanly
    state.mgmtProfile = null;
    rerenderLive(2);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("default usage.json damaged");
    });
  });

  it("resets editor cleanly on profile switch and ignores stale in-flight save completion from previous profile", async () => {
    state.skills = [
      { name: "shared-skill", description: "Shared", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["default::shared-skill"] = {
      name: "shared-skill",
      content: "---\nname: shared-skill\ndescription: Default v1.\n---\n# Default\n",
      path: "/tmp/.hermes/skills/shared-skill/SKILL.md",
    };
    state.markdownByKey["work::shared-skill"] = {
      name: "shared-skill",
      content: "---\nname: shared-skill\ndescription: Work v1.\n---\n# Work\n",
      path: "/tmp/.hermes/profiles/work/skills/shared-skill/SKILL.md",
    };

    let resolveDefaultSave!: (v: unknown) => void;
    state.updateContentMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDefaultSave = resolve;
        }),
    );

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "---\nname: shared-skill\ndescription: Default v2.\n---\n# Default v2\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1));

    // Switch management scope to "work" while default save is in flight
    state.mgmtProfile = "work";
    rerenderLive(1);

    // Editor exits cleanly on scope switch; late resolution from default must NOT post default's banner into work!
    expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull();
    resolveDefaultSave({ success: true });
    await waitFor(() => {
      expect(screen.queryByText(/已保存/)).toBeNull();
    });
  });

  it("degrades gracefully on older Core returning 404 Not Found for PUT /api/skills/lock", async () => {
    state.skills = [
      { name: "ext-skill", description: "External", category: "devops", enabled: true, provenance: "external" },
    ];
    state.lockMutateAsync.mockRejectedValueOnce(new Error('HTTP 404: {"detail":"Not Found"}'));

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("不支持防改写锁定");
    });
    expect((screen.getByRole("button", { name: /防改写锁不可用/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("intercepts sidebar ?tab= navigation with dirty discard guard and reverts URL on cancel", async () => {
    const { CapabilitySidebar } = await import("@/components/app-shell/capability-sidebar");
    state.skills = [
      { name: "maps", description: "Bundled", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "skill-a", description: "Skill A", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["skill-a"] = {
      name: "skill-a",
      content: "---\nname: skill-a\ndescription: A.\n---\n# A\n",
      path: "/tmp/.hermes/skills/skill-a/SKILL.md",
    };

    render(
      <MemoryRouter initialEntries={["/skills?tab=user"]}>
        <CapabilitySidebar />
        <ConfirmProvider>
          <SkillsRoute />
        </ConfirmProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "---\nname: skill-a\ndescription: Dirty.\n---\n# Draft\n" } });

    // Click left sidebar L3 link for 内置技能 while dirty -> must intercept with ConfirmDialog
    fireEvent.click(screen.getByRole("link", { name: "内置技能" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("未保存");

    // Cancel -> stays on 我的技能 with draft intact and left sidebar highlights 我的技能 again
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("link", { name: "我的技能" }).getAttribute("data-active")).toBe("true");
    });
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toContain("Dirty.");

    // Click left sidebar L3 link again and confirm discard -> switches cleanly to 内置技能
    fireEvent.click(screen.getByRole("link", { name: "内置技能" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => {
      expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull();
      expect(screen.getByRole("link", { name: "内置技能" }).getAttribute("data-active")).toBe("true");
      expect(screen.getByRole("tab", { name: /内置技能/ }).getAttribute("aria-selected")).toBe("true");
    });
  });
});
