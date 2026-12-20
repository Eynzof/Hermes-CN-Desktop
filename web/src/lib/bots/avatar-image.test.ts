// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { AvatarImageError, prepareAvatarImage } from "./avatar-image";

const png = (bytes: number) =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...new Array(Math.max(0, bytes - 4)).fill(0)])], "a.png", { type: "image/png" });

describe("头像图片", () => {
  it("只收 PNG、JPG、WebP", async () => {
    const gif = new File(["GIF89a"], "a.gif", { type: "image/gif" });
    await expect(prepareAvatarImage(gif)).rejects.toBeInstanceOf(AvatarImageError);
    await expect(prepareAvatarImage(gif)).rejects.toThrow("PNG、JPG 或 WebP");
  });

  it("太大的直接拒", async () => {
    await expect(prepareAvatarImage(png(10 * 1024 * 1024 + 1))).rejects.toThrow("10 MB");
  });

  describe("浏览器解不开的图", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("文件头对、内容坏了的直接拒，不用原图（不然到处显示裂图）", async () => {
      vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new DOMException("decode failed", "InvalidStateError")));
      await expect(prepareAvatarImage(png(16))).rejects.toBeInstanceOf(AvatarImageError);
      await expect(prepareAvatarImage(png(16))).rejects.toThrow("读不出这张图片");
    });

    it("宽或高是 0 的也拒", async () => {
      const close = vi.fn();
      vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 0, height: 10, close }));
      await expect(prepareAvatarImage(png(16))).rejects.toThrow("读不出这张图片");
      expect(close).toHaveBeenCalled();
    });
  });

  it("没法缩小时用原图，但原图要在 2 MB 以内", async () => {
    // jsdom 没有 createImageBitmap，走的就是这条路。
    await expect(prepareAvatarImage(png(16))).resolves.toMatch(/^data:image\/png;base64,/);
    await expect(prepareAvatarImage(png(2_000_001))).rejects.toThrow("2 MB");
  });
});
