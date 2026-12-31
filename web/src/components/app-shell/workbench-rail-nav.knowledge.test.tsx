// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetWorkbenchExtensionsForTests,
  registerWorkbenchExtension,
} from "@/lib/workbench-extensions";
import {
  hasExtensionKnowledgeOverride,
  hasExtensionKnowledgeRoute,
} from "./workbench-extension-slots";

const knowledgeMocks = vi.hoisted(() => ({
  enabled: true,
}));

vi.mock("@/hooks/use-wiki-memory", () => ({
  useWikiMemoryAvailability: () => ({
    enabled: knowledgeMocks.enabled,
    providerActive: knowledgeMocks.enabled,
    wikiPluginEnabled: knowledgeMocks.enabled,
    wikiPluginInstalled: knowledgeMocks.enabled,
    enabledPlugins: knowledgeMocks.enabled ? ["wander_wiki"] : [],
  }),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-memory-pending", () => ({
  useMemoryPendingSummary: () => ({ data: { pendingCount: 0 } }),
}));

vi.mock("@/hooks/use-status", () => ({
  useStatus: () => ({ data: { version: "1.0.8", gateway_state: "running" }, isError: false, isLoading: false }),
}));

vi.mock("@/hooks/use-group-prefetch", () => ({
  useGroupPrefetchHandlers: () => ({ enterGroupsNav: vi.fn(), cancelGroupsNav: vi.fn() }),
}));

vi.mock("./agent-route-memory", () => ({
  agentRailDestination: () => "/agents",
  isAgentRailLocation: () => false,
  isAgentTaskLocation: () => false,
  parsePathToLocation: (p: string) => ({ pathname: p, search: "" }),
  usePassiveAgents: () => [],
  rememberAgentPath: vi.fn(),
  resetAllAgentNavMemoryForTests: vi.fn(),
  resetRememberedAgentPaths: vi.fn(),
  resolveAgentTaskOwner: () => null,
}));

import { WorkbenchRailNav } from "./workbench-rail-nav";

afterEach(() => {
  knowledgeMocks.enabled = true;
  cleanup();
  __resetWorkbenchExtensionsForTests();
});

describe("WorkbenchRailNav single active highlight on /knowledge, /wiki and /memory/wiki (P1-4)", () => {
  it("keeps 记忆星图 permanently between 产物库 and 看板 even before graph memory is enabled and highlights only 记忆星图 at /knowledge", () => {
    knowledgeMocks.enabled = false;
    const { container } = render(
      <MemoryRouter initialEntries={["/knowledge"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
      </MemoryRouter>,
    );

    const labels = Array.from(container.querySelectorAll("[data-rail-item]")).map((el) =>
      el.getAttribute("aria-label"),
    );
    expect(labels.indexOf("记忆星图")).toBe(labels.indexOf("产物库") + 1);
    expect(labels.indexOf("看板")).toBe(labels.indexOf("记忆星图") + 1);

    const activeButtons = screen
      .getAllByRole("button")
      .filter((btn) => btn.getAttribute("data-active") === "true");
    expect(activeButtons.map((btn) => btn.getAttribute("aria-label"))).toEqual(["记忆星图"]);
  });

  it("highlights only 配置 at /wiki and /memory/wiki while 知识库 fallback stays inactive", () => {
    render(
      <MemoryRouter initialEntries={["/wiki"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
      </MemoryRouter>,
    );

    const wikiActiveButtons = screen
      .getAllByRole("button")
      .filter((btn) => btn.getAttribute("data-active") === "true");
    expect(wikiActiveButtons.map((btn) => btn.getAttribute("aria-label"))).toEqual(["配置"]);

    cleanup();
    render(
      <MemoryRouter initialEntries={["/memory/wiki"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
      </MemoryRouter>,
    );

    const activeButtons = screen
      .getAllByRole("button")
      .filter((btn) => btn.getAttribute("data-active") === "true");
    expect(activeButtons.map((btn) => btn.getAttribute("aria-label"))).toEqual(["配置"]);
  });

  it("lets extension railSlots.knowledge completely replace CommunityWikiRailFallback between 产物库 and 看板", () => {
    registerWorkbenchExtension({
      id: "overlay-ext",
      railSlots: {
        knowledge: {
          label: "组织知识",
          path: "/knowledge",
        },
      },
    });

    const { container } = render(
      <MemoryRouter initialEntries={["/knowledge"]}>
        <WorkbenchRailNav activeRailView="chats" onSelectRailView={vi.fn()} />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("button", { name: "记忆星图" })).toBeNull();
    const labels = Array.from(
      container.querySelectorAll("[data-rail-item], [data-rail-extension]"),
    ).map((el) => el.getAttribute("aria-label"));
    expect(labels.indexOf("组织知识")).toBe(labels.indexOf("产物库") + 1);
    expect(labels.indexOf("看板")).toBe(labels.indexOf("组织知识") + 1);

    const activeButtons = screen
      .getAllByRole("button")
      .filter((btn) => btn.getAttribute("data-active") === "true");
    expect(activeButtons.map((btn) => btn.getAttribute("aria-label"))).toEqual(["组织知识"]);
  });

  it("P1-5: keeps /knowledge route mounted when extension registers only sub-route /knowledge/team or slot without route", () => {
    const subRouteOnly = [
      { id: "sub", routes: [{ path: "/knowledge/team", element: <div /> }] },
    ];
    expect(hasExtensionKnowledgeRoute(subRouteOnly)).toBe(false);
    expect(hasExtensionKnowledgeOverride(subRouteOnly)).toBe(false);

    const slotOnly = [
      { id: "slot", railSlots: { knowledge: { label: "组织知识", path: "/knowledge" } } },
    ];
    expect(hasExtensionKnowledgeRoute(slotOnly)).toBe(false);
    expect(hasExtensionKnowledgeOverride(slotOnly)).toBe(true);

    const exactRoute = [
      { id: "exact", routes: [{ path: "/knowledge", element: <div /> }] },
    ];
    expect(hasExtensionKnowledgeRoute(exactRoute)).toBe(true);
    expect(hasExtensionKnowledgeOverride(exactRoute)).toBe(true);
  });
});
