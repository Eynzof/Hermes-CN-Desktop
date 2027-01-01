import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { debugBus } from "./debug-bus";
import {
  downloadExternalImageFile,
  fetchExternalJSON,
  fetchExternalProbe,
  fetchExternalText,
  fetchJSON,
  fetchMediaDataUrl,
  readImageBytesFromPath,
  uploadAttachmentFile,
} from "./transport";
import { hasHeicMagicBytes } from "./heic-image";
import { resetVersionCheck } from "./version-check";
import { EXPECTED_BACKEND_VERSION } from "./build-info";

type PushArg = Parameters<typeof debugBus.push>[0];

function restPushesFrom(spy: MockInstance<typeof debugBus.push>): PushArg[] {
  return spy.mock.calls
    .map((call) => call[0])
    .filter((entry): entry is PushArg => entry.type === "rest");
}

// runtime.ts reads `window.__HERMES_RUNTIME__` lazily; vitest's default node
// pool has no `window`. Stub a minimal one so the platform getter resolves
// to "web" and fetchJSON falls into the native fetch branch.
let windowStubbed = false;
beforeAll(() => {
  if (typeof (globalThis as { window?: unknown }).window === "undefined") {
    (globalThis as { window?: unknown }).window = {};
    windowStubbed = true;
  }
});
afterAll(() => {
  if (windowStubbed) {
    delete (globalThis as { window?: unknown }).window;
  }
});

