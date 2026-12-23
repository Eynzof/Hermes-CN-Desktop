import { describe, expect, it, vi } from "vitest";
import {
  filesFromClipboardData,
  imageFileFromClipboardData,
  readClipboardImageAsFile,
  type NativeClipboardImage,
} from "./clipboard-image";

function clipboardDataWithFile(file: File): DataTransfer {
  return {
    files: [file],
    items: [],
  } as unknown as DataTransfer;
}

function clipboardDataWithItem(file: File): DataTransfer {
  return {
    files: [],
    items: [{
      kind: "file",
      type: file.type,
      getAsFile: () => file,
    }],
  } as unknown as DataTransfer;
}

describe("clipboard image helpers", () => {
  it("reads image files from paste event files", () => {
    const file = new File(["png"], "clip.png", { type: "image/png" });
    expect(imageFileFromClipboardData(clipboardDataWithFile(file))).toBe(file);
  });

  it("reads image files from paste event items", () => {
    const file = new File(["jpg"], "clip.jpg", { type: "image/jpeg" });
    expect(imageFileFromClipboardData(clipboardDataWithItem(file))).toBe(file);
  });

  describe("重复粘贴", () => {
    const shot = (lastModified: number, name = "截图.png") => new File(["像素"], name, { type: "image/png", lastModified });
    const clipboard = (files: File[], itemFiles: File[]) => ({
      files,
      items: [
        { kind: "string", type: "text/plain", getAsFile: () => null },
        ...itemFiles.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
      ],
    }) as unknown as DataTransfer;

    it("files 和 items 里是同一张图时只取 files 的那份，修改时间差 1 毫秒也一样", () => {
      const fromFiles = shot(5_000);
      const result = filesFromClipboardData(clipboard([fromFiles], [shot(5_001)]));
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(fromFiles);
    });

    it.each(["files", "items"])("%s 里完全相同的只留一份，修改时间不同的都保留", (source) => {
      const pasted = [shot(5_000), shot(5_000), shot(5_001)];
      const result = filesFromClipboardData(source === "files" ? clipboard(pasted, []) : clipboard([], pasted));
      expect(result.map((file) => file.lastModified)).toEqual([5_000, 5_001]);
    });

    it("files 里的多个不同文件都保留", () => {
      const pasted = [shot(5_000, "一.png"), shot(5_000, "二.png"), new File(["表"], "三.csv", { type: "text/csv" })];
      expect(filesFromClipboardData(clipboard(pasted, [shot(5_000, "一.png")]))).toEqual(pasted);
    });
  });

  it("ignores non-image paste files", () => {
    const file = new File(["txt"], "note.txt", { type: "text/plain" });
    expect(imageFileFromClipboardData(clipboardDataWithFile(file))).toBeNull();
  });

  it("preserves non-image paste files for the composer attachment path", () => {
    const file = new File(["%PDF-"], "report.pdf", { type: "application/pdf" });
    expect(filesFromClipboardData(clipboardDataWithFile(file))).toEqual([file]);
  });

  it("falls back to native clipboard image when paste data has no image", async () => {
    const nativeImage: NativeClipboardImage = {
      size: vi.fn(async () => ({ width: 1, height: 1 })),
      rgba: vi.fn(async () => new Uint8Array([255, 0, 0, 255])),
      close: vi.fn(),
    };
    const encoded = new File(["png"], "encoded.png", { type: "image/png" });
    const out = await readClipboardImageAsFile(null, {
      readNativeImage: vi.fn(async () => nativeImage),
      encodeRgbaToPngFile: vi.fn(async () => encoded),
      now: () => new Date("2026-06-14T01:02:03.004Z"),
    });

    expect(out).toBe(encoded);
    expect(nativeImage.close).toHaveBeenCalledOnce();
  });

  it("can disable native fallback for normal text paste handling", async () => {
    const readNativeImage = vi.fn(async () => {
      throw new Error("should not run");
    });

    await expect(
      readClipboardImageAsFile(null, { nativeFallback: false, readNativeImage }),
    ).resolves.toBeNull();
    expect(readNativeImage).not.toHaveBeenCalled();
  });
});
