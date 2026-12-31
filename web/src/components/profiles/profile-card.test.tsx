import type { ProfileSummary } from "@hermes/protocol";
import ReactDOMServer from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useProfileDisplayResolver } from "@/hooks/use-profile-display";
import { __resetProfileCustomLabelsForTests } from "@/lib/profile-display";
import { __resetUiStoreForTests, writeUiValue } from "@/lib/ui-store";
import { ASSISTANT_AVATAR_KEY, ASSISTANT_DISPLAY_NAME_KEY } from "@/stores/ui";
import { ProfileCard, type ProfileCardProps } from "./profile-card";

const profile: ProfileSummary = {
  name: "work",
  path: "/profiles/work",
  is_default: false,
  model: "deepseek-v4-pro",
  provider: "deepseek",
  has_env: true,
  skill_count: 12,
  gateway_running: false,
  description: "工作档案",
  description_auto: false,
  distribution_name: null,
  distribution_version: null,
  distribution_source: null,
  has_alias: true,
};

function renderCard(overrides: Partial<ProfileCardProps> = {}) {
  return ReactDOMServer.renderToStaticMarkup(
    <ProfileCard
      profile={profile}
      isActive={false}
      isSwitching={false}
      switchDisabled={false}
      onSetActive={vi.fn()}
      onEditModel={vi.fn()}
      onEditDescription={vi.fn()}
      onEditSoul={vi.fn()}
      onManageSkills={vi.fn()}
      onRename={vi.fn()}
      onDelete={vi.fn()}
      fetchSetupCommand={vi.fn()}
      {...overrides}
    />,
  );
}

describe("ProfileCard", () => {
  it("exposes switching as a primary card action for inactive profiles", () => {
    const html = renderCard();

    expect(html).toContain('aria-label="切换到 work 档案"');
    expect(html).toContain(">切换</button>");
    expect(html).not.toContain("设为默认");
  });

  it("uses the current badge instead of a redundant switch button", () => {
    const html = renderCard({ isActive: true });

    expect(html).toContain(">当前</span>");
    expect(html).not.toContain("切换到 work 档案");
  });

  it("marks the profile a profile card's 档案设置 link points at", () => {
    expect(renderCard({ focused: true })).toContain('data-focused="true"');
    expect(renderCard()).not.toContain("data-focused");
    expect(renderCard()).toContain('data-profile="work"');
  });

  afterEach(() => {
    __resetUiStoreForTests();
    __resetProfileCustomLabelsForTests();
  });

  it("shows an accessible pending state while switching", () => {
    const html = renderCard({ isSwitching: true, switchDisabled: true });

    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("切换中…");
    expect(html).toContain("disabled");
  });

  it("renders custom assistant name and Data URL avatar for default profile without QueryClientProvider", () => {
    const avatar = "data:image/png;base64,iVBORw0KGgo=";
    writeUiValue(ASSISTANT_DISPLAY_NAME_KEY, "Claudia");
    writeUiValue(ASSISTANT_AVATAR_KEY, avatar);

    const html = renderCard({
      profile: { ...profile, name: "default", is_default: true },
    });

    expect(html).toContain(">Claudia</span>");
    expect(html).toContain(">default</span>");
    expect(html).toContain(`src="${avatar}"`);

    // P2-1: SSR / cross-test ui-store resets must immediately sync without stale Jotai atom state
    __resetUiStoreForTests({
      [ASSISTANT_DISPLAY_NAME_KEY]: "Nova",
      [ASSISTANT_AVATAR_KEY]: "",
    });
    const afterReset = renderCard({
      profile: { ...profile, name: "default", is_default: true },
    });
    expect(afterReset).toContain(">Nova</span>");
    expect(afterReset).not.toContain(">Claudia</span>");
    expect(afterReset).not.toContain(`src="${avatar}"`);
  });

  it("P2-1: useProfileDisplayResolver stays synchronized across SSR renders and ui-store resets", () => {
    const avatar = "data:image/png;base64,iVBORw0KGgo=";
    function ResolverProbe() {
      const { resolve } = useProfileDisplayResolver();
      const info = resolve("default");
      return (
        <div
          data-label={info.label}
          data-avatar={info.avatarAgent?.avatarDataUrl ?? ""}
        />
      );
    }

    __resetUiStoreForTests({
      [ASSISTANT_DISPLAY_NAME_KEY]: "Claudia",
      [ASSISTANT_AVATAR_KEY]: avatar,
    });
    const first = ReactDOMServer.renderToStaticMarkup(<ResolverProbe />);
    expect(first).toContain('data-label="Claudia"');
    expect(first).toContain(`data-avatar="${avatar}"`);

    __resetUiStoreForTests({
      [ASSISTANT_DISPLAY_NAME_KEY]: "Nova",
      [ASSISTANT_AVATAR_KEY]: "",
    });
    const second = ReactDOMServer.renderToStaticMarkup(<ResolverProbe />);
    expect(second).toContain('data-label="Nova"');
    expect(second).toContain('data-avatar=""');
  });
});
