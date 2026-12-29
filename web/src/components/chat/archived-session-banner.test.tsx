// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArchivedSessionBanner } from "./archived-session-banner";

afterEach(() => {
  cleanup();
});

describe("ArchivedSessionBanner (1.12c)", () => {
  it("renders auto-restore notice and triggers onRestore on button click", () => {
    const onRestore = vi.fn();
    render(<ArchivedSessionBanner archived onRestore={onRestore} />);

    const banner = screen.getByTestId("archived-session-banner");
    expect(banner.textContent).toContain("当前为已归档对话，发送消息将自动恢复");
    const btn = screen.getByTestId("archived-session-restore-btn") as HTMLButtonElement;
    expect(btn.textContent).toContain("恢复到对话列表");
    expect(btn.disabled).toBe(false);

    fireEvent.click(btn);
    expect(onRestore).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when archived is false, disables while restoring, and shows error alert", () => {
    const { container, rerender } = render(
      <ArchivedSessionBanner archived={false} onRestore={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <ArchivedSessionBanner
        archived
        restoring
        error="网络异常，请重试"
        onRestore={vi.fn()}
      />,
    );
    const btn = screen.getByTestId("archived-session-restore-btn") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toContain("恢复中…");
    expect(screen.getByTestId("archived-session-banner-error").textContent).toBe("网络异常，请重试");
  });
});
