// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CWD_BUSY_MESSAGE } from "@/lib/session-workspace";
import { GooseComposer } from "./goose-composer";

afterEach(() => {
  cleanup();
  delete (window as { hermesDesktop?: unknown }).hermesDesktop;
});

function renderComposer(props: Partial<Parameters<typeof GooseComposer>[0]>) {
  return render(
    <MemoryRouter>
      <GooseComposer sessionWorkspacePath="/srv/project" {...props} />
    </MemoryRouter>,
  );
}

describe("对话的工作目录按钮", () => {
  it("回复进行中点它：不弹选择框，直接说明要先停止", async () => {
    const onChange = vi.fn(async () => {});
    const pickDirectory = vi.fn();
    (window as { hermesDesktop?: unknown }).hermesDesktop = { pickDirectory };
    renderComposer({ loading: true, onStop: () => {}, onChangeSessionWorkspace: onChange });

    fireEvent.click(screen.getByRole("button", { name: /更改工作目录/ }));

    expect((await screen.findByTestId("session-workspace-error")).textContent).toBe(CWD_BUSY_MESSAGE);
    expect(pickDirectory).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("停止回复后，回复中留下的“请先停止”红字自动消失", async () => {
    const onChange = vi.fn(async () => {});
    const view = renderComposer({ loading: true, onStop: () => {}, onChangeSessionWorkspace: onChange });
    fireEvent.click(screen.getByRole("button", { name: /更改工作目录/ }));
    expect((await screen.findByTestId("session-workspace-error")).textContent).toBe(CWD_BUSY_MESSAGE);

    view.rerender(
      <MemoryRouter>
        <GooseComposer sessionWorkspacePath="/srv/project" loading={false} onStop={() => {}} onChangeSessionWorkspace={onChange} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.queryByTestId("session-workspace-error")).toBeNull());
  });

  it("空闲时选好文件夹就交给页面去改；失败原因显示出来", async () => {
    const onChange = vi.fn(async () => {
      throw new Error("文件夹不存在：/srv/other。请重新选择文件夹。");
    });
    (window as { hermesDesktop?: unknown }).hermesDesktop = {
      pickDirectory: vi.fn(async () => ({ canceled: false, paths: ["/srv/other/"] })),
    };
    renderComposer({ onChangeSessionWorkspace: onChange });

    fireEvent.click(screen.getByRole("button", { name: /更改工作目录/ }));

    await waitFor(() => expect(onChange).toHaveBeenCalledWith("/srv/other"));
    expect((await screen.findByTestId("session-workspace-error")).textContent).toContain("文件夹不存在：/srv/other");
  });
});
