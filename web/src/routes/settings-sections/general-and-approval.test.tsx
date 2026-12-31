// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { shortcutCheatsheetOpenAtom } from "@/stores/sidebar-collapse";
import { classicModeAtom } from "@/stores/ui";
import { GeneralSection } from "./general-and-approval";

vi.mock("@/hooks/use-autostart", () => ({
  useAutostart: () => ({ supported: false, enabled: false, note: "" }),
}));

beforeEach(() => {
  __resetUiStoreForTests({});
  document.documentElement.removeAttribute("data-classic-no-motion");
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-classic-no-motion");
});

describe("GeneralSection — Classic Mode settings box", () => {
  it("renders all 5 classic mode switches, IME-safe Esc note, master toggle, and syncs data-classic-no-motion", () => {
    const store = createStore();
    render(
      <Provider store={store}>
        <MemoryRouter>
          <GeneralSection />
        </MemoryRouter>
      </Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "快捷键速查表" }));
    expect(store.get(shortcutCheatsheetOpenAtom)).toBe(true);
    expect(screen.getByTestId("classic-mode-section")).toBeTruthy();
    expect(screen.getByText(/搜索框打开、页面有选中文本或中文输入法组词中绝不触发/)).toBeTruthy();
    expect(screen.getByTestId("classic-mode-count").textContent).toBe("默认模式");

    // Toggle individual disableMessageMotion switch
    const motionSwitch = screen.getByRole("switch", { name: "关闭消息出现动效" });
    expect(motionSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(motionSwitch);
    expect(motionSwitch.getAttribute("aria-checked")).toBe("true");
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBe("true");
    expect(screen.getByTestId("classic-mode-count").textContent).toBe("已开启 1/5 项");

    // Master switch enables all 5
    const masterSwitch = screen.getByRole("switch", { name: "全部开启经典交互模式" });
    expect(masterSwitch.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(masterSwitch);
    expect(masterSwitch.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByTestId("classic-mode-count").textContent).toBe("已全部开启");
    expect(store.get(classicModeAtom)).toEqual({
      escStopsGeneration: true,
      alwaysShowStopButton: true,
      keepMultilineOnBlur: true,
      disableMessageMotion: true,
      instantModelPicker: true,
    });

    // Master switch disables all 5 and clears data-classic-no-motion
    fireEvent.click(masterSwitch);
    expect(masterSwitch.getAttribute("aria-checked")).toBe("false");
    expect(document.documentElement.getAttribute("data-classic-no-motion")).toBeNull();
    expect(screen.getByTestId("classic-mode-count").textContent).toBe("默认模式");
  });
});
