// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BundledSkillsStatus } from "@hermes/protocol";
import { BundledSkillsBar } from "./bundled-skills-bar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ""; });

const base: BundledSkillsStatus = {
  off: false,
  total: 43,
  enabled: 43,
  restore_disabled: [],
  essential: ["artifacts", "hermes-agent", "hermes-agent-skill-authoring"],
};

function render(status: BundledSkillsStatus, error: Error | null = null) {
  const onAction = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(<BundledSkillsBar status={status} pending={false} error={error} onAction={onAction} />));
  return { host, onAction, buttons: [...host.querySelectorAll("button")].map((button) => button.textContent) };
}

describe("BundledSkillsBar", () => {
  it("offers only 全部关闭 while everything is on and notes skipped required skills", () => {
    const { host, onAction, buttons } = render(base);
    expect(buttons).toEqual(["全部关闭"]);
    expect(host.textContent).toContain("自动跳过 3 个系统必选");
    act(() => host.querySelector("button")!.click());
    expect(onAction.mock.calls).toEqual([["off"]]);
  });

  it("offers restore, not another 全部关闭, once switched off with 3 required skills kept", () => {
    const { host, buttons } = render({ ...base, off: true, enabled: 3 });
    expect(buttons).toEqual(["恢复之前的选择", "全部开启"]);
    expect(host.textContent).toContain("仅保留 3 个系统必选");
    expect(host.textContent).toContain("已自动跳过 3 个系统必选技能");
    expect(host.textContent).toContain("新内置技能也保持关闭");
  });

  it("says how many optional skills were turned back on by hand since", () => {
    const { host, buttons } = render({ ...base, off: true, enabled: 5 });
    expect(host.textContent).toContain("单独打开了 2 个");
    expect(host.textContent).toContain("另含 3 个系统必选");
    expect(buttons).toContain("全部关闭");
  });

  it("disables 全部关闭 when every visible built-in skill is required", () => {
    const { host } = render({ ...base, total: 3, enabled: 3 });
    expect(host.querySelector("button")!.disabled).toBe(true);
  });

  it("shows a failed save", () => {
    expect(render(base, new Error("HTTP 500: x")).host.textContent).toContain("没有保存成功");
  });
});
