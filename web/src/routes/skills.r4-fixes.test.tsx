// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillContentResponse, SkillInfo } from "@hermes/protocol";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

const profileState = vi.hoisted(() => ({
  active: "default",
  mgmt: null as string | null,
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (path: string, init?: RequestInit, parser?: unknown) => {
    if (init?.method === "PUT") {
      if (init.signal?.aborted) {
        return Promise.reject(new DOMException("操作已取消。", "AbortError"));
      }
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      return transportMocks.putJSON(path, body, parser);
    }
    return transportMocks.fetchJSON(path, init, parser);
  },
  postJSON: transportMocks.postJSON,
  putJSON: transportMocks.putJSON,
  deleteJSON: transportMocks.deleteJSON,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => profileState.active,
  useManagementProfile: () => profileState.mgmt,
  useProfiles: () => ({
    data: [
      { name: "default", path: "/tmp/hermes-default" },
      { name: "work", path: "/tmp/hermes-work" },
    ],
    isSuccess: true,
  }),
  useSetManagementProfile: () => (next: string | null) => {
    profileState.mgmt = next;
  },
}));

import { SkillsRoute } from "./skills";

function renderWithQueryClient(initialUrl = "/skills") {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000 },
      mutations: { retry: false },
    },
  });

  function Harness({ tick = 0 }: { tick?: number }) {
    return (
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialUrl]}>
          <div data-tick={tick}>
            <ConfirmProvider>
              <SkillsRoute />
            </ConfirmProvider>
          </div>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }

  const view = render(<Harness tick={0} />);
  return {
    ...view,
    qc,
    rerenderLive: (tick: number) => view.rerender(<Harness tick={tick} />),
  };
}

beforeEach(() => {
  profileState.active = "default";
  profileState.mgmt = null;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
  delete window.__HERMES_RUNTIME__;
});

