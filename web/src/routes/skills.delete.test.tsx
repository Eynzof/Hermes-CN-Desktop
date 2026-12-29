// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

const state = vi.hoisted(() => ({
  skills: [] as SkillInfo[],
  mgmtProfile: null as string | null,
  deleteMutateAsync: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: state.skills,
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

afterEach(() => {
  cleanup();
  state.skills = [];
  state.mgmtProfile = null;
  state.deleteMutateAsync.mockReset();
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
});
