// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "@hermes/protocol";
import { SessionDeleteModal } from "./session-delete-modal";
import { useSessionRowActions } from "./use-session-row-actions";

vi.mock("@/lib/transport", () => ({ fetchJSON: vi.fn(), deleteJSON: vi.fn() }));
vi.mock("@/lib/session-export", () => ({ exportSessionJson: vi.fn() }));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function session(id: string): SessionSummary {
  return {
    id,
    model: "model",
    title: `对话 ${id}`,
    started_at: 1,
    ended_at: 2,
    message_count: 1,
    input_tokens: 0,
    output_tokens: 0,
    estimated_cost_usd: null,
  };
}

const BUSY = "这个对话正在运行或还有排队的消息，等它结束后再删除（HTTP 409 session_busy）";

describe("SessionDeleteModal 失败提示（F-01）", () => {
  it("有失败原因时在对话框里显示，按钮变成重试", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(
      <SessionDeleteModal
        sessions={[session("a")]}
        deleting={false}
        error={`已删除 0 个对话，1 个删除失败：${BUSY}`}
        onClose={() => {}}
        onConfirm={() => {}}
      />,
    );

    expect(screen.getByRole("alert").textContent).toBe(`已删除 0 个对话，1 个删除失败：${BUSY}`);
    expect(screen.getByRole("button", { name: "重试删除" })).toBeTruthy();
    expect(screen.getByRole("dialog").getAttribute("aria-describedby")).toBeTruthy();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("没有失败时不显示提示", () => {
    render(<SessionDeleteModal sessions={[session("a")]} deleting={false} onClose={() => {}} onConfirm={() => {}} />);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "确认删除" })).toBeTruthy();
  });
});

describe("侧栏删除（useSessionRowActions）", () => {
  function setup(deleteSessions: Parameters<typeof useSessionRowActions>[0]["deleteSessions"]) {
    const onDeleted = vi.fn();
    const hook = renderHook(() =>
      useSessionRowActions({
        deleteSessions,
        isDeleting: false,
        setSessionTitle: vi.fn(),
        resumeSession: vi.fn(),
        archive: vi.fn(),
        onDeleted,
      }),
    );
    return { ...hook, onDeleted };
  }

  it("部分失败时对话框不关，只留下失败的对话并写明原因；重试成功后关闭", async () => {
    const deleteSessions = vi
      .fn()
      .mockResolvedValueOnce({ succeededIds: ["a"], failed: [{ id: "b", error: BUSY }] })
      .mockResolvedValueOnce({ succeededIds: ["b"], failed: [] });
    const { result, onDeleted } = setup(deleteSessions);

    act(() => result.current.openDeleteDialog([session("a"), session("b")]));
    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(onDeleted).toHaveBeenCalledWith(["a"]);
    expect(result.current.deleteTargets?.map((item) => item.id)).toEqual(["b"]);
    expect(result.current.deleteError).toBe(`已删除 1 个对话，1 个删除失败：${BUSY}`);

    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(deleteSessions).toHaveBeenLastCalledWith([{ id: "b", profile: undefined }]);
    expect(result.current.deleteTargets).toBeNull();
    expect(result.current.deleteError).toBeNull();
  });

  it("删除整个抛错时也显示原因，不静默关闭", async () => {
    const deleteSessions = vi.fn().mockRejectedValue(new Error('HTTP 409: {"detail":"revision_conflict"}'));
    const { result } = setup(deleteSessions);

    act(() => result.current.openDeleteDialog([session("a")]));
    await act(async () => {
      await result.current.confirmDelete();
    });

    expect(result.current.deleteTargets?.map((item) => item.id)).toEqual(["a"]);
    expect(result.current.deleteError).toBe("删除失败：对话刚被其它操作改动过，请再试一次（HTTP 409 revision_conflict）");
  });

  it("关闭对话框时清掉失败原因", async () => {
    const deleteSessions = vi.fn().mockResolvedValue({ succeededIds: [], failed: [{ id: "a", error: BUSY }] });
    const { result } = setup(deleteSessions);

    act(() => result.current.openDeleteDialog([session("a")]));
    await act(async () => {
      await result.current.confirmDelete();
    });
    act(() => result.current.closeDeleteDialog());

    expect(result.current.deleteTargets).toBeNull();
    expect(result.current.deleteError).toBeNull();
  });
});
