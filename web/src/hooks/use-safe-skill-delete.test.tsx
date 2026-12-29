// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  deleteJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  deleteJSON: transportMocks.deleteJSON,
  postJSON: transportMocks.postJSON,
  putJSON: transportMocks.putJSON,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

import { SKILLS_FOCUS_REFETCH_MIN_GAP_MS, useSkills } from "./use-skills";
import { useSafeSkillDelete } from "./use-safe-skill-delete";

function Harness({
  onFeedback,
  onDeleted,
}: {
  onFeedback: (notice: { tone: "ok" | "error"; text: string } | null) => void;
  onDeleted: (name: string, owner: string) => void;
}) {
  const skillsQuery = useSkills(null);
  const { handleDeleteSkill } = useSafeSkillDelete({
    scope: null,
    managedProfileName: "default",
    essential: new Set(),
    skillsDataUpdatedAt: skillsQuery.dataUpdatedAt,
    refetch: skillsQuery.refetch,
    onDeleted,
    onFeedback,
  });
  const target = skillsQuery.data?.[0];
  return (
    <div>
      <span data-testid="source-path">{target?.source_path ?? ""}</span>
      <button
        type="button"
        disabled={!target}
        onClick={() => target && void handleDeleteSkill(target)}
      >
        删除目标
      </button>
      <button type="button" onClick={() => void skillsQuery.refetch()}>
        手动刷新
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useSafeSkillDelete preflight cache-conflict guard (R3 P0-2)", () => {
  it("aborts with 0 DELETEs when a newer manual or window-focus refresh replaces the target while fetchSkillsFresh is still in flight", async () => {
    let now = 500_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const oldSkill: SkillInfo = {
        name: "verify-late",
        description: "Original verify-late",
        category: "custom",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/verify-late",
      };
      const replacedSkill: SkillInfo = {
        name: "verify-late",
        description: "Replaced changed/other",
        category: "changed",
        enabled: true,
        provenance: "agent",
        source_path: "/tmp/.hermes/skills/changed/other",
      };

      let getCall = 0;
      let releaseDelayedPreflight!: (list: SkillInfo[]) => void;

      transportMocks.fetchJSON.mockImplementation(() => {
        getCall += 1;
        if (getCall === 1) {
          // Initial mount GET
          return Promise.resolve([oldSkill]);
        }
        if (getCall === 2) {
          // Delayed preflight fetchSkillsFresh GET (returns stale oldSkill!)
          return new Promise<SkillInfo[]>((resolve) => {
            releaseDelayedPreflight = resolve;
          });
        }
        // Newer focus refresh GET completes BEFORE delayed preflight returns!
        return Promise.resolve([replacedSkill]);
      });

      const qc = new QueryClient({
        defaultOptions: {
          queries: { retry: false, staleTime: 30_000 },
          mutations: { retry: false },
        },
      });
      const onFeedback = vi.fn();
      const onDeleted = vi.fn();

      const Wrapper = ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={qc}>
          <ConfirmProvider>{children}</ConfirmProvider>
        </QueryClientProvider>
      );

      render(<Harness onFeedback={onFeedback} onDeleted={onDeleted} />, { wrapper: Wrapper });

      await waitFor(() =>
        expect(screen.getByTestId("source-path").textContent).toBe("/tmp/.hermes/skills/verify-late"),
      );

      // Click delete and confirm -> starts delayed preflight GET #2
      fireEvent.click(screen.getByRole("button", { name: "删除目标" }));
      await screen.findByRole("dialog");
      fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

      await waitFor(() => expect(getCall).toBe(2));

      // Advance >2s and trigger real window focus -> GET #3 completes with changed/other!
      now += SKILLS_FOCUS_REFETCH_MIN_GAP_MS + 100;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() =>
        expect(screen.getByTestId("source-path").textContent).toBe("/tmp/.hermes/skills/changed/other"),
      );

      // Now release stale preflight GET #2 with oldSkill -> MUST ABORT (0 DELETEs) and preserve newer cache!
      await act(async () => {
        releaseDelayedPreflight([oldSkill]);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(transportMocks.deleteJSON).not.toHaveBeenCalled();
      expect(onDeleted).not.toHaveBeenCalled();
      expect(onFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          tone: "error",
          text: expect.stringContaining("已取消删除"),
        }),
      );
      expect(screen.getByTestId("source-path").textContent).toBe("/tmp/.hermes/skills/changed/other");
      expect(qc.getQueryData<SkillInfo[]>(["skills", "default"])?.[0]?.source_path).toBe(
        "/tmp/.hermes/skills/changed/other",
      );
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("aborts with 0 DELETEs when manual refresh replaces the target while fetchSkillsFresh is in flight", async () => {
    const oldSkill: SkillInfo = {
      name: "verify-late",
      description: "Original verify-late",
      category: "custom",
      enabled: true,
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/verify-late",
    };
    const replacedSkill: SkillInfo = {
      name: "verify-late",
      description: "Replaced changed/other",
      category: "changed",
      enabled: true,
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/changed/other",
    };

    let getCall = 0;
    let releaseDelayedPreflight!: (list: SkillInfo[]) => void;

    transportMocks.fetchJSON.mockImplementation(() => {
      getCall += 1;
      if (getCall === 1) return Promise.resolve([oldSkill]);
      if (getCall === 2) {
        return new Promise<SkillInfo[]>((resolve) => {
          releaseDelayedPreflight = resolve;
        });
      }
      return Promise.resolve([replacedSkill]);
    });

    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 30_000 },
        mutations: { retry: false },
      },
    });
    const onFeedback = vi.fn();
    const onDeleted = vi.fn();

    const Wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </QueryClientProvider>
    );

    render(<Harness onFeedback={onFeedback} onDeleted={onDeleted} />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(screen.getByTestId("source-path").textContent).toBe("/tmp/.hermes/skills/verify-late"),
    );

    fireEvent.click(screen.getByRole("button", { name: "删除目标" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(getCall).toBe(2));

    // Manual refresh finishes while preflight GET #2 is still in flight
    fireEvent.click(screen.getByRole("button", { name: "手动刷新" }));
    await waitFor(() =>
      expect(screen.getByTestId("source-path").textContent).toBe("/tmp/.hermes/skills/changed/other"),
    );

    await act(async () => {
      releaseDelayedPreflight([oldSkill]);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(transportMocks.deleteJSON).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(qc.getQueryData<SkillInfo[]>(["skills", "default"])?.[0]?.source_path).toBe(
      "/tmp/.hermes/skills/changed/other",
    );
  });

  it("proceeds with DELETE when cache stays clean and preflight snapshot matches", async () => {
    const skill: SkillInfo = {
      name: "clean-target",
      description: "Clean removable skill",
      category: "custom",
      enabled: true,
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/clean-target",
    };

    transportMocks.fetchJSON.mockResolvedValue([skill]);
    transportMocks.deleteJSON.mockResolvedValue({ ok: true, name: "clean-target" });

    const qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: 30_000 },
        mutations: { retry: false },
      },
    });
    const onFeedback = vi.fn();
    const onDeleted = vi.fn();

    const Wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={qc}>
        <ConfirmProvider>{children}</ConfirmProvider>
      </QueryClientProvider>
    );

    render(<Harness onFeedback={onFeedback} onDeleted={onDeleted} />, { wrapper: Wrapper });

    await waitFor(() =>
      expect(screen.getByTestId("source-path").textContent).toBe("/tmp/.hermes/skills/clean-target"),
    );

    fireEvent.click(screen.getByRole("button", { name: "删除目标" }));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(transportMocks.deleteJSON).toHaveBeenCalledTimes(1));
    expect(transportMocks.deleteJSON).toHaveBeenCalledWith(
      "/api/skills?name=clean-target&profile=default",
      undefined,
      expect.anything(),
    );
    expect(onDeleted).toHaveBeenCalledWith("clean-target", "default");
  });
});
