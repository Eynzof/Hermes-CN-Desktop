// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useAutostart } from "./use-autostart";

afterEach(() => { cleanup(); delete (window as any).hermesDesktop; });

const install = (status: object, set = vi.fn()) => {
  (window as any).hermesDesktop = { autostartStatus: vi.fn(async () => status), setAutostart: set };
  return set;
};

it("默认关；打开后按系统返回的实际状态显示", async () => {
  const set = install({ enabled: false }, vi.fn(async (enabled: boolean) => ({ enabled })));
  const { result } = renderHook(() => useAutostart());
  expect(result.current.enabled).toBe(false);
  await act(() => result.current.setEnabled(true));
  expect(set).toHaveBeenCalledWith(true);
  expect(result.current.enabled).toBe(true);
});

it("设置失败时保持原状态并说明原因", async () => {
  install({ enabled: false }, vi.fn(async () => { throw "设置开机自启失败：只读"; }));
  const { result } = renderHook(() => useAutostart());
  await act(() => result.current.setEnabled(true));
  expect(result.current.enabled).toBe(false);
  expect(result.current.note).toBe("设置开机自启失败：只读");
});

it("当前位置不能设置时说明原因，不发出请求", async () => {
  const set = install({ enabled: false, unavailable: "请先移到固定位置" });
  const { result } = renderHook(() => useAutostart());
  await waitFor(() => expect(result.current.note).toBe("请先移到固定位置"));
  await act(() => result.current.setEnabled(true));
  expect(set).not.toHaveBeenCalled();
});

it("网页版没有这个能力", () => {
  expect(renderHook(() => useAutostart()).result.current.supported).toBe(false);
});
