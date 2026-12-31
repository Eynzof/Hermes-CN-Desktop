import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerAttachment } from "@/components/chat/composer-types";

const upload = vi.hoisted(() => vi.fn());
const readAttachmentDataUrl = vi.hoisted(() => vi.fn());
vi.mock("./client", () => ({ uploadGroupAttachment: upload }));
vi.mock("@/lib/transport", () => ({ readAttachmentDataUrl }));

import {
  base64ToBytes,
  bytesToBase64,
  fileFromDesktopPath,
  forgetGroupUploads,
  groupAttachmentKey,
  groupAttachmentSendProblem,
  newGroupUploadCache,
  saveGroupAttachment,
  groupAttachmentProblem,
  groupAttachmentType,
  groupUploadId,
  messageAttachments,
  sniffGroupMime,
  uploadGroupAttachments,
} from "./attachments";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const PDF = new TextEncoder().encode("%PDF-1.7\n");
const TEXT = new TextEncoder().encode("你好，群聊\n");
const BINARY = new Uint8Array([0, 1, 2, 3, 255]);

function fileAttachment(id: string, bytes: Uint8Array, name: string, type = ""): ComposerAttachment {
  const file = new File([bytes as BlobPart], name, { type });
  return { id, source: "browser", file, name, kind: "file", status: "ready", size: file.size, mimeType: type || undefined };
}

