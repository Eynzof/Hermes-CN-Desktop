// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillInfo } from "@hermes/protocol";
import { runtime, type ElectronApiRequestInput, type ElectronApiRequestResult } from "@/lib/runtime";
import { ConfirmProvider } from "@/lib/use-confirm";
import { __resetSkillSaveGuardForTests } from "@/lib/skill-save-guard";
import { __resetParkedSkillDraftsForTests } from "@/components/skills/skill-draft-store";
import * as versionCheck from "@/lib/version-check";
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

// Real `@/lib/transport`, `@/lib/version-check`, and `@/lib/runtime` run unmocked.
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

function renderRealSkills() {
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

beforeEach(() => {
  profileState.active = "default";
  profileState.mgmt = null;
  resetVersionCheck();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetVersionCheck();
  __resetSkillSaveGuardForTests();
  __resetParkedSkillDraftsForTests();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
});

describe("Wave 2C-UI Astra R6 dispatch-instant signal getter & dispatch-identity fixes", () => {
  it("[R6 P0] blocks Save and Lock when silent runtime.applyYoloRestartResult rotates sessionToken without dispatching hermes-runtime-changed (0 PUTs to desktop.request)", async () => {
    const skillA: SkillInfo = {
      name: "r6-silent-restart",
      description: "Silent restart",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/r6-silent-restart",
      skill_file: "/home/u/.hermes/skills/r6-silent-restart/SKILL.md",
    };

    let holdVerifyContent = false;
    const contentResolvers: Array<(res: ElectronApiRequestResult) => void> = [];
    const desktopRequestMock = vi.fn(
      (req: ElectronApiRequestInput): Promise<ElectronApiRequestResult> => {
        if (req.path === "/api/version") {
          return Promise.resolve(okJson({ version: "1.0.3-cn.16" }));
        }
        if (req.path.startsWith("/api/skills/bundled")) {
          return Promise.resolve(errJson(404, { detail: "Not Found" }));
        }
        if ((req.path === "/api/skills" || req.path === "/api/skills?include_meta=true") && (!req.method || req.method === "GET")) {
          return Promise.resolve(okJson([skillA]));
        }
        if (
          req.path.startsWith("/api/skills/content?name=r6-silent-restart") &&
          (!req.method || req.method === "GET")
        ) {
          if (holdVerifyContent) {
            holdVerifyContent = false;
            return new Promise<ElectronApiRequestResult>((resolve) => {
              contentResolvers.push(resolve);
            });
          }
          return Promise.resolve(
            okJson({
              name: "r6-silent-restart",
              content: "---\nname: r6-silent-restart\ndescription: v1.\n---\n# v1\n",
              path: "/home/u/.hermes/skills/r6-silent-restart/SKILL.md",
            }),
          );
        }
        return Promise.resolve(okJson({ ok: true }));
      },
    );

    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:8642",
      dashboardApiBaseUrl: "http://127.0.0.1:8642",
      sessionToken: "tok-v1",
      backendReady: true,
    };
    window.hermesDesktop = {
      request: desktopRequestMock,
    } as unknown as typeof window.hermesDesktop;

    renderRealSkills();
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

    // Silent runtime restart rotates sessionToken (same apiBaseUrl, NO hermes-runtime-changed event!)
    // during the final yield right after verify GET resolves.
    contentResolvers.shift()!(
      okJson({
        name: "r6-silent-restart",
        content: "---\nname: r6-silent-restart\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/r6-silent-restart/SKILL.md",
      }),
    );
    queueMicrotask(() => {
      runtime.applyYoloRestartResult({
        ok: true,
        enabled: true,
        effective: true,
        restarted: true,
        sessionToken: "tok-v2",
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/后端连接已切换，已中止锁定操作/)).toBeTruthy();
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);

    // --- Part B: Save ---
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    const draft = "---\nname: r6-silent-restart\ndescription: v2.\n---\n# v2\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    holdVerifyContent = true;
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(contentResolvers).toHaveLength(1));

    contentResolvers.shift()!(
      okJson({
        name: "r6-silent-restart",
        content: "---\nname: r6-silent-restart\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/r6-silent-restart/SKILL.md",
      }),
    );
    queueMicrotask(() => {
      runtime.applyYoloRestartResult({
        ok: true,
        enabled: false,
        effective: false,
        restarted: true,
        sessionToken: "tok-v3",
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/后端连接已切换，已中止保存/)).toBeTruthy();
    });
    expect(desktopRequestMock.mock.calls.filter(([r]) => r.method === "PUT")).toHaveLength(0);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
  });

  it("[R6 P1] does not abort an already-dispatched in-flight PUT when resetVersionCheck ran mid-yield and an unchanged list refresh triggers immediately on dispatch", async () => {
    const skillA: SkillInfo = {
      name: "r6-inflight-ok",
      description: "Inflight ok",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/r6-inflight-ok",
      skill_file: "/home/u/.hermes/skills/r6-inflight-ok/SKILL.md",
    };

    let qcRef!: QueryClient;
    let holdVerifyContent = false;
    const contentResolvers: Array<(res: ElectronApiRequestResult) => void> = [];
    let holdVersion = false;
    const versionResolvers: Array<(res: ElectronApiRequestResult) => void> = [];
    let resolvePut!: (res: ElectronApiRequestResult) => void;
    let putDispatched = 0;

    const desktopRequestMock = vi.fn(
      (req: ElectronApiRequestInput): Promise<ElectronApiRequestResult> => {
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
          return Promise.resolve(okJson([skillA]));
        }
        if (
          req.path.startsWith("/api/skills/content?name=r6-inflight-ok") &&
          (!req.method || req.method === "GET")
        ) {
          if (holdVerifyContent) {
            holdVerifyContent = false;
            return new Promise<ElectronApiRequestResult>((resolve) => {
              contentResolvers.push(resolve);
            });
          }
          return Promise.resolve(
            okJson({
              name: "r6-inflight-ok",
              content: "---\nname: r6-inflight-ok\ndescription: v1.\n---\n# v1\n",
              path: "/home/u/.hermes/skills/r6-inflight-ok/SKILL.md",
            }),
          );
        }
        if (req.path === "/api/skills/content" && req.method === "PUT") {
          putDispatched += 1;
          // Trigger an unchanged list refresh SYNCHRONOUSLY at the exact instant PUT enters desktop.request!
          // Guard MUST already be disarmed so this never aborts the in-flight PUT.
          void qcRef.refetchQueries({ queryKey: ["skills", "default"], exact: true });
          return new Promise<ElectronApiRequestResult>((resolve) => {
            resolvePut = resolve;
          });
        }
        return Promise.resolve(okJson({ ok: true }));
      },
    );

    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "managed",
      apiBaseUrl: "http://127.0.0.1:8642",
      backendReady: true,
    };
    window.hermesDesktop = {
      request: desktopRequestMock,
    } as unknown as typeof window.hermesDesktop;

    const { qc } = renderRealSkills();
    qcRef = qc;

    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));

    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), {
      target: { value: "---\nname: r6-inflight-ok\ndescription: v2.\n---\n# v2\n" },
    });

    holdVerifyContent = true;
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(contentResolvers).toHaveLength(1));

    // Reset version check mid-yield after runGuardedSkillPut's first ensureBackendCompatible()
    // so transport.fetchJSON itself suspends on a new /api/version round-trip!
    contentResolvers.shift()!(
      okJson({
        name: "r6-inflight-ok",
        content: "---\nname: r6-inflight-ok\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/r6-inflight-ok/SKILL.md",
      }),
    );
    queueMicrotask(() => {
      queueMicrotask(() => {
        resetVersionCheck();
        holdVersion = true;
      });
    });

    await waitFor(() => expect(versionResolvers).toHaveLength(1));
    versionResolvers.shift()!(okJson({ version: "1.0.3-cn.16" }));

    await waitFor(() => expect(putDispatched).toBe(1));

    // Flush microtasks & settle unchanged list refresh while PUT is still pending on wire
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByRole("alert")).toBeNull();

    resolvePut(
      okJson({
        success: true,
        message: "Saved",
        path: "/home/u/.hermes/skills/r6-inflight-ok",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText(/已保存/)).toBeTruthy();
    });
  });

  it("[R6 P2] in browser mode (platform=web), aborts before calling globalThis.fetch when list enters fetching on the final microtask (0 PUT fetch calls)", async () => {
    const skillA: SkillInfo = {
      name: "r6-web-zero-fetch",
      description: "Web mode",
      category: "devops",
      enabled: true,
      provenance: "agent",
      source_path: "/home/u/.hermes/skills/r6-web-zero-fetch",
      skill_file: "/home/u/.hermes/skills/r6-web-zero-fetch/SKILL.md",
    };

    let holdVerifyContent = false;
    const contentResolvers: Array<(res: Response) => void> = [];
    let holdList = false;
    const listResolvers: Array<(res: Response) => void> = [];

    const jsonResponse = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      });

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/skills/bundled")) {
        return Promise.resolve(jsonResponse({ detail: "Not Found" }, 404));
      }
      if ((url.endsWith("/api/skills") || url.endsWith("/api/skills?include_meta=true")) && method === "GET") {
        if (holdList) {
          holdList = false;
          return new Promise<Response>((resolve) => {
            listResolvers.push(resolve);
          });
        }
        return Promise.resolve(jsonResponse([skillA]));
      }
      if (url.includes("/api/skills/content?name=r6-web-zero-fetch") && method === "GET") {
        if (holdVerifyContent) {
          holdVerifyContent = false;
          return new Promise<Response>((resolve) => {
            contentResolvers.push(resolve);
          });
        }
        return Promise.resolve(
          jsonResponse({
            name: "r6-web-zero-fetch",
            content: "---\nname: r6-web-zero-fetch\ndescription: v1.\n---\n# v1\n",
            path: "/home/u/.hermes/skills/r6-web-zero-fetch/SKILL.md",
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    });

    // Browser / web mode: NO window.hermesDesktop!
    window.__HERMES_RUNTIME__ = {
      platform: "web",
      connectionMode: "managed",
      backendReady: true,
    };

    const { qc } = renderRealSkills();
    await waitFor(() => expect(screen.getByRole("tab", { name: /我的技能/ })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: /我的技能/ }));
    await waitFor(() => {
      const editBtn = screen.getByRole("button", { name: /编辑 SKILL\.md/ }) as HTMLButtonElement;
      expect(editBtn.disabled).toBe(false);
    });

    const countPutFetchCalls = () =>
      fetchSpy.mock.calls.filter(([, init]) => (init?.method ?? "GET").toUpperCase() === "PUT")
        .length;

    // --- Part A: Lock in browser mode ---
    holdVerifyContent = true;
    fireEvent.click(screen.getByRole("button", { name: /锁定防改写/ }));
    await waitFor(() => expect(contentResolvers).toHaveLength(1));

    // Trigger list refetch inside transport.fetchJSON's OWN internal `await ensureBackendCompatible()`
    // (the 2nd call after verify GET resolves: 1st = runGuardedSkillPut, 2nd = transport.fetchJSON).
    let compatCalls = 0;
    const origEnsure = versionCheck.ensureBackendCompatible;
    const compatSpy = vi.spyOn(versionCheck, "ensureBackendCompatible").mockImplementation(async () => {
      compatCalls += 1;
      await origEnsure();
      if (compatCalls === 2) {
        holdList = true;
        void qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
      }
    });

    contentResolvers.shift()!(
      jsonResponse({
        name: "r6-web-zero-fetch",
        content: "---\nname: r6-web-zero-fetch\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/r6-web-zero-fetch/SKILL.md",
      }),
    );

    await waitFor(() => {
      expect(screen.getByText(/技能列表正在刷新中，已暂缓锁定操作/)).toBeTruthy();
    });
    expect(countPutFetchCalls()).toBe(0);
    compatSpy.mockRestore();

    // Settle held list refresh cleanly before Part B
    await waitFor(() => expect(listResolvers).toHaveLength(1));
    listResolvers.shift()!(jsonResponse([skillA]));
    await waitFor(() => {
      expect(qc.getQueryState(["skills", "default"])?.fetchStatus).toBe("idle");
    });

    // --- Part B: Save in browser mode ---
    fireEvent.click(screen.getByRole("button", { name: /编辑 SKILL\.md/ }));
    const draft = "---\nname: r6-web-zero-fetch\ndescription: v2.\n---\n# v2\n";
    fireEvent.change(screen.getByLabelText("编辑 SKILL.md 内容"), { target: { value: draft } });

    holdVerifyContent = true;
    fireEvent.click(screen.getByRole("button", { name: /保存修改/ }));
    await waitFor(() => expect(contentResolvers).toHaveLength(1));

    let saveCompatCalls = 0;
    const saveCompatSpy = vi.spyOn(versionCheck, "ensureBackendCompatible").mockImplementation(async () => {
      saveCompatCalls += 1;
      await origEnsure();
      if (saveCompatCalls === 2) {
        holdList = true;
        void qc.refetchQueries({ queryKey: ["skills", "default"], exact: true });
      }
    });

    contentResolvers.shift()!(
      jsonResponse({
        name: "r6-web-zero-fetch",
        content: "---\nname: r6-web-zero-fetch\ndescription: v1.\n---\n# v1\n",
        path: "/home/u/.hermes/skills/r6-web-zero-fetch/SKILL.md",
      }),
    );

    await waitFor(() => {
      expect(screen.getByText(/技能列表正在刷新中，已暂缓保存/)).toBeTruthy();
    });
    expect(countPutFetchCalls()).toBe(0);
    expect((screen.getByLabelText("编辑 SKILL.md 内容") as HTMLTextAreaElement).value).toBe(draft);
    saveCompatSpy.mockRestore();

    if (listResolvers.length > 0) {
      listResolvers.shift()!(jsonResponse([skillA]));
    }
  });
});