describe("browser external request cancellation on older WebKit", () => {
  const url = "https://relay.test/v1/models";
  const requests = [
    { name: "probe", run: (signal: AbortSignal) => fetchExternalProbe(url, { method: "GET", headers: {}, signal }) },
    { name: "JSON", run: (signal: AbortSignal) => fetchExternalJSON(url, { signal }) },
    { name: "text", run: (signal: AbortSignal) => fetchExternalText(url, { signal }) },
  ];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("AbortSignal", class LegacyAbortSignal {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    debugBus.clear();
  });

  it.each(requests)("$name works without AbortSignal.timeout/any and releases the timer and listener", async ({ run }) => {
    const parent = new AbortController();
    const remove = vi.spyOn(parent.signal, "removeEventListener");
    let signal!: AbortSignal;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      signal = init.signal;
      return new Response("{}");
    }));
    await run(parent.signal);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
    parent.abort();
    expect(signal.aborted).toBe(false);
  });

  it.each(requests)("$name forwards caller cancellation when only AbortSignal.any is missing", async ({ run }) => {
    vi.stubGlobal("AbortSignal", { timeout: () => new AbortController().signal });
    const parent = new AbortController();
    let signal!: AbortSignal;
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      signal = init.signal;
      signal.addEventListener("abort", () => reject(signal.reason));
    })));
    const result = run(parent.signal).catch(error => error);
    parent.abort();
    expect(signal.aborted).toBe(true);
    expect(await result).toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(requests)("$name does not start a pre-cancelled request", async ({ run }) => {
    const parent = new AbortController();
    parent.abort();
    vi.stubGlobal("fetch", vi.fn());
    await expect(run(parent.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(requests)("$name times out a stalled body even when the browser loses the abort reason", async ({ name, run }) => {
    const parent = new AbortController();
    const remove = vi.spyOn(parent.signal, "removeEventListener");
    let signal!: AbortSignal;
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      signal = init.signal;
      const read = () => new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
      return { ok: true, status: 200, headers: new Headers(), text: read, json: read };
    }));
    const result = run(parent.signal).catch(error => error);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.reason).toMatchObject({ name: "TimeoutError" });
    const error = await result;
    if (name === "JSON") expect(error).toMatchObject({ message: expect.stringContaining("超时") });
    else expect(error).toMatchObject({ name: "TimeoutError" });
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up the timeout for external image downloads too", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("image", { headers: { "content-type": "image/png" } })));
    expect((await downloadExternalImageFile("https://relay.test/p.png")).type).toBe("image/png");
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("transport · debug-bus integration", () => {
  let pushSpy: MockInstance<typeof debugBus.push>;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    debugBus.clear();
    pushSpy = vi.spyOn(debugBus, "push");
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    pushSpy.mockRestore();
    globalThis.fetch = originalFetch;
    delete window.__HERMES_RUNTIME__;
    delete window.__HERMES_SESSION_TOKEN__;
    delete window.__TAURI_INTERNALS__;
    delete window.hermesDesktop;
  });

  function stubFetch(impl: () => Response | Promise<Response>) {
    globalThis.fetch = vi.fn(async () => impl()) as unknown as typeof globalThis.fetch;
  }

  function makeResponse(status: number, body: string): Response {
    return new Response(body, {
      status,
      headers: { "Content-Type": "text/plain" },
    });
  }

  it("fetchJSON invokes the version guard in Tauri mode", async () => {
    resetVersionCheck();
    window.__HERMES_RUNTIME__ = { platform: "tauri", apiBaseUrl: "http://127.0.0.1:9120", backendReady: true };
    window.__TAURI_INTERNALS__ = {};
    const request = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version: EXPECTED_BACKEND_VERSION, name: "hermes-agent" }),
    }));
    window.hermesDesktop = { windowType: "tauri", request };
    globalThis.fetch = vi.fn() as unknown as typeof globalThis.fetch;

    await fetchJSON("/api/x");
    // The request waits for compatibility, then proceeds exactly once.
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]).toEqual([{ path: "/api/version", method: "GET" }]);
    expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({ path: "/api/x" }));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fetchJSON pushes a REST entry on non-ok response", async () => {
    stubFetch(() => makeResponse(401, "unauthorized"));

    await expect(fetchJSON("/api/protected")).rejects.toThrow(/HTTP 401/);

    const restPushes = restPushesFrom(pushSpy);
    expect(restPushes.length).toBeGreaterThan(0);
    const last = restPushes[restPushes.length - 1];
    expect(last.level).toBe("error");
    expect(last.summary).toContain("401");
    expect(last.summary).toContain("/api/protected");
    expect(last.payload).toMatchObject({ status: 401, url: "/api/protected" });
  });

  it("fetchJSON does not push when the response is ok", async () => {
    stubFetch(() => makeResponse(200, '{"ok":true}'));

    const out = await fetchJSON<{ ok: boolean }>("/api/x");
    expect(out).toEqual({ ok: true });

    const restPushes = restPushesFrom(pushSpy);
    expect(restPushes.length).toBe(0);
  });

  it("only a native selection can supply remote image bytes", async () => {
    const readAttachmentDataUrl = vi.fn().mockResolvedValueOnce("data:image/png;base64,TE9DQUw=").mockRejectedValueOnce(new Error("denied"));
    const readWorkspaceFile = vi.fn();
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readWorkspaceFile, readAttachmentDataUrl };
    await expect(readImageBytesFromPath("/local/photo.png")).resolves.toEqual({
      filename: "photo.png", contentBase64: "TE9DQUw=", mimeType: "image/png",
    });
    await expect(readImageBytesFromPath("/local/sibling.png")).rejects.toThrow(/权限/);
    expect(readWorkspaceFile).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "invalid_request", message: "请求参数无效：文件过大，超过 25 MB，请压缩后重试。" }, "文件过大，超过 25 MB，请压缩后重试。"],
    [new Error("请求地址超出允许范围：预览授权无效或已过期，请重新打开"), "预览授权无效或已过期，请重新打开"],
    ["文件操作失败：无法打开所选文件，请重新选择", "无法打开所选文件，请重新选择"],
  ] as const)("surfaces native image read failures for ordinary images (%s)", async (failure, reason) => {
    const readAttachmentDataUrl = vi.fn().mockRejectedValue(failure);
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };
    await expect(readImageBytesFromPath("/local/photo.png")).rejects.toThrow(reason);
  });

  it("readImageBytesFromPath rewrites transcoded HEIC filenames and returns the real MIME type", async () => {
    const readAttachmentDataUrl = vi.fn()
      .mockResolvedValueOnce("data:image/jpeg;base64,/9j/4AAQ")
      .mockResolvedValueOnce("data:image/png;base64,iVBORw==")
      .mockResolvedValueOnce("data:image/jpeg;base64,/9j/KEEP");
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };

    await expect(readImageBytesFromPath("/Users/enzo/Desktop/IMG_001.HEIC")).resolves.toEqual({
      filename: "IMG_001.jpg",
      contentBase64: "/9j/4AAQ",
      mimeType: "image/jpeg",
    });
    await expect(readImageBytesFromPath("C:\\Photos\\sticker.heif")).resolves.toEqual({
      filename: "sticker.png",
      contentBase64: "iVBORw==",
      mimeType: "image/png",
    });
    await expect(readImageBytesFromPath("/local/photo.jpeg")).resolves.toEqual({
      filename: "photo.jpeg",
      contentBase64: "/9j/KEEP",
      mimeType: "image/jpeg",
    });
  });

  it("readImageBytesFromPath surfaces clear Chinese HEIC errors and never passes raw image/heic through", async () => {
    const readAttachmentDataUrl = vi.fn()
      .mockRejectedValueOnce(new Error("请求参数无效：当前系统暂不支持直接解码 HEIC 图片，请先转为 JPG/PNG 后重试"))
      .mockResolvedValueOnce("data:image/heic;base64,AAAA");
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };

    await expect(readImageBytesFromPath("/Users/enzo/Desktop/IMG_002.HEIC")).rejects.toThrow(
      "当前系统暂不支持直接解码 HEIC 图片，请先转为 JPG/PNG 后重试",
    );
    await expect(readImageBytesFromPath("/Users/enzo/Desktop/IMG_003.HEIC")).rejects.toThrow(
      "当前系统暂不支持直接解码 HEIC 图片，请先转为 JPG/PNG 后重试",
    );
  });

  it("readImageBytesFromPath preserves size/auth errors for HEIC and disguised-extension HEIC", async () => {
    const readAttachmentDataUrl = vi.fn()
      .mockRejectedValueOnce(new Error("请求参数无效：图片尺寸或体积过大，请先压缩或转为 JPG/PNG 后重试"))
      .mockRejectedValueOnce(new Error("请求参数无效：文件过大，无法读取"))
      .mockRejectedValueOnce(new Error("请求地址超出允许范围：预览授权无效或已过期，请重新打开"));
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readAttachmentDataUrl };

    // Disguised `.jpg` carrying HEIC bytes hitting Rust's size ceiling must still surface the error.
    await expect(readImageBytesFromPath("/Users/enzo/Desktop/disguised.jpg")).rejects.toThrow(
      "图片尺寸或体积过大，请先压缩或转为 JPG/PNG 后重试",
    );
    // Oversized / expired-grant `.heic` must surface exact size/auth errors instead of falling back to "暂不支持".
    await expect(readImageBytesFromPath("/Users/enzo/Desktop/48mp.HEIC")).rejects.toThrow(
      "文件过大，无法读取",
    );
    await expect(readImageBytesFromPath("/Users/enzo/Desktop/expired.heif")).rejects.toThrow(
      "预览授权无效或已过期，请重新打开",
    );
  });

  it("hasHeicMagicBytes rejects MIAF-AVIF and ISO-BMFF video/audio containers", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const ftyp = (major: string, compat: string) =>
      new Uint8Array([0, 0, 0, 16 + compat.length, ...enc("ftyp"), ...enc(major), 0, 0, 0, 0, ...enc(compat)]);

    expect(hasHeicMagicBytes(ftyp("heic", "mif1heic"))).toBe(true);
    expect(hasHeicMagicBytes(ftyp("miaf", "mif1heic"))).toBe(true);
    expect(hasHeicMagicBytes(ftyp("miaf", "avifmif1"))).toBe(false);
    expect(hasHeicMagicBytes(ftyp("miaf", "mif1avis"))).toBe(false);
    expect(hasHeicMagicBytes(ftyp("mp42", "mp42hevc"))).toBe(false);
    expect(hasHeicMagicBytes(ftyp("isom", "isomhevc"))).toBe(false);
    expect(hasHeicMagicBytes(ftyp("qt  ", "qt  hevc"))).toBe(false);
    expect(hasHeicMagicBytes(ftyp("M4V ", "M4V hevc"))).toBe(false);
    expect(hasHeicMagicBytes(ftyp("M4A ", "M4A mif1"))).toBe(false);
  });

  it("fetchMediaDataUrl loads an encoded gateway image path", async () => {
    stubFetch(() => makeResponse(200, '{"data_url":"data:image/png;base64,QUJD"}'));

    await expect(fetchMediaDataUrl("/Users/me/Hermes images/a 1.png"))
      .resolves.toBe("data:image/png;base64,QUJD");

    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/media?path=%2FUsers%2Fme%2FHermes%20images%2Fa%201.png",
      expect.objectContaining({ headers: { "Content-Type": "application/json" } }),
    );
  });

  it("fetchMediaDataUrl binds uploaded images to the owning profile on Webapp and remote connections", async () => {
    stubFetch(() => makeResponse(200, '{"data_url":"data:image/png;base64,QUJD"}'));
    await fetchMediaDataUrl("/home/uploads/a b.png", "work + review");
    expect(globalThis.fetch).toHaveBeenCalledWith(
      "/api/media?path=%2Fhome%2Fuploads%2Fa%20b.png&profile=work%20%2B%20review", expect.anything(),
    );
  });

  it("fetchMediaDataUrl prefers the desktop file bridge for local images", async () => {
    const readMediaDataUrl = vi.fn(async () => "data:image/png;base64,REVT");
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      readMediaDataUrl,
    };
    stubFetch(() => makeResponse(500, "should not fetch"));

    await expect(fetchMediaDataUrl("/Users/me/Library/Application Support/Hermes/out.png"))
      .resolves.toBe("data:image/png;base64,REVT");

    expect(readMediaDataUrl).toHaveBeenCalledWith("/Users/me/Library/Application Support/Hermes/out.png", "default");
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("reads remote history images only from the connected gateway", async () => {
    window.__HERMES_RUNTIME__ = { platform: "web", connectionMode: "remote", sessionToken: "qa" };
    const readMediaDataUrl = vi.fn(async () => "data:image/png;base64,TE9DQUw=");
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), readMediaDataUrl };
    const path = "/profile/images/fixture.png";
    stubFetch(() => makeResponse(200, '{"data_url":"data:image/png;base64,UkVNT1RF"}'));
    await expect(fetchMediaDataUrl(path)).resolves.toBe("data:image/png;base64,UkVNT1RF");
    expect(globalThis.fetch).toHaveBeenCalledWith("/api/media?path=%2Fprofile%2Fimages%2Ffixture.png",
      expect.objectContaining({ headers: expect.objectContaining({ "X-Hermes-Session-Token": "qa" }) }));
    stubFetch(() => makeResponse(404, "image missing"));
    await expect(fetchMediaDataUrl(path)).rejects.toThrow("404");
    expect(readMediaDataUrl).not.toHaveBeenCalled();
  });

  it("fetchMediaDataUrl rejects a malformed media response", async () => {
    stubFetch(() => makeResponse(200, '{"data_url":"https://example.com/not-inline.png"}'));

    await expect(fetchMediaDataUrl("/tmp/a.png")).rejects.toThrow(/图片数据返回异常/);
  });

  it("fetchExternalJSON pushes a REST entry on non-ok response", async () => {
    stubFetch(() => makeResponse(404, "not found"));

    await expect(
      fetchExternalJSON("https://provider.example/v1/models"),
    ).rejects.toThrow(/HTTP 404/);

    const restPushes = restPushesFrom(pushSpy);
    expect(restPushes.length).toBeGreaterThan(0);
    const last = restPushes[restPushes.length - 1];
    expect(last.summary).toContain("404");
    expect(last.summary).toContain("provider.example");
  });

  it("fetchExternalJSON pushes a REST entry on network/timeout failure", async () => {
    // Simulate timeout / network error — fetch rejects.
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("network failed");
    }) as unknown as typeof globalThis.fetch;

    await expect(
      fetchExternalJSON("https://provider.example/v1/models"),
    ).rejects.toThrow();

    const restPushes = restPushesFrom(pushSpy);
    expect(restPushes.length).toBeGreaterThan(0);
  });

  it("fetchJSON routes local cron history through desktop request on Tauri without apiBaseUrl", async () => {
    const request = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      body: JSON.stringify({ job_id: "job1", profile: "default", runs: [] }),
    }));
    globalThis.fetch = vi.fn(async () => makeResponse(500, "should not fetch")) as unknown as typeof globalThis.fetch;
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    window.hermesDesktop = {
      windowType: "tauri",
      request,
    };

    const out = await fetchJSON<{ runs: unknown[] }>("/__hermes_cron_runs/default/job1?limit=30");

    expect(out).toEqual({ job_id: "job1", profile: "default", runs: [] });
    expect(request).toHaveBeenCalledWith({
      path: "/__hermes_cron_runs/default/job1?limit=30",
      method: undefined,
      headers: { "Content-Type": "application/json" },
      body: null,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fetchJSON uses Tauri IPC when backend is ready even if renderer missed apiBaseUrl", async () => {
    const request = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      body: JSON.stringify({ version: "0.19.0" }),
    }));
    globalThis.fetch = vi.fn(async () => makeResponse(500, "should not fetch")) as unknown as typeof globalThis.fetch;
    window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
    window.hermesDesktop = {
      windowType: "tauri",
      request,
    };

    const out = await fetchJSON<{ version: string }>("/api/status");

    expect(out).toEqual({ version: "0.19.0" });
    expect(request).toHaveBeenCalledWith({
      path: "/api/status",
      method: undefined,
      headers: { "Content-Type": "application/json" },
      body: null,
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("fetchExternalJSON uses desktop externalRequest capability on Tauri", async () => {
    const externalRequest = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      body: '{"models":[{"id":"m1"}]}',
    }));
    globalThis.fetch = vi.fn(async () => makeResponse(500, "should not fetch")) as unknown as typeof globalThis.fetch;
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      externalRequest,
    };

    const out = await fetchExternalJSON<{ models: Array<{ id: string }> }>(
      "https://provider.example/v1/models",
      { method: "POST", headers: { "X-Test": "1" }, body: '{"q":1}' },
    );

    expect(out).toEqual({ models: [{ id: "m1" }] });
    expect(externalRequest).toHaveBeenCalledWith({
      path: "https://provider.example/v1/models",
      method: "POST",
      headers: { "X-Test": "1" },
      body: '{"q":1}',
    });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("only forwards an explicit model opt-in to the desktop JSON and probe calls", async () => {
    const externalRequest = vi.fn().mockResolvedValue({
      ok: true, status: 200, statusText: "OK", headers: {}, body: "{}",
    });
    window.hermesDesktop = { windowType: "tauri", request: vi.fn(), externalRequest };
    const url = "http://192.168.1.10:11434/v1/models";
    await fetchExternalJSON(url, { allowModelEndpoint: true });
    await fetchExternalProbe(url, { method: "GET", headers: {}, allowModelEndpoint: true });
    await fetchExternalJSON("https://config.example.com/config.json");
    await fetchExternalProbe("https://news.example.com/feed", { method: "GET", headers: {} });
    const [json, probe, config, feed] = externalRequest.mock.calls;
    expect(json[0]).toMatchObject({ path: url, allowModelEndpoint: true });
    expect(probe[0]).toMatchObject({ path: url, allowModelEndpoint: true });
    expect(config[0]).not.toHaveProperty("allowModelEndpoint");
    expect(feed[0]).not.toHaveProperty("allowModelEndpoint");
  });

  it("keeps the model IPC flag out of browser fetch options", async () => {
    stubFetch(() => makeResponse(200, "{}"));
    const url = "https://provider.example/v1/models";
    await fetchExternalJSON(url, { allowModelEndpoint: true });
    await fetchExternalProbe(url, { method: "GET", headers: {}, allowModelEndpoint: true });
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    for (const [, init] of vi.mocked(globalThis.fetch).mock.calls) {
      expect(init).not.toHaveProperty("allowModelEndpoint");
    }
  });

  it("fetchExternalJSON aborts a pending desktop externalRequest", async () => {
    type ExternalResult = {
      ok: boolean;
      status: number;
      statusText: string;
      headers: Record<string, string>;
      body: string;
    };
    let finish: ((value: ExternalResult) => void) | undefined;
    const externalRequest = vi.fn((): Promise<ExternalResult> => new Promise((resolve) => {
      finish = resolve;
    }));
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      externalRequest,
    };
    const controller = new AbortController();

    const request = fetchExternalJSON("http://127.0.0.1:18400/v1/health", {
      signal: controller.signal,
    });
    controller.abort();
    finish?.({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      body: "{}",
    });

    await expect(request).rejects.toMatchObject({ name: "AbortError" });
  });

  it("uploadAttachmentFile uses desktop uploadFile capability on Tauri", async () => {
    const uploadFile = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      headers: {},
      body: JSON.stringify({
        ok: true,
        filename: "hello.txt",
        path: "/tmp/hello.txt",
        size: 5,
        mime_type: "text/plain",
      }),
    }));
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      uploadFile,
    };
    const onProgress = vi.fn();

    const out = await uploadAttachmentFile(
      "session-1",
      new File(["hello"], "hello.txt", { type: "text/plain" }),
      onProgress,
    );

    expect(out).toMatchObject({
      ok: true,
      filename: "hello.txt",
      path: "/tmp/hello.txt",
      size: 5,
      mime_type: "text/plain",
    });
    expect(uploadFile).toHaveBeenCalledOnce();
    const [uploadInput] = uploadFile.mock.calls[0] as unknown as [{
      sessionId: string;
      name: string;
      type?: string;
      data: ArrayBuffer;
    }];
    expect(uploadInput).toMatchObject({
      sessionId: "session-1",
      name: "hello.txt",
      type: "text/plain",
    });
    expect(uploadInput.data).toBeInstanceOf(ArrayBuffer);
    expect(onProgress).toHaveBeenNthCalledWith(1, 0);
    expect(onProgress).toHaveBeenNthCalledWith(2, 100);
  });

  it("downloadExternalImageFile uses desktop downloadExternalImage capability", async () => {
    const downloadExternalImage = vi.fn(async () => ({
      finalUrl: "https://example.com/image.png",
      filename: "image.png",
      mimeType: "image/png",
      dataBase64: btoa("png-bytes"),
      size: 9,
    }));
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      downloadExternalImage,
    };

    const file = await downloadExternalImageFile("https://example.com/image.png");

    expect(downloadExternalImage).toHaveBeenCalledWith({ url: "https://example.com/image.png" });
    expect(file.name).toBe("image.png");
    expect(file.type).toBe("image/png");
    expect(await file.text()).toBe("png-bytes");
  });

  it("fetchExternalJSON redacts secrets from thrown errors and debugBus.snapshot() on both IPC and fetch 401 paths (P1-2)", async () => {
    const secret = "AIza-gemini+secret/401-leak";
    const encodedSecret = encodeURIComponent(secret);
    const reflectedBody = `{"error":"invalid api key ${secret} (${encodedSecret})"}`;

    // 1. Desktop IPC externalRequest path
    debugBus.clear();
    const externalRequest = vi.fn(async () => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      headers: {},
      body: reflectedBody,
    }));
    window.__HERMES_RUNTIME__ = { platform: "tauri" };
    window.hermesDesktop = {
      windowType: "tauri",
      request: vi.fn(),
      externalRequest,
    };

    await expect(
      fetchExternalJSON("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent", {
        method: "POST",
        headers: { "x-goog-api-key": secret },
        body: "{}",
        redactSecrets: [secret],
      }),
    ).rejects.toThrow(/\[REDACTED\]/);

    const ipcSnapshotJson = JSON.stringify(debugBus.snapshot());
    expect(ipcSnapshotJson).toContain("[REDACTED]");
    expect(ipcSnapshotJson).not.toContain(secret);
    expect(ipcSnapshotJson).not.toContain(encodedSecret);

    // 2. Browser / native fetch path
    debugBus.clear();
    delete window.hermesDesktop;
    window.__HERMES_RUNTIME__ = { platform: "web" };
    const fetchMock = vi.fn(async () => new Response(reflectedBody, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      await expect(
        fetchExternalJSON("https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent", {
          method: "POST",
          headers: { "x-goog-api-key": secret },
          body: "{}",
          redactSecrets: [secret],
        }),
      ).rejects.toThrow(/\[REDACTED\]/);

      const fetchSnapshotJson = JSON.stringify(debugBus.snapshot());
      expect(fetchSnapshotJson).toContain("[REDACTED]");
      expect(fetchSnapshotJson).not.toContain(secret);
      expect(fetchSnapshotJson).not.toContain(encodedSecret);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
