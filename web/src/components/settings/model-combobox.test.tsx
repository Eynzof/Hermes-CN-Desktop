// @vitest-environment jsdom

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Dialog, DropdownMenu, Popover } from "@hermes/shared-ui";
import { ModelCombobox, filterOptions } from "./model-combobox";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const POPOVER_CSS_PATH = path.resolve(
  TEST_DIR,
  "../../../../packages/shared-ui/src/composites/popover/popover.module.css",
);
const COMBOBOX_CSS_PATH = path.resolve(TEST_DIR, "model-combobox.module.css");

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    value: ResizeObserverStub,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: () => undefined,
  });
});

afterEach(() => {
  cleanup();
  document.body.removeAttribute("data-scroll-locked");
});

describe("filterOptions", () => {
  const all = ["deepseek-v4-flash", "deepseek-v4-pro", "qwen3-coder-plus", "glm-5.1"];

  it("returns all options for an empty query", () => {
    expect(filterOptions(all, "")).toEqual(all);
  });

  it("filters case-insensitively by substring", () => {
    expect(filterOptions(all, "deepseek")).toEqual(["deepseek-v4-flash", "deepseek-v4-pro"]);
    expect(filterOptions(all, "DEEPSEEK")).toEqual(["deepseek-v4-flash", "deepseek-v4-pro"]);
  });

  it("returns empty array when nothing matches", () => {
    expect(filterOptions(all, "claude")).toEqual([]);
  });
});

describe("ModelCombobox accessibility", () => {
  it("keeps its list relationship valid and reports the actual expanded state", async () => {
    render(
      <ModelCombobox
        label="默认模型"
        value="hermes-model"
        onChange={() => undefined}
        options={["hermes-model"]}
      />,
    );

    const combobox = screen.getByRole("combobox", { name: "默认模型" });
    const listId = combobox.getAttribute("aria-controls");

    expect(listId).toBeTruthy();
    expect(document.getElementById(listId!)).not.toBeNull();
    await waitFor(() => expect(combobox.getAttribute("aria-expanded")).toBe("false"));

    fireEvent.click(combobox);
    await waitFor(() => expect(combobox.getAttribute("aria-expanded")).toBe("true"));
    expect(document.getElementById(listId!)).not.toBeNull();

    fireEvent.keyDown(combobox, { key: "Escape" });
    await waitFor(() => expect(combobox.getAttribute("aria-expanded")).toBe("false"));
    expect(document.getElementById(listId!)).not.toBeNull();
  });
});

it("已配置但未列出的模型仍可按原 ID 选择", async () => {
  let selected = "";
  render(<ModelCombobox label="模型" value="new" options={["old", "new"]}
    missingFromServer={id => id === "old"} onChange={id => { selected = id; }} />);
  fireEvent.click(screen.getByRole("combobox", { name: "模型" }));
  const note = await screen.findByText("已配置（服务商未列出）");
  const option = note.closest('[role="option"]')!;
  expect(option.textContent).toContain("old");
  fireEvent.click(option);
  expect(selected).toBe("old");
});

