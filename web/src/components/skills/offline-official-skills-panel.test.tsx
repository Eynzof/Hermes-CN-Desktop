// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OfficialSkillItem } from "@hermes/protocol";

const hookState = vi.hoisted(() => ({
  supported: true,
  skills: [] as OfficialSkillItem[],
  isLoading: false,
  isFetching: false,
  isError: false,
  error: null as Error | null,
  refetch: vi.fn(),
  installMutateAsync: vi.fn(),
}));

vi.mock("@/hooks/use-skills", () => ({
  useOfficialOfflineSkills: () => ({
    data: hookState.isLoading || hookState.isError
      ? undefined
      : { supported: hookState.supported, skills: hookState.skills },
    isLoading: hookState.isLoading,
    isFetching: hookState.isFetching,
    isError: hookState.isError,
    error: hookState.error,
    refetch: hookState.refetch,
  }),
  useInstallOfficialSkill: () => ({
    mutateAsync: hookState.installMutateAsync,
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

import { __resetOfflineOfficialInstallStoreForTests } from "./offline-official-install-store";
import { OfflineOfficialSkillsPanel } from "./offline-official-skills-panel";

function officialSkill(overrides: Partial<OfficialSkillItem>): OfficialSkillItem {
  return {
    name: "k8s-debug",
    description: "Debug Kubernetes workloads",
    source: "official",
    identifier: "official/devops/k8s-debug",
    trust_level: "builtin",
    repo: "NousResearch/hermes-agent",
    tags: ["k8s", "ops"],
    category: "devops",
    installed: false,
    offline_available: true,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  __resetOfflineOfficialInstallStoreForTests();
  hookState.supported = true;
  hookState.skills = [];
  hookState.isLoading = false;
  hookState.isFetching = false;
  hookState.isError = false;
  hookState.error = null;
  hookState.refetch.mockReset();
  hookState.installMutateAsync.mockReset();
});

describe("OfflineOfficialSkillsPanel", () => {
  it("filters by category & search keyword and distinguishes installed badge vs install button", () => {
    hookState.skills = [
      officialSkill({
        name: "k8s-debug",
        identifier: "official/devops/k8s-debug",
        category: "devops",
        installed: false,
      }),
      officialSkill({
        name: "sql-tuning",
        description: "Optimize slow queries",
        identifier: "official/data-science/sql-tuning",
        category: "data-science",
        installed: true,
      }),
    ];

    render(<OfflineOfficialSkillsPanel profileOverride={null} />);

    expect(screen.getByRole("heading", { name: "官方技能库" })).toBeTruthy();
    expect(screen.queryByText(/离线|Offline Official Skills|Core cn\.17/)).toBeNull();
    expect(screen.getByText("k8s-debug")).toBeTruthy();
    expect(screen.getByText("sql-tuning")).toBeTruthy();
    expect(screen.getByRole("button", { name: /启用 k8s-debug/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /启用 sql-tuning/ })).toBeNull();
    expect(screen.getAllByText("已启用").length).toBeGreaterThanOrEqual(1);

    // Filter by category
    fireEvent.click(screen.getByRole("button", { name: /数据科学/ }));
    expect(screen.queryByText("k8s-debug")).toBeNull();
    expect(screen.getByText("sql-tuning")).toBeTruthy();

    // Reset to all categories and filter by keyword
    fireEvent.click(screen.getByRole("button", { name: /全部分类/ }));
    fireEvent.change(screen.getByPlaceholderText(/搜索官方技能/), {
      target: { value: "kubernetes" },
    });
    expect(screen.getByText("k8s-debug")).toBeTruthy();
    expect(screen.queryByText("sql-tuning")).toBeNull();
  });

  it("tracks per-skill installing state scoped by profile and surfaces success / error feedback", async () => {
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
      officialSkill({ name: "skill-b", identifier: "official/devops/skill-b", installed: false }),
    ];

    let resolveA!: (v: unknown) => void;
    hookState.installMutateAsync.mockImplementationOnce(
      () => new Promise((resolve) => { resolveA = resolve; }),
    );

    const { rerender } = render(<OfflineOfficialSkillsPanel profileOverride="default" />);

    const btnA = screen.getByRole("button", { name: /启用 skill-a/ }) as HTMLButtonElement;
    const btnB = screen.getByRole("button", { name: /启用 skill-b/ }) as HTMLButtonElement;

    fireEvent.click(btnA);

    await waitFor(() => expect(btnA.disabled).toBe(true));
    expect(btnB.disabled).toBe(false);
    expect(hookState.installMutateAsync).toHaveBeenCalledWith({
      identifier: "official/devops/skill-a",
      profile: "default",
    });

    // Switching profile mid-install must NOT lock skill-a under "work"
    rerender(<OfflineOfficialSkillsPanel profileOverride="work" />);
    const workBtnA = screen.getByRole("button", { name: /启用 skill-a/ }) as HTMLButtonElement;
    expect(workBtnA.disabled).toBe(false);

    // Switch back to default and resolve
    rerender(<OfflineOfficialSkillsPanel profileOverride="default" />);
    resolveA({
      ok: true,
      name: "skill-a",
      identifier: "official/devops/skill-a",
      install_path: "devops/skill-a",
      already_installed: false,
      message: "Installed",
    });

    await waitFor(() => {
      expect(screen.getByText(/已启用「skill-a」/)).toBeTruthy();
    });
  });

  it("renders a clean non-blocking hint on older Core (cn.16 / 404)", () => {
    hookState.supported = false;
    hookState.skills = [];

    render(<OfflineOfficialSkillsPanel profileOverride={null} />);

    expect(screen.getByText(/当前内核版本暂不支持官方技能库/)).toBeTruthy();
    expect(screen.queryByText(/Core cn\.17|离线/)).toBeNull();
    expect(screen.queryByPlaceholderText(/搜索官方技能/)).toBeNull();
  });

  it("shows readable error feedback when install fails (409 conflict / 404 older Core)", async () => {
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
    ];
    hookState.installMutateAsync.mockRejectedValueOnce(
      new Error('HTTP 409: {"detail":"Target directory already exists"}'),
    );

    render(<OfflineOfficialSkillsPanel profileOverride="work" />);
    fireEvent.click(screen.getByRole("button", { name: /启用 skill-a/ }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("skill-a");
    expect(alert.textContent).toContain("Target directory already exists");
  });

  it("keeps in-flight install disabled across tab unmount/remount so duplicate POST never fires (P1-2)", async () => {
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
    ];
    let resolveInstall!: (v: unknown) => void;
    hookState.installMutateAsync.mockImplementation(
      () => new Promise((resolve) => { resolveInstall = resolve; }),
    );

    const view = render(<OfflineOfficialSkillsPanel profileOverride="default" />);
    fireEvent.click(screen.getByRole("button", { name: /启用 skill-a/ }));
    expect(hookState.installMutateAsync).toHaveBeenCalledTimes(1);

    // Simulate switching away to "我的技能" (unmount) and back (remount) while POST is still pending
    view.unmount();
    render(<OfflineOfficialSkillsPanel profileOverride="default" />);

    const remountedBtn = screen.getByRole("button", { name: /启用 skill-a/ }) as HTMLButtonElement;
    expect(remountedBtn.disabled).toBe(true);
    fireEvent.click(remountedBtn);
    expect(hookState.installMutateAsync).toHaveBeenCalledTimes(1);

    resolveInstall({
      ok: true,
      name: "skill-a",
      identifier: "official/devops/skill-a",
      install_path: "devops/skill-a",
      already_installed: false,
      message: "Installed",
    });
    await waitFor(() => expect(remountedBtn.disabled).toBe(false));
  });

  it("isolates install feedback per profile so late profile A resolution never erases profile B notice (P1-2)", async () => {
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
    ];
    let resolveDefault!: (v: unknown) => void;
    let resolveWork!: (v: unknown) => void;
    hookState.installMutateAsync.mockImplementation(({ profile }: { profile: string }) => {
      if (profile === "default") {
        return new Promise((resolve) => { resolveDefault = resolve; });
      }
      return new Promise((resolve) => { resolveWork = resolve; });
    });

    const { rerender } = render(<OfflineOfficialSkillsPanel profileOverride="default" />);
    fireEvent.click(screen.getByRole("button", { name: /启用 skill-a/ }));

    // Switch to work and install same skill; work resolves first
    rerender(<OfflineOfficialSkillsPanel profileOverride="work" />);
    fireEvent.click(screen.getByRole("button", { name: /启用 skill-a/ }));

    resolveWork({
      ok: true,
      name: "skill-a",
      identifier: "official/devops/skill-a",
      install_path: "devops/skill-a",
      already_installed: false,
      message: "Installed work",
    });
    await waitFor(() => {
      expect(screen.getByText(/已在档案「work」启用「skill-a」/)).toBeTruthy();
    });

    // Late default resolution must NOT erase work's visible banner or show default's banner under work
    await act(async () => {
      resolveDefault({
        ok: true,
        name: "skill-a",
        identifier: "official/devops/skill-a",
        install_path: "devops/skill-a",
        already_installed: false,
        message: "Installed default",
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/已在档案「work」启用「skill-a」/)).toBeTruthy();
    expect(screen.queryByText(/已启用「skill-a」/)).toBeNull();
  });
});
