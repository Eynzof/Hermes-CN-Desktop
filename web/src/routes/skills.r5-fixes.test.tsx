// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import type { ElectronApiRequestInput, ElectronApiRequestResult } from "@/lib/runtime";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";
import { resetVersionCheck } from "@/lib/version-check";

const profileState = vi.hoisted(() => ({
  active: "default",
  mgmt: null as string | null,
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

// NOTE: Real `@/lib/transport` and `@/lib/version-check` run unmocked here so we prove
// zero PUT requests ever reach `window.hermesDesktop.request` across microtask & /api/version gaps.
import { SkillsRoute } from "./skills";

function okJson(payload: unknown): ElectronApiRequestResult {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  };
}

function errJson(status: number, payload: unknown): ElectronApiRequestResult {
  return {
    ok: false,
    status,
    statusText: String(status),
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  };
}

function renderRealDesktopSkills() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000 },
      mutations: { retry: false },
    },
  });

  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/skills"]}>
        <ConfirmProvider>
          <SkillsRoute />
        </ConfirmProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...view, qc };
}

let desktopRequestMock: ReturnType<
  typeof vi.fn<(input: ElectronApiRequestInput) => Promise<ElectronApiRequestResult>>
>;

beforeEach(() => {
  profileState.active = "default";
  profileState.mgmt = null;
  resetVersionCheck();
  desktopRequestMock = vi.fn();
  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    apiBaseUrl: "http://127.0.0.1:8642",
    backendReady: true,
  };
  window.hermesDesktop = {
    request: desktopRequestMock,
  } as unknown as typeof window.hermesDesktop;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  resetVersionCheck();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
});

