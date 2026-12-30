// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_COMMAND_GROUPS } from "./cli-commands";
import { CliCommandDrawer } from "./cli-command-drawer";

afterEach(() => {
  cleanup();
});

describe("CliCommandDrawer (H277b)", () => {
  it("renders all 5 categorized CLI groups and filters commands live", () => {
    expect(CLI_COMMAND_GROUPS.map((g) => g.title)).toEqual([
      "诊断排障",
      "配置读写",
      "模型与凭据",
      "插件与扩展",
      "网关与日志",
    ]);

    render(
      <CliCommandDrawer
        disabled={false}
        onInsertCommand={vi.fn()}
        onRunCommand={vi.fn()}
      />,
    );

    for (const title of ["诊断排障", "配置读写", "模型与凭据", "插件与扩展", "网关与日志"]) {
      expect(screen.getByText(title)).toBeTruthy();
    }

    const filterInput = screen.getByPlaceholderText(/筛选|过滤/);
    fireEvent.change(filterInput, { target: { value: "worktree" } });
    expect(screen.getByText("hermes worktree list")).toBeTruthy();
    expect(screen.getByText("hermes worktree prune")).toBeTruthy();
    expect(screen.queryByText("hermes doctor")).toBeNull();
  });

  it("inserts without Enter on card click, allows direct run only for read-only diagnostics, and blocks direct run for write/risk commands", () => {
    const onInsertCommand = vi.fn();
    const onRunCommand = vi.fn();

    render(
      <CliCommandDrawer
        disabled={false}
        onInsertCommand={onInsertCommand}
        onRunCommand={onRunCommand}
      />,
    );

    // Read-only diagnostic card: clicking body inserts without Enter; play button runs directly.
    const doctorCard = screen.getByTestId("cli-cmd-card-doctor");
    fireEvent.click(within(doctorCard).getByTestId("cli-cmd-insert-doctor"));
    expect(onInsertCommand).toHaveBeenCalledWith("hermes doctor");
    expect(onRunCommand).not.toHaveBeenCalled();

    const doctorRunBtn = within(doctorCard).getByTestId("cli-cmd-run-doctor");
    fireEvent.click(doctorRunBtn);
    expect(onRunCommand).toHaveBeenCalledWith("hermes doctor");

    // Mutating / high-risk commands must NOT expose a direct-run play button.
    for (const id of ["doctor-fix", "config-set", "worktree-prune"]) {
      const card = screen.getByTestId(`cli-cmd-card-${id}`);
      expect(within(card).queryByTestId(`cli-cmd-run-${id}`)).toBeNull();
      fireEvent.click(within(card).getByTestId(`cli-cmd-insert-${id}`));
    }
    expect(onRunCommand).toHaveBeenCalledTimes(1);
    expect(onInsertCommand).toHaveBeenCalledTimes(4);
  });
});
