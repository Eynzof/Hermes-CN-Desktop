// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { blobIdOf } from "@/lib/bots/blob-avatars";

const useAgentAvatarMock = vi.hoisted(() =>
  vi.fn(() => ({ data: "data:image/png;base64,iVBORw0KGgo=" as string | null })),
);

vi.mock("@/hooks/use-agents", () => ({
  useAgentAvatar: useAgentAvatarMock,
}));

import { AgentAvatar, agentBlobAvatarUrl, useAgentAvatarUrl } from "./agent-avatar";

afterEach(() => {
  cleanup();
  useAgentAvatarMock.mockClear();
});

describe("智能体头像", () => {
  it("上传的图片保持静态；图片显示不出来（坏图）时退回具备活球能力的团子", () => {
    const { container } = render(
      <AgentAvatar agent={{ name: "bob", label: "审稿人", hasAvatar: true }} tier="hero" state="thinking" />,
    );
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(container.querySelector("[data-blob]")).toBeNull();

    fireEvent.error(img!);

    const slot = container.querySelector("[data-blob]");
    expect(slot?.getAttribute("data-blob")).toBe(blobIdOf("bob"));
    expect(slot?.getAttribute("data-tier")).toBe("hero");
    expect(slot?.getAttribute("data-state")).toBe("thinking");
    expect(slot?.querySelector('svg [data-part="body"]')).toBeTruthy();
    expect(slot?.querySelector('svg [data-part="eye-left"]')).toBeTruthy();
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

  it("支持 avatarDataUrl 内联直出且不发起多余网络查询，坏图时平滑回退团子", () => {
    const inlineAvatar = "data:image/png;base64,QUFBQQ==";
    const { container } = render(
      <AgentAvatar
        agent={{ name: "default", label: "Claudia", hasAvatar: true, avatarDataUrl: inlineAvatar }}
        size={32}
      />,
    );

    expect(useAgentAvatarMock).toHaveBeenCalledWith(null);
    const img = container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(inlineAvatar);
    expect(container.querySelector("[data-blob]")).toBeNull();

    // 坏图回退到团子，不得回落到 useAgentAvatar 缓存图
    fireEvent.error(img!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("[data-blob]")?.getAttribute("data-blob")).toBe(blobIdOf("default"));
  });

  it("useAgentAvatarUrl 在提供 avatarDataUrl 时直接返回且跳过网络查询", () => {
    const inlineAvatar = "data:image/png;base64,QkJCQg==";
    function Probe() {
      const url = useAgentAvatarUrl({
        name: "default",
        label: "Claudia",
        hasAvatar: true,
        avatarDataUrl: inlineAvatar,
      });
      return <span data-testid="avatar-url">{url ?? ""}</span>;
    }
    const { getByTestId } = render(<Probe />);
    expect(useAgentAvatarMock).toHaveBeenCalledWith(null);
    expect(getByTestId("avatar-url").textContent).toBe(inlineAvatar);
  });

  it("拒绝非法 avatarDataUrl（svg+xml / https / file / javascript / data:text/html / 控制字符），直接回退团子且不发起多余网络查询", () => {
    const unsafeUrls = [
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
      "https://evil.test/avatar.png",
      "http://evil.test/avatar.png",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "data:image/png;base64,QUFB\nQQ==",
    ];

    for (const unsafeUrl of unsafeUrls) {
      useAgentAvatarMock.mockClear();
      const { container, unmount } = render(
        <AgentAvatar
          agent={{ name: "default", label: "Claudia", hasAvatar: true, avatarDataUrl: unsafeUrl }}
          size={32}
        />,
      );
      expect(useAgentAvatarMock).toHaveBeenCalledWith(null);
      expect(container.querySelector("img")).toBeNull();
      expect(container.querySelector("[data-blob]")?.getAttribute("data-blob")).toBe(blobIdOf("default"));
      unmount();

      useAgentAvatarMock.mockClear();
      function Probe() {
        const url = useAgentAvatarUrl({
          name: "default",
          label: "Claudia",
          hasAvatar: true,
          avatarDataUrl: unsafeUrl,
        });
        return <span data-testid="unsafe-url">{url ?? ""}</span>;
      }
      const probe = render(<Probe />);
      expect(useAgentAvatarMock).toHaveBeenCalledWith(null);
      expect(probe.getByTestId("unsafe-url").textContent).toBe(agentBlobAvatarUrl({ name: "default" }));
      probe.unmount();
    }
  });
});
