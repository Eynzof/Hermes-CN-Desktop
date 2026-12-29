// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  dataUpdatedAt: 1000,
  mgmtProfile: null as string | null,
  deleteMutateAsync: vi.fn(),
  fetchSkillsFresh: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
    dataUpdatedAt: state.dataUpdatedAt,
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
    refetch: state.refetch,
  }),
  fetchSkillsFresh: (...args: unknown[]) => state.fetchSkillsFresh(...args),
  fetchSkillContentFresh: vi.fn(async () => ({ name: "", content: "", path: "" })),
  useToggleSkill: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
    reset: vi.fn(),
  }),
  useLockSkill: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useUpdateSkillContent: () => ({ mutateAsync: vi.fn(), isPending: false, reset: vi.fn() }),
  useBundledSkills: () => ({ data: null }),
  useSwitchBundledSkills: () => ({ mutate: vi.fn(), isPending: false, error: null }),
  useCopyBuiltinSkill: () => ({
    error: null,
    isError: false,
    isPending: false,
    mutateAsync: vi.fn(),
    reset: vi.fn(),
  }),
  useDeleteSkill: () => ({
    mutateAsync: state.deleteMutateAsync,
    isPending: false,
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
  useSkillMarkdown: () => ({ data: null, isLoading: false, isError: false, isFetching: false }),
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
  state.fetchSkillsFresh.mockImplementation(async () => state.skills);
});

afterEach(() => {
  cleanup();
  state.skills = [];
  state.dataUpdatedAt = 1000;
  state.mgmtProfile = null;
  state.deleteMutateAsync.mockReset();
  state.fetchSkillsFresh.mockReset();
  state.refetch.mockReset();
});

