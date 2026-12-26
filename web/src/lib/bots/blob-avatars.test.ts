// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { BLOB_AVATARS, blobAvatar, blobAvatarImageUrl, blobBackground, blobIdOf, normalizeBlobId } from "./blob-avatars";

function svgOf(url: string): string {
  return decodeURIComponent(url.replace(/^data:image\/svg\+xml;charset=utf-8,/, ""));
}

describe("内置团子头像", () => {
  it("一共 20 个，按编号排好", () => {
    expect(BLOB_AVATARS.map((blob) => blob.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `blob-${String(i + 1).padStart(2, "0")}`),
    );
    expect(BLOB_AVATARS.map((blob) => blob.index)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("每个都是 64×64、透明背景、扁平纯色的小 SVG（没有文字、图片、渐变、脚本）", () => {
    for (const blob of BLOB_AVATARS) {
      expect(blob.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">')).toBe(true);
      expect(blob.svg).not.toMatch(/<(text|image|rect|script|style|linearGradient|radialGradient|filter|foreignObject)\b/);
      expect(blob.svg).not.toMatch(/url\(|href=|on\w+=/);
      expect(blob.svg.length).toBeLessThanOrEqual(1200);
      expect(svgOf(blob.src)).toBe(blob.svg);
    }
  });

  it("按名字分配是稳定的，不同名字会分到不同的团子", () => {
    expect(blobIdOf("researcher")).toBe(blobIdOf("researcher"));
    expect(normalizeBlobId(blobIdOf("写作助手"))).toBeDefined();
    const ids = new Set(["alice", "bob", "carol", "dave", "erin", "frank", "grace", "heidi", "研究员", "写作助手"].map(blobIdOf));
    expect(ids.size).toBeGreaterThan(5);
  });

  it("只认内置的 id，别的写法当没挑", () => {
    expect(normalizeBlobId(" blob-07 ")).toBe("blob-07");
    expect(normalizeBlobId("blob-21")).toBeUndefined();
    expect(normalizeBlobId("#ff7a3d")).toBeUndefined();
    expect(normalizeBlobId(7)).toBeUndefined();
    expect(blobAvatar("nope").id).toBe("blob-01");
  });

  it("带底色的图片：方框底色跟着主题，团子画在上面", () => {
    document.documentElement.style.setProperty("--h-bg-chip", "#2a2a2a");
    expect(blobBackground()).toBe("#2a2a2a");
    const svg = svgOf(blobAvatarImageUrl("blob-03"));
    expect(svg).toMatch(/^<svg [^>]*viewBox="0 0 64 64"[^>]*><rect width="64" height="64" fill="#2a2a2a"\/>/);
    expect(svg).toContain(blobAvatar("blob-03").svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, ""));
    document.documentElement.style.removeProperty("--h-bg-chip");
    expect(blobBackground()).toBe("#f5f2ec");
    expect(blobBackground("light-modern")).toBe("#ececeb");
    expect(blobBackground("dark-modern")).toBe("#2a2a2a");
    expect(blobBackground("dark")).toBe("#232120");
  });
});
