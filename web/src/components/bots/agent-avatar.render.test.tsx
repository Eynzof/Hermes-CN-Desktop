// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blobIdOf } from "@/lib/bots/blob-avatars";

vi.mock("@/hooks/use-agents", () => ({
  useAgentAvatar: () => ({ data: "data:image/png;base64,iVBORw0KGgo=" }),
}));

import { AgentAvatar, agentBlobAvatarUrl } from "./agent-avatar";

afterEach(cleanup);

describe("智能体头像", () => {
  it("上传的图片显示不出来（坏图）时退回团子", () => {
    const { container } = render(<AgentAvatar agent={{ name: "bob", label: "审稿人", hasAvatar: true }} />);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");

    fireEvent.error(img!);

    expect(container.querySelector("[data-blob]")?.getAttribute("data-blob")).toBe(blobIdOf("bob"));
    expect(container.textContent).toBe("");
  });

  it("没上传图片：挑过团子用挑的，没挑过按档案名分一个", () => {
    const { container, rerender } = render(<AgentAvatar agent={{ name: "bob", label: "审稿人", hasAvatar: false }} size={32} />);
    const slot = container.querySelector("[data-blob]") as HTMLElement;
    expect(slot.getAttribute("data-blob")).toBe(blobIdOf("bob"));
    expect(slot.style.width).toBe("32px");

    rerender(<AgentAvatar agent={{ name: "bob", label: "审稿人", hasAvatar: false, blob: "blob-12" }} size={32} />);
    expect(container.querySelector("[data-blob]")?.getAttribute("data-blob")).toBe("blob-12");
  });

  it("对话里用的头像地址也是团子（带方框底色）", () => {
    const url = decodeURIComponent(agentBlobAvatarUrl({ name: "bob", blob: "blob-05" }));
    expect(url).toContain('<rect width="64" height="64"');
    expect(url).not.toContain("<text");
  });
});
