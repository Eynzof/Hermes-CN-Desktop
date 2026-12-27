// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(async () => {}),
  createSession: vi.fn<(opts?: { cwd?: string; activate?: boolean; profile?: string }) => Promise<string>>(),
  closeSession: vi.fn(async (_sessionId: string) => {}),
  adoptCreatedSession: vi.fn((_sessionId: string) => {}),
  createAndSendSession: vi.fn<
    (
      payload: { text: string; workspacePath?: string },
      controls: unknown,
      options?: { createSession?: () => Promise<string> },
    ) => Promise<string>
  >(),
}));

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connect: mocks.connect,
    getModelOptions: vi.fn(async () => ({ options: [] })),
    completePath: vi.fn(async () => ({ items: [] })),
    createSession: mocks.createSession,
    closeSession: mocks.closeSession,
    adoptCreatedSession: mocks.adoptCreatedSession,
  }),
}));

vi.mock("@/hooks/use-create-and-send-session", () => ({
  useCreateAndSendSession: () => mocks.createAndSendSession,
}));

vi.mock("@/hooks/use-config", () => ({
  useConfig: () => ({ data: { agent: { reasoning_effort: "low" } } }),
  useModelInfo: () => ({ data: { model: "model-a", provider: "provider-a" }, isLoading: false }),
  useSaveConfig: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("@/hooks/use-model-options", () => ({
  useModelOptions: () => ({ data: null }),
}));

vi.mock("@/hooks/use-skills", () => ({
  useSkills: () => ({
    data: [],
    error: null,
    isError: false,
    isFetching: false,
    isLoading: false,
  }),
}));

vi.mock("@/hooks/use-sessions", () => ({
  useSessions: () => ({ data: { sessions: [] } }),
}));

vi.mock("@/hooks/use-commands-catalog", () => ({
  useCommandsCatalog: () => ({ commands: [], loading: false }),
}));

vi.mock("@/hooks/use-workspace-git-status", () => ({
  listWorkspaceFsEntries: vi.fn(async () => []),
  useWorkspaceGitStatus: () => false,
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
  useProfiles: () => ({ data: [{ name: "default" }] }),
}));

vi.mock("@/lib/route-preload", () => ({
  preloadRoute: vi.fn(),
}));

vi.mock("@/lib/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/runtime")>();
  const runtime = Object.create(actual.runtime, {
    isManaged: { value: () => true },
    getConnectionMode: { value: () => "managed" },
  });
  return { ...actual, runtime };
});

import { PanelComposer } from "./panel-composer";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { writeWorkspacePath } from "@/lib/workspaces";

beforeEach(() => {
  __resetUiStoreForTests();
  window.__HERMES_RUNTIME__ = {
    ...(window.__HERMES_RUNTIME__ ?? {}),
    connectionMode: "managed",
  } as typeof window.__HERMES_RUNTIME__;
  let seq = 0;
  mocks.connect.mockClear();
  mocks.createSession.mockReset().mockImplementation(async () => `draft-${++seq}`);
  mocks.closeSession.mockClear();
  mocks.adoptCreatedSession.mockClear();
  mocks.createAndSendSession.mockReset().mockImplementation(async (_payload, _controls, options) => {
    if (options?.createSession) return await options.createSession();
    return "cold-session";
  });
});

afterEach(() => {
  cleanup();
  __resetUiStoreForTests();
  delete window.__HERMES_RUNTIME__;
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
  vi.clearAllMocks();
});

describe("PanelComposer prewarm workspace reuse", () => {
  it("prewarms with the remembered activeWorkspace and reuses that draft on send", async () => {
    writeWorkspacePath("/workspace/project-a");

    render(
      <MemoryRouter initialEntries={["/"]}>
        <PanelComposer />
      </MemoryRouter>,
    );

    await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(1));
    expect(mocks.createSession).toHaveBeenCalledWith({
      cwd: "/workspace/project-a",
      activate: false,
      profile: undefined,
    });

    const input = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "check model routing" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
    expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({
      text: "check model routing",
      workspacePath: "/workspace/project-a",
    });
    expect(mocks.adoptCreatedSession).toHaveBeenCalledWith("draft-1");
    expect(mocks.closeSession).not.toHaveBeenCalled();
    expect(mocks.createSession).toHaveBeenCalledTimes(1);
    expect(await mocks.createAndSendSession.mock.results[0]?.value).toBe("draft-1");
  });

  it("replaces the prewarmed draft when activeWorkspace changes and reuses the updated draft", async () => {
    writeWorkspacePath("/workspace/project-a");

    render(
      <MemoryRouter initialEntries={["/"]}>
        <PanelComposer />
      </MemoryRouter>,
    );

    await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(1));
    expect(mocks.createSession).toHaveBeenLastCalledWith({
      cwd: "/workspace/project-a",
      activate: false,
      profile: undefined,
    });

    (window as { hermesDesktop?: unknown }).hermesDesktop = {
      pickDirectory: vi.fn(async () => ({ canceled: false, paths: ["/workspace/project-b"] })),
    };
    fireEvent.click(screen.getByRole("button", { name: "选择工作区，当前：/workspace/project-a" }));

    await waitFor(() => expect(mocks.createSession).toHaveBeenCalledTimes(2));
    expect(mocks.closeSession).toHaveBeenCalledWith("draft-1");
    expect(mocks.createSession).toHaveBeenLastCalledWith({
      cwd: "/workspace/project-b",
      activate: false,
      profile: undefined,
    });

    const input = screen.getByRole("textbox", { name: "输入消息" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "send in switched workspace" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(mocks.createAndSendSession).toHaveBeenCalledTimes(1));
    expect(mocks.createAndSendSession.mock.calls[0]?.[0]).toMatchObject({
      text: "send in switched workspace",
      workspacePath: "/workspace/project-b",
    });
    expect(mocks.adoptCreatedSession).toHaveBeenCalledWith("draft-2");
    expect(mocks.closeSession).toHaveBeenCalledTimes(1);
    expect(await mocks.createAndSendSession.mock.results[0]?.value).toBe("draft-2");
  });
});
