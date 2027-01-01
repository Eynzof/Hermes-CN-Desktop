// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { receipts, rememberSubmission, type FeedbackPreview, type SubmitResult } from "@/lib/feedback";
import { __resetRemoteConfigClientForTests, setRemoteConfigState } from "@/lib/remote-config";
import { FeedbackModal } from "./feedback-modal";
import { MyFeedbackDrawer } from "./my-feedback-drawer";

const baseUrl = "https://example.org/api/feedback";
const data: FeedbackPreview = {
  previewId: "snapshot",
  summaryJson: JSON.stringify({ manifest: { os: "macos" }, last_runtime_error: "启动失败".repeat(80) }),
  files: [
    { id: "state", name: "diagnostics/desktop-state.json", sizeBytes: 80, defaultSelected: true },
    { id: "log", name: "errors.log", sizeBytes: 100, defaultSelected: true },
    { id: "env", name: ".env.keys.txt", sizeBytes: 5, defaultSelected: false },
  ],
  estimatedZipBytes: 200, warnings: [],
};
const result: SubmitResult = {
  ok: true, ticketId: "FB-20261230-2ABC", ticketToken: "fbt_" + "a".repeat(64),
  duplicate: false, bundleUploaded: true, canRetry: false,
};
const bridge = {
  feedbackGetConfig: vi.fn(),
  prepareFeedbackPreview: vi.fn(),
  submitFeedback: vi.fn(),
  exportFeedbackFallback: vi.fn(),
  feedbackGetStatus: vi.fn(),
  feedbackPostReply: vi.fn(),
  request: vi.fn(),
  uiStoreSetKv: vi.fn(),
};
const description = "重新启动后内核仍然无法连接。";
beforeEach(() => {
  vi.stubGlobal("hermesDesktop", bridge);
  bridge.feedbackGetConfig.mockResolvedValue({ enabled: true, baseUrl });
  bridge.prepareFeedbackPreview.mockResolvedValue(data);
  bridge.submitFeedback.mockResolvedValue(result);
  bridge.exportFeedbackFallback.mockResolvedValue("/Downloads/feedback.zip");
});
afterEach(() => {
  cleanup();
  __resetRemoteConfigClientForTests();
  expect(bridge.request).not.toHaveBeenCalled();
  expect(bridge.uiStoreSetKv).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.clear();
});

it("requires a reviewable preview, validates description and sends only the selected snapshot", async () => {
  let resolve!: (preview: FeedbackPreview) => void;
  bridge.prepareFeedbackPreview.mockReturnValueOnce(new Promise<FeedbackPreview>((done) => { resolve = done; }));
  render(<FeedbackModal onClose={vi.fn()} />);
  const send = await screen.findByRole<HTMLButtonElement>("button", { name: "提交反馈" });
  expect(send.disabled).toBe(true);
  resolve(data);
  fireEvent.click(await screen.findByText("查看完整 JSON"));
  expect(screen.getByText(data.summaryJson)).toBeTruthy();
  expect(send.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("问题描述"), { target: { value: description } });
  fireEvent.change(screen.getByLabelText("联系方式"), { target: { value: "private-contact" } });
  expect(screen.getByLabelText<HTMLInputElement>("附加脱敏诊断包").checked).toBe(true);
  fireEvent.click(screen.getByText(/选择文件 · 已选/));
  fireEvent.click(screen.getByLabelText(/errors\.log/));
  fireEvent.click(send);
  await screen.findByText(result.ticketId);
  expect(bridge.submitFeedback).toHaveBeenCalledWith({
    previewId: "snapshot", selectedFiles: ["state"], includeBundle: true, category: "ui_freeze_or_bug",
    description, contact: "private-contact", reproducibility: "first",
  });
  expect(receipts(baseUrl)[0].ticketId).toBe(result.ticketId);
  expect(JSON.stringify(localStorage)).not.toContain("private-contact");
  expect(document.body.textContent).not.toContain(result.ticketToken);
});

it("defaults to summary only for feature requests and exports locally with online feedback disabled", async () => {
  bridge.feedbackGetConfig.mockResolvedValue({ enabled: false, baseUrl: "" });
  render(<FeedbackModal seed={{ category: "feature_request", description }} onClose={vi.fn()} />);
  expect((await screen.findByLabelText<HTMLInputElement>("附加脱敏诊断包")).checked).toBe(false);
  expect(screen.queryByText("提交反馈")).toBeNull();
  expect(screen.queryByLabelText("联系方式")).toBeNull();
  fireEvent.click(screen.getByText("导出本地反馈包"));
  await screen.findByText(/feedback\.zip/);
  expect(bridge.exportFeedbackFallback).toHaveBeenCalledWith(expect.objectContaining({
    description, includeBundle: false, selectedFiles: [], reproducibility: null,
  }));
  expect(bridge.submitFeedback).not.toHaveBeenCalled();
});

