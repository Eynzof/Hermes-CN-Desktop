import { describe, expect, it } from "vitest";
import { folderStatusFromListing, folderStatusQueryKey } from "./use-folder-status";

describe("文件夹状态", () => {
  it("内核的 ENOENT / ENOTDIR 算文件夹不存在，其余算在", () => {
    expect(folderStatusFromListing({ error: "ENOENT" })).toBe("missing");
    expect(folderStatusFromListing({ error: "ENOTDIR" })).toBe("missing");
    expect(folderStatusFromListing({ error: "EACCES" })).toBe("ok");
    expect(folderStatusFromListing({})).toBe("ok");
    expect(folderStatusFromListing(undefined)).toBe("unknown");
  });

  it("同一个文件夹（尾部斜杠不同）共用一份缓存", () => {
    expect(folderStatusQueryKey("/srv/a/")).toEqual(folderStatusQueryKey("/srv/a"));
    expect(folderStatusQueryKey("C:/code/app/")).toEqual(folderStatusQueryKey("c:\\code\\app"));
  });
});
