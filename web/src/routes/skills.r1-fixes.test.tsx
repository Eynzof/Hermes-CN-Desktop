// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillContentResponse, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  isError: false,
  error: null as Error | null,
  markdownByKey: {} as Record<string, SkillContentResponse | null>,
  freshContentByKey: {} as Record<string, SkillContentResponse | null>,
  mgmtProfile: null as string | null,
  refetch: vi.fn(),
  toggleMutateAsync: vi.fn(),
  lockMutateAsync: vi.fn(),
  updateContentMutateAsync: vi.fn(),
  copyMutateAsync: vi.fn(),
  fetchSkillContentFresh: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
    dataUpdatedAt: 1000,
    error: state.error,
    isError: state.isError,
    isFetching: false,
    isLoading: false,
    refetch: state.refetch,
  }),
  useToggleSkill: () => ({
    mutateAsync: state.toggleMutateAsync,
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

let navTo: ((url: string) => void) | null = null;
function NavBridge() {
  const navigate = useNavigate();
  navTo = (url: string) => navigate(url);
  return null;
}

function renderSkills(initialUrl = "/skills") {
  function Harness({ tick = 0 }: { tick?: number }) {
    return (
      <MemoryRouter initialEntries={[initialUrl]}>
        <NavBridge />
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
  state.refetch.mockResolvedValue(undefined);
  state.toggleMutateAsync.mockResolvedValue({ ok: true });
  state.fetchSkillContentFresh.mockImplementation(async (name: string, profile: string) => {
    const key = `${profile}::${name}`;
    const hit =
      state.freshContentByKey[key] ??
      state.freshContentByKey[name] ??
      state.markdownByKey[key] ??
      state.markdownByKey[name];
    if (!hit) throw new Error(`HTTP 404: {"detail":"Skill '${name}' not found."}`);
    return hit;
  });
});

afterEach(() => {
  cleanup();
  navTo = null;
  state.skills = [];
  state.isError = false;
  state.error = null;
  state.markdownByKey = {};
  state.freshContentByKey = {};
  state.mgmtProfile = null;
  state.refetch.mockReset();
  state.toggleMutateAsync.mockReset();
  state.lockMutateAsync.mockReset();
  state.updateContentMutateAsync.mockReset();
  state.copyMutateAsync.mockReset();
  state.fetchSkillContentFresh.mockReset();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
  delete window.__HERMES_RUNTIME__;
});

describe("Wave 2C-UI Astra R1 fixes (P0 + P1 + P2)", () => {
  it("[P0] blocks edit and lock when Core GET /api/skills/content resolves to a different directory than list skill_file/source_path", async () => {
    state.skills = [
      {
        name: "review-alpha",
        description: "Local skill in dir-a",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/dir-a",
        skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
      },
    ];
    // Core _find_skill("review-alpha") resolves mounted external dir instead of local dir-a!
    state.markdownByKey["review-alpha"] = {
      name: "review-alpha",
      content: "---\nname: other\ndescription: Mounted dir.\n---\n# External\n",
      path: "/mnt/external/review-alpha/SKILL.md",
    };

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // Path conflict banner shown; edit button must be disabled so wrong file cannot be opened
    expect(screen.getByText(/路径不一致/)).toBeTruthy();
    const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);

    // Attempting to lock MUST also be intercepted with 0 PUT /api/skills/lock calls and trigger refetch
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => {
      expect(state.refetch).toHaveBeenCalled();
    });
    expect(state.lockMutateAsync).not.toHaveBeenCalled();
  });

  it("[P0] blocks PUT /api/skills/content on TOCTOU path drift between opening editor and clicking Save", async () => {
    state.skills = [
      {
        name: "review-alpha",
        description: "Local skill",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/dir-a",
        skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
      },
    ];
    state.markdownByKey["review-alpha"] = {
      name: "review-alpha",
      content: "---\nname: review-alpha\ndescription: Local v1.\n---\n# Local\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    };
    // Between open and save, a shadowing external dir appears and GET /api/skills/content now resolves to it!
    state.freshContentByKey["review-alpha"] = {
      name: "review-alpha",
      content: "---\nname: other\ndescription: Shadow.\n---\n# Shadow\n",
      path: "/mnt/external/review-alpha/SKILL.md",
    };

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "---\nname: review-alpha\ndescription: Local v2.\n---\n# Local v2\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("路径不一致");
    });
    expect(state.updateContentMutateAsync).not.toHaveBeenCalled();
    expect(state.refetch).toHaveBeenCalled();
  });

  it("[P1-1] keeps dirty draft safe across search, filter, disable-under-enabled-filter, deep-link ?skill=, and external profile switch round-trip", async () => {
    state.skills = [
      { name: "maps", description: "Bundled", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "skill-a", description: "Skill A", category: "devops", enabled: true, provenance: "agent" },
      { name: "skill-b", description: "Skill B", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["default::skill-a"] = {
      name: "skill-a",
      content: "---\nname: skill-a\ndescription: A.\n---\n# A\n",
      path: "/tmp/.hermes/skills/skill-a/SKILL.md",
    };
    state.markdownByKey["default::skill-b"] = {
      name: "skill-b",
      content: "---\nname: skill-b\ndescription: B.\n---\n# B\n",
      path: "/tmp/.hermes/skills/skill-b/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draftText = "---\nname: skill-a\ndescription: Precious unsaved.\n---\n# Keep me\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draftText } });

    // 1. Typing in search box (even matching nothing!) MUST NOT unmount dirty editor or lose draft
    fireEvent.change(screen.getByPlaceholderText("搜索我的技能…"), { target: { value: "zzz-nomatch" } });
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draftText);

    // Clear search and switch filter to "已启用", then disable skill-a -> MUST NOT unmount dirty editor!
    fireEvent.change(screen.getByPlaceholderText("搜索我的技能…"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /已启用/ }));
    state.skills = state.skills.map((s) => (s.name === "skill-a" ? { ...s, enabled: false } : s));
    rerenderLive(1);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draftText);

    // 2. Clicking "复制内置技能" while dirty -> intercepts with confirmation; cancelling keeps draft intact!
    fireEvent.click(screen.getByRole("button", { name: /复制内置技能/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draftText);

    // 3. Deep-link ?skill=skill-b while dirty -> intercepts with confirmation; cancelling keeps draft intact!
    navTo?.("/skills?skill=skill-b");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("未保存");
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draftText);

    // 4. External profile switch: default -> work -> default MUST park and restore dirty draft!
    state.mgmtProfile = "work";
    rerenderLive(2);
    expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull();

    state.mgmtProfile = null;
    rerenderLive(3);
    await waitFor(() => {
      expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draftText);
    });
  });

  it("[P1-2] keeps dirty editor mounted for draft rescue on refetch error and when 404 removes the only user skill from list", async () => {
    state.skills = [
      { name: "only-user", description: "Only user skill", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["only-user"] = {
      name: "only-user",
      content: "---\nname: only-user\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/only-user/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const rescuedDraft = "---\nname: only-user\ndescription: Rescued draft.\n---\n# Important\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: rescuedDraft } });

    // Background refetch error while cached skills exist -> editor stays mounted + non-blocking alert shown!
    state.isError = true;
    state.error = new Error("HTTP 502: Bad Gateway");
    rerenderLive(1);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(rescuedDraft);
    expect(screen.getByRole("alert").textContent).toContain("刷新技能列表失败：服务暂时不可用，请稍后重试");
    expect(screen.getByRole("alert").textContent).not.toContain("HTTP 502");

    // Now refetch succeeds with empty user list (skill removed externally after 404) -> editor STILL stays mounted, save disabled!
    state.isError = false;
    state.error = null;
    state.skills = [];
    rerenderLive(2);

    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(rescuedDraft);
    const saveBtn = screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(screen.getByText(/已不在当前档案列表中/)).toBeTruthy();
  });

  it("[P1-3] prevents concurrent second PUT if user discards during in-flight save and re-opens the same skill", async () => {
    state.skills = [
      { name: "race-skill", description: "Race", category: "devops", enabled: true, provenance: "agent" },
      { name: "other-skill", description: "Other", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["race-skill"] = {
      name: "race-skill",
      content: "---\nname: race-skill\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/race-skill/SKILL.md",
    };
    state.markdownByKey["other-skill"] = {
      name: "other-skill",
      content: "---\nname: other-skill\ndescription: Other.\n---\n# Other\n",
      path: "/tmp/.hermes/skills/other-skill/SKILL.md",
    };

    let resolveFirstSave!: (v: unknown) => void;
    state.updateContentMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirstSave = resolve;
        }),
    );

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), {
      target: { value: "---\nname: race-skill\ndescription: v2.\n---\n# v2\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1));

    // Switch to other-skill while PUT #1 is still in flight (confirm discard), then return to race-skill
    fireEvent.click(screen.getByText("other-skill"));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "other-skill" })).toBeTruthy());

    // Return to race-skill and open editor -> Save MUST remain blocked while PUT #1 is still in flight!
    fireEvent.click(screen.getByText("race-skill"));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), {
      target: { value: "---\nname: race-skill\ndescription: v3.\n---\n# v3\n" },
    });
    fireEvent.keyDown(screen.getByLabelText("编辑 SKILL.md 内容"), { key: "s", metaKey: true });
    expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1);

    resolveFirstSave({ success: true });
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it("[P1-4 & P2-4] blocks invalid YAML 1.1 name (name: 123 / name: off) on Save and displays Unicode code-point count", () => {
    state.skills = [
      { name: "yaml-skill", description: "YAML check", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["yaml-skill"] = {
      name: "yaml-skill",
      content: "---\nname: yaml-skill\ndescription: Valid.\n---\n# Body\n",
      path: "/tmp/.hermes/skills/yaml-skill/SKILL.md",
    };

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "---\nname: off\ndescription: Valid.\n---\n# 😀\n" },
    });

    // Unicode code-point count: "---\nname: off\ndescription: Valid.\n---\n# 😀\n" is 42 code points (not 43 UTF-16 units)
    expect(screen.getByText("6 行 · 42 字符")).toBeTruthy();

    // Blocking validation prevents PUT
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    expect(state.updateContentMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId("skill-editor-validation").textContent).toContain("name");
  });

  it("[P2-1] handles Escape to cancel editing cleanly while respecting IME composition and in-flight saves", async () => {
    state.skills = [
      { name: "esc-skill", description: "Esc check", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["esc-skill"] = {
      name: "esc-skill",
      content: "---\nname: esc-skill\ndescription: Esc.\n---\n# Esc\n",
      path: "/tmp/.hermes/skills/esc-skill/SKILL.md",
    };

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // 1. Clean editor -> Escape exits immediately
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    const cleanTextarea = screen.getByLabelText("编辑 SKILL.md 内容");
    fireEvent.keyDown(cleanTextarea, { key: "Escape" });
    expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull();

    // 2. Dirty editor -> Escape ignored during IME composition, then triggers discard confirm dialog
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    const dirtyTextarea = screen.getByLabelText("编辑 SKILL.md 内容");
    fireEvent.change(dirtyTextarea, {
      target: { value: "---\nname: esc-skill\ndescription: Modified.\n---\n# Esc\n" },
    });
    const composingEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    Object.defineProperty(composingEsc, "isComposing", { value: true });
    dirtyTextarea.dispatchEvent(composingEsc);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("编辑 SKILL.md 内容")).toBeTruthy();

    fireEvent.keyDown(dirtyTextarea, { key: "Escape" });
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull());
  });

  it("[P2-2] isolates skill lock errors per (profile, skillName) and scopes 405 unsupported state to current Core connection", async () => {
    window.__HERMES_RUNTIME__ = {
      connectionMode: "local",
      apiBaseUrl: "http://127.0.0.1:9120",
      kernelVersion: "1.0.3-cn.15",
    };
    state.skills = [
      { name: "skill-a", description: "A", category: "devops", enabled: true, provenance: "agent", locked: false },
      { name: "skill-b", description: "B", category: "devops", enabled: true, provenance: "agent", locked: false },
    ];
    state.lockMutateAsync
      .mockRejectedValueOnce(new Error('HTTP 500: {"detail":"skill-a write failed"}'))
      .mockRejectedValueOnce(new Error("HTTP 405: Method Not Allowed"))
      .mockResolvedValueOnce({ ok: true, name: "skill-b", locked: true });

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // Skill A fails with 500 -> error shown on Skill A
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("skill-a write failed");
    });

    // Switch to Skill B -> Skill A's error MUST NOT bleed into Skill B's detail!
    fireEvent.click(screen.getByText("skill-b"));
    expect(screen.queryByRole("alert")).toBeNull();

    // Skill B hits 405 on older Core -> marked unsupported for connection cn.15
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /防改写锁不可用/ }) as HTMLButtonElement).disabled).toBe(true);
    });

    // Switch to newer Core connection -> unsupported state MUST reset automatically!
    window.__HERMES_RUNTIME__ = {
      connectionMode: "remote",
      apiBaseUrl: "https://new-core.example.com",
      kernelVersion: "1.0.3-cn.16",
    };
    rerenderLive(1);
    const reEnabledBtn = screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement;
    expect(reEnabledBtn.disabled).toBe(false);
    fireEvent.click(reEnabledBtn);
    await waitFor(() => expect(state.lockMutateAsync).toHaveBeenCalledTimes(3));
  });

  it("[P2-3] avoids contradicting read-only built-in/required skills when locked", () => {
    state.skills = [
      {
        name: "maps",
        description: "Bundled maps",
        category: "productivity",
        enabled: true,
        provenance: "bundled",
        locked: true,
      },
    ];

    renderSkills();

    expect(screen.getByText(/内置技能默认只读，锁定后助手不会自动修改/)).toBeTruthy();
    expect(screen.queryByText(/仍允许你手动编辑/)).toBeNull();
  });
});
