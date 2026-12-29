// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CronScheduleBuilder } from "./cron-schedule-builder";

const fixedNow = new Date("2026-12-30T00:00:00.000Z"); // 2026-12-30 08:00 Asia/Shanghai

function Harness({ initialSchedule, initialTimezone = "" }: { initialSchedule: string; initialTimezone?: string }) {
  const [schedule, setSchedule] = useState(initialSchedule);
  const [timezone, setTimezone] = useState(initialTimezone);
  return (
    <div>
      <output data-testid="expr">{schedule}</output>
      <output data-testid="tz">{timezone}</output>
      <CronScheduleBuilder
        schedule={schedule}
        timezone={timezone}
        onScheduleChange={setSchedule}
        onTimezoneChange={setTimezone}
        now={fixedNow}
      />
    </div>
  );
}

afterEach(cleanup);

describe("CronScheduleBuilder", () => {
  it("parses an existing weekly cron into weekly mode and keeps at least one weekday selected", () => {
    render(<Harness initialSchedule="0 9 * * 1" initialTimezone="Asia/Shanghai" />);
    const freq = screen.getByRole("radiogroup", { name: "运行频率" });
    expect(within(freq).getByRole("radio", { name: "每周" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("cron-active-timezone").textContent).toBe("Asia/Shanghai (GMT+8)");

    const mon = screen.getByRole("button", { name: "周一" });
    const wed = screen.getByRole("button", { name: "周三" });
    expect(mon.getAttribute("aria-pressed")).toBe("true");
    // Cannot unselect the sole remaining weekday.
    fireEvent.click(mon);
    expect(screen.getByTestId("expr").textContent).toBe("0 9 * * 1");

    fireEvent.click(wed);
    expect(screen.getByTestId("expr").textContent).toBe("0 9 * * 1,3");
    expect(screen.getByText("解析预览：每周一、三 09:00")).toBeTruthy();

    const runs = screen.getByRole("list", { name: "未来 3 次预计执行时间" });
    expect(within(runs).getAllByRole("listitem")).toHaveLength(3);
  });

  it("parses interval and falls back to custom mode for complex cron expressions", () => {
    const { unmount } = render(<Harness initialSchedule="every 30m" initialTimezone="UTC" />);
    expect(within(screen.getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "间隔重复" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "每 6 小时" }));
    expect(screen.getByTestId("expr").textContent).toBe("every 6h");
    fireEvent.change(screen.getByLabelText("间隔数值"), { target: { value: "4" } });
    fireEvent.change(screen.getByLabelText("间隔单位"), { target: { value: "h" } });
    expect(screen.getByTestId("expr").textContent).toBe("every 4h");
    unmount();

    render(<Harness initialSchedule="0 9-17/2 * 1,6 *" initialTimezone="UTC" />);
    expect(within(screen.getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "自定义 Cron" }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByLabelText("运行计划") as HTMLInputElement).value).toBe("0 9-17/2 * 1,6 *");
  });

  it("shows an inline validation alert on invalid custom expression and updates offset when switching timezone in once mode", () => {
    render(<Harness initialSchedule="2026-12-30T11:00:00+08:00" initialTimezone="Asia/Shanghai" />);
    expect(within(screen.getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "单次执行" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/3 小时后/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText("任务时区"), { target: { value: "Asia/Tokyo" } });
    expect(screen.getByTestId("tz").textContent).toBe("Asia/Tokyo");
    expect(screen.getByTestId("expr").textContent).toBe("2026-12-30T11:00:00+09:00");

    fireEvent.click(within(screen.getByRole("radiogroup", { name: "运行频率" })).getByRole("radio", { name: "自定义 Cron" }));
    fireEvent.change(screen.getByLabelText("运行计划"), { target: { value: "99 99 * * *" } });
    expect(screen.getByRole("alert").textContent).toContain("无效的表达式");
    expect(screen.queryByRole("list", { name: /次预计执行时间/ })).toBeNull();
  });

  it("lets users clear and retype interval values without snapping back to 1", () => {
    render(<Harness initialSchedule="every 30m" initialTimezone="UTC" />);
    const input = screen.getByLabelText("间隔数值") as HTMLInputElement;
    expect(input.value).toBe("30");

    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");
    expect(screen.getByTestId("expr").textContent).toBe("every 30m");

    fireEvent.change(input, { target: { value: "15" } });
    expect(input.value).toBe("15");
    expect(screen.getByTestId("expr").textContent).toBe("every 15m");

    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(input.value).toBe("15");
  });

  it("updates daily time input, preserves parsed value when leaving custom mode, and uses accurate one-shot aria-label", () => {
    render(<Harness initialSchedule="30 14 * * *" initialTimezone="Asia/Shanghai" />);
    expect(within(screen.getByRole("radiogroup", { name: "运行频率" }))
      .getByRole("radio", { name: "每天" }).getAttribute("aria-checked")).toBe("true");
    const timeInput = screen.getByLabelText("执行时间") as HTMLInputElement;
    expect(timeInput.value).toBe("14:30");
    fireEvent.change(timeInput, { target: { value: "16:45" } });
    expect(screen.getByTestId("expr").textContent).toBe("45 16 * * *");

    // Switching custom -> daily preserves parsed time instead of resetting to 09:00.
    const freq = screen.getByRole("radiogroup", { name: "运行频率" });
    fireEvent.click(within(freq).getByRole("radio", { name: "自定义 Cron" }));
    fireEvent.change(screen.getByLabelText("运行计划"), { target: { value: "20 18 * * *" } });
    fireEvent.click(within(freq).getByRole("radio", { name: "每天" }));
    expect((screen.getByLabelText("执行时间") as HTMLInputElement).value).toBe("18:20");
    expect(screen.getByTestId("expr").textContent).toBe("20 18 * * *");

    // Switching custom -> interval preserves parsed interval.
    fireEvent.click(within(freq).getByRole("radio", { name: "自定义 Cron" }));
    fireEvent.change(screen.getByLabelText("运行计划"), { target: { value: "every 45m" } });
    fireEvent.click(within(freq).getByRole("radio", { name: "间隔重复" }));
    expect((screen.getByLabelText("间隔数值") as HTMLInputElement).value).toBe("45");
    expect((screen.getByLabelText("间隔单位") as HTMLSelectElement).value).toBe("m");

    // One-shot list announces exact count (1, not 3).
    fireEvent.click(within(freq).getByRole("radio", { name: "单次执行" }));
    expect(screen.getByRole("list", { name: "未来 1 次预计执行时间" })).toBeTruthy();
  });
});
