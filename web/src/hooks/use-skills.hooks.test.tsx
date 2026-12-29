// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateAttachedSessions } from "@/lib/session-map";
import {
  __bumpSkillSaveSeqForTests,
  __resetSkillSaveGuardForTests,
  isSkillSaveUnverified404,
} from "@/lib/skill-save-guard";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  putJSON: vi.fn(),
  deleteJSON: vi.fn(),
}));

const profileMocks = vi.hoisted(() => ({
  active: "default",
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: transportMocks.fetchJSON,
  postJSON: transportMocks.postJSON,
  putJSON: transportMocks.putJSON,
  deleteJSON: transportMocks.deleteJSON,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => profileMocks.active,
}));

import {
  SKILLS_FOCUS_REFETCH_MIN_GAP_MS,
  useCopyBuiltinSkill,
  useDeleteSkill,
  useInstallOfficialSkill,
  useLockSkill,
  useOfficialOfflineSkills,
  useSkills,
  useUpdateSkillContent,
} from "./use-skills";

function createWrapper() {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 30_000 },
      mutations: { retry: false },
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
  return { qc, wrapper };
}

beforeEach(() => {
  profileMocks.active = "default";
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  __resetSkillSaveGuardForTests();
});

describe("useOfficialOfflineSkills", () => {
  it("queries with offline_only=true and explicit ?profile=, and strictly filters out online stubs", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      skills: [
        {
          name: "local-opt",
          description: "Bundled optional skill",
          source: "official",
          identifier: "official/devops/local-opt",
          trust_level: "builtin",
          repo: "NousResearch/hermes-agent",
          tags: ["ops"],
          category: "devops",
          installed: false,
          offline_available: true,
        },
        {
          name: "online-stub",
          description: "Requires GitHub fetch",
          source: "official",
          identifier: "official/web/online-stub",
          trust_level: "trusted",
          repo: "other/repo",
          tags: [],
          category: "web",
          installed: false,
          offline_available: false,
        },
      ],
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useOfficialOfflineSkills(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/official?offline_only=true&profile=default",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.anything(),
    );
    expect(result.current.data).toEqual({
      supported: true,
      skills: [expect.objectContaining({ name: "local-opt", offline_available: true })],
    });
  });

  it.each(["HTTP 404: Not Found", "HTTP 405: Method Not Allowed", "HTTP 501: Not Implemented"])(
    "degrades gracefully on older Core returning %s",
    async (errMsg) => {
      transportMocks.fetchJSON.mockRejectedValueOnce(new Error(errMsg));

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useOfficialOfflineSkills("work"), { wrapper });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data).toEqual({ supported: false, skills: [] });
    },
  );

  it("degrades gracefully on Core cn.16 payload missing offline_available field", async () => {
    transportMocks.fetchJSON.mockResolvedValueOnce({
      skills: [
        {
          name: "legacy-row",
          description: "From cn.16 without offline_available",
          source: "official",
          identifier: "official/devops/legacy-row",
          trust_level: "builtin",
          repo: "NousResearch/hermes-agent",
          tags: [],
          category: "devops",
          installed: false,
        },
      ],
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useOfficialOfflineSkills(), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual({ supported: false, skills: [] });
  });

  it("aborts in-flight catalog request and never leaks profile A response into profile B", async () => {
    let resolveDefault!: (v: unknown) => void;
    let defaultSignal: AbortSignal | undefined;

    transportMocks.fetchJSON.mockImplementation((path: string, init?: RequestInit) => {
      if (path.includes("profile=default")) {
        defaultSignal = init?.signal ?? undefined;
        return new Promise((resolve) => {
          resolveDefault = resolve;
        });
      }
      return Promise.resolve({
        skills: [
          {
            name: "work-only",
            description: "Work catalog",
            source: "official",
            identifier: "official/devops/work-only",
            trust_level: "builtin",
            repo: "NousResearch/hermes-agent",
            tags: [],
            category: "devops",
            installed: true,
            offline_available: true,
          },
        ],
      });
    });

    const { wrapper } = createWrapper();
    const { result, rerender } = renderHook(
      ({ profile }: { profile: string }) => useOfficialOfflineSkills(profile),
      { wrapper, initialProps: { profile: "default" } },
    );

    await waitFor(() => expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(1));

    // Switch profile while default request is still in-flight
    rerender({ profile: "work" });

    await waitFor(() => expect(result.current.data?.skills[0]?.name).toBe("work-only"));
    expect(defaultSignal?.aborted).toBe(true);

    // Late resolution from profile=default must NEVER overwrite profile=work view
    resolveDefault({
      skills: [
        {
          name: "stale-default",
          description: "Stale",
          source: "official",
          identifier: "official/devops/stale-default",
          trust_level: "builtin",
          repo: "NousResearch/hermes-agent",
          tags: [],
          category: "devops",
          installed: false,
          offline_available: true,
        },
      ],
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.data?.skills.map((s) => s.name)).toEqual(["work-only"]);
  });
});

describe("useInstallOfficialSkill & useDeleteSkill", () => {
  it("POSTs offline official install with explicit profile and invalidates skills queries", async () => {
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      name: "k8s-debug",
      identifier: "official/devops/k8s-debug",
      install_path: "devops/k8s-debug",
      already_installed: false,
      message: "Installed",
    });

    const { qc, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useInstallOfficialSkill("work"), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ identifier: "official/devops/k8s-debug" });
    });

    expect(transportMocks.postJSON).toHaveBeenCalledWith(
      "/api/skills/hub/official/install?profile=work",
      { identifier: "official/devops/k8s-debug", profile: "work" },
      expect.anything(),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["skills"] });
  });

  it("DELETEs user/hub skill with explicit profile (even default) and invalidates skills queries", async () => {
    transportMocks.deleteJSON.mockResolvedValueOnce({
      ok: true,
      name: "my-custom",
      provenance: "agent",
      message: "Deleted",
    });

    const { qc, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useDeleteSkill(), { wrapper });

    await act(async () => {
      await result.current.mutateAsync({ name: "my-custom" });
    });

    expect(transportMocks.deleteJSON).toHaveBeenCalledWith(
      "/api/skills?name=my-custom&profile=default",
      undefined,
      expect.anything(),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["skills"] });
  });

  it("refuses DELETE without sending HTTP request for Python-stripped boundary chars U+0085 / U+001C..U+001F (R3 P0-1)", async () => {
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useDeleteSkill(), { wrapper });

    for (const badName of ["edge\u0085", "\u001cedge", "edge\u001f"]) {
      await expect(
        act(async () => {
          await result.current.mutateAsync({ name: badName });
        }),
      ).rejects.toThrow(/首尾/);
    }
    expect(transportMocks.deleteJSON).not.toHaveBeenCalled();
  });
});

