// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BundledSkillsStatus } from "@hermes/protocol";
import { BundledSkillsBar } from "./bundled-skills-bar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ""; });

const base: BundledSkillsStatus = { off: false, total: 43, enabled: 43, restore_disabled: [], essential: ["hermes-agent"] };

function render(status: BundledSkillsStatus, error: Error | null = null) {
  const onAction = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(<BundledSkillsBar status={status} pending={false} error={error} onAction={onAction} />));
  return { host, onAction, buttons: [...host.querySelectorAll("button")].map((button) => button.textContent) };
}

describe("BundledSkillsBar", () => {
  it("offers only 全部关闭 while everything is on", () => {
    const { host, onAction, buttons } = render(base);
    expect(buttons).toEqual(["全部关闭"]);
    act(() => host.querySelector("button")!.click());
    expect(onAction.mock.calls).toEqual([["off"]]);
  });

  it("offers restore, not another 全部关闭, once switched off", () => {
    const { host, buttons } = render({ ...base, off: true, enabled: 1 });
    expect(buttons).toEqual(["恢复之前的选择", "全部开启"]);
    expect(host.textContent).toContain("新内置技能也保持关闭");
  });

  it("says how many were turned back on by hand since", () => {
    const { host, buttons } = render({ ...base, off: true, enabled: 3 });
    expect(host.textContent).toContain("单独打开了 2 个");
    expect(buttons).toContain("全部关闭");
  });

  it("shows a failed save", () => {
    expect(render(base, new Error("HTTP 500: x")).host.textContent).toContain("没有保存成功");
  });
});
