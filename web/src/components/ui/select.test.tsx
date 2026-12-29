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

  it("把外框尺寸与布局 style 拆到外层 span，避免 select 与箭头分离", () => {
    render(
      <>
        <Select
          aria-label="上下文压缩引擎"
          style={{
            width: 240,
            minWidth: 160,
            maxWidth: 320,
            marginTop: 8,
            color: "rgb(1, 2, 3)",
            textOverflow: "clip",
          }}
        >
          <option value="compressor">内置</option>
        </Select>
        <Select aria-label="弹性选择" style={{ flex: "0 0 200px" }}>
          <option value="a">A</option>
        </Select>
        <Select aria-label="显式非全宽带宽度" fullWidth={false} style={{ width: 320 }}>
          <option value="auto">自动</option>
        </Select>
      </>,
    );

    const engine = screen.getByRole("combobox", { name: "上下文压缩引擎" }) as HTMLSelectElement;
    const engineWrap = engine.parentElement as HTMLSpanElement;
    expect(engineWrap.style.width).toBe("240px");
    expect(engineWrap.style.minWidth).toBe("160px");
    expect(engineWrap.style.maxWidth).toBe("320px");
    expect(engineWrap.style.marginTop).toBe("8px");
    expect(engineWrap.style.color).toBe("");
    expect(engineWrap.style.textOverflow).toBe("");
    expect(engineWrap.getAttribute("data-full-width")).toBe("false");
    expect(engine.style.width).toBe("");
    expect(engine.style.minWidth).toBe("");
    expect(engine.style.maxWidth).toBe("");
    expect(engine.style.marginTop).toBe("");
    expect(engine.style.color).toBe("rgb(1, 2, 3)");
    expect(engine.style.textOverflow).toBe("clip");

    const flexSelect = screen.getByRole("combobox", { name: "弹性选择" }) as HTMLSelectElement;
    const flexWrap = flexSelect.parentElement as HTMLSpanElement;
    expect(flexWrap.style.flex).toBe("0 0 200px");
    expect(flexWrap.getAttribute("data-full-width")).toBe("false");
    expect(flexSelect.style.flex).toBe("");

    const fixedSelect = screen.getByRole("combobox", { name: "显式非全宽带宽度" }) as HTMLSelectElement;
    const fixedWrap = fixedSelect.parentElement as HTMLSpanElement;
    expect(fixedWrap.style.width).toBe("320px");
    expect(fixedWrap.getAttribute("data-full-width")).toBe("false");
    expect(fixedSelect.style.width).toBe("");
  });

  it("保持普通 fullWidth={true}、fullWidth={false} 及 width: 100% 行为不回归", () => {
    render(
      <>
        <Select aria-label="默认全宽">
          <option value="a">A</option>
        </Select>
        <Select aria-label="非全宽" fullWidth={false}>
          <option value="a">A</option>
        </Select>
        <Select aria-label="显式百分百宽度" style={{ width: "100%" }}>
          <option value="a">A</option>
        </Select>
      </>,
    );

    const full = screen.getByRole("combobox", { name: "默认全宽" }) as HTMLSelectElement;
    expect(full.parentElement?.getAttribute("data-full-width")).toBeNull();
    expect(full.parentElement?.getAttribute("style")).toBeNull();
    expect(full.getAttribute("data-full-width")).toBeNull();

    const compact = screen.getByRole("combobox", { name: "非全宽" }) as HTMLSelectElement;
    expect(compact.parentElement?.getAttribute("data-full-width")).toBe("false");
    expect(compact.parentElement?.getAttribute("style")).toBeNull();
    expect(compact.getAttribute("data-full-width")).toBe("false");

    const explicitFull = screen.getByRole("combobox", { name: "显式百分百宽度" }) as HTMLSelectElement;
    expect(explicitFull.parentElement?.style.width).toBe("100%");
    expect(explicitFull.parentElement?.getAttribute("data-full-width")).toBeNull();
    expect(explicitFull.style.width).toBe("");
  });
});
