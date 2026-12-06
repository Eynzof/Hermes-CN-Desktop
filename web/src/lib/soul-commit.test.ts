import { describe, expect, it, vi } from "vitest";
import type { ProfileSoulResponse } from "@hermes/protocol";
import { writeSoulWithHistory, type SoulApi } from "./soul-commit";
import { SoulStore, createMemoryBackend, hashSoul } from "./soul-store";

function fakeApi(initial: ProfileSoulResponse) {
  let current = { ...initial };
  const api: SoulApi & { write: ReturnType<typeof vi.fn> } = {
    read: async () => ({ ...current }),
    write: vi.fn(async (_profile: string, content: string) => {
      current = { content, exists: true };
    }),
  };
  return { api, get: () => current, set: (next: ProfileSoulResponse) => (current = next) };
}

describe("writeSoulWithHistory", () => {
  it("writes SOUL.md and keeps both the old and new content in history", async () => {
    const store = new SoulStore("default", { backend: createMemoryBackend() });
    const { api, get } = fakeApi({ content: "# 旧", exists: true });

    const result = await writeSoulWithHistory(
      { profile: "default", content: "# 新", source: "manual", expectedHash: hashSoul("# 旧") },
      { api, store },
    );

    expect(result).toEqual({ status: "saved", content: "# 新", historyError: undefined });
    expect(get().content).toBe("# 新");
    const index = await store.loadIndex();
    expect(index.versions.map((v) => v.source)).toEqual(["manual", "initial"]);
  });

  it("refuses to overwrite when SOUL.md changed since the editor loaded it", async () => {
    const store = new SoulStore("default", { backend: createMemoryBackend() });
    const { api } = fakeApi({ content: "# 别人改过", exists: true });

    const result = await writeSoulWithHistory(
      { profile: "default", content: "# 我的", source: "manual", expectedHash: hashSoul("# 旧") },
      { api, store },
    );

    expect(result.status).toBe("conflict");
    expect(api.write).not.toHaveBeenCalled();
  });

  it("treats a missing SOUL.md as empty for conflict checks", async () => {
    const store = new SoulStore("default", { backend: createMemoryBackend() });
    const { api } = fakeApi({ content: "", exists: false });
    const result = await writeSoulWithHistory(
      { profile: "default", content: "# 第一版", source: "manual", expectedHash: hashSoul("") },
      { api, store },
    );
    expect(result.status).toBe("saved");
    expect((await store.loadIndex()).versions).toHaveLength(1);
  });

  it("still saves when history storage fails, and reports it", async () => {
    const backend = createMemoryBackend();
    backend.write = async () => {
      throw new Error("磁盘只读");
    };
    const store = new SoulStore("default", { backend });
    const { api, get } = fakeApi({ content: "# 旧", exists: true });

    const result = await writeSoulWithHistory({ profile: "default", content: "# 新", source: "preset" }, { api, store });

    expect(result).toMatchObject({ status: "saved", historyError: "磁盘只读" });
    expect(get().content).toBe("# 新");
  });

  it("does not record the new version when the SOUL.md write fails", async () => {
    const store = new SoulStore("default", { backend: createMemoryBackend() });
    const { api } = fakeApi({ content: "# 旧", exists: true });
    api.write.mockRejectedValueOnce(new Error("500"));

    await expect(
      writeSoulWithHistory({ profile: "default", content: "# 新", source: "manual" }, { api, store }),
    ).rejects.toThrow("500");
    const index = await store.loadIndex();
    expect(index.versions.map((v) => v.source)).toEqual(["initial"]);
    expect(index.lastKnownHash).toBeUndefined();
  });
});
