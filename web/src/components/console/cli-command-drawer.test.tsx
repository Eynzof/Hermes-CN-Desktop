// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_COMMAND_GROUPS } from "./cli-commands";
import { CliCommandDrawer } from "./cli-command-drawer";

afterEach(() => {
  cleanup();
});

describe("CliCommandDrawer (V2.1 curated 1 + 7 commands)", () => {
  it("contains strictly the 1 + 7 verified Hermes CLI commands and removes all desktop-covered legacy commands", () => {
    const allItems = CLI_COMMAND_GROUPS.flatMap((g) => g.items);
    expect(allItems).toHaveLength(8);
    expect(allItems.map((i) => i.command)).toEqual([
      "hermes --help",
      "hermes auth list",
      "hermes approvals suggest",
      "hermes computer-use status",
      "hermes webhook list",
      "hermes hooks list",
      "hermes send --list",
      "hermes peer list",
    ]);

    const serialized = JSON.stringify(CLI_COMMAND_GROUPS);
    for (const forbidden of [
      "hermes doctor",
      "hermes config show",
      "hermes update",
      "hermes plugins",
      "hermes logs",
      "channels status",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    render(
      <CliCommandDrawer
        disabled={false}
        onInsertCommand={vi.fn()}
        onRunCommand={vi.fn()}
      />,
    );

    expect(screen.getByText("常用 Hermes 命令")).toBeTruthy();
    expect(screen.getByText("常规根命令")).toBeTruthy();
    expect(screen.getByText("进阶内核命令")).toBeTruthy();

    // Live filter matches primary and secondary commands
    const filterInput = screen.getByPlaceholderText(/搜索命令/);
    fireEvent.change(filterInput, { target: { value: "subscribe" } });
    expect(screen.getByText("hermes webhook list")).toBeTruthy();
    expect(screen.queryByText("hermes peer list")).toBeNull();
  });

  it("inserts without Enter on 填入, allows direct run only for read-only queries, and keeps write/interactive companions insert-only", () => {
    const onInsertCommand = vi.fn();
    const onRunCommand = vi.fn();

    render(
      <CliCommandDrawer
        disabled={false}
        onInsertCommand={onInsertCommand}
        onRunCommand={onRunCommand}
      />,
    );

    const authCard = screen.getByTestId("cli-cmd-card-auth-list");
    fireEvent.click(within(authCard).getByTestId("cli-cmd-insert-auth-list"));
    expect(onInsertCommand).toHaveBeenCalledWith("hermes auth list");
    expect(onRunCommand).not.toHaveBeenCalled();

    fireEvent.click(within(authCard).getByTestId("cli-cmd-run-auth-list"));
    expect(onRunCommand).toHaveBeenCalledWith("hermes auth list");

    // Secondary write/interactive actions are strictly insert-only
    fireEvent.click(within(authCard).getByTestId("cli-cmd-secondary-auth-list"));
    expect(onInsertCommand).toHaveBeenCalledWith("hermes auth add");

    const webhookCard = screen.getByTestId("cli-cmd-card-webhook-list");
    fireEvent.click(within(webhookCard).getByTestId("cli-cmd-secondary-webhook-list"));
    expect(onInsertCommand).toHaveBeenCalledWith("hermes webhook subscribe ");

    const rootCard = screen.getByTestId("cli-cmd-card-root-help");
    fireEvent.click(within(rootCard).getByTestId("cli-cmd-secondary-root-help"));
    expect(onInsertCommand).toHaveBeenCalledWith("hermes");

    expect(onRunCommand).toHaveBeenCalledTimes(1);
    expect(onInsertCommand).toHaveBeenCalledTimes(4);
  });
});
