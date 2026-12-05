// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import { RightPanel, useRightPanelTab } from "./right-panel";
import { RightPanelFrame } from "./right-panel-frame";
import {
  rightPanelActiveTabAtom,
  rightPanelHostsAtom,
  rightPanelLabelAtom,
  rightPanelMaximizedAtom,
  rightPanelOpenAtom,
  rightPanelTabListAtom,
} from "./shell-state";

afterEach(cleanup);

function TabProbe() {
  const tab = useRightPanelTab();
  return <span data-testid="probe">{tab ? `${tab.tab}:${tab.active ? "active" : "hidden"}` : "none"}</span>;
}

describe("RightPanel", () => {
  it("registers its tab, renders into the tab's slot, and unregisters on unmount", () => {
    const store = createStore();
    const host = document.createElement("div");
    document.body.appendChild(host);
    store.set(rightPanelHostsAtom, { activity: host });
    const view = render(
      <Provider store={store}>
        <RightPanel label="执行历史">
          <p>步骤</p>
        </RightPanel>
      </Provider>,
    );
    expect(host.textContent).toBe("步骤");
    expect(store.get(rightPanelLabelAtom)).toBe("执行历史");
    expect(store.get(rightPanelTabListAtom)).toEqual([{ id: "activity", label: "执行历史" }]);

    view.unmount();
    expect(host.textContent).toBe("");
    expect(store.get(rightPanelLabelAtom)).toBeNull();
    expect(store.get(rightPanelTabListAtom)).toEqual([]);
  });

  it("stays registered but renders nothing while collapsed", () => {
    const store = createStore();
    const host = document.createElement("div");
    store.set(rightPanelHostsAtom, { activity: host });
    render(
      <Provider store={store}>
        <RightPanel label="执行历史">
          <p>步骤</p>
        </RightPanel>
      </Provider>,
    );
    act(() => store.set(rightPanelOpenAtom, false));
    expect(host.textContent).toBe("");
    expect(store.get(rightPanelLabelAtom)).toBe("执行历史");

    act(() => store.set(rightPanelOpenAtom, true));
    expect(host.textContent).toBe("步骤");
  });

  it("tells embedded content which tab it is in", () => {
    const store = createStore();
    const host = document.createElement("div");
    store.set(rightPanelHostsAtom, { terminal: host });
    render(
      <Provider store={store}>
        <TabProbe />
        <RightPanel tab="terminal" label="终端">
          <TabProbe />
        </RightPanel>
      </Provider>,
    );
    expect(screen.getByTestId("probe").textContent).toBe("none");
    expect(host.textContent).toBe("terminal:active");
  });

  it("tells hidden tabs they are not visible", () => {
    const store = createStore();
    const activityHost = document.createElement("div");
    const terminalHost = document.createElement("div");
    store.set(rightPanelHostsAtom, { activity: activityHost, terminal: terminalHost });
    render(
      <Provider store={store}>
        <RightPanel label="执行历史">
          <TabProbe />
        </RightPanel>
        <RightPanel tab="terminal" label="终端">
          <TabProbe />
        </RightPanel>
      </Provider>,
    );
    act(() => store.set(rightPanelActiveTabAtom, "terminal"));
    expect(activityHost.textContent).toBe("activity:hidden");
    expect(terminalHost.textContent).toBe("terminal:active");
    act(() => store.set(rightPanelActiveTabAtom, "activity"));
    expect(activityHost.textContent).toBe("activity:active");
    expect(terminalHost.textContent).toBe("terminal:hidden");
  });
});

function renderFrame() {
  const store = createStore();
  store.set(rightPanelOpenAtom, true);
  render(
    <Provider store={store}>
      <RightPanelFrame />
      <RightPanel tab="terminal" label="终端">
        <p>终端内容</p>
      </RightPanel>
      <RightPanel label="执行历史">
        <p>执行历史内容</p>
      </RightPanel>
    </Provider>,
  );
  return store;
}

describe("RightPanelFrame", () => {
  it("lists mounted tabs in the fixed order and shows only the active one", () => {
    const store = renderFrame();
    act(() => store.set(rightPanelActiveTabAtom, "activity"));
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["执行历史", "终端"]);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");

    const activityPane = screen.getByText("执行历史内容").closest("[role=tabpanel]") as HTMLElement;
    const terminalPane = screen.getByText("终端内容").closest("[role=tabpanel]") as HTMLElement;
    expect(activityPane.hidden).toBe(false);
    expect(terminalPane.hidden).toBe(true);

    fireEvent.click(tabs[1]);
    expect(store.get(rightPanelActiveTabAtom)).toBe("terminal");
    expect(activityPane.hidden).toBe(true);
    expect(terminalPane.hidden).toBe(false);
    // 切走的标签只隐藏，内容还在。
    expect(screen.getByText("执行历史内容")).toBeTruthy();
    expect(store.get(rightPanelLabelAtom)).toBe("终端");
  });

  it("moves between tabs with the arrow keys", () => {
    const store = renderFrame();
    act(() => store.set(rightPanelActiveTabAtom, "activity"));
    const [first] = screen.getAllByRole("tab");
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(store.get(rightPanelActiveTabAtom)).toBe("terminal");
    fireEvent.keyDown(screen.getAllByRole("tab")[1], { key: "ArrowRight" });
    expect(store.get(rightPanelActiveTabAtom)).toBe("activity");
    fireEvent.keyDown(screen.getAllByRole("tab")[0], { key: "End" });
    expect(store.get(rightPanelActiveTabAtom)).toBe("terminal");
  });

  it("falls back to the first mounted tab when the remembered one is not on this page", () => {
    const store = createStore();
    store.set(rightPanelActiveTabAtom, "preview");
    render(
      <Provider store={store}>
        <RightPanelFrame />
        <RightPanel label="执行历史">
          <p>执行历史内容</p>
        </RightPanel>
      </Provider>,
    );
    expect(store.get(rightPanelActiveTabAtom)).toBe("activity");
  });

  it("maximizes, restores with Esc, and ignores an Esc a popover already handled", () => {
    const store = renderFrame();
    fireEvent.click(screen.getByRole("button", { name: "放大右侧面板" }));
    expect(store.get(rightPanelMaximizedAtom)).toBe(true);
    expect(screen.getByRole("button", { name: "还原右侧面板" }).getAttribute("aria-pressed")).toBe("true");

    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    act(() => {
      window.dispatchEvent(handled);
    });
    expect(store.get(rightPanelMaximizedAtom)).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(store.get(rightPanelMaximizedAtom)).toBe(false);
  });

  it("collapses the panel (and leaves full screen) from the header", () => {
    const store = renderFrame();
    act(() => store.set(rightPanelMaximizedAtom, true));
    fireEvent.click(screen.getByRole("button", { name: "收起右侧面板" }));
    expect(store.get(rightPanelOpenAtom)).toBe(false);
    expect(store.get(rightPanelMaximizedAtom)).toBe(false);
  });

  it("keeps 'open in new tab' visible but inert for now", () => {
    const store = renderFrame();
    const button = screen.getByRole("button", { name: "在新标签页打开" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(store.get(rightPanelOpenAtom)).toBe(true);
    expect(store.get(rightPanelMaximizedAtom)).toBe(false);
  });
});
