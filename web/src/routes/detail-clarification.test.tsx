// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { parseGatewayEvent } from "@hermes/protocol";
import { createStore, Provider } from "jotai";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { __resetSessionProfilesForTests } from "@/lib/session-profile";
import { __resetUiStoreForTests } from "@/lib/ui-store";
import { getGatewayClient } from "@/lib/gateway-client";
import { applyGatewayEventAtom, chatRuntimeBySessionAtom } from "@/stores/chat";
import { activeSessionIdAtom } from "@/stores/ui";
import { DetailRoute } from "./detail";
import { SecretPromptDialog } from "./detail-prompts";

vi.mock("@/components/chat/goose-composer", () => ({ GooseComposer: () => null }));
vi.mock("@/components/chat/message-timeline", () => ({
  MessageTimeline: ({ pendingApproval }: { pendingApproval?: ReactNode }) => pendingApproval ?? null,
}));
vi.mock("@/components/chat/preview-rail/preview-rail", () => ({ PreviewRail: () => null }));
vi.mock("@/hooks/use-gateway", () => ({ useGateway: () => ({ getSessionUsage: async () => ({}) }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // The fixtures use identical ids in independent profiles.
  __resetUiStoreForTests();
  __resetSessionProfilesForTests();
});

const id = "20261201_100000_abcdef";

function openWith(payload: Record<string, unknown>, profile?: string) {
  const store = createStore();
  store.set(activeSessionIdAtom, id);
  store.set(applyGatewayEventAtom, parseGatewayEvent({ type: "clarify.request", session_id: id, payload }));
  render(
    <Provider store={store}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } })}>
        <MemoryRouter initialEntries={[`/tasks/${id}${profile ? "?profile=" + profile : ""}`]}>
          <Routes><Route path="/tasks/:taskId" element={<DetailRoute />} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
  return () => store.get(chatRuntimeBySessionAtom)[id].pendingClarifications;
}

const submit = () => fireEvent.click(screen.getByRole("button", { name: "提交回答" }));

it("批量提问逐题显示，两题答完后收起卡片", async () => {
  const request = vi.spyOn(getGatewayClient(), "request")
    .mockResolvedValueOnce({ remaining: ["size"] })
    .mockResolvedValueOnce({ remaining: [] });
  const cards = openWith({
    request_id: "order",
    questions: [
      { qid: "drink", question: "喝什么？", choices: ["茶", "咖啡"] },
      { qid: "size", question: "多大杯？", choices: ["小杯", "大杯"] },
    ],
  });

  expect(screen.getByText("喝什么？（第 1/2 题）")).toBeTruthy();
  expect(screen.queryByText(/多大杯/)).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "茶" }));
  fireEvent.change(screen.getByRole("textbox", { name: "补充回答" }), { target: { value: "热牛奶" } });
  submit();

  expect(await screen.findByText("多大杯？（第 2/2 题）")).toBeTruthy();
  expect(cards()?.[0].answers).toEqual({ drink: "热牛奶" });
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "补充回答" }).value).toBe("");
  expect(screen.getAllByRole<HTMLInputElement>("radio").some((radio) => radio.checked)).toBe(false);
  fireEvent.click(screen.getByRole("radio", { name: "大杯" }));
  submit();

  await waitFor(() => expect(screen.queryByRole("form", { name: "补充信息" })).toBeNull());
  expect(cards()).toEqual([]);
  expect(request.mock.calls).toEqual([
    ["clarify.respond", { session_id: id, request_id: "order", question_id: "drink", answer: "热牛奶" }],
    ["clarify.respond", { session_id: id, request_id: "order", question_id: "size", answer: "大杯" }],
  ]);
});

it("单题不带题号和 question_id，提交后直接收起", async () => {
  const request = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ remaining: ["无关"] });
  const cards = openWith({ request_id: "one", question: "继续吗？", choices: ["继续"] });
  expect(screen.getByText("继续吗？")).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: "继续" }));
  submit();
  await waitFor(() => expect(cards()).toEqual([]));
  expect(request).toHaveBeenCalledWith("clarify.respond", { session_id: id, request_id: "one", answer: "继续" });
});

it("Sudo 与密钥弹窗使用 @hermes/icons 图标而非 emoji", () => {
  const store = createStore();
  const { container, rerender } = render(
    <Provider store={store}>
      <SecretPromptDialog
        request={{
          kind: "sudo",
          requestId: "sudo-1",
          sessionId: id,
          command: "sudo launchctl list",
        }}
      />
    </Provider>,
  );
  expect(container.textContent).toContain("需要 sudo 密码");
  expect(container.textContent).not.toContain("🔒");
  expect(container.querySelector("svg")).toBeTruthy();

  rerender(
    <Provider store={store}>
      <SecretPromptDialog
        request={{
          kind: "secret",
          requestId: "sec-1",
          sessionId: id,
          envVar: "OPENAI_API_KEY",
          prompt: "填写模型 API Key",
        }}
      />
    </Provider>,
  );
  expect(container.textContent).toContain("需要填写 OPENAI_API_KEY");
  expect(container.textContent).not.toContain("🔒");
  expect(container.querySelector("svg")).toBeTruthy();
});

it.each(["default", "work"])("以澄清卡片的代次和对话所属档案回答 (%s)", async (profile) => {
  vi.spyOn(getGatewayClient(), "isCanonicalGateway", "get").mockReturnValue(true);
  const request = vi.spyOn(getGatewayClient(), "request").mockResolvedValue({ status: "resolved" });
  const cards = openWith({ prompt_id: "p", execution_generation: 7, question: "继续吗？", choices: ["继续"] }, profile);
  fireEvent.click(screen.getByRole("radio", { name: "继续" }));
  submit();
  await waitFor(() => expect(cards()).toEqual([]));
  expect(request).toHaveBeenCalledWith("clarify.respond", {
    session_id: id, request_id: "p", answer: "继续", execution_generation: 7, profile,
  });
});