describe("SkillsRoute safe deletion (Core P-215 DELETE /api/skills)", () => {
  it("shows delete action ONLY for removable agent/hub skills and hides it for bundled/required/external/locked/pinned", () => {
    state.skills = [
      { name: "maps", description: "Bundled", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "my-agent", description: "User agent skill", category: "devops", enabled: true, provenance: "agent" },
      { name: "my-hub", description: "Official hub skill", category: "devops", enabled: true, provenance: "hub" },
      { name: "ext-mount", description: "External dir", category: "devops", enabled: true, provenance: "external" },
      { name: "locked-skill", description: "Locked", category: "devops", enabled: true, provenance: "agent", locked: true },
      { name: "pinned-skill", description: "Pinned", category: "devops", enabled: true, provenance: "hub", pinned: true },
      { name: "req-skill", description: "Required", category: "devops", enabled: true, provenance: "agent", required: true },
    ];

    renderSkills();

    // Bundled tab -> NO delete button
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();

    // Switch to My Skills
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // my-agent (selected first) -> deletable
    expect(screen.getByRole("button", { name: /删除/ })).toBeTruthy();

    // my-hub -> deletable
    fireEvent.click(screen.getByText("my-hub"));
    expect(screen.getByRole("button", { name: /删除/ })).toBeTruthy();

    // ext-mount -> NOT deletable
    fireEvent.click(screen.getByText("ext-mount"));
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();

    // locked-skill -> NOT deletable
    fireEvent.click(screen.getByText("locked-skill"));
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();

    // pinned-skill -> NOT deletable
    fireEvent.click(screen.getByText("pinned-skill"));
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();

    // req-skill -> NOT deletable
    fireEvent.click(screen.getByText("req-skill"));
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();
  });

  it("confirms via useConfirm naming skill and target profile (never window.confirm) and deletes on confirm", async () => {
    const windowConfirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      state.mgmtProfile = "work";
      state.skills = [
        { name: "my-agent", description: "User agent skill", category: "devops", enabled: true, provenance: "agent" },
      ];
      state.deleteMutateAsync.mockResolvedValueOnce({
        ok: true,
        name: "my-agent",
        provenance: "agent",
        message: "Deleted",
      });

      renderSkills("/skills?profile=work");
      fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
      fireEvent.click(screen.getByRole("button", { name: /删除/ }));

      const dialog = await screen.findByRole("dialog");
      expect(dialog.textContent).toContain("my-agent");
      expect(dialog.textContent).toContain("work");
      expect(windowConfirmSpy).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

      await waitFor(() => {
        expect(state.deleteMutateAsync).toHaveBeenCalledWith({
          name: "my-agent",
          profile: "work",
        });
      });
    } finally {
      windowConfirmSpy.mockRestore();
    }
  });

  it("cancels deletion if target profile switches while confirmation dialog is open", async () => {
    state.mgmtProfile = "default";
    state.skills = [
      { name: "my-agent", description: "User agent skill", category: "devops", enabled: true, provenance: "agent" },
    ];

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /删除/ }));

    await screen.findByRole("dialog");

    // Profile switches mid-dialog!
    state.mgmtProfile = "work";
    rerenderLive(1);

    // User clicks confirm on the stale dialog -> MUST NOT fire DELETE!
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已取消删除");
    });
    expect(state.deleteMutateAsync).not.toHaveBeenCalled();
  });

  it("degrades gracefully on older Core returning 405 and on server 403/409 refusals", async () => {
    state.skills = [
      { name: "my-agent", description: "User agent skill", category: "devops", enabled: true, provenance: "agent" },
    ];
    state.deleteMutateAsync
      .mockRejectedValueOnce(new Error('HTTP 405: {"detail":"Method Not Allowed"}'))
      .mockRejectedValueOnce(new Error('HTTP 409: {"detail":"Skill is pinned and cannot be deleted."}'));

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // 405 older Core
    fireEvent.click(screen.getByRole("button", { name: /删除/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Core cn.17");
    });

    // 409 server refusal
    fireEvent.click(screen.getByRole("button", { name: /删除/ }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Skill is pinned and cannot be deleted.");
    });
  });

  it("blocks deletion for whitespace-padded names ('dash ') and mismatched slash names ('user/legacy') with explanation (P0-1)", () => {
    state.skills = [
      {
        name: "dash ",
        description: "Trailing space skill",
        category: "custom",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/custom/first",
      },
      {
        name: "dash",
        description: "Clean sibling",
        category: "custom",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/custom/other",
      },
      {
        name: "user/legacy",
        description: "Mismatched slash name",
        category: "custom",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/custom/pretty",
      },
      {
        name: "a/one",
        description: "Exact relative path duplicate",
        category: "a",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/a/one",
      },
    ];

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));

    // First selected is "dash " -> blocked, explanation shown
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();
    expect(screen.getByText(/首尾空格/)).toBeTruthy();

    // "user/legacy" -> blocked, explanation shown
    fireEvent.click(screen.getByText("user/legacy"));
    expect(screen.queryByRole("button", { name: /^删除/ })).toBeNull();
    expect(screen.getByText(/路径不一致/)).toBeTruthy();

    // "a/one" -> exact relative path match IS deletable
    fireEvent.click(screen.getByText("a/one"));
    expect(screen.getByRole("button", { name: /删除/ })).toBeTruthy();
  });

  it("aborts with 0 DELETEs on A->B->A scope round-trip while confirm dialog is open (P0-2)", async () => {
    state.mgmtProfile = null; // default
    state.skills = [
      {
        name: "return-skill",
        description: "Return test",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/return-skill",
      },
    ];
    state.fetchSkillsFresh.mockResolvedValue(state.skills);

    const { rerenderLive } = renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /删除/ }));
    await screen.findByRole("dialog");

    // Scope round-trip: default -> work -> default
    state.mgmtProfile = "work";
    rerenderLive(1);
    state.mgmtProfile = null;
    rerenderLive(2);

    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已取消删除");
    });
    expect(state.deleteMutateAsync).not.toHaveBeenCalled();
    expect(state.fetchSkillsFresh).not.toHaveBeenCalled();
  });

  it("aborts with 0 DELETEs when SkillsRoute unmounts while global ConfirmDialog stays open (P0-2)", async () => {
    state.skills = [
      {
        name: "mount-skill",
        description: "Unmount test",
        category: "devops",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/mount-skill",
      },
    ];
    state.fetchSkillsFresh.mockResolvedValue(state.skills);

    function Shell({ showSkills }: { showSkills: boolean }) {
      return (
        <MemoryRouter initialEntries={["/skills"]}>
          <ConfirmProvider>
            {showSkills ? <SkillsRoute /> : <div data-testid="other-route">Other</div>}
          </ConfirmProvider>
        </MemoryRouter>
      );
    }

    const view = render(<Shell showSkills />);
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /删除/ }));
    await screen.findByRole("dialog");

    // Unmount SkillsRoute while ConfirmProvider keeps the dialog alive
    view.rerender(<Shell showSkills={false} />);
    expect(screen.getByTestId("other-route")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(state.deleteMutateAsync).not.toHaveBeenCalled();
    expect(state.fetchSkillsFresh).not.toHaveBeenCalled();
  });

  it("aborts with 0 DELETEs when fresh re-check finds same name replaced at a different source_path (P0-2)", async () => {
    state.skills = [
      {
        name: "original",
        description: "Original body",
        category: "custom",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/original",
      },
    ];
    // Fresh non-cached GET returns the same name now pointing to replacement/other!
    state.fetchSkillsFresh.mockResolvedValueOnce([
      {
        name: "original",
        description: "Replaced body",
        category: "replacement",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/replacement/other",
      },
    ]);

    renderSkills();
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    fireEvent.click(screen.getByRole("button", { name: /删除/ }));
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("已取消删除");
    });
    expect(state.fetchSkillsFresh).toHaveBeenCalledWith("default", expect.any(AbortSignal));
    expect(state.deleteMutateAsync).not.toHaveBeenCalled();
  });
});
