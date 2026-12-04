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

it.each([true, false])("受保护模型在首条消息显示和发送前等待确认，接受=%s", async (accept) => {
  gateway.setSessionModel.mockImplementation(async (_id: string, _m: string, _p: string, confirmed?: boolean) =>
    confirmed ? {} : { confirm_required: true, confirm_message: "价格说明" });
  let answer!: (value: boolean) => void;
  confirm.mockImplementationOnce(() => new Promise<boolean>((done) => { answer = done; }));
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  const outcome = result.current(payload, { updateAttachment: vi.fn() }).catch((error) => error);
  await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ body: "价格说明" })));
  expect(gateway.beginPrompt).not.toHaveBeenCalled();
  expect(gateway.sendPrompt).not.toHaveBeenCalled();
  await act(async () => { answer(accept); });
  const settled = await outcome;
  if (accept) {
    expect(settled).toBe("new-session");
    await waitFor(() => expect(gateway.sendPrompt).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    for (const call of gateway.setSessionModel.mock.calls.slice(1)) expect(call).toEqual(["new-session", "pro", "qa", true]);
  } else {
    expect(settled).toBeInstanceOf(ModelSelectionCancelled);
    expect(gateway.closeSession).toHaveBeenCalledWith("new-session");
    expect(gateway.beginPrompt).not.toHaveBeenCalled();
    expect(gateway.sendPrompt).not.toHaveBeenCalled();
  }
});

it("普通模型不弹确认，直接发送", async () => {
  gateway.setSessionModel.mockResolvedValue({});
  const { result } = renderHook(() => useCreateAndSendSession(), { wrapper });
  await act(async () => { await result.current(payload, { updateAttachment: vi.fn() }); });
  await waitFor(() => expect(gateway.sendPrompt).toHaveBeenCalledTimes(1));
  expect(confirm).not.toHaveBeenCalled();
  expect(gateway.closeSession).not.toHaveBeenCalled();
});
