// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { ADVANCED_ITEMS, AdvancedSidebar } from "./advanced-sidebar";

afterEach(() => {
  cleanup();
});

describe("AdvancedSidebar navigation order", () => {
  it("places 关于 at the very bottom below 软件更新", () => {
    const paths = ADVANCED_ITEMS.map((item) => item.path);
    const updatesIdx = paths.indexOf("/updates");
    const aboutIdx = paths.indexOf("/about");

    expect(updatesIdx).toBeGreaterThan(-1);
    expect(aboutIdx).toBe(paths.length - 1);
    expect(updatesIdx).toBe(aboutIdx - 1);

    render(
      <MemoryRouter initialEntries={["/updates"]}>
        <AdvancedSidebar />
      </MemoryRouter>,
    );

    const buttons = screen.getAllByRole("button").map((btn) => btn.textContent?.trim());
    expect(buttons[buttons.length - 2]).toBe("软件更新");
    expect(buttons[buttons.length - 1]).toBe("关于");
  });

  it("does not include 后台服务 (/background), which lives under 配置", () => {
    expect(ADVANCED_ITEMS.some((item) => item.path === "/background" || item.label === "后台服务")).toBe(false);

    render(
      <MemoryRouter initialEntries={["/common"]}>
        <AdvancedSidebar />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("button", { name: "后台服务" })).toBeNull();
  });
});
