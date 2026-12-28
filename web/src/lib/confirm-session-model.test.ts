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
