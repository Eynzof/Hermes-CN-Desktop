import { describe, expect, it } from "vitest";
import { clarifyChoiceLabel, translateLegacyAnswer } from "./gateway-server-requests";

describe("clarifyChoiceLabel", () => {
  it("把内核加的 (Recommended) 后缀显示成中文", () => {
    expect(clarifyChoiceLabel("Mac (Recommended)")).toBe("Mac（推荐）");
    expect(clarifyChoiceLabel("用 pnpm  (recommended) ")).toBe("用 pnpm（推荐）");
  });

  it("其他选项原样显示", () => {
    expect(clarifyChoiceLabel("Windows")).toBe("Windows");
    expect(clarifyChoiceLabel("(Recommended) 放在前面")).toBe("(Recommended) 放在前面");
  });
});

it.each([undefined, null, "", "  ", 3])("omits invalid profile %j from the lock RPC", (profile) => {
  const params = { request_id: "srq-1", question_id: "q", answer: null };
  expect(translateLegacyAnswer("clarify.respond", { ...params, profile })).toStrictEqual({ kind: "lock", params });
});