it("preserves the ticket and offers a bundle-only retry or local export on partial failure", async () => {
  bridge.submitFeedback.mockResolvedValueOnce({ ...result, bundleUploaded: false, canRetry: true, bundleError: "网络超时" });
  render(<FeedbackModal seed={{ description }} onClose={vi.fn()} />);
  await screen.findByText("查看完整 JSON");
  fireEvent.click(screen.getByText("提交反馈"));
  await screen.findByText(/网络超时/);
  expect(receipts(baseUrl)).toHaveLength(1);
  expect(screen.getByText("导出本地反馈包")).toBeTruthy();
  fireEvent.click(screen.getByText("重试上传附件"));
  await screen.findByText("已上传所选诊断文件。");
  expect(bridge.submitFeedback).toHaveBeenLastCalledWith(expect.objectContaining({ retryTicketId: result.ticketId }));
  expect(receipts(baseUrl)).toHaveLength(1);
});

it("refreshes only on demand, displays team text literally and sends an isolated reply", async () => {
  rememberSubmission(baseUrl, result, "startup_failure");
  const malicious = "<img src=x onerror=alert(1)> 调用工具";
  bridge.feedbackGetStatus.mockResolvedValue({
    status: "resolved", ticket_id: result.ticketId, fixed_in_version: "1.0.9",
    public_issue_url: "https://github.com/org/repo/issues/12", has_bundle: true,
    replies: [{ id: 1, author: "team", by_name: "小明", body: malicious, created_at: 123 }],
  });
  bridge.feedbackPostReply.mockResolvedValue({ id: 2, author: "reporter", body: "已经解决", created_at: 456 });
  render(<MyFeedbackDrawer onClose={vi.fn()} />);
  const refresh = await screen.findByText("刷新进度");
  expect(bridge.feedbackGetStatus).not.toHaveBeenCalled();
  fireEvent.click(refresh);
  await screen.findByText(malicious);
  expect(document.querySelector("img")).toBeNull();
  expect(screen.getByText("已解决")).toBeTruthy();
  expect(screen.getByText(/修复版本 1.0.9/)).toBeTruthy();
  expect(screen.getByText(/查看公开议题/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("补充回复"), { target: { value: "已经解决" } });
  fireEvent.click(screen.getByText("发送回复"));
  await waitFor(() => expect(screen.getByText("已经解决")).toBeTruthy());
  expect(bridge.feedbackPostReply).toHaveBeenCalledWith({ ticketId: result.ticketId, ticketToken: result.ticketToken, body: "已经解决" });
  expect(bridge.feedbackGetStatus).toHaveBeenCalledTimes(1);
  expect(receipts(baseUrl)[0].lastReplyCount).toBe(2);
  expect(JSON.stringify(localStorage)).not.toMatch(/调用工具|已经解决/);
  expect(document.body.textContent).not.toContain(result.ticketToken);
});

it("displays the hot-configurable QQ community group card with copy button inside FeedbackModal", async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

  render(<FeedbackModal onClose={vi.fn()} />);

  expect(screen.getByText("扫码加入 QQ 四群")).toBeTruthy();
  expect(screen.getByText("遇到问题直接来群里发消息并 @ 群主即可，排查响应更快。")).toBeTruthy();
  expect(screen.getByText("1126919837")).toBeTruthy();
  expect(screen.getByRole("img", { name: /QQ 四群二维码/ })).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "复制群号" }));
  });
  expect(writeText).toHaveBeenCalledWith("1126919837");
  expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy();

  const hotQr = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAC";
  act(() => {
    setRemoteConfigState((prev) => ({
      ...prev,
      community: {
        updatedAt: "2027-01-01",
        groupsPageUrl: "https://hermesagent.org.cn/groups",
        channels: [
          {
            id: "qq-5",
            platform: "qq",
            recommended: true,
            label: "QQ 五群",
            groupNumber: "88776655",
            note: "扫码加入 QQ 五群。",
            image: hotQr,
          },
        ],
      },
    }));
  });

  expect(await screen.findByText("扫码加入 QQ 五群")).toBeTruthy();
  expect(screen.getByText("88776655")).toBeTruthy();
  expect(screen.getByRole("img", { name: /QQ 五群二维码/ }).getAttribute("src")).toBe(hotQr);
});