describe("群聊附件的类型（和内核的核对一致）", () => {
  it("按文件头认出图片、PDF、文本和其它", () => {
    expect(sniffGroupMime(PNG)).toBe("image/png");
    expect(sniffGroupMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffGroupMime(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffGroupMime(PDF)).toBe("application/pdf");
    expect(sniffGroupMime(TEXT)).toBe("text/plain");
    expect(sniffGroupMime(BINARY)).toBe("application/octet-stream");
    expect(sniffGroupMime(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe("application/zip");
  });

  it("图片和 PDF 以文件头为准；扩展名说是图片、内容不是的，当普通文件发", () => {
    expect(groupAttachmentType(PNG, "image/jpeg")).toEqual({ kind: "image", mime: "image/png" });
    expect(groupAttachmentType(PDF)).toEqual({ kind: "pdf", mime: "application/pdf" });
    expect(groupAttachmentType(TEXT, "text/markdown")).toEqual({ kind: "file", mime: "text/plain" });
    // HEIC、SVG 之类内核认不出的图片：不能挂 image/ 类型，否则内核拒收。
    expect(groupAttachmentType(BINARY, "image/heic")).toEqual({ kind: "file", mime: "application/octet-stream" });
    const docx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]);
    const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    expect(groupAttachmentType(docx, word)).toEqual({ kind: "file", mime: word });
  });

  it("base64 来回一致；upload_id 只留内核认的字符", () => {
    expect(Array.from(base64ToBytes(bytesToBase64(BINARY)))).toEqual(Array.from(BINARY));
    expect(groupUploadId({ id: "att-1/中文 x" })).toBe("att-1----x");
  });
});

describe("加附件前的检查", () => {
  const ready = (id: string, size = 10): ComposerAttachment => ({ id, source: "browser", name: id, kind: "file", status: "ready", size });

  it("文件夹、空文件、单个超过 15 MB、超过 8 个都不让加", () => {
    expect(groupAttachmentProblem([], [{ ...ready("d"), kind: "directory" }])).toContain("文件夹");
    expect(groupAttachmentProblem([], [ready("empty", 0)])).toContain("空文件");
    expect(groupAttachmentProblem([], [ready("big", 15_000_001)])).toContain("15 MB");
    const eight = Array.from({ length: 8 }, (_, index) => ready(`f${index}`));
    expect(groupAttachmentProblem(eight, [ready("nine")])).toContain("8 个");
    expect(groupAttachmentProblem(eight.slice(1), [ready("eighth")])).toBe("");
  });
});

describe("uploadGroupAttachments", () => {
  beforeEach(() => {
    upload.mockReset();
    readAttachmentDataUrl.mockReset();
    upload.mockImplementation(async (input: { uploadId: string; kind: string; name: string; mime: string; dataBase64: string }) => ({
      attachment_id: `saved-${input.uploadId}`,
      kind: input.kind,
      name: input.name,
      size: base64ToBytes(input.dataBase64).length,
      mime: input.mime,
    }));
  });

  it("依次存好，返回发言要引用的清单；桌面端选的路径经桌面端读", async () => {
    readAttachmentDataUrl.mockResolvedValue(`data:application/pdf;base64,${bytesToBase64(PDF)}`);
    const updates: Array<[string, Partial<ComposerAttachment>]> = [];
    const uploaded = newGroupUploadCache();
    const manifest = await uploadGroupAttachments(
      "room-1",
      [
        fileAttachment("att-img", PNG, "截图.png", "image/png"),
        { id: "att-pdf", source: "path", path: "/tmp/报告.pdf", name: "报告.pdf", kind: "file", status: "ready" },
      ],
      uploaded,
      (id, patch) => updates.push([id, patch]),
    );
    expect(manifest).toEqual([
      { attachment_id: "saved-att-img", kind: "image", name: "截图.png", size: PNG.length, mime: "image/png" },
      { attachment_id: "saved-att-pdf", kind: "pdf", name: "报告.pdf", size: PDF.length, mime: "application/pdf" },
    ]);
    expect(upload.mock.calls[0]![0]).toMatchObject({ roomId: "room-1", uploadId: "att-img", kind: "image" });
    expect(readAttachmentDataUrl).toHaveBeenCalledWith("/tmp/报告.pdf");
    expect(updates.filter(([, patch]) => patch.status === "done").map(([id]) => id)).toEqual(["att-img", "att-pdf"]);
    expect([...uploaded.entries.keys()]).toEqual(["att-img", "att-pdf"]);
  });

  it("中途失败：失败的那个标错误并抛出；重试时已存好的不再上传", async () => {
    const files = [fileAttachment("att-a", TEXT, "a.txt", "text/plain"), fileAttachment("att-b", TEXT, "b.txt", "text/plain")];
    upload.mockImplementationOnce(async () => ({ attachment_id: "saved-a", kind: "file", name: "a.txt", size: TEXT.length, mime: "text/plain" }));
    upload.mockImplementationOnce(async () => {
      throw new Error("网关没回应");
    });
    const uploaded = newGroupUploadCache();
    const updates: Array<[string, Partial<ComposerAttachment>]> = [];
    await expect(uploadGroupAttachments("room-1", files, uploaded, (id, patch) => updates.push([id, patch]))).rejects.toThrow(
      "b.txt：网关没回应",
    );
    expect(updates.at(-1)).toEqual(["att-b", { status: "error", error: "网关没回应" }]);

    upload.mockClear();
    const manifest = await uploadGroupAttachments("room-1", files, uploaded);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0]![0]).toMatchObject({ uploadId: "att-b" });
    expect(manifest.map((entry) => entry.attachment_id)).toEqual(["saved-a", "saved-att-b"]);
  });

  it("加起来超过 25 MB 的不发；读不到的给出原因", async () => {
    const big = new Uint8Array(14_000_000).fill(1);
    await expect(
      uploadGroupAttachments("room-1", [fileAttachment("x", big, "x.bin"), fileAttachment("y", big, "y.bin")], newGroupUploadCache()),
    ).rejects.toThrow("25 MB");
    readAttachmentDataUrl.mockResolvedValue(null);
    await expect(
      uploadGroupAttachments("room-1", [{ id: "p", source: "path", path: "/nope", name: "nope.txt", kind: "file", status: "ready" }], newGroupUploadCache()),
    ).rejects.toThrow("读不到 nope.txt");
  });
});

describe("messageAttachments", () => {
  it("只取有 id 和名字的项，认不出的类型当文件", () => {
    expect(
      messageAttachments([
        { attachment_id: "a", kind: "image", name: "图.png", size: 3, mime: "image/png" },
        { attachment_id: "b", kind: "weird", name: "x" },
        { name: "没有 id" },
        null,
      ]),
    ).toEqual([
      { attachmentId: "a", kind: "image", name: "图.png", size: 3, mime: "image/png" },
      { attachmentId: "b", kind: "file", name: "x", size: 0, mime: "" },
    ]);
    expect(messageAttachments(undefined)).toEqual([]);
  });
});

