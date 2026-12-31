// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./confirm-dialog";

afterEach(cleanup);

it("does not resolve a prompt while selecting or discarding IME candidates", () => {
  const resolve = vi.fn();
  render(<ConfirmDialog spec={{ title: "名称", input: { initialValue: "测试" } }} onResolve={resolve} />);
  const input = screen.getByRole("textbox");
  for (const key of ["Enter", "Escape"]) {
    fireEvent.keyDown(input, { key, isComposing: true });
    fireEvent.keyDown(input, { key, keyCode: 229 });
  }
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(resolve).toHaveBeenCalledWith("测试");
});
