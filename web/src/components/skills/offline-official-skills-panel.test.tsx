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
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => hookState.fetchJSON(...args),
  postJSON: (...args: unknown[]) => hookState.postJSON(...args),
}));

vi.mock("@/hooks/use-commands-catalog", () => ({
  invalidateCommandsCatalogCache: vi.fn(),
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

function setupSafeReviewTransport() {
  hookState.fetchJSON.mockImplementation(async (path: string) => {
    if (path.includes("/api/skills/hub/preview")) {
      return {
        name: "skill-a",
        identifier: "official/devops/skill-a",
        source: "official",
        skill_md: "# Official skill",
        files: ["SKILL.md"],
      };
    }
    if (path.includes("/api/skills/hub/scan")) {
      return {
        name: "skill-a",
        identifier: "official/devops/skill-a",
        source: "official",
        trust_level: "builtin",
        verdict: "safe",
        summary: "clean scan",
        policy: "allow",
        policy_reason: "Allowed",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      };
    }
    throw new Error(`Unexpected GET ${path}`);
  });
}

async function openReviewAndConfirmInstall(skillName: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`审查并安装 ${skillName}`) }));
  await screen.findByText("静态安全扫描通过");
  fireEvent.click(screen.getByRole("button", { name: "确认安装" }));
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
  hookState.fetchJSON.mockReset();
  hookState.postJSON.mockReset();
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
    expect(document.querySelector('[data-catalog-icon="kubernetes"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: /审查并安装 k8s-debug/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /审查并安装 sql-tuning/ })).toBeNull();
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
    setupSafeReviewTransport();
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
      officialSkill({ name: "skill-b", identifier: "official/devops/skill-b", installed: false }),
    ];

    let resolveA!: (v: unknown) => void;
    hookState.installMutateAsync.mockImplementationOnce(
      () => new Promise((resolve) => { resolveA = resolve; }),
    );

    const { rerender } = render(<OfflineOfficialSkillsPanel profileOverride="default" />);

    const btnA = screen.getByRole("button", { name: /审查并安装 skill-a/ }) as HTMLButtonElement;
    const btnB = screen.getByRole("button", { name: /审查并安装 skill-b/ }) as HTMLButtonElement;

    await openReviewAndConfirmInstall("skill-a");

    await waitFor(() => expect(btnA.disabled).toBe(true));
    expect(btnB.disabled).toBe(false);
    expect(hookState.installMutateAsync).toHaveBeenCalledWith({
      identifier: "official/devops/skill-a",
      profile: "default",
    });

    // Switching profile mid-install must NOT lock skill-a under "work" and closes default's modal
    rerender(<OfflineOfficialSkillsPanel profileOverride="work" />);
    expect(screen.queryByTestId("skill-review-modal")).toBeNull();
    const workBtnA = screen.getByRole("button", { name: /审查并安装 skill-a/ }) as HTMLButtonElement;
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
    setupSafeReviewTransport();
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
    ];
    hookState.installMutateAsync.mockRejectedValueOnce(
      new Error('HTTP 409: {"detail":"Target directory already exists"}'),
    );

    render(<OfflineOfficialSkillsPanel profileOverride="work" />);
    await openReviewAndConfirmInstall("skill-a");

    await waitFor(() => {
      const alerts = screen.getAllByRole("alert");
      const matched = alerts.find(
        (el) =>
          el.textContent?.includes("skill-a") &&
          el.textContent?.includes("Target directory already exists"),
      );
      expect(matched).toBeTruthy();
    });
  });

  it("keeps in-flight install disabled across tab unmount/remount so duplicate POST never fires (P1-2)", async () => {
    setupSafeReviewTransport();
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: false }),
    ];
    let resolveInstall!: (v: unknown) => void;
    hookState.installMutateAsync.mockImplementation(
      () => new Promise((resolve) => { resolveInstall = resolve; }),
    );

    const view = render(<OfflineOfficialSkillsPanel profileOverride="default" />);
    await openReviewAndConfirmInstall("skill-a");
    expect(hookState.installMutateAsync).toHaveBeenCalledTimes(1);

    // Simulate switching away to "我的技能" (unmount) and back (remount) while POST is still pending
    view.unmount();
    render(<OfflineOfficialSkillsPanel profileOverride="default" />);

    const remountedBtn = screen.getByRole("button", { name: /审查并安装 skill-a/ }) as HTMLButtonElement;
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
    setupSafeReviewTransport();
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
    await openReviewAndConfirmInstall("skill-a");

    // Switch to work and install same skill; work resolves first
    rerender(<OfflineOfficialSkillsPanel profileOverride="work" />);
    await openReviewAndConfirmInstall("skill-a");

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

  it("P1-4: scopes uninstalling state by profile so uninstalling in profile A never blocks profile B", async () => {
    setupSafeReviewTransport();
    hookState.skills = [
      officialSkill({ name: "skill-a", identifier: "official/devops/skill-a", installed: true }),
    ];

    let resolveDefaultUninstall!: (v: unknown) => void;
    let resolveWorkUninstall!: (v: unknown) => void;
    hookState.postJSON.mockImplementation((path: string) => {
      if (path.includes("profile=work")) {
        return new Promise((resolve) => { resolveWorkUninstall = resolve; });
      }
      return new Promise((resolve) => { resolveDefaultUninstall = resolve; });
    });

    const { rerender } = render(<OfflineOfficialSkillsPanel profileOverride="default" />);

    // Open review modal for installed skill-a in default and start uninstall
    fireEvent.click(screen.getByRole("listitem"));
    fireEvent.click(await screen.findByRole("button", { name: "卸载技能" }));
    fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));
    await waitFor(() => expect(hookState.postJSON).toHaveBeenCalledTimes(1));

    // Switch to profile "work" and open review modal for same skill-a: must NOT be stuck uninstalling!
    rerender(<OfflineOfficialSkillsPanel profileOverride="work" />);
    fireEvent.click(screen.getByRole("listitem"));
    const workUninstallBtn = (await screen.findByRole("button", {
      name: "卸载技能",
    })) as HTMLButtonElement;
    expect(workUninstallBtn.disabled).toBe(false);

    // Triggering uninstall in work MUST fire a second POST (not blocked by default's uninstallingId!)
    fireEvent.click(workUninstallBtn);
    fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));
    await waitFor(() => expect(hookState.postJSON).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveDefaultUninstall({ ok: true, name: "uninstall-default" });
      resolveWorkUninstall({ ok: true, name: "uninstall-work" });
      await Promise.resolve();
    });
  });
});