describe("Portal scroll-lock propagation guard and ModelCombobox scroll layout", () => {
  it("stops wheel and touchmove from reaching document inside a modal Dialog while preserving custom handlers", async () => {
    const docWheel = vi.fn();
    const docTouchMove = vi.fn();
    const customWheel = vi.fn();
    const customTouchMove = vi.fn();
    document.addEventListener("wheel", docWheel);
    document.addEventListener("touchmove", docTouchMove);
    try {
      const options = Array.from({ length: 250 }, (_, i) => `vendor/model-${i}`);
      render(
        <Dialog.Root open>
          <Dialog.Portal>
            <Dialog.Overlay />
            <Dialog.Content aria-label="添加自定义服务商" aria-describedby={undefined}>
              <Dialog.Title>添加自定义服务商</Dialog.Title>
              <Popover.Root open>
                <Popover.Trigger asChild>
                  <button type="button">触发</button>
                </Popover.Trigger>
                <Popover.Portal>
                  <Popover.Content
                    data-testid="guarded-popover"
                    onWheel={customWheel}
                    onTouchMove={customTouchMove}
                  >
                    <div data-testid="popover-inner">滚动项</div>
                  </Popover.Content>
                </Popover.Portal>
              </Popover.Root>
              <ModelCombobox
                label="默认模型"
                value=""
                onChange={() => undefined}
                options={options}
              />
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>,
      );

      await waitFor(() => expect(document.body.hasAttribute("data-scroll-locked")).toBe(true));

      const inner = screen.getByTestId("popover-inner");
      const wheelEvt = new Event("wheel", { bubbles: true, cancelable: true });
      inner.dispatchEvent(wheelEvt);
      expect(customWheel).toHaveBeenCalledTimes(1);
      expect(docWheel).not.toHaveBeenCalled();
      expect(wheelEvt.defaultPrevented).toBe(false);

      const touchEvt = new Event("touchmove", { bubbles: true, cancelable: true });
      inner.dispatchEvent(touchEvt);
      expect(customTouchMove).toHaveBeenCalledTimes(1);
      expect(docTouchMove).not.toHaveBeenCalled();
      expect(touchEvt.defaultPrevented).toBe(false);

      // Pinch-zoom (ctrlKey wheel / multi-touch) still bubbles for allowPinchZoom.
      const pinchWheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, ctrlKey: true });
      inner.dispatchEvent(pinchWheel);
      expect(customWheel).toHaveBeenCalledTimes(2);
      expect(docWheel).toHaveBeenCalledTimes(1);

      const combobox = screen.getByRole("combobox", { name: "默认模型" });
      fireEvent.click(combobox);
      await waitFor(() => expect(combobox.getAttribute("aria-expanded")).toBe("true"));
      const listId = combobox.getAttribute("aria-controls");
      expect(listId).toBeTruthy();
      const list = document.getElementById(listId!)!;
      expect(list.getAttribute("role")).toBe("listbox");
      const footer = screen.getByText("还有 50 个，继续输入可缩小范围");
      expect(list.contains(footer)).toBe(false);
      expect(list.parentElement?.contains(footer)).toBe(true);

      const listWheel = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 300 });
      list.dispatchEvent(listWheel);
      expect(docWheel).toHaveBeenCalledTimes(1);
      expect(listWheel.defaultPrevented).toBe(false);
    } finally {
      document.removeEventListener("wheel", docWheel);
      document.removeEventListener("touchmove", docTouchMove);
    }
  });

  it("lets wheel events bubble when body is not scroll-locked", () => {
    const docWheel = vi.fn();
    document.addEventListener("wheel", docWheel);
    try {
      render(
        <Popover.Root open>
          <Popover.Trigger asChild>
            <button type="button">触发</button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content>
              <div data-testid="unlocked-inner">内容</div>
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>,
      );
      expect(document.body.hasAttribute("data-scroll-locked")).toBe(false);
      screen.getByTestId("unlocked-inner").dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
      expect(docWheel).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("wheel", docWheel);
    }
  });

  it("guards DropdownMenu.Content and preserves custom onWheel / onTouchMove", async () => {
    const docWheel = vi.fn();
    const docTouchMove = vi.fn();
    const customWheel = vi.fn();
    const customTouchMove = vi.fn();
    document.body.setAttribute("data-scroll-locked", "1");
    document.addEventListener("wheel", docWheel);
    document.addEventListener("touchmove", docTouchMove);
    try {
      render(
        <DropdownMenu.Root open modal={false}>
          <DropdownMenu.Trigger asChild>
            <button type="button">菜单</button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content onWheel={customWheel} onTouchMove={customTouchMove}>
              <DropdownMenu.Item>条目 1</DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>,
      );
      const item = await screen.findByText("条目 1");
      item.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 120 }));
      item.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true }));
      expect(customWheel).toHaveBeenCalledTimes(1);
      expect(customTouchMove).toHaveBeenCalledTimes(1);
      expect(docWheel).not.toHaveBeenCalled();
      expect(docTouchMove).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("wheel", docWheel);
      document.removeEventListener("touchmove", docTouchMove);
    }
  });

  it("keeps popover.module.css in @layer composites and pins ModelCombobox footer outside the scroller", () => {
    const popoverCss = fs.readFileSync(POPOVER_CSS_PATH, "utf8");
    expect(popoverCss).toMatch(/^@layer composites\s*\{/);

    const comboboxCss = fs.readFileSync(COMBOBOX_CSS_PATH, "utf8");
    const panelBlock = comboboxCss.match(/\.panel\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(panelBlock).toContain("display: flex;");
    expect(panelBlock).toContain("flex-direction: column;");
    expect(panelBlock).toContain("overflow: hidden;");

    const listBlock = comboboxCss.match(/\.list\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(listBlock).toContain("max-height: 240px;");
    expect(listBlock).toContain("overflow-y: auto;");
    expect(listBlock).toContain("overscroll-behavior: contain;");

    const footerBlock = comboboxCss.match(/\.footer\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(footerBlock).toContain("flex-shrink: 0;");
  });
});
