import { beforeEach, expect, it, vi } from "vitest";
import { __resetAcceptedModelsForTests, confirmSessionModel, ModelSelectionCancelled } from "./confirm-session-model";

const warning = { confirm_required: true, confirm_message: "Model Pro\nInput $30/M\nOutput $150/M" };

beforeEach(() => __resetAcceptedModelsForTests());

it.each([{}, { confirm_required: false }, { deferred: true }])("普通模型和旧内核只选择一次", async reply => {
  const set = vi.fn().mockResolvedValue(reply);
  const confirm = vi.fn();
  await expect(confirmSessionModel(set, confirm, "s", "cheap", "p")).resolves.toEqual(reply);
  expect(confirm).not.toHaveBeenCalled();
  expect(set.mock.calls).toEqual([["s", "cheap", "p"]]);
});

it("取消原文提示后不提交模型", async () => {
  const set = vi.fn().mockResolvedValue(warning);
  const confirm = vi.fn().mockResolvedValue(false);
  await expect(confirmSessionModel(set, confirm, "s", "pro", "p")).rejects.toBeInstanceOf(ModelSelectionCancelled);
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ body: warning.confirm_message, focusMessage: true }));
  expect(set.mock.calls).toEqual([["s", "pro", "p"]]);
});

it("再次要求确认时终止，不循环重试", async () => {
  const set = vi.fn().mockResolvedValue(warning);
  const confirm = vi.fn().mockResolvedValue(true);
  await expect(confirmSessionModel(set, confirm, "s", "pro", "p")).rejects.toThrow(warning.confirm_message);
  expect(set.mock.calls).toEqual([["s", "pro", "p"], ["s", "pro", "p", true]]);
  expect(confirm).toHaveBeenCalledTimes(1);
});

it("同一会话已确认的选择再次提交时不再弹窗", async () => {
  const set = vi.fn().mockResolvedValueOnce(warning).mockResolvedValue({});
  const confirm = vi.fn().mockResolvedValue(true);
  await confirmSessionModel(set, confirm, "s", "pro", "p");
  await confirmSessionModel(set, confirm, "s", "pro", "p");
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(set.mock.calls.at(-1)).toEqual(["s", "pro", "p", true]);
  // Another session must ask again.
  set.mockResolvedValueOnce(warning);
  confirm.mockResolvedValueOnce(false);
  await expect(confirmSessionModel(set, confirm, "other", "pro", "p")).rejects.toBeInstanceOf(ModelSelectionCancelled);
});

it("Canonical 令牌过期后，已接受过的模型再次返回 confirm_required 时必须重新弹窗且绝不返回未生效结果", async () => {
  const set = vi
    .fn()
    // 1st selection: ask & confirm
    .mockResolvedValueOnce(warning)
    .mockResolvedValueOnce({ value: "pro" })
    // 2nd selection after canonical confirm token expired: backend still demands confirm_required!
    .mockResolvedValueOnce(warning)
    .mockResolvedValueOnce({ value: "pro" });
  const confirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true);

  await confirmSessionModel(set, confirm, "s", "pro", "p");
  expect(confirm).toHaveBeenCalledTimes(1);

  const second = await confirmSessionModel(set, confirm, "s", "pro", "p");
  expect(second).toEqual({ value: "pro" });
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(set.mock.calls).toEqual([
    ["s", "pro", "p"],
    ["s", "pro", "p", true],
    ["s", "pro", "p", true],
    ["s", "pro", "p", true],
  ]);

  // If user declines the re-prompt on expired token, cancel cleanly and never paint unapplied model.
  set.mockResolvedValueOnce(warning);
  confirm.mockResolvedValueOnce(false);
  await expect(confirmSessionModel(set, confirm, "s", "pro", "p")).rejects.toBeInstanceOf(ModelSelectionCancelled);
});

it("P0-6: 受保护模型确认缓存按 profile 隔离，且取消时立即作废旧 challenge token", async () => {
  const { CanonicalSessionTracker, translateCanonicalRequest } = await import("./gateway-canonical");
  const tracker = new CanonicalSessionTracker();
  tracker.noteDescribe({
    instance_id: "inst-p06",
    profile_id: "/tmp/h",
    authority_epoch: 1,
    capabilities: ["durable-admission-v1", "route-guard-v1"],
  });

  // 1. In cfo, backend issues challenge token "tok-cfo-old", user declines -> onCancel MUST clear it.
  tracker.noteSessionResult(
    "session.mutate",
    "dup-s",
    { confirm_required: true, confirm: "tok-cfo-old", operation: "model" },
    "cfo",
  );
  const setCfo = vi.fn().mockResolvedValueOnce(warning);
  const confirmDeny = vi.fn().mockResolvedValueOnce(false);
  await expect(
    confirmSessionModel(setCfo, confirmDeny, "dup-s", "pro", "p", {
      profile: "cfo",
      onCancel: () => tracker.clearConfirmToken("dup-s", "model", "cfo"),
    }),
  ).rejects.toBeInstanceOf(ModelSelectionCancelled);
  expect(tracker.getSession("dup-s", "cfo")?.confirmTokens.get("model")).toBeUndefined();

  // 2. In chief (same sessionId & model), user accepts.
  const setChief = vi.fn().mockResolvedValueOnce(warning).mockResolvedValueOnce({ value: "pro" });
  const confirmAccept = vi.fn().mockResolvedValueOnce(true);
  await confirmSessionModel(setChief, confirmAccept, "dup-s", "pro", "p", {
    profile: "chief",
    onCancel: () => tracker.clearConfirmToken("dup-s", "model", "chief"),
  });

  // 3. Back in cfo: MUST NOT reuse chief's acceptance cache, MUST re-prompt without stale confirm token.
  const setCfoAgain = vi.fn().mockResolvedValueOnce(warning);
  const confirmAgain = vi.fn().mockResolvedValueOnce(false);
  await expect(
    confirmSessionModel(setCfoAgain, confirmAgain, "dup-s", "pro", "p", {
      profile: "cfo",
      onCancel: () => tracker.clearConfirmToken("dup-s", "model", "cfo"),
    }),
  ).rejects.toBeInstanceOf(ModelSelectionCancelled);
  expect(setCfoAgain).toHaveBeenCalledWith("dup-s", "pro", "p"); // NOT confirmed=true!
  expect(confirmAgain).toHaveBeenCalledTimes(1);
  // Verify canonical translate sends NO stale confirm token for cfo.
  expect(
    translateCanonicalRequest(
      "config.set",
      { session_id: "dup-s", key: "model", model: "pro", provider: "p", profile: "cfo", confirm_expensive_model: true },
      tracker,
    ),
  ).toMatchObject({ kind: "mutate", payload: { model: "pro", provider: "p" } });
});