describe("useSkills window-focus refresh (#770)", () => {
  it("refreshes skills on window focus after min gap even inside 30s staleTime without thrashing", async () => {
    let now = 100_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      transportMocks.fetchJSON
        .mockResolvedValueOnce([
          { name: "first", description: "First", category: "other", enabled: true, provenance: "agent" },
        ])
        .mockResolvedValueOnce([
          { name: "first", description: "First", category: "other", enabled: true, provenance: "agent" },
          { name: "newly-dropped", description: "Added externally", category: "other", enabled: true, provenance: "agent" },
        ]);

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useSkills(), { wrapper });

      await waitFor(() => expect(result.current.data).toHaveLength(1));
      expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(1);

      // Rapid focus within throttle window must NOT thrash
      now += SKILLS_FOCUS_REFETCH_MIN_GAP_MS - 500;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(1);

      // Focus after min gap (still well inside 30s staleTime) MUST refresh
      now += 1_000;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() => expect(result.current.data).toHaveLength(2));
      expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(2);
      expect(result.current.data?.[1]?.name).toBe("newly-dropped");

      // Immediate second focus right after refresh must NOT thrash
      act(() => {
        window.dispatchEvent(new Event("focus"));
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("uses exact invalidation so skills focus refresh never double-fetches official-offline catalog, and throttles HTTP 500 bursts (P1-3)", async () => {
    let now = 200_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      let officialCalls = 0;
      let listCalls = 0;
      transportMocks.fetchJSON.mockImplementation((path: string) => {
        if (path.startsWith("/api/skills/hub/official")) {
          officialCalls += 1;
          return Promise.resolve({ skills: [] });
        }
        listCalls += 1;
        return Promise.resolve([]);
      });

      const { wrapper } = createWrapper();
      // Mount both useSkills and useOfficialOfflineSkills (exact SkillsRoute setup)
      const { rerender } = renderHook(
        ({ profile }: { profile: string }) => {
          const list = useSkills(profile);
          const official = useOfficialOfflineSkills(profile);
          return { list, official };
        },
        { wrapper, initialProps: { profile: "default" } },
      );

      await waitFor(() => expect(officialCalls).toBe(1));
      await waitFor(() => expect(listCalls).toBe(1));

      // Switch to work, wait 2.1s, focus ONCE -> official catalog must fire ONLY 1 GET (not 2!)
      rerender({ profile: "work" });
      await waitFor(() => expect(officialCalls).toBe(2));
      await waitFor(() => expect(listCalls).toBe(2));

      now += SKILLS_FOCUS_REFETCH_MIN_GAP_MS + 100;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(officialCalls).toBe(3));
      await waitFor(() => expect(listCalls).toBe(3));
      await act(async () => {
        await Promise.resolve();
      });
      expect(officialCalls).toBe(3);

      // Now simulate HTTP 500 on official catalog and burst focus at 0ms, 40ms, 80ms -> ONLY 1 GET!
      transportMocks.fetchJSON.mockImplementation((path: string) => {
        if (path.startsWith("/api/skills/hub/official")) {
          officialCalls += 1;
          return Promise.reject(new Error("HTTP 500: Internal Server Error"));
        }
        listCalls += 1;
        return Promise.resolve([]);
      });

      now += SKILLS_FOCUS_REFETCH_MIN_GAP_MS + 100;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(officialCalls).toBe(4));

      now += 40;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      now += 40;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(officialCalls).toBe(4);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("useLockSkill & useUpdateSkillContent", () => {
  it("PUTs /api/skills/lock with profile scoping and invalidates only the owning profile's skills cache", async () => {
    transportMocks.putJSON
      .mockResolvedValueOnce({ ok: true, name: "my-skill", locked: true })
      .mockResolvedValueOnce({ ok: true, name: "my-skill", locked: false });

    const { qc, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    // Default profile
    const defaultHook = renderHook(() => useLockSkill(), { wrapper });
    await act(async () => {
      await defaultHook.result.current.mutateAsync({ name: "my-skill", locked: true });
    });

    expect(transportMocks.putJSON).toHaveBeenNthCalledWith(
      1,
      "/api/skills/lock",
      { name: "my-skill", locked: true },
      expect.anything(),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skills", "default"],
      exact: true,
    });

    // Managed secondary profile "work"
    invalidateSpy.mockClear();
    const workHook = renderHook(() => useLockSkill("work"), { wrapper });
    await act(async () => {
      await workHook.result.current.mutateAsync({ name: "my-skill", locked: false });
    });

    expect(transportMocks.putJSON).toHaveBeenNthCalledWith(
      2,
      "/api/skills/lock?profile=work",
      { name: "my-skill", locked: false, profile: "work" },
      expect.anything(),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skills", "work"],
      exact: true,
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: ["skills", "default"],
      exact: true,
    });
  });

  it("PUTs /api/skills/content with profile isolation and refreshes only owning profile's skills and markdown caches", async () => {
    const newContent = "---\nname: my-skill\ndescription: Updated desc.\n---\n# Updated\n";
    transportMocks.putJSON.mockResolvedValueOnce({
      success: true,
      message: "Skill 'my-skill' updated (full rewrite).",
      path: "/tmp/.hermes/profiles/work/skills/my-skill",
    });

    const { qc, wrapper } = createWrapper();
    qc.setQueryData(["skill-markdown", "default", "my-skill"], {
      name: "my-skill",
      content: "---\nname: my-skill\ndescription: Default.\n---\n# Default\n",
      path: "/tmp/.hermes/skills/my-skill/SKILL.md",
    });
    qc.setQueryData(["skill-markdown", "work", "my-skill"], {
      name: "my-skill",
      content: "---\nname: my-skill\ndescription: Old work.\n---\n# Old work\n",
      path: "/tmp/.hermes/profiles/work/skills/my-skill/SKILL.md",
    });
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const { result } = renderHook(() => useUpdateSkillContent("work"), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({
        name: "my-skill",
        content: newContent,
        profile: "work",
      });
    });

    expect(transportMocks.putJSON).toHaveBeenCalledWith(
      "/api/skills/content?profile=work",
      { name: "my-skill", content: newContent, profile: "work" },
      expect.anything(),
    );

    // Work cache updated + invalidated; default cache untouched!
    expect(qc.getQueryData(["skill-markdown", "work", "my-skill"])).toEqual({
      name: "my-skill",
      content: newContent,
      path: "/tmp/.hermes/profiles/work/skills/my-skill/SKILL.md",
    });
    expect(qc.getQueryData(["skill-markdown", "default", "my-skill"])).toEqual({
      name: "my-skill",
      content: "---\nname: my-skill\ndescription: Default.\n---\n# Default\n",
      path: "/tmp/.hermes/skills/my-skill/SKILL.md",
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skills", "work"],
      exact: true,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skill-markdown", "work", "my-skill"],
      exact: true,
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: ["skills", "default"],
      exact: true,
    });
  });

  it("blocks concurrent double PUT for the same (profile, skill) across separate hook mounts (R1 P1-3)", async () => {
    let resolveFirst!: (v: unknown) => void;
    transportMocks.putJSON.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { wrapper } = createWrapper();
    const mount1 = renderHook(() => useUpdateSkillContent("default"), { wrapper });
    const mount2 = renderHook(() => useUpdateSkillContent("default"), { wrapper });

    const firstPromise = mount1.result.current.mutateAsync({
      name: "dup-save",
      content: "---\nname: dup-save\ndescription: v1.\n---\n# v1\n",
      profile: "default",
    });

    await waitFor(() => expect(transportMocks.putJSON).toHaveBeenCalledTimes(1));

    // Unmount first hook and immediately try saving same skill from second mount -> MUST reject without 2nd PUT
    mount1.unmount();
    await expect(
      mount2.result.current.mutateAsync({
        name: "dup-save",
        content: "---\nname: dup-save\ndescription: v2.\n---\n# v2\n",
        profile: "default",
      }),
    ).rejects.toThrow(/尚未完成/);
    expect(transportMocks.putJSON).toHaveBeenCalledTimes(1);

    resolveFirst({ success: true });
    await act(async () => {
      await firstPromise;
    });
  });

  it("drops stale out-of-order PUT completion so it never rolls back newer cached markdown (R1 P1-3)", async () => {
    let resolveStale!: (v: unknown) => void;
    transportMocks.putJSON.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );

    const { qc, wrapper } = createWrapper();
    const newerContent = "---\nname: order-skill\ndescription: Newer v2.\n---\n# v2\n";
    qc.setQueryData(["skill-markdown", "default", "order-skill"], {
      name: "order-skill",
      content: newerContent,
      path: "/tmp/.hermes/skills/order-skill/SKILL.md",
    });

    const { result } = renderHook(() => useUpdateSkillContent("default"), { wrapper });
    const stalePromise = result.current.mutateAsync({
      name: "order-skill",
      content: "---\nname: order-skill\ndescription: Stale v1.\n---\n# v1\n",
      profile: "default",
    });

    await waitFor(() => expect(transportMocks.putJSON).toHaveBeenCalledTimes(1));

    // Simulate a newer save sequence having superseded the in-flight stale request
    __bumpSkillSaveSeqForTests("default", "order-skill");

    resolveStale({ success: true });
    await act(async () => {
      await stalePromise;
    });

    // Newer cached content MUST NOT be rolled back to stale v1!
    expect(qc.getQueryData(["skill-markdown", "default", "order-skill"])).toEqual({
      name: "order-skill",
      content: newerContent,
      path: "/tmp/.hermes/skills/order-skill/SKILL.md",
    });
  });

  it("keeps single-flight save lock stable across WebSocket reconnects (invalidateAttachedSessions) (R2 P1-3)", async () => {
    let resolveFirst!: (v: unknown) => void;
    transportMocks.putJSON.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    const { wrapper } = createWrapper();
    const hook1 = renderHook(() => useUpdateSkillContent("default"), { wrapper });
    const hook2 = renderHook(() => useUpdateSkillContent("default"), { wrapper });

    const p1 = hook1.result.current.mutateAsync({
      name: "ws-skill",
      content: "---\nname: ws-skill\ndescription: v1.\n---\n# v1\n",
      profile: "default",
    });

    await waitFor(() => expect(transportMocks.putJSON).toHaveBeenCalledTimes(1));

    // Simulate WebSocket disconnect/reconnect incrementing attachmentGeneration()
    invalidateAttachedSessions();

    // Concurrent second PUT MUST STILL be rejected (single-flight key did NOT drift!)
    await expect(
      hook2.result.current.mutateAsync({
        name: "ws-skill",
        content: "---\nname: ws-skill\ndescription: v2.\n---\n# v2\n",
        profile: "default",
      }),
    ).rejects.toThrow(/尚未完成/);
    expect(transportMocks.putJSON).toHaveBeenCalledTimes(1);

    resolveFirst({ success: true });
    await act(async () => {
      await p1;
    });
  });

  it("persists 404 save guard and invalidates target profile even if the hook unmounts before PUT rejects (R4 P1-1)", async () => {
    let reject404!: (err: Error) => void;
    transportMocks.putJSON.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          reject404 = reject;
        }),
    );

    const { qc, wrapper } = createWrapper();
    qc.setQueryData(["skills", "default"], [
      { name: "gone-skill", description: "Gone", category: "devops", enabled: true, provenance: "agent" },
    ]);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");

    const { result, unmount } = renderHook(() => useUpdateSkillContent("default"), { wrapper });
    const savePromise = result.current
      .mutateAsync({
        name: "gone-skill",
        content: "---\nname: gone-skill\ndescription: v2.\n---\n# v2\n",
        profile: "default",
      })
      .catch((err) => err);

    await waitFor(() => expect(transportMocks.putJSON).toHaveBeenCalledTimes(1));

    // Switch away (unmount hook) BEFORE PUT returns 404!
    unmount();

    reject404(new Error('HTTP 404: {"detail":"Skill \'gone-skill\' not found."}'));
    const err = await savePromise;
    expect(err).toBeInstanceOf(Error);

    expect(isSkillSaveUnverified404("default", "gone-skill")).toBe(true);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skills", "default"],
      exact: true,
    });
    expect(invalidateSpy).not.toHaveBeenCalledWith({
      queryKey: ["skills", "work"],
      exact: true,
    });
  });

  it("invalidates only the initiating variables.profile on late copy completion after switching active profile (R4 P2)", async () => {
    let resolvePost!: (v: unknown) => void;
    transportMocks.fetchJSON.mockResolvedValueOnce({
      name: "maps",
      content: "---\nname: maps\ndescription: Maps.\n---\n# Maps\n",
      path: "/tmp/.hermes/skills/maps/SKILL.md",
    });
    transportMocks.postJSON.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePost = resolve;
        }),
    );

    const { qc, wrapper } = createWrapper();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    profileMocks.active = "default";

    const { result, rerender } = renderHook(() => useCopyBuiltinSkill(null), { wrapper });
    const copyPromise = result.current.mutateAsync({
      sourceName: "maps",
      name: "maps-custom",
      category: "productivity",
      profile: "default",
    });

    await waitFor(() => expect(transportMocks.postJSON).toHaveBeenCalledTimes(1));

    // Switch active profile to "work" and rerender hook while POST is in flight!
    profileMocks.active = "work";
    rerender();

    resolvePost({ success: true });
    await act(async () => {
      await copyPromise;
    });

    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["skills", "default"],
      exact: true,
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
  });
});
