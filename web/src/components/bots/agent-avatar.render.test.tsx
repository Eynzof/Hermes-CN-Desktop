// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-agents", () => ({
  useAgentAvatar: () => ({ data: "data:image/png;base64,iVBORw0KGgo=" }),
}));

import { AgentAvatar } from "./agent-avatar";

afterEach(cleanup);

describe("智能体头像", () => {
  it("上传的图片显示不出来（坏图）时退回首字头像", () => {
    const { container } = render(<AgentAvatar agent={{ name: "bob", label: "审稿人", hasAvatar: true }} />);
    const img = container.querySelector("img");
    expect(img).toBeTruthy();

    fireEvent.error(img!);

    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe("审");
  });
});
