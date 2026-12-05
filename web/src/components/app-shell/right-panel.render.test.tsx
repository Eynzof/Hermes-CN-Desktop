// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import { RightPanel } from "./right-panel";
import { rightPanelHostAtom, rightPanelLabelAtom, rightPanelOpenAtom } from "./shell-state";

afterEach(cleanup);

function setup() {
  const store = createStore();
  const host = document.createElement("aside");
  document.body.appendChild(host);
  store.set(rightPanelHostAtom, host);
  return { store, host };
}

describe("RightPanel", () => {
  it("renders into the shell slot and registers its label", () => {
    const { store, host } = setup();
    const view = render(
      <Provider store={store}>
        <RightPanel label="执行历史">
          <p>步骤</p>
        </RightPanel>
      </Provider>,
    );
    expect(host.textContent).toBe("步骤");
    expect(store.get(rightPanelLabelAtom)).toBe("执行历史");

    view.unmount();
    expect(host.textContent).toBe("");
    expect(store.get(rightPanelLabelAtom)).toBeNull();
  });

  it("stays registered but renders nothing while collapsed", () => {
    const { store, host } = setup();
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
});
