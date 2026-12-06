// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetAcceptedModelsForTests, ModelSelectionCancelled } from "@/lib/confirm-session-model";
import { useCreateAndSendSession } from "./use-create-and-send-session";

const gateway = vi.hoisted(() => ({
  createSession: vi.fn(),
  closeSession: vi.fn(),
  setSessionModel: vi.fn(),
  setSessionReasoningEffort: vi.fn(),
  beginPrompt: vi.fn(),
  failPrompt: vi.fn(),
  sendPrompt: vi.fn(),
  setSessionTitle: vi.fn(),
  dispatchCommand: vi.fn(),
  attachImage: vi.fn(),
  attachImageBytes: vi.fn(),
  attachFile: vi.fn(),
  detectDroppedPath: vi.fn(),
}));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => gateway }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock("@/lib/use-confirm", () => ({ useOptionalConfirm: () => ({ confirm }) }));

beforeEach(() => {
  vi.clearAllMocks();
  __resetAcceptedModelsForTests();
  gateway.createSession.mockResolvedValue("new-session");
  gateway.closeSession.mockResolvedValue(undefined);
  gateway.sendPrompt.mockResolvedValue(undefined);
  gateway.setSessionTitle.mockResolvedValue("title");
});
afterEach(cleanup);
const wrapper = ({ children }: PropsWithChildren) => (
  <Provider><MemoryRouter>{children}</MemoryRouter></Provider>
);
const payload = { text: "保留这条草稿", attachments: [], modelSelection: { model: "pro", provider: "qa" } };

it.each([true, false])("受保护模型：先打开会话显示首条消息，确认前不发送，接受=%s", async (accept) => {
  gateway.setSessionModel.mockImplementation(async (_id: string, _m: string, _p: string, confirmed?: boolean) =>
    confirmed ? {} : { confirm_required: true, confirm_message: "价格说明" });
  let answer!: (value: boolean) => void;
  confirm.mockImplementationOnce(() => new Promise<boolean>((done) => { answer = done; }));
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  // 不等模型确认就返回：会话已打开、首条消息已显示。
  let opened: unknown;
  await act(async () => { opened = await result.current(payload, { updateAttachment: vi.fn() }); });
  expect(opened).toBe("new-session");
  expect(gateway.beginPrompt).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ body: "价格说明" })));
  expect(gateway.sendPrompt).not.toHaveBeenCalled();
  await act(async () => { answer(accept); });
  if (accept) {
    await waitFor(() => expect(gateway.sendPrompt).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    for (const call of gateway.setSessionModel.mock.calls.slice(1)) expect(call).toEqual(["new-session", "pro", "qa", true]);
  } else {
    await waitFor(() => expect(gateway.failPrompt).toHaveBeenCalledWith(
      "new-session", expect.any(ModelSelectionCancelled), expect.any(Number)));
    expect(gateway.sendPrompt).not.toHaveBeenCalled();
    expect(gateway.closeSession).not.toHaveBeenCalled();
  }
});

it("不等模型解析就切到新会话", async () => {
  let resolveModel!: (value: object) => void;
  gateway.setSessionModel.mockImplementation(() => new Promise((done) => { resolveModel = done; }));
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => { await result.current(payload, { updateAttachment: vi.fn() }); });
  expect(gateway.beginPrompt).toHaveBeenCalledTimes(1);
  expect(gateway.sendPrompt).not.toHaveBeenCalled();
  await act(async () => { resolveModel({}); });
  await waitFor(() => expect(gateway.sendPrompt).toHaveBeenCalledTimes(1));
});

it("普通模型不弹确认，直接发送", async () => {
  gateway.setSessionModel.mockResolvedValue({});
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => { await result.current(payload, { updateAttachment: vi.fn() }); });
  await waitFor(() => expect(gateway.sendPrompt).toHaveBeenCalledTimes(1));
  expect(confirm).not.toHaveBeenCalled();
  expect(gateway.closeSession).not.toHaveBeenCalled();
});
