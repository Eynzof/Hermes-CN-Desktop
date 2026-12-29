// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillContentResponse, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import { invalidateAttachedSessions } from "@/lib/session-map";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  dataUpdatedAt: 1000,
  isError: false,
  error: null as Error | null,
  markdownByKey: {} as Record<string, SkillContentResponse | null>,
  freshContentByKey: {} as Record<string, SkillContentResponse | Error | null>,
  mgmtProfile: null as string | null,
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
    isFetching: false,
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

beforeEach(() => {
  state.dataUpdatedAt = 1000;
  state.refetch.mockResolvedValue(undefined);
  state.fetchSkillContentFresh.mockImplementation(async (name: string, profile: string) => {
    const key = `${profile}::${name}`;
    const hit =
      state.freshContentByKey[key] ??
      state.freshContentByKey[name] ??
      state.markdownByKey[key] ??
      state.markdownByKey[name];
    if (hit instanceof Error) throw hit;
    if (!hit) throw new Error(`HTTP 404: {"detail":"Skill '${name}' not found."}`);
    return hit;
  });
});

afterEach(() => {
  cleanup();
  state.skills = [];
  state.dataUpdatedAt = 1000;
  state.isError = false;
  state.error = null;
  state.markdownByKey = {};
  state.freshContentByKey = {};
  state.mgmtProfile = null;
  state.refetch.mockReset();
  state.lockMutateAsync.mockReset();
  state.updateContentMutateAsync.mockReset();
  state.copyMutateAsync.mockReset();
  state.fetchSkillContentFresh.mockReset();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
  delete window.__HERMES_RUNTIME__;
});

