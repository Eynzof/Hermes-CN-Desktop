// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Popover } from "@hermes/shared-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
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
});
