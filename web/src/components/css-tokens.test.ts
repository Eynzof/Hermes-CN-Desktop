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