describe("Wave 2C-UI Astra R2 edge-case hardening", () => {
  it("[P0] blocks lock using captured editing path when list and fresh GET both drift to another directory, and fails closed on 405 verify GET", async () => {
    state.skills = [
      {
        name: "shared-name",
        description: "Skill A",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/dir-a",
        skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
      },
    ];
    state.markdownByKey["shared-name"] = {
      name: "shared-name",
      content: "---\nname: shared-name\ndescription: A.\n---\n# A\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    // Both list AND GET /api/skills/content now point to dir-b (list & fresh agree with each other,
    // but disagree with the captured editing path dir-a!).
    state.skills = [
      {
        name: "shared-name",
        description: "Skill B",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/mnt/ext/dir-b",
        skill_file: "/mnt/ext/dir-b/SKILL.md",
      },
    ];
    state.markdownByKey["shared-name"] = {
      name: "shared-name",
      content: "---\nname: shared-name\ndescription: B.\n---\n# B\n",
      path: "/mnt/ext/dir-b/SKILL.md",
    };
    rerenderLive(1);

    // Clicking Lock MUST be blocked with 0 PUT /api/skills/lock!
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => {
      expect(state.refetch).toHaveBeenCalled();
    });
    expect(state.lockMutateAsync).not.toHaveBeenCalled();

    // Separate test: fresh verify GET returns HTTP 405 -> MUST fail-closed (0 PUT /api/skills/lock!)
    cleanup();
    state.refetch.mockReset();
    state.skills = [
      {
        name: "verify-405",
        description: "Verify 405",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/verify-405",
        skill_file: "/home/u/.hermes/skills/verify-405/SKILL.md",
      },
    ];
    state.markdownByKey["verify-405"] = {
      name: "verify-405",
      content: "---\nname: verify-405\ndescription: ok.\n---\n# ok\n",
      path: "/home/u/.hermes/skills/verify-405/SKILL.md",
    };
    state.freshContentByKey["verify-405"] = new Error("HTTP 405: Method Not Allowed");

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("拦截");
    });
    expect(state.lockMutateAsync).not.toHaveBeenCalled();
  });

  it("[P1-1] disables Save button AND Ctrl/Cmd+S during list refetch error and after save 404 until refresh succeeds", async () => {
    state.skills = [
      { name: "my-agent", description: "Agent", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["my-agent"] = {
      name: "my-agent",
      content: "---\nname: my-agent\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/my-agent/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const textarea = screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: "---\nname: my-agent\ndescription: v2.\n---\n# v2\n" },
    });

    // 1. Cached list refetch error -> Save button disabled AND Cmd+S blocked!
    state.isError = true;
    state.error = new Error("HTTP 502: Bad Gateway");
    rerenderLive(1);

    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(textarea, { key: "s", metaKey: true });
    expect(state.updateContentMutateAsync).not.toHaveBeenCalled();

    // Recover from refetch error
    state.isError = false;
    state.error = null;
    state.dataUpdatedAt = 2000;
    rerenderLive(2);
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(false);

    // 2. Save returns 404 -> Save button & Ctrl+S MUST become disabled until list refresh advances dataUpdatedAt!
    state.updateContentMutateAsync.mockRejectedValueOnce(
      new Error('HTTP 404: {"detail":"Skill \'my-agent\' not found."}'),
    );
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已不存在");
    });
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(textarea, { key: "s", ctrlKey: true });
    expect(state.updateContentMutateAsync).toHaveBeenCalledTimes(1);

    // Fresh list refresh confirms skill exists again -> Save re-enabled!
    state.dataUpdatedAt = 3000;
    rerenderLive(3);
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("[P1-2] ignores late copy completion after dialog is closed so it never clears a new dirty draft", async () => {
    state.skills = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "my-agent", description: "Agent", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["my-agent"] = {
      name: "my-agent",
      content: "---\nname: my-agent\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/my-agent/SKILL.md",
    };

    let resolveCopy!: (v: unknown) => void;
    state.copyMutateAsync.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCopy = resolve;
        }),
    );

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /复制内置技能/ }));
    fireEvent.click(screen.getByRole("button", { name: "创建副本" }));
    await waitFor(() => expect(state.copyMutateAsync).toHaveBeenCalledTimes(1));

    // Close dialog while copy is still in flight, then open editor on my-agent and make dirty edits
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    const draft = "---\nname: my-agent\ndescription: Precious new draft.\n---\n# Keep\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    // Late copy finishes -> MUST NOT wipe my-agent's dirty draft or switch away!
    state.skills = [
      ...state.skills,
      { name: "maps-custom", description: "Maps", category: "productivity", enabled: true, provenance: "agent" },
    ];
    resolveCopy({ success: true });
    await waitFor(() => expect(state.copyMutateAsync).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
  });

  it("[P1-3] preserves parked draft across WebSocket reconnects (invalidateAttachedSessions) during external profile switch", async () => {
    state.skills = [
      { name: "my-agent", description: "Agent", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.markdownByKey["default::my-agent"] = {
      name: "my-agent",
      content: "---\nname: my-agent\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/my-agent/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draft = "---\nname: my-agent\ndescription: Survives WS reconnect.\n---\n# Keep\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    // Switch externally to work AND trigger WS reconnect before returning to default
    state.mgmtProfile = "work";
    rerenderLive(1);
    invalidateAttachedSessions();

    state.mgmtProfile = null;
    rerenderLive(2);
    await waitFor(() => {
      expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
    });
  });

  it("[P1-5] preserves dirty draft across editable->bundled->editable flicker AND surfaces disk-modified warning after parked draft restore", async () => {
    state.skills = [
      {
        name: "flip-skill",
        description: "Editable",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/flip-skill",
        skill_file: "/tmp/.hermes/skills/flip-skill/SKILL.md",
      },
    ];
    state.markdownByKey["default::flip-skill"] = {
      name: "flip-skill",
      content: "---\nname: flip-skill\ndescription: v1.\n---\n# v1\n",
      path: "/tmp/.hermes/skills/flip-skill/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draft = "---\nname: flip-skill\ndescription: Dirty draft.\n---\n# Dirty\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    // 1. Transient editable -> bundled -> editable flicker MUST keep draft mounted and intact!
    state.skills = [{ ...state.skills[0]!, provenance: "bundled" }];
    rerenderLive(1);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);

    state.skills = [{ ...state.skills[0]!, provenance: "agent" }];
    rerenderLive(2);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(false);

    // 2. Park via external profile switch, update disk at SAME path, switch back -> MUST show overwrite warning!
    state.mgmtProfile = "work";
    rerenderLive(3);

    state.markdownByKey["default::flip-skill"] = {
      name: "flip-skill",
      content: "---\nname: flip-skill\ndescription: Disk updated externally.\n---\n# Disk v2\n",
      path: "/tmp/.hermes/skills/flip-skill/SKILL.md",
    };
    state.mgmtProfile = null;
    rerenderLive(4);

    await waitFor(() => {
      expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
      expect(screen.getByText(/磁盘上的 SKILL\.md 在编辑期间已更新/)).toBeTruthy();
    });
  });

  it("[P2-1] triggers one deduplicated list refetch when initial path conflict is detected", async () => {
    state.skills = [
      {
        name: "conflict-skill",
        description: "Local",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/home/u/.hermes/skills/local-dir",
        skill_file: "/home/u/.hermes/skills/local-dir/SKILL.md",
      },
    ];
    state.markdownByKey["conflict-skill"] = {
      name: "conflict-skill",
      content: "---\nname: other\ndescription: External.\n---\n# External\n",
      path: "/mnt/ext/conflict-skill/SKILL.md",
    };

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    await waitFor(() => {
      expect(state.refetch).toHaveBeenCalledTimes(1);
    });

    // Re-rendering with same conflict signature must NOT spam refetch
    rerenderLive(1);
    rerenderLive(2);
    expect(state.refetch).toHaveBeenCalledTimes(1);
  });
});
