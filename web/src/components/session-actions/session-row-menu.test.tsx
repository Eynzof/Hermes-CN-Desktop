// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Popover } from "@hermes/shared-ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionRowMenu } from "./session-row-menu";

afterEach(cleanup);

function renderMenu(onMove = vi.fn()) {
  const noop = () => {};
  render(
    <Popover.Root open>
      <Popover.Trigger>⋯</Popover.Trigger>
      <SessionRowMenu
        pinned={false}
        onTogglePin={noop}
        onRename={noop}
        onBranch={noop}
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
  return onMove;
}

describe("会话菜单：移到项目", () => {
  it("展开后列出别的项目，没有文件夹的不能选", () => {
    const onMove = renderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /移到项目/ }));

    expect(screen.queryByRole("menuitem", { name: /当前项目/ })).toBeNull();
    const empty = screen.getByRole("menuitem", { name: /空项目/ }) as HTMLButtonElement;
    expect(empty.disabled).toBe(true);
    expect(empty.textContent).toContain("没有文件夹");

    fireEvent.click(screen.getByRole("menuitem", { name: "另一个项目" }));
    expect(onMove).toHaveBeenCalledWith("p-other");
  });
});