describe("加附件和发送前就查合计大小", () => {
  it("合计超过 25 MB 不让加；发送时先查完再传，超限一个都不传", async () => {
    const big = (id: string): ComposerAttachment => ({ id, source: "browser", name: id, kind: "file", status: "ready", size: 13_000_000 });
    expect(groupAttachmentProblem([big("a")], [big("b")])).toContain("25 MB");
    upload.mockReset();
    await expect(uploadGroupAttachments("room-1", [big("a"), big("b")], newGroupUploadCache())).rejects.toThrow("25 MB");
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("桌面端选的文件先读成 File", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("读成带大小和类型的文件", async () => {
    vi.stubGlobal("window", { hermesDesktop: { readAttachmentDataUrl: vi.fn(async () => `data:image/png;base64,${bytesToBase64(PNG)}`) } });
    const file = await fileFromDesktopPath("/Users/me/截图.png");
    expect(file.name).toBe("截图.png");
    expect(file.size).toBe(PNG.length);
    expect(file.type).toBe("image/png");
  });

  it("太大、文件夹、其它错误：说清楚原因，不笼统说读不到", async () => {
    const read = vi.fn();
    vi.stubGlobal("window", { hermesDesktop: { readAttachmentDataUrl: read } });
    read.mockRejectedValueOnce({ code: "invalid_request", message: "file is too large (20000000 bytes; limit 16777216 bytes)" });
    await expect(fileFromDesktopPath("/a/大视频.mov")).rejects.toThrow("大视频.mov 超过 15 MB");
    read.mockRejectedValueOnce(new Error("Not a regular file"));
    await expect(fileFromDesktopPath("/a/目录")).rejects.toThrow("不能发文件夹");
    read.mockRejectedValueOnce(new Error("permission denied"));
    await expect(fileFromDesktopPath("/a/x.txt")).rejects.toThrow("读不到 x.txt：permission denied");
  });
});

describe("存好的附件过期或冲突后重新上传", () => {
  beforeEach(() => {
    upload.mockReset();
    upload.mockImplementation(async (input: { uploadId: string; kind: string; name: string; mime: string; dataBase64: string }) => ({
      attachment_id: `saved-${input.uploadId}`,
      kind: input.kind,
      name: input.name,
      size: base64ToBytes(input.dataBase64).length,
      mime: input.mime,
    }));
  });

  it("忘掉后换一代 upload_id 重新上传，附件版本也跟着变", async () => {
    const files = [fileAttachment("att-a", TEXT, "a.txt", "text/plain")];
    const cache = newGroupUploadCache();
    const before = groupAttachmentKey(cache, files);
    await uploadGroupAttachments("room-1", files, cache);
    forgetGroupUploads(cache, ["att-a"]);
    expect(groupAttachmentKey(cache, files)).not.toBe(before);
    const manifest = await uploadGroupAttachments("room-1", files, cache);
    expect(upload.mock.calls.map((call) => (call[0] as { uploadId: string }).uploadId)).toEqual(["att-a", "att-a.r1"]);
    expect(manifest[0]!.attachment_id).toBe("saved-att-a.r1");
  });

  it("按内核的错误分出过期和冲突，别的错误不算", () => {
    expect(groupAttachmentSendProblem(new Error("attachment not found or expired"))).toBe("expired");
    expect(groupAttachmentSendProblem(new Error("attachment upload_id was reused with different content (conflict)"))).toBe("conflict");
    expect(groupAttachmentSendProblem(new Error("request timeout"))).toBeNull();
  });
});

describe("saveGroupAttachment", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("桌面端走原生保存", async () => {
    const save = vi.fn(async () => ({ ok: true, canceled: false, bytes: 3 }));
    vi.stubGlobal("window", { hermesDesktop: { saveDownloadFile: save } });
    await expect(saveGroupAttachment("说明.txt", "YWJj")).resolves.toBe(true);
    expect(save).toHaveBeenCalledWith({ fileName: "说明.txt", contentBase64: "YWJj" });
    save.mockResolvedValueOnce({ ok: false, canceled: true, bytes: 0 });
    await expect(saveGroupAttachment("说明.txt", "YWJj")).resolves.toBe(false);
    save.mockResolvedValueOnce({ ok: false, canceled: false, bytes: 0, error: "disk full" } as never);
    await expect(saveGroupAttachment("说明.txt", "YWJj")).rejects.toThrow("disk full");
  });

  it("网页里用 Blob 下载，不用 data URL", async () => {
    const anchor = { href: "", download: "", click: vi.fn() };
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", { createElement: vi.fn(() => anchor) });
    const created: Blob[] = [];
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      created.push(blob as Blob);
      return "blob:x";
    });
    await saveGroupAttachment("大文件.bin", "YWJj");
    expect(anchor.href).toBe("blob:x");
    expect(anchor.download).toBe("大文件.bin");
    expect(anchor.click).toHaveBeenCalled();
    expect(created[0]!.size).toBe(3);
    createObjectURL.mockRestore();
  });
});