describe("Wave 2C-UI Astra R4 synchronous QueryClient/runtime verification & lifecycle fixes", () => {
  it("[R4 P0] Save aborts synchronously when QueryClient skills cache drifts AFTER refetchQueries BEFORE React re-renders", async () => {
    const dirASkill: SkillInfo = {
      name: "race-save",
      description: "Dir A",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/dir-a",
      skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
    };
    const dirBSkill: SkillInfo = {
      ...dirASkill,
      source_path: "/mnt/ext/dir-b",
      skill_file: "/mnt/ext/dir-b/SKILL.md",
    };

    let listFetchCount = 0;
    let contentFetchCount = 0;
    let resolveVerifyGet!: (v: SkillContentResponse) => void;

    transportMocks.fetchJSON.mockImplementation((path: string) => {
      if (path === "/api/skills" || path === "/api/skills?include_meta=true") {
        listFetchCount += 1;
        return Promise.resolve([listFetchCount === 1 ? dirASkill : dirBSkill]);
      }
      if (path.startsWith("/api/skills/bundled")) {
        return Promise.reject(new Error("HTTP 404: Not Found"));
      }
      if (path.startsWith("/api/skills/content?name=race-save")) {
        contentFetchCount += 1;
        if (contentFetchCount === 1) {
          return Promise.resolve({
            name: "race-save",
            content: "---\nname: race-save\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/dir-a/SKILL.md",
          });
        }
        return new Promise((resolve) => {
          resolveVerifyGet = resolve;
        });
      }
      return Promise.resolve([]);
    });

    const { qc } = renderWithQueryClient();

    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draft = "---\nname: race-save\ndescription: v2.\n---\n# v2\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => expect(contentFetchCount).toBe(2));

    // Refetch skills cache to dir-b AND resolve verify GET(dir-a) BEFORE React has a chance to commit a re-render!
    await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    resolveVerifyGet({
      name: "race-save",
      content: "---\nname: race-save\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("路径不一致");
    });
    expect(transportMocks.putJSON).not.toHaveBeenCalled();
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
  });

  it("[R4 P0] Lock aborts synchronously before React re-renders on QueryClient list drift, cached skill-markdown drift, editable->bundled shift, and runtime backend switch — while keeping bundled lock working", async () => {
    const userSkillA: SkillInfo = {
      name: "race-lock",
      description: "Dir A",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/dir-a",
      skill_file: "/home/u/.hermes/skills/dir-a/SKILL.md",
    };
    const bundledSkill: SkillInfo = {
      name: "maps",
      description: "Bundled maps",
      category: "productivity",
      enabled: true,
      provenance: "bundled",
      source_path: "/opt/hermes/bundled/maps",
      skill_file: "/opt/hermes/bundled/maps/SKILL.md",
    };

    let nextList: SkillInfo[] = [bundledSkill, userSkillA];
    let verifyResolvers: Array<(v: SkillContentResponse) => void> = [];
    let lockContentCalls = 0;

    transportMocks.fetchJSON.mockImplementation((path: string) => {
      if (path === "/api/skills" || path === "/api/skills?include_meta=true") {
        return Promise.resolve(nextList);
      }
      if (path.startsWith("/api/skills/bundled")) {
        return Promise.reject(new Error("HTTP 404: Not Found"));
      }
      if (path.startsWith("/api/skills/content?name=race-lock")) {
        lockContentCalls += 1;
        if (lockContentCalls === 1) {
          return Promise.resolve({
            name: "race-lock",
            content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/dir-a/SKILL.md",
          });
        }
        return new Promise<SkillContentResponse>((resolve) => {
          verifyResolvers.push(resolve);
        });
      }
      if (path.startsWith("/api/skills/content?name=maps")) {
        return Promise.resolve({
          name: "maps",
          content: "---\nname: maps\ndescription: Maps.\n---\n# Maps\n",
          path: "/opt/hermes/bundled/maps/SKILL.md",
        });
      }
      return Promise.resolve([]);
    });
    transportMocks.putJSON.mockResolvedValue({ ok: true, name: "maps", locked: true });

    const { qc } = renderWithQueryClient();

    // Case 1: Legitimate lock on originally bundled skill MUST succeed once initial markdown settles.
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /锁定防改写/ })).toBeTruthy();
      expect(qc.getQueryState(["skill-markdown", "default", "maps"])?.fetchStatus).toBe("idle");
    });
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(transportMocks.putJSON).toHaveBeenCalledTimes(1));
    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/skills/lock",
      { name: "maps", locked: true },
      expect.anything(),
    );
    transportMocks.putJSON.mockClear();

    // Switch to My Skills -> race-lock
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => expect(lockContentCalls).toBe(1));

    // Case 2: Cached skill-markdown in QueryClient drifts to dir-b BEFORE React re-renders
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(verifyResolvers).toHaveLength(1));
    qc.setQueryData(["skill-markdown", "default", "race-lock"], {
      name: "race-lock",
      content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
      path: "/mnt/ext/dir-b/SKILL.md",
    });
    verifyResolvers.shift()!({
      name: "race-lock",
      content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });
    await waitFor(() => {
      expect(screen.getAllByText(/路径不一致/).length).toBeGreaterThan(0);
      expect((screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    expect(transportMocks.putJSON).not.toHaveBeenCalled();

    // Case 2b: List cache drifts to dir-b via refetchQueries BEFORE React re-renders
    await act(async () => {
      qc.setQueryData(["skill-markdown", "default", "race-lock"], {
        name: "race-lock",
        content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "关闭" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(verifyResolvers).toHaveLength(1));
    nextList = [
      bundledSkill,
      {
        ...userSkillA,
        source_path: "/mnt/ext/dir-b",
        skill_file: "/mnt/ext/dir-b/SKILL.md",
      },
    ];
    await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    verifyResolvers.shift()!({
      name: "race-lock",
      content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });
    await waitFor(() => {
      expect(screen.getAllByText(/路径不一致/).length).toBeGreaterThan(0);
      expect((screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    expect(transportMocks.putJSON).not.toHaveBeenCalled();

    // Case 2c: List refetch fails (status="error") BEFORE React re-renders
    nextList = [bundledSkill, userSkillA];
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    });
    await waitFor(() => {
      expect(screen.queryByText(/路径不一致/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(verifyResolvers).toHaveLength(1));
    const prevImpl = transportMocks.fetchJSON.getMockImplementation()!;
    transportMocks.fetchJSON.mockImplementation((path: string) => {
      if (path === "/api/skills" || path === "/api/skills?include_meta=true") {
        return Promise.reject(new Error("HTTP 500: list failure"));
      }
      return prevImpl(path);
    });
    await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    verifyResolvers.shift()!({
      name: "race-lock",
      content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });
    await waitFor(() => {
      expect(screen.getByText(/技能列表刷新失败，已中止锁定操作/)).toBeTruthy();
      expect((screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    expect(transportMocks.putJSON).not.toHaveBeenCalled();
    transportMocks.fetchJSON.mockImplementation(prevImpl);

    // Restore clean list & markdown cache for Case 3
    nextList = [bundledSkill, userSkillA];
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
      qc.setQueryData(["skill-markdown", "default", "race-lock"], {
        name: "race-lock",
        content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      });
    });

    // Case 3: Runtime backend connection switches mid-flight BEFORE React re-renders
    window.__HERMES_RUNTIME__ = { connectionMode: "remote", apiBaseUrl: "http://127.0.0.1:8001" };
    await act(async () => {
      qc.setQueryData(["skills", "default"], [bundledSkill, userSkillA]);
    });
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(verifyResolvers).toHaveLength(1));
    window.__HERMES_RUNTIME__ = { connectionMode: "remote", apiBaseUrl: "http://127.0.0.1:8002" };
    verifyResolvers.shift()!({
      name: "race-lock",
      content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });
    await waitFor(() => {
      expect(screen.getByText(/后端连接已切换/)).toBeTruthy();
      expect((screen.getByRole("button", { name: /锁定防改写/ }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    });
    expect(transportMocks.putJSON).not.toHaveBeenCalled();

    // Case 4: Editable user skill flips to bundled in QueryClient via refetchQueries BEFORE React re-renders
    delete window.__HERMES_RUNTIME__;
    await act(async () => {
      qc.setQueryData(["skills", "default"], [bundledSkill, userSkillA]);
    });
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(verifyResolvers).toHaveLength(1));
    nextList = [bundledSkill, { ...userSkillA, provenance: "bundled" }];
    await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    verifyResolvers.shift()!({
      name: "race-lock",
      content: "---\nname: race-lock\ndescription: v1.\n---\n# v1\n",
      path: "/home/u/.hermes/skills/dir-a/SKILL.md",
    });
    await waitFor(() => {
      expect(screen.getByText(/内置或系统必选/)).toBeTruthy();
    });
    expect(transportMocks.putJSON).not.toHaveBeenCalled();
  });

  it("[R4 P1-1] off-screen 404 after switching away from default keeps Save & Ctrl+S disabled on return until a post-404 refresh succeeds", async () => {
    const goneSkill: SkillInfo = {
      name: "gone-away",
      description: "Will 404",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/tmp/.hermes/skills/gone-away",
      skill_file: "/tmp/.hermes/skills/gone-away/SKILL.md",
    };

    let holdDefaultListRefresh = false;
    let resolveHeldRefresh!: (v: SkillInfo[]) => void;

    transportMocks.fetchJSON.mockImplementation((path: string) => {
      if (path === "/api/skills" || path === "/api/skills?include_meta=true") {
        if (holdDefaultListRefresh) {
          return new Promise<SkillInfo[]>((resolve) => {
            resolveHeldRefresh = resolve;
          });
        }
        return Promise.resolve([goneSkill]);
      }
      if (path === "/api/skills?profile=work" || path === "/api/skills?profile=work&include_meta=true") {
        return Promise.resolve([
          { name: "work-skill", description: "Work", category: "devops", enabled: true, provenance: "agent" },
        ]);
      }
      if (path.startsWith("/api/skills/bundled")) {
        return Promise.reject(new Error("HTTP 404: Not Found"));
      }
      if (path.startsWith("/api/skills/content?name=gone-away")) {
        return Promise.resolve({
          name: "gone-away",
          content: "---\nname: gone-away\ndescription: v1.\n---\n# v1\n",
          path: "/tmp/.hermes/skills/gone-away/SKILL.md",
        });
      }
      return Promise.resolve([]);
    });

    let rejectPut404!: (err: Error) => void;
    transportMocks.putJSON.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPut404 = reject;
        }),
    );

    const { rerenderLive } = renderWithQueryClient();

    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), {
      target: { value: "---\nname: gone-away\ndescription: v2.\n---\n# v2\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => expect(transportMocks.putJSON).toHaveBeenCalledTimes(1));

    // Switch away to "work" BEFORE 404 returns -> default's SkillEditorPanel unmounts!
    profileState.mgmt = "work";
    rerenderLive(1);
    await waitFor(() => expect(screen.queryByLabelText("编辑 SKILL.md 内容")).toBeNull());

    // Hold any subsequent default list refresh so we prove 404 lock blocks Save upon returning.
    holdDefaultListRefresh = true;
    rejectPut404(new Error('HTTP 404: {"detail":"Skill \'gone-away\' not found."}'));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Return to "default" -> draft restores, post-404 refresh is still pending -> Save & Cmd+S MUST be disabled!
    profileState.mgmt = null;
    rerenderLive(2);

    await waitFor(() => expect(screen.getByLabelText("编辑 SKILL.md 内容")).toBeTruthy());
    expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByLabelText("编辑 SKILL.md 内容"), { key: "s", metaKey: true });
    expect(transportMocks.putJSON).toHaveBeenCalledTimes(1);

    // Once the post-404 refresh completes cleanly with gone-away present -> unlocks!
    resolveHeldRefresh([goneSkill]);
    await waitFor(() => {
      expect((screen.getByRole("button", { name: /保存修改/ }) as HTMLButtonElement).disabled).toBe(false);
    });
  });

  it("[R4 P2] late copy completion after switching activeProfile invalidates only default, never work", async () => {
    const defaultSkills: SkillInfo[] = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "default-user", description: "Default user", category: "devops", enabled: true, provenance: "agent" },
    ];
    const workSkills: SkillInfo[] = [
      { name: "maps", description: "Maps", category: "productivity", enabled: true, provenance: "bundled" },
      { name: "work-other", description: "Work other", category: "devops", enabled: true, provenance: "agent" },
    ];

    transportMocks.fetchJSON.mockImplementation((path: string) => {
      if (path === "/api/skills" || path === "/api/skills?include_meta=true") return Promise.resolve(defaultSkills);
      if (path === "/api/skills?profile=work" || path === "/api/skills?profile=work&include_meta=true") return Promise.resolve(workSkills);
      if (path.startsWith("/api/skills/bundled")) {
        return Promise.reject(new Error("HTTP 404: Not Found"));
      }
      if (path.startsWith("/api/skills/content?name=maps")) {
        return Promise.resolve({
          name: "maps",
          content: "---\nname: maps\ndescription: Maps.\n---\n# Maps\n",
          path: "/opt/hermes/skills/maps/SKILL.md",
        });
      }
      return Promise.resolve({
        name: "default-user",
        content: "---\nname: default-user\ndescription: D.\n---\n# D\n",
        path: "/tmp/d/SKILL.md",
      });
    });

    let resolveCopyPost!: (v: unknown) => void;
    transportMocks.postJSON.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCopyPost = resolve;
        }),
    );

    const { qc, rerenderLive } = renderWithQueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /复制内置技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /复制内置技能/ }));
    fireEvent.click(screen.getByRole("button", { name: "创建副本" }));

    await waitFor(() => expect(transportMocks.postJSON).toHaveBeenCalledTimes(1));

    // Switch activeProfile to "work" while POST is in flight!
    profileState.active = "work";
    rerenderLive(1);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "work-other" })).toBeTruthy());
    invalidateSpy.mockClear();

    resolveCopyPost({ success: true });
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["skills", "default"],
        exact: true,
      });
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skill-markdown", "default", "maps-custom"],
      exact: true,
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["skills", "work"] }),
    );
    expect(invalidateSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: ["skill-markdown", "work", "maps-custom"] }),
    );
    expect(screen.getByRole("heading", { level: 1, name: "work-other" })).toBeTruthy();
  });
});
