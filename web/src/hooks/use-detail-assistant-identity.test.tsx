// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getGatewayClient } from "@/lib/gateway-client";
import { agentRosterKey } from "@/hooks/use-agents";
import type { Agent, RosterProfile } from "@/lib/bots/roster";
import { __resetProfileCustomLabelsForTests, setProfileCustomLabel } from "@/lib/profile-display";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import {
  activeProfileAtom,
  assistantAvatarDataUrlAtom,
  assistantDisplayNameAtom,
} from "@/stores/ui";
import { useDetailAssistantIdentity } from "./use-detail-assistant-identity";

const marcusAgent: Agent = {
  name: "master",
  isDefault: false,
  displayName: "马库斯",
  handle: "marcus",
  label: "马库斯",
  hidden: false,
  description: "主力智能体",
  model: "gpt-5.4",
  provider: "openai",
  hasAvatar: false,
  blob: "blob-03",
  meta: { title: "马库斯", blob: "blob-03" },
  uiMeta: { "hermes-bots": { title: "马库斯", blob: "blob-03" } },
  revisions: {},
  canonical: null,
};

function makeWrapper(opts: {
  activeProfile?: string;
  assistantName?: string;
  assistantAvatar?: string;
  roster?: RosterProfile[];
} = {}) {
  const store = createStore();
  store.set(activeProfileAtom, opts.activeProfile ?? "default");
  if (opts.assistantName !== undefined) store.set(assistantDisplayNameAtom, opts.assistantName);
  if (opts.assistantAvatar !== undefined) store.set(assistantAvatarDataUrlAtom, opts.assistantAvatar);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(agentRosterKey, opts.roster ?? []);
  return ({ children }: { children: ReactNode }) => (
    <Provider store={store}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </Provider>
  );
}

afterEach(() => {
  __resetUiStoreForTests();
  __resetProfileCustomLabelsForTests();
});

describe("useDetailAssistantIdentity (H319 R2)", () => {
  it("resolves non-default agent profile normal conversation to the agent's name, blob, and profile card", () => {
    const wrapper = makeWrapper({ activeProfile: "master", assistantName: "Hermes" });
    const { result } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: null,
          ownerProfile: "master",
        }),
      { wrapper },
    );

    expect(result.current).toMatchObject({
      name: "马库斯",
      blobId: "blob-03",
      profile: "master",
      handle: "marcus",
      agent: marcusAgent,
    });
  });

  it("returns null for default profile ordinary chats so global assistant settings (e.g. Claudia) stay unchanged", () => {
    const wrapper = makeWrapper({ activeProfile: "default", assistantName: "Claudia" });
    const { result } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: null,
          ownerProfile: "default",
        }),
      { wrapper },
    );

    expect(result.current).toBeNull();
  });

  it("preserves original chatAgent identity for Bot Chat permanent conversations", () => {
    const wrapper = makeWrapper({ activeProfile: "default", assistantName: "Claudia" });
    const { result } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: marcusAgent,
          ownerProfile: "master",
        }),
      { wrapper },
    );

    expect(result.current).toMatchObject({
      name: "马库斯",
      blobId: "blob-03",
      profile: "master",
      handle: "marcus",
      agent: marcusAgent,
    });
  });

  it("never bleeds default profile's custom assistant name into another profile and respects same-profile customization", () => {
    // Viewing master's chat while activeProfile is default (Claudia) -> MUST show 马库斯, never Claudia!
    const crossWrapper = makeWrapper({ activeProfile: "default", assistantName: "Claudia" });
    const { result: cross } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: null,
          ownerProfile: "master",
        }),
      { wrapper: crossWrapper },
    );
    expect(cross.current?.name).toBe("马库斯");

    // On master profile itself with user-customized non-default assistant name & custom avatar -> respects custom override.
    const avatar = "data:image/png;base64,iVBORw0KGgo=";
    const sameProfileCustom = makeWrapper({
      activeProfile: "master",
      assistantName: "老马",
      assistantAvatar: avatar,
    });
    const { result: custom } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: null,
          ownerProfile: "master",
        }),
      { wrapper: sameProfileCustom },
    );
    expect(custom.current).toMatchObject({
      name: "老马",
      avatarUrl: avatar,
      blobId: undefined,
      profile: "master",
    });

    // Non-agent custom profile falls back to profileDisplay label + stable fallback blob.
    __resetUiStoreForTests();
    setProfileCustomLabel("work", "工作助手");
    const workWrapper = makeWrapper({ activeProfile: "work", assistantName: "Hermes" });
    const { result: work } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: null,
          ownerProfile: "work",
        }),
      { wrapper: workWrapper },
    );
    expect(work.current).toMatchObject({
      name: "工作助手",
      profile: "work",
    });
    expect(work.current?.blobId).toBeTruthy();
  });

  it("never triggers extra gateway profiles.list RPC when QueryClient disables queries by default", () => {
    const requestSpy = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ profiles: [] });
    const store = createStore();
    store.set(activeProfileAtom, "default");
    const qc = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <Provider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </Provider>
    );

    const { result } = renderHook(
      () =>
        useDetailAssistantIdentity({
          agents: [marcusAgent],
          chatAgent: null,
          ownerProfile: "default",
        }),
      { wrapper },
    );

    expect(result.current).toBeNull();
    expect(requestSpy).not.toHaveBeenCalled();
    requestSpy.mockRestore();
  });
});
