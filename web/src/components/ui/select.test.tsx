// @vitest-environment jsdom
// 共享 Select：样式改成和输入框一致后，行为不变——还是原生 <select>，
// 读屏按名字找得到、键盘可操作、value/onChange/disabled 照旧，箭头对读屏隐藏。
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Input, Select } from "@hermes/shared-ui";

afterEach(cleanup);

describe("Select", () => {
  it("仍是带名字的原生下拉框，值和 onChange 不变", () => {
    const onChange = vi.fn();
    const ref = createRef<HTMLSelectElement>();
    render(
      <Select ref={ref} aria-label="服务商" value="auto" onChange={onChange}>
        <option value="auto">自动选择 · auto</option>
        <option value="openrouter">OpenRouter · openrouter</option>
      </Select>,
    );

    const select = screen.getByRole("combobox", { name: "服务商" });
    expect(select.tagName).toBe("SELECT");
    expect(ref.current).toBe(select);
    expect(select).toHaveProperty("value", "auto");

    fireEvent.change(select, { target: { value: "openrouter" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "自动选择 · auto",
      "OpenRouter · openrouter",
    ]);
  });

  it("和 Input 用同一套盒子样式与尺寸，箭头对读屏隐藏", () => {
    render(
      <>
        <Input aria-label="超时" />
        <Select aria-label="模式" controlSize="sm" className="extra">
          <option value="a">A</option>
        </Select>
      </>,
    );
    const input = screen.getByRole("textbox", { name: "超时" });
    const select = screen.getByRole("combobox", { name: "模式" });

    // .control 是 Input 的盒子类；Select 必须带上同一个类，才能保证同高、同边框、直角。
    const inputBoxClass = input.className.split(/\s+/)[0];
    expect(inputBoxClass).toBeTruthy();
    expect(select.classList.contains(inputBoxClass)).toBe(true);
    expect(select.classList.contains("extra")).toBe(true);
    expect(select.getAttribute("data-size")).toBe("sm");

    const icon = select.parentElement?.querySelector("svg");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(icon?.getAttribute("focusable")).toBe("false");
  });

  it("禁用时下拉框和箭头一起变灰", () => {
    render(
      <Select aria-label="渠道" disabled>
        <option value="stable">stable</option>
      </Select>,
    );
    const select = screen.getByRole("combobox", { name: "渠道" });
    expect(select).toHaveProperty("disabled", true);
    expect(select.parentElement?.getAttribute("data-disabled")).toBe("true");
  });
});
