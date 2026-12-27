// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  BLOB_AVATARS,
  blobAvatar,
  blobAvatarImageUrl,
  blobBackground,
  blobIdOf,
  blobLayers,
  normalizeBlobId,
} from "./blob-avatars";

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

  it("20 个 SVG 全部成功分层解析并缓存，3 类眼型与五官附件准确", () => {
    const openIds: string[] = [];
    const winkIds: string[] = [];
    const arcIds: string[] = [];
    const blushIds: string[] = [];
    const mouthIds: string[] = [];

    for (const blob of BLOB_AVATARS) {
      const layers = blobLayers(blob.id);
      expect(layers).toBe(blob.layers);
      expect(layers.id).toBe(blob.id);
      expect(layers.bodyShapes).toHaveLength(2);
      expect(layers.bodyHtml).toContain("<path");
      expect(layers.leftEye.cx).toBeLessThan(layers.rightEye.cx);
      expect(layers.leftEye.cy).toBeGreaterThan(20);
      expect(layers.leftEye.cy).toBeLessThan(40);
      expect(layers.rightEye.cy).toBeGreaterThan(20);
      expect(layers.rightEye.cy).toBeLessThan(40);
      expect(layers.phaseSeed).toBeGreaterThanOrEqual(0);
      expect(layers.phaseSeed).toBeLessThan(1);

      if (layers.eyeKind === "open") openIds.push(blob.id);
      else if (layers.eyeKind === "wink") winkIds.push(blob.id);
      else arcIds.push(blob.id);

      if (layers.blushShapes.length > 0) blushIds.push(blob.id);
      if (layers.mouthShapes.length > 0) mouthIds.push(blob.id);
    }

    expect(openIds).toEqual([
      "blob-01", "blob-03", "blob-04", "blob-06", "blob-07", "blob-08", "blob-11",
      "blob-12", "blob-13", "blob-14", "blob-16", "blob-18", "blob-19", "blob-20",
    ]);
    expect(winkIds).toEqual(["blob-05", "blob-15"]);
    expect(arcIds).toEqual(["blob-02", "blob-09", "blob-10", "blob-17"]);
    expect(blushIds).toEqual(["blob-02", "blob-03", "blob-12", "blob-16"]);
    expect(mouthIds).toEqual(["blob-03", "blob-13", "blob-18"]);

    // 单眼高光归属校验：blob-07 仅左眼带高光，blob-19 仅右眼带高光，blob-01 双眼均带高光。
    expect(blobLayers("blob-01").leftEye.glintShapes).toHaveLength(1);
    expect(blobLayers("blob-01").rightEye.glintShapes).toHaveLength(1);
    expect(blobLayers("blob-07").leftEye.glintShapes).toHaveLength(1);
    expect(blobLayers("blob-07").rightEye.glintShapes).toHaveLength(0);
    expect(blobLayers("blob-19").leftEye.glintShapes).toHaveLength(0);
    expect(blobLayers("blob-19").rightEye.glintShapes).toHaveLength(1);

    // 单眨眼型：左眼睁眼、右眼弯弧。
    expect(blobLayers("blob-05").leftEye.kind).toBe("open");
    expect(blobLayers("blob-05").rightEye.kind).toBe("arc");
    expect(blobLayers("blob-15").leftEye.kind).toBe("open");
    expect(blobLayers("blob-15").rightEye.kind).toBe("arc");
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
    expect(blobBackground()).toBe("#ececeb");
    expect(blobBackground("light-modern")).toBe("#ececeb");
    expect(blobBackground("dark-modern")).toBe("#2a2a2a");
    expect(blobBackground("dark")).toBe("#2a2a2a");
  });
});
