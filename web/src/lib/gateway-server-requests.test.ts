import { describe, expect, it } from "vitest";
import { clarifyChoiceLabel } from "./gateway-server-requests";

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
