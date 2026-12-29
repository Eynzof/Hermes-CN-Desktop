// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillContentResponse, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";

const state = vi.hoisted(() => ({
  activeProfile: "default",
  mgmtProfile: null as string | null,
  skills: [] as SkillInfo[],
  dataUpdatedAt: 1000,
  isFetching: false,
  isError: false,
  error: null as Error | null,
  markdownByKey: {} as Record<string, SkillContentResponse | null>,
  refetch: vi.fn(),
  lockMutateAsync: vi.fn(),
  updateContentMutateAsync: vi.fn(),
  copyMutateAsync: vi.fn(),
  fetchSkillContentFresh: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
    dataUpdatedAt: state.dataUpdatedAt,
    error: state.error,
    isError: state.isError,
    isFetching: state.isFetching,
    isLoading: false,
    refetch: state.refetch,
  }),
  useToggleSkill: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useLockSkill: () => ({ mutateAsync: state.lockMutateAsync, isPending: false, reset: vi.fn() }),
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
  fetchSkillContentFresh: (...args: unknown[]) => state.fetchSkillContentFresh(...args),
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
    const profile = profileOverride || state.activeProfile;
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
  useActiveProfileName: () => state.activeProfile,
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

beforeEach(() => {
  state.activeProfile = "default";
  state.mgmtProfile = null;
  state.dataUpdatedAt = 1000;
  state.isFetching = false;
  state.isError = false;
  state.error = null;
  state.refetch.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  state.skills = [];
  state.markdownByKey = {};
  state.refetch.mockReset();
  state.lockMutateAsync.mockReset();
  state.updateContentMutateAsync.mockReset();
  state.copyMutateAsync.mockReset();
  state.fetchSkillContentFresh.mockReset();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
  delete window.__HERMES_RUNTIME__;
});

describe("Wave 2C-UI Astra R3 final edge-case fixes", () => {
  it("[P0] re-verifies latest list path, error, and editability AFTER in-flight verify GET resolves before issuing save PUT", async () => {
    state.skills = [
      {
        name: "drift-skill",
        description: "Path A",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/dir-a",
        skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
      },
    ];
    state.markdownByKey["drift-skill"] = {
      name: "drift-skill",
      content: "---\nname: drift-skill\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    };

    let resolveVerifyGet!: (v: SkillContentResponse) => void;
    state.fetchSkillContentFresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVerifyGet = resolve;
        }),
    );

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draft = "---\nname: drift-skill\ndescription: v2.\n---\n# v2\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => expect(state.fetchSkillContentFresh).toHaveBeenCalledTimes(1));

    // While verify GET is hanging, list refreshes and repoints drift-skill to dir-b!
    state.skills = [
      {
        ...state.skills[0]!,
        source_path: "/mnt/ext/dir-b",
        skill_file: "/mnt/ext/dir-b/SKILL.md",
      },
    ];
    rerenderLive(1);

    // Old verify GET still returns dir-a -> MUST re-check latest list state and ABORT with 0 PUT!
    resolveVerifyGet({
      name: "drift-skill",
      content: "---\nname: drift-skill\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("路径不一致");
    });
    expect(state.updateContentMutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
  });

  it("[P0] re-verifies latest list path AFTER in-flight verify GET resolves before issuing lock PUT", async () => {
    state.skills = [
      {
        name: "lock-drift",
        description: "Path A",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/dir-a",
        skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
      },
    ];
    state.markdownByKey["lock-drift"] = {
      name: "lock-drift",
      content: "---\nname: lock-drift\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    };

    let resolveVerifyGet!: (v: SkillContentResponse) => void;
    state.fetchSkillContentFresh.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveVerifyGet = resolve;
        }),
    );

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));

    await waitFor(() => expect(state.fetchSkillContentFresh).toHaveBeenCalledTimes(1));

    // While verify GET is hanging, list refreshes pointing lock-drift to dir-b!
    state.skills = [
      {
        ...state.skills[0]!,
        source_path: "/mnt/ext/dir-b",
        skill_file: "/mnt/ext/dir-b/SKILL.md",
      },
    ];
    rerenderLive(1);

    // Old verify GET resolves with dir-a -> MUST re-check latest list row and ABORT with 0 PUT!
    resolveVerifyGet({
      name: "lock-drift",
      content: "---\nname: lock-drift\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("路径不一致");
    });
    expect(state.lockMutateAsync).not.toHaveBeenCalled();
  });

  it("[P1-1] persists 404 save lock across intervening refreshes, profile round-trips, and active fetches until a post-404 refresh completes", async () => {
    state.skills = [
      { name: "gone-skill", description: "Gone", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["default::gone-skill"] = {
      name: "gone-skill",
      content: "---\nname: gone-skill\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/gone-skill/SKILL.md",
    };
    state.fetchSkillContentFresh.mockResolvedValue(state.markdownByKey["default::gone-skill"]);

    let reject404!: (err: Error) => void;
    state.updateContentMutateAsync.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          reject404 = reject;
        }),
    );

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "---\nname: gone-skill\ndescription: v2.\n---\n# v2\n" },
    });

    // Click Save at dataUpdatedAt = 1000
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1));

    // Background refresh occurs BETWEEN click and receiving 404 (advances dataUpdatedAt to 2000!)
    state.dataUpdatedAt = 2000;
    rerenderLive(1);

    // Now 404 lands -> MUST record 2000 (not stale 1000!), keeping Save & Ctrl+S DISABLED!
    reject404(new Error('HTTP 404: {"detail":"Skill \'gone-skill\' not found."}'));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已不存在");
    });
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1);

    // Switch externally to work and back to default -> remount MUST NOT drop 404 lock!
    state.mgmtProfile = "work";
    rerenderLive(2);
    state.mgmtProfile = null;
    rerenderLive(3);

    await waitFor(() => {
      expect(screen.getByLabelText("编辑 SKILL.md 内容")).toBeTruthy();
    });
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText("编辑 SKILL.md 内容"), { key: "s", metaKey: true });
    expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1);

    // Refresh still fetching -> MUST remain disabled!
    state.isFetching = true;
    state.dataUpdatedAt = 3000;
    rerenderLive(4);
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);

    // Post-404 refresh completes cleanly with dataUpdatedAt = 3000 > 2000 -> unlocks!
    state.isFetching = false;
    rerenderLive(5);
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("[P2] ignores late copy completion when following activeProfile (scope=null) and activeProfile switches from default to work", async () => {
    state.activeProfile = "default";
    state.mgmtProfile = null;
    state.skills = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "work-other", description: "Work other", category: "devops", enabled: true, provenance: "agent" },
    ];

    let resolveCopy!: (v: unknown) => void;
    state.copyMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCopy = resolve;
        }),
    );

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /复制内置技能/ }));
    fireEvent.click(screen.getByRole("button", { name: "创建副本" }));
    await waitFor(() => expect(state.copyMutateAsync).toHaveBeenCalledTimes(1));

    // Switch activeProfile from "default" -> "work" while managementProfile remains null!
    state.activeProfile = "work";
    state.skills = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "work-other", description: "Work other", category: "devops", enabled: true, provenance: "agent" },
      { name: "maps-custom", description: "Work same-name copy", category: "devops", enabled: true, provenance: "agent" },
    ];
    rerenderLive(1);

    // Late copy from "default" resolves -> MUST NOT select work's maps-custom or show copy banner in work!
    resolveCopy({ success: true });
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.queryByText(/已创建 maps-custom/)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "work-other" })).toBeTruthy();
  });
});
