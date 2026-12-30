// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Popover } from "@hermes/shared-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionContextMenu } from "./session-context-menu";
import { SessionRowMenu } from "./session-row-menu";

afterEach(cleanup);

function renderMenu(
  opts: {
    pinned?: boolean;
    onTogglePin?: () => void;
    onMove?: (projectId: string) => void;
    onCopySessionId?: () => void;
  } = {},
) {
  const onTogglePin = opts.onTogglePin ?? vi.fn<() => void>();
  const onMove = opts.onMove ?? vi.fn<(projectId: string) => void>();
  const onCopySessionId = opts.onCopySessionId ?? vi.fn<() => void>();
  const noop = () => {};
  render(
    <Popover.Root open>
      <Popover.Trigger>⋯</Popover.Trigger>
      <SessionRowMenu
        pinned={opts.pinned ?? false}
        onTogglePin={onTogglePin}
        onRename={noop}
        onBranch={noop}
        onCopySessionId={onCopySessionId}
        onExport={noop}
        onArchive={noop}
        onDelete={noop}
        currentProjectId="p-current"
        moveTargets={[
          { id: "p-current", name: "当前项目", path: "/srv/current" },
          { id: "p-other", name: "另一个项目", path: "/srv/other" },
          { id: "p-empty", name: "空项目", path: "" },
        ]}
        onMoveToProject={onMove}
      />
    </Popover.Root>,
  );
  return { onTogglePin, onMove, onCopySessionId };
}

describe("会话菜单：固定到上方、移到项目与复制会话 ID", () => {
  it("H269: 未固定时第一项显示「固定到上方」，已固定时显示「取消固定」并触发回调", () => {
    const onTogglePin = vi.fn();
    renderMenu({ pinned: false, onTogglePin });
    const items = screen.getAllByRole("menuitem");
    expect(items[0]?.textContent).toContain("固定到上方");
    fireEvent.click(screen.getByRole("menuitem", { name: "固定到上方" }));
    expect(onTogglePin).toHaveBeenCalledTimes(1);

    cleanup();
    const onUnpin = vi.fn();
    renderMenu({ pinned: true, onTogglePin: onUnpin });
    const pinnedItems = screen.getAllByRole("menuitem");
    expect(pinnedItems[0]?.textContent).toContain("取消固定");
    fireEvent.click(screen.getByRole("menuitem", { name: "取消固定" }));
    expect(onUnpin).toHaveBeenCalledTimes(1);
  });
  it("展开后列出别的项目，没有文件夹的不能选", () => {
    const { onMove } = renderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /移到项目/ }));

    expect(screen.queryByRole("menuitem", { name: /当前项目/ })).toBeNull();
    const empty = screen.getByRole("menuitem", { name: /空项目/ }) as HTMLButtonElement;
    expect(empty.disabled).toBe(true);
    expect(empty.textContent).toContain("没有文件夹");

    fireEvent.click(screen.getByRole("menuitem", { name: "另一个项目" }));
    expect(onMove).toHaveBeenCalledWith("p-other");
  });

  it("提供「复制会话 ID」菜单项并在点击时触发复制回调", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const sessionId = "20261227_200500_abc123";
    const onCopySessionId = vi.fn(() => {
      void navigator.clipboard.writeText(sessionId);
    });

    renderMenu({ onCopySessionId });
    const copyItem = screen.getByRole("menuitem", { name: /复制会话 ID/ });
    expect(copyItem).toBeTruthy();

    fireEvent.click(copyItem);
    expect(onCopySessionId).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(sessionId);
  });

  it("H269 P1: SessionContextMenu 捕获 pointerdown 时跳过当前已打开的「更多操作」触发按钮，交由点击逻辑干净收起", () => {
    const onClose = vi.fn();
    const noop = () => {};
    render(
      <div>
        <button type="button" data-more-action="true" data-state="open" aria-label="当前行更多">
          <svg data-testid="open-more-svg" />
        </button>
        <button type="button" data-more-action="true" aria-label="另一行更多">
          <svg data-testid="other-more-svg" />
        </button>
        <div data-testid="outside-area">outside</div>
        <SessionContextMenu
          open
          x={120}
          y={160}
          onClose={onClose}
          pinned={false}
          onTogglePin={noop}
          onRename={noop}
          onBranch={noop}
          onExport={noop}
          onArchive={noop}
          onDelete={noop}
        />
      </div>,
    );

    // Clicking/pointerdown on the open trigger button or its nested svg must NOT fire onClose on capture.
    fireEvent.pointerDown(screen.getByRole("button", { name: "当前行更多" }));
    fireEvent.pointerDown(screen.getByTestId("open-more-svg"));
    expect(onClose).not.toHaveBeenCalled();

    // Clicking another row's closed trigger button or outside area still closes the menu.
    fireEvent.pointerDown(screen.getByTestId("other-more-svg"));
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(screen.getByTestId("outside-area"));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("H270d RC3-BLK-01: 视口下方空间不足且提供 anchorTop 时向上翻转，绝不覆盖触发按钮矩形", () => {
    const origInnerHeight = window.innerHeight;
    const origInnerWidth = window.innerWidth;
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(280);
    const offsetWidthSpy = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(200);
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 680 });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 960 });

    try {
      const noop = () => {};
      const triggerTop = 604;
      const triggerBottom = 628;
      // 1. 底部行：y = 632, y + 280 = 912 > 672 → 必须向上翻到 anchorTop - 280 - 4 = 320
      const { rerender } = render(
        <SessionContextMenu
          open
          x={200}
          y={triggerBottom + 4}
          anchorTop={triggerTop}
          onClose={noop}
          pinned={false}
          onTogglePin={noop}
          onRename={noop}
          onBranch={noop}
          onExport={noop}
          onArchive={noop}
          onDelete={noop}
        />,
      );

      const menu = screen.getByTestId("workbench-session-context-menu");
      const top = Number.parseFloat(menu.style.top);
      expect(top).toBe(320);
      expect(top + 280).toBeLessThanOrEqual(triggerTop);

      // 2. 上方行：下方空间充足时保持在触发按钮下方 (y = 132)
      rerender(
        <SessionContextMenu
          open
          x={200}
          y={132}
          anchorTop={104}
          onClose={noop}
          pinned={false}
          onTogglePin={noop}
          onRename={noop}
          onBranch={noop}
          onExport={noop}
          onArchive={noop}
          onDelete={noop}
        />,
      );
      expect(Number.parseFloat(screen.getByTestId("workbench-session-context-menu").style.top)).toBe(132);

      // 3. 右键菜单（无 anchorTop）：沿用游标视口钳位（maxTop = 680 - 280 - 8 = 392）
      rerender(
        <SessionContextMenu
          open
          x={200}
          y={632}
          onClose={noop}
          pinned={false}
          onTogglePin={noop}
          onRename={noop}
          onBranch={noop}
          onExport={noop}
          onArchive={noop}
          onDelete={noop}
        />,
      );
      expect(Number.parseFloat(screen.getByTestId("workbench-session-context-menu").style.top)).toBe(392);
    } finally {
      offsetHeightSpy.mockRestore();
      offsetWidthSpy.mockRestore();
      Object.defineProperty(window, "innerHeight", { configurable: true, value: origInnerHeight });
      Object.defineProperty(window, "innerWidth", { configurable: true, value: origInnerWidth });
    }
  });
});
