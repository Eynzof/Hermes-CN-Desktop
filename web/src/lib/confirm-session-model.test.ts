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