describe("Wave 2C-UI Astra R5 real-transport microtask/version-check & 404 single-refetch fixes", () => {
  it("[R5 P0] blocks Save and Lock when skills or skill-markdown is fetching, and on same-turn refetchQueries(B) + verify GET(A) release (0 PUTs to desktop.request)", async () => {
    const dirASkill: SkillInfo = {
      name: "r5-race",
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

    let listCall = 0;
    let contentCall = 0;
    const heldListResolvers: Array<(res: ElectronApiRequestResult) => void> = [];
    const heldContentResolvers: Array<(res: ElectronApiRequestResult) => void> = [];
    let holdNextList = false;
    let holdNextContent = false;

    desktopRequestMock.mockImplementation((req) => {
      if (req.path === "/api/version") {
        return Promise.resolve(okJson({ version: "1.0.3-cn.16" }));
      }
      if (req.path.startsWith("/api/skills/bundled")) {
        return Promise.resolve(errJson(404, { detail: "Not Found" }));
      }
      if ((req.path === "/api/skills" || req.path === "/api/skills?include_meta=true") && (!req.method || req.method === "GET")) {
        listCall += 1;
        if (holdNextList) {
          holdNextList = false;
          return new Promise<ElectronApiRequestResult>((resolve) => {
            heldListResolvers.push(resolve);
          });
        }
        return Promise.resolve(okJson([dirASkill]));
      }
      if (req.path.startsWith("/api/skills/content?name=r5-race") && (!req.method || req.method === "GET")) {
        contentCall += 1;
        if (holdNextContent) {
          holdNextContent = false;
          return new Promise<ElectronApiRequestResult>((resolve) => {
            heldContentResolvers.push(resolve);
          });
        }
        return Promise.resolve(
          okJson({
            name: "r5-race",
            content: "---\nname: r5-race\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/dir-a/SKILL.md",
          }),
        );
      }
      return Promise.resolve(okJson({ ok: true }));
    });

    const { qc } = renderRealDesktopSkills();
    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });

    // 1) Markdown currently fetching -> Lock MUST abort with 0 PUTs
    holdNextContent = true;
    const mdRefetchPromise = qc.refetchQueries({
      queryKey: ["skill-markdown", "default", "r5-race"],
      exact: true,
    });
    await waitFor(() => expect(heldContentResolvers).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => {
      expect(screen.getByText(/正在刷新中/)).toBeTruthy();
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);
    heldContentResolvers.shift()!(
      okJson({
        name: "r5-race",
        content: "---\nname: r5-race\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      }),
    );
    await act(async () => {
      await mdRefetchPromise;
    });

    // 2) Same-turn concurrent release: Lock verify GET(A) + list refetchQueries(B) released back-to-back
    holdNextContent = true;
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(heldContentResolvers).toHaveLength(1));

    holdNextList = true;
    const listRefetch1 = qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    await waitFor(() => expect(heldListResolvers).toHaveLength(1));

    // Release verify GET(dir-a) FIRST, then list refetch(dir-b) in the exact same turn!
    heldContentResolvers.shift()!(
      okJson({
        name: "r5-race",
        content: "---\nname: r5-race\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      }),
    );
    heldListResolvers.shift()!(okJson([dirBSkill]));
    await act(async () => {
      await listRefetch1;
    });

    await waitFor(() => {
      expect(screen.getAllByText(/正在刷新中|路径不一致/).length).toBeGreaterThan(0);
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);

    // Restore clean dir-a state for Save same-turn test
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    });
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draft = "---\nname: r5-race\ndescription: v2.\n---\n# v2\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    // 3) Save while skills list is ALREADY fetching -> fast-blocks with 0 PUTs and preserves draft
    holdNextList = true;
    const listRefetch2 = qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    await waitFor(() => expect(heldListResolvers).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => {
      expect(screen.getByText(/技能列表正在刷新中，已暂缓保存/)).toBeTruthy();
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);
    heldListResolvers.shift()!(okJson([dirASkill]));
    await act(async () => {
      await listRefetch2;
    });

    // 4) Same-turn concurrent release on Save: verify GET(A) starts first, then refetchQueries(B) starts,
    //    then BOTH release back-to-back in the exact same turn -> 0 PUTs and draft preserved!
    holdNextContent = true;
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(heldContentResolvers).toHaveLength(1));

    holdNextList = true;
    const listRefetch3 = qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    await waitFor(() => expect(heldListResolvers).toHaveLength(1));

    // Release verify GET(dir-a) FIRST, then list refetch(dir-b) in the exact same turn!
    heldContentResolvers.shift()!(
      okJson({
        name: "r5-race",
        content: "---\nname: r5-race\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      }),
    );
    heldListResolvers.shift()!(okJson([dirBSkill]));
    await act(async () => {
      await listRefetch3;
    });

    await waitFor(() => {
      expect(screen.getAllByText(/正在刷新中|路径不一致/).length).toBeGreaterThan(0);
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
    expect(listCall).toBeGreaterThanOrEqual(3);
    expect(contentCall).toBeGreaterThanOrEqual(3);
  });

  it("[R5 P0] blocks Save and Lock when /api/version hangs after resetVersionCheck() and list drifts to B before /api/version resolves (0 PUTs to desktop.request)", async () => {
    const dirASkill: SkillInfo = {
      name: "r5-ver-race",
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

    let holdVersion = false;
    const versionResolvers: Array<(res: ElectronApiRequestResult) => void> = [];
    let holdVerifyContent = false;
    const contentResolvers: Array<(res: ElectronApiRequestResult) => void> = [];

    desktopRequestMock.mockImplementation((req) => {
      if (req.path === "/api/version") {
        if (holdVersion) {
          holdVersion = false;
          return new Promise<ElectronApiRequestResult>((resolve) => {
            versionResolvers.push(resolve);
          });
        }
        return Promise.resolve(okJson({ version: "1.0.3-cn.16" }));
      }
      if (req.path.startsWith("/api/skills/bundled")) {
        return Promise.resolve(errJson(404, { detail: "Not Found" }));
      }
      if ((req.path === "/api/skills" || req.path === "/api/skills?include_meta=true") && (!req.method || req.method === "GET")) {
        return Promise.resolve(okJson([dirASkill]));
      }
      if (req.path.startsWith("/api/skills/content?name=r5-ver-race") && (!req.method || req.method === "GET")) {
        if (holdVerifyContent) {
          holdVerifyContent = false;
          return new Promise<ElectronApiRequestResult>((resolve) => {
            contentResolvers.push(resolve);
          });
        }
        return Promise.resolve(
          okJson({
            name: "r5-ver-race",
            content: "---\nname: r5-ver-race\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/dir-a/SKILL.md",
          }),
        );
      }
      return Promise.resolve(okJson({ ok: true }));
    });

    const { qc } = renderRealDesktopSkills();
    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });

    // --- Part A: Lock ---
    holdVerifyContent = true;
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(contentResolvers).toHaveLength(1));

    // Reset version check right before verify GET resolves -> PUT must hit hanging /api/version!
    resetVersionCheck();
    holdVersion = true;
    contentResolvers.shift()!(
      okJson({
        name: "r5-ver-race",
        content: "---\nname: r5-ver-race\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      }),
    );
    await waitFor(() => expect(versionResolvers).toHaveLength(1));

    // While /api/version is hanging, list cache switches to dir-b!
    qc.setQueryData(["skills", "default"], [dirBSkill]);
    versionResolvers.shift()!(okJson({ version: "1.0.3-cn.16" }));

    await waitFor(() => {
      expect(screen.getAllByText(/路径不一致/).length).toBeGreaterThan(0);
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);

    // --- Part B: Save ---
    await act(async () => {
      qc.setQueryData(["skills", "default"], [dirASkill]);
    });
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    const draft = "---\nname: r5-ver-race\ndescription: v2.\n---\n# v2\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    holdVerifyContent = true;
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(contentResolvers).toHaveLength(1));

    resetVersionCheck();
    holdVersion = true;
    contentResolvers.shift()!(
      okJson({
        name: "r5-ver-race",
        content: "---\nname: r5-ver-race\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/dir-a/SKILL.md",
      }),
    );
    await waitFor(() => expect(versionResolvers).toHaveLength(1));

    // While /api/version is hanging, list cache switches to dir-b!
    qc.setQueryData(["skills", "default"], [dirBSkill]);
    versionResolvers.shift()!(okJson({ version: "1.0.3-cn.16" }));

    await waitFor(() => {
      expect(screen.getAllByText(/路径不一致/).length).toBeGreaterThan(0);
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
  });

  it("[R5 P2] mounted editor receiving PUT 404 triggers exactly ONE GET /api/skills refresh (no duplicate/aborted refetch)", async () => {
    const goneSkill: SkillInfo = {
      name: "r5-gone",
      description: "Will 404",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/r5-gone",
      skill_file: "/home/u/.hermes/skills/r5-gone/SKILL.md",
    };

    let listGetCount = 0;
    let post404ListGets = 0;
    let put404Sent = false;

    desktopRequestMock.mockImplementation((req) => {
      if (req.path === "/api/version") {
        return Promise.resolve(okJson({ version: "1.0.3-cn.16" }));
      }
      if (req.path.startsWith("/api/skills/bundled")) {
        return Promise.resolve(errJson(404, { detail: "Not Found" }));
      }
      if ((req.path === "/api/skills" || req.path === "/api/skills?include_meta=true") && (!req.method || req.method === "GET")) {
        listGetCount += 1;
        if (put404Sent) {
          post404ListGets += 1;
          return Promise.resolve(okJson([]));
        }
        return Promise.resolve(okJson([goneSkill]));
      }
      if (req.path.startsWith("/api/skills/content?name=r5-gone") && (!req.method || req.method === "GET")) {
        return Promise.resolve(
          okJson({
            name: "r5-gone",
            content: "---\nname: r5-gone\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/r5-gone/SKILL.md",
          }),
        );
      }
      if (req.path === "/api/skills/content" && req.method === "PUT") {
        put404Sent = true;
        return Promise.resolve(errJson(404, { detail: "Skill 'r5-gone' not found." }));
      }
      return Promise.resolve(okJson({ ok: true }));
    });

    renderRealDesktopSkills();
    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), {
      target: { value: "---\nname: r5-gone\ndescription: v2.\n---\n# v2\n" },
    });
    const listGetsBeforeSave = listGetCount;
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));

    await waitFor(() => {
      expect(screen.getByText(/已不存在/)).toBeTruthy();
      expect(post404ListGets).toBeGreaterThanOrEqual(1);
    });

    // Wait a couple ticks to ensure no second duplicate GET /api/skills fires!
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(post404ListGets).toBe(1);
    expect(listGetCount - listGetsBeforeSave).toBe(1);
  });

  it("[R5 P0] legitimate in-flight PUT is not spuriously aborted by a later unrelated list refresh after dispatch", async () => {
    const skillA: SkillInfo = {
      name: "r5-legit",
      description: "Legit",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/r5-legit",
      skill_file: "/home/u/.hermes/skills/r5-legit/SKILL.md",
    };

    let resolvePut!: (res: ElectronApiRequestResult) => void;
    let putCalled = 0;

    desktopRequestMock.mockImplementation((req) => {
      if (req.path === "/api/version") {
        return Promise.resolve(okJson({ version: "1.0.3-cn.16" }));
      }
      if (req.path.startsWith("/api/skills/bundled")) {
        return Promise.resolve(errJson(404, { detail: "Not Found" }));
      }
      if ((req.path === "/api/skills" || req.path === "/api/skills?include_meta=true") && (!req.method || req.method === "GET")) {
        return Promise.resolve(okJson([skillA]));
      }
      if (req.path.startsWith("/api/skills/content?name=r5-legit") && (!req.method || req.method === "GET")) {
        return Promise.resolve(
          okJson({
            name: "r5-legit",
            content: "---\nname: r5-legit\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/r5-legit/SKILL.md",
          }),
        );
      }
      if (req.path === "/api/skills/content" && req.method === "PUT") {
        putCalled += 1;
        return new Promise<ElectronApiRequestResult>((resolve) => {
          resolvePut = resolve;
        });
      }
      return Promise.resolve(okJson({ ok: true }));
    });

    const { qc } = renderRealDesktopSkills();
    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), {
      target: { value: "---\nname: r5-legit\ndescription: v2.\n---\n# v2\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(putCalled).toBe(1));

    // Trigger an unrelated background list refetch AFTER PUT has already reached desktop.request
    await act(async () => {
      await qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
    });

    resolvePut(okJson({ success: true, message: "Saved", path: "/home/u/.hermes/skills/r5-legit" }));
    await waitFor(() => {
      expect(screen.getByText(/已保存/)).toBeTruthy();
    });
  });
});
