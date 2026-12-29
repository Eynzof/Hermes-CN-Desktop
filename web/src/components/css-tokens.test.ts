import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const shared = "../../../packages/shared-ui/src";
const css = (file: string) => readFileSync(resolve(__dirname, file), "utf8");
const definitions = ["colors", "z-index"].map((name) => css(`${shared}/tokens/${name}.css`)).join("\n");

it.each([
  ["settings/moa-overlays", ".dialogOverlay", "z-index", "--h-z-dialog-overlay"],
  ["settings/moa-overlays", ".dialogContent", "z-index", "--h-z-dialog"],
  ["chat/preview-rail/preview-rail", '.diffLine[data-kind="del"]', "background", "--h-err-soft"],
  ["../routes/settings-webapp-access", ".statusOff", "background", "--h-bg-soft"],
  // Keep the previously effective shadow across both themes.
  [`${shared}/composites/dropdown-menu/dropdown-menu`, ".content", "box-shadow", "--h-shadow-modal"],
  [`${shared}/components/tooltip/tooltip`, ".bubble", "box-shadow", "--h-shadow-modal"],
])("%s %s uses a defined semantic token", (module, selector, property, token) => {
  const rule = css(`${module}.module.css`).split(`${selector} {`)[1]?.split("}")[0];
  expect(rule).toContain(`${property}: var(${token});`);
  expect(definitions).toContain(`${token}:`);
});

it("P1-4/P1-5/P2-10/UI-02/03/07/10/14: enforces desktop visual/token contracts", () => {
  const semantic = css(`${shared}/tokens/semantic.css`);
  expect(semantic).not.toContain('data-theme="dracula"');
  expect(semantic).not.toContain('data-theme="catppuccin-mocha"');

  for (const mod of [
    "../routes/history",
    "../routes/project-detail",
    "../routes/settings-webapp-access",
    "../routes/console",
  ]) {
    expect(css(`${mod}.module.css`)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  }

  const railCss = css("chat/preview-rail/preview-rail.module.css");
  expect(railCss.split(".wideToggle {")[1]?.split("}")[0]).toContain("background: var(--h-bg-elevated);");
  expect(railCss.split(".iconBtn {")[1]?.split("}")[0]).toContain("background: var(--h-bg-elevated);");

  const detailCss = css("../routes/detail.module.css");
  expect(detailCss.split(".composerBackdrop {")[1]?.split("}")[0]).toContain("mask-image:");
  const groupRoomCss = css("../routes/group-room.module.css");
  expect(groupRoomCss.split(".composerBackdrop {")[1]?.split("}")[0]).toContain("mask-image:");

  const modelsSplitCss = css("../routes/settings-models-split.module.css");
  expect(modelsSplitCss).toContain("--catalog-sticky-bg: var(--h-bg-canvas);");
  expect(modelsSplitCss).toContain("--catalog-sticky-bg: var(--h-bg-soft);");
  const settingsCss = css("../routes/settings.module.css");
  expect(settingsCss.split(".providerGroupHeading {")[1]?.split("}")[0]).toContain(
    "background: var(--catalog-sticky-bg, var(--h-bg-canvas));",
  );
  expect(settingsCss.split("\n.link {")[1]?.split("}")[0]).not.toContain("white-space: nowrap");
  expect(settingsCss.split("\n.linkNowrap {")[1]?.split("}")[0]).toContain("white-space: nowrap");

  expect(css("../routes/im-onboarding.module.css")).toContain("@media (max-width: 1232px)");
  expect(css("settings/settings-moa-panel.module.css")).toContain("@container section-body (max-width: 820px)");

  const hubCss = css("settings/capability-hub.module.css");
  expect(hubCss.split(".row {")[1]?.split("}")[0]).toContain("padding: var(--h-space-3) 0;");
  expect(hubCss).toContain(".stack > .row");
  expect(hubCss.split(".choiceGrid {")[1]?.split("}")[0]).toContain("minmax(320px, 1fr)");

  const topBarCss = css("top-bar/top-bar.module.css");
  expect(topBarCss.split(".sub {")[1]?.split("}")[0]).toContain("max-width: none;");
});
