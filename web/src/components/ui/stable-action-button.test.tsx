// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StableActionButton } from "./stable-action-button";

afterEach(cleanup);

describe("StableActionButton", () => {
  it("renders ghost sizing layers for idle, busy, and reserved labels while keeping accessible name clean", () => {
    const onClick = vi.fn();
    const { rerender } = render(
      <StableActionButton
        label="允许执行"
        busyLabel="发送中…"
        reserveLabels={["已处理规则"]}
        onClick={onClick}
      />,
    );

    const btn = screen.getByRole("button", { name: "允许执行" });
    expect(btn.hasAttribute("disabled")).toBe(false);
    expect(btn.getAttribute("aria-busy")).toBeNull();
    expect(btn.querySelector('[data-active-layer] [data-loading-indicator="true"]')).toBeNull();

    // Ghost layers reserve width for every state in grid cell 1/1 without polluting aria name.
    const ghosts = btn.querySelectorAll('[aria-hidden="true"][data-ghost-layer]');
    expect(ghosts).toHaveLength(3);
    expect(Array.from(ghosts).map((el) => el.textContent)).toEqual([
      "允许执行",
      "发送中…",
      "已处理规则",
    ]);

    fireEvent.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);

    // Toggle to busy: shows inline spinner, locks disabled + aria-busy, preserves identical ghost set.
    rerender(
      <StableActionButton
        label="允许执行"
        busyLabel="发送中…"
        reserveLabels={["已处理规则"]}
        busy
        onClick={onClick}
      />,
    );

    const busyBtn = screen.getByRole("button", { name: "发送中…" });
    expect(busyBtn.hasAttribute("disabled")).toBe(true);
    expect(busyBtn.getAttribute("aria-busy")).toBe("true");
    expect(busyBtn.querySelector('[data-active-layer="busy"] [data-loading-indicator="true"]')).toBeTruthy();

    // Exact same ghost layers remain mounted so CSS Grid column track width never shifts.
    const busyGhosts = busyBtn.querySelectorAll('[aria-hidden="true"][data-ghost-layer]');
    expect(Array.from(busyGhosts).map((el) => el.textContent)).toEqual([
      "允许执行",
      "发送中…",
      "已处理规则",
    ]);

    fireEvent.click(busyBtn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("supports label switching (e.g. 复制 ↔ 已复制) without losing reserved width layers", () => {
    const { rerender } = render(
      <StableActionButton label="复制" reserveLabels={["复制", "已复制"]} />,
    );
    expect(screen.getByRole("button", { name: "复制" })).toBeTruthy();

    rerender(<StableActionButton label="已复制" reserveLabels={["复制", "已复制"]} />);
    const copiedBtn = screen.getByRole("button", { name: "已复制" });
    const ghostTexts = Array.from(
      copiedBtn.querySelectorAll('[aria-hidden="true"][data-ghost-layer]'),
    ).map((el) => el.textContent);
    expect(ghostTexts).toContain("复制");
    expect(ghostTexts).toContain("已复制");
  });
});
