// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfileSummary } from "@hermes/protocol";
import { agentRosterKey } from "@/hooks/use-agents";
import type { RosterProfile } from "@/lib/bots/roster";
import { __resetProfileCustomLabelsForTests, setProfileCustomLabel } from "@/lib/profile-display";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { ASSISTANT_AVATAR_KEY, ASSISTANT_DISPLAY_NAME_KEY } from "@/stores/ui";
import { ProfileSelector } from "./profile-selector";

const mocks = vi.hoisted(() => ({
  active: "default",
  profiles: [] as ProfileSummary[],
  mutate: vi.fn(),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => mocks.active,
  useProfiles: () => ({
    data: mocks.profiles,
    isLoading: false,
    isError: false,
  }),
  useSetActiveProfile: () => ({
    mutate: mocks.mutate,
    isPending: false,
  }),
}));

vi.mock("@/lib/runtime", () => ({
  runtime: {
    isManaged: () => true,
    isRemote: () => false,
  },
}));

function makeProfile(name: string, isDefault = false): ProfileSummary {
  return {
    name,
    path: `/profiles/${name}`,
    is_default: isDefault,
    model: null,
    provider: null,
    has_env: false,
    skill_count: 0,
    gateway_running: false,
    description: "",
    description_auto: false,
    distribution_name: null,
    distribution_version: null,
    distribution_source: null,
    has_alias: false,
  };
}

function makeRoster(roster: RosterProfile[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(agentRosterKey, roster);
  return qc;
}

describe("ProfileSelector localized Chinese display", () => {
  beforeEach(() => {
    mocks.active = "default";
    mocks.profiles = [
      makeProfile("default", true),
      makeProfile("cfo"),
      makeProfile("archivist"),
      makeProfile("work-assistant"),
    ];
    mocks.mutate.mockReset();
  });

  afterEach(() => {
    cleanup();
    __resetUiStoreForTests();
    __resetProfileCustomLabelsForTests();
  });

  it("displays 默认档案 in topbar trigger and shows Chinese labels with muted slugs in dropdown", () => {
    setProfileCustomLabel("work-assistant", "我的工作助手");
    const qc = makeRoster([
      {
        name: "cfo",
        isDefault: false,
        displayName: "",
        description: "",
        model: "",
        provider: "",
        hasAvatar: false,
        uiMeta: { "hermes-bots": { title: "财务官", blob: "blob-04" } },
        revisions: {},
        canonical: null,
      },
      {
        name: "archivist",
        isDefault: false,
        displayName: "",
        description: "",
        model: "",
        provider: "",
        hasAvatar: false,
        uiMeta: { "hermes-bots": { title: "档案官", blob: "blob-02" } },
        revisions: {},
        canonical: null,
      },
    ]);

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ProfileSelector variant="topbar" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const trigger = screen.getByTestId("profile-selector-trigger");
    expect(trigger.textContent).toContain("默认档案");
    expect(trigger.getAttribute("aria-label")).toContain("默认档案 (default)");
    expect(trigger.getAttribute("title")).toBeNull();

    fireEvent.click(trigger);

    const menu = screen.getByTestId("profile-selector-menu");
    expect(menu.textContent).toContain("默认档案");
    expect(menu.textContent).toContain("default");
    expect(menu.textContent).toContain("财务官");
    expect(menu.textContent).toContain("cfo");
    expect(menu.textContent).toContain("档案官");
    expect(menu.textContent).toContain("archivist");
    expect(menu.textContent).toContain("我的工作助手");
    expect(menu.textContent).toContain("work-assistant");

    // Every profile option row (including default and plain custom profiles) keeps a consistent avatar slot.
    for (const slug of ["default", "cfo", "archivist", "work-assistant"]) {
      const row = menu.querySelector(`[data-profile-slug="${slug}"]`) as HTMLButtonElement;
      expect(row.querySelector('[data-testid="profile-selector-option-avatar"]')).not.toBeNull();
    }

    fireEvent.click(menu.querySelector('[data-profile-slug="cfo"]') as HTMLButtonElement);
    expect(mocks.mutate).toHaveBeenCalledWith("cfo", expect.any(Object));
  });

  it("displays custom assistant name and Data URL avatar for default profile in trigger and menu", () => {
    const avatar = "data:image/png;base64,iVBORw0KGgo=";
    writeUiValue(ASSISTANT_DISPLAY_NAME_KEY, "Claudia");
    writeUiValue(ASSISTANT_AVATAR_KEY, avatar);
    const qc = makeRoster([]);

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ProfileSelector variant="topbar" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const trigger = screen.getByTestId("profile-selector-trigger");
    expect(trigger.textContent).toContain("Claudia");
    expect(trigger.getAttribute("aria-label")).toContain("Claudia (default)");
    expect(trigger.querySelector("img")?.getAttribute("src")).toBe(avatar);

    fireEvent.click(trigger);

    const menu = screen.getByTestId("profile-selector-menu");
    const defaultRow = menu.querySelector('[data-profile-slug="default"]') as HTMLButtonElement;
    expect(defaultRow.textContent).toContain("Claudia");
    expect(defaultRow.textContent).toContain("default");
    expect(defaultRow.querySelector("img")?.getAttribute("src")).toBe(avatar);
  });
});
