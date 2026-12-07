// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { readUiValue, writeUiValue, __resetUiStoreForTests } from "@/lib/ui-store";
import { TELEMETRY_ENABLED_KEY } from "@/lib/telemetry";
import { TELEMETRY_NOTICE_DISMISSED_KEY, TelemetryNotice } from "./telemetry-notice";

function renderNotice() {
  return render(<Provider store={createStore()}><TelemetryNotice /></Provider>);
}

afterEach(() => cleanup());
beforeEach(() => {
  __resetUiStoreForTests({});
});

describe("TelemetryNotice", () => {
  it("lists the reported fields and lets the user turn telemetry off in place", () => {
    renderNotice();
    expect(screen.getByTestId("telemetry-notice").textContent).toContain("每月更换的随机统计 id");
    const toggle = screen.getByTestId("telemetry-notice-toggle") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(readUiValue(TELEMETRY_ENABLED_KEY, true)).toBe(false);
  });

  it("does not come back once dismissed", () => {
    const { unmount } = renderNotice();
    fireEvent.click(screen.getByText("知道了"));
    expect(screen.queryByTestId("telemetry-notice")).toBeNull();
    expect(readUiValue(TELEMETRY_NOTICE_DISMISSED_KEY, false)).toBe(true);
    unmount();
    renderNotice();
    expect(screen.queryByTestId("telemetry-notice")).toBeNull();
  });

  it("stays hidden for users who already dismissed it", () => {
    writeUiValue(TELEMETRY_NOTICE_DISMISSED_KEY, true);
    renderNotice();
    expect(screen.queryByTestId("telemetry-notice")).toBeNull();
  });
});
