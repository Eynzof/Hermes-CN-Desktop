// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MediaProfileContext, MessageImage } from "./message-image";
import { resetVersionCheck } from "@/lib/version-check";
import { EXPECTED_BACKEND_VERSION } from "@/lib/build-info";

afterEach(() => {
  cleanup();
  resetVersionCheck();
  delete window.__HERMES_RUNTIME__;
  delete window.hermesDesktop;
  delete window.__TAURI_INTERNALS__;
});

it("loads a relative media URL through Tauri IPC without honoring an embedded foreign profile", async () => {
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
  window.__TAURI_INTERNALS__ = {};
  const data = "data:image/png;base64,UVJV";
  const request = vi.fn(async ({ path }: { path: string }) => ({
    ok: true, status: 200, statusText: "OK", headers: {},
    body: JSON.stringify(path === "/api/version" ? { version: EXPECTED_BACKEND_VERSION } : { data_url: data }),
  }));
  const readFileDataUrl = vi.fn();
  window.hermesDesktop = { windowType: "tauri", request, readFileDataUrl };
  render(<MessageImage image={{ url: "/api/media/file?path=%2Froot%2Fuploads%2Fa%2520b.png&profile=other" }} />);
  expect(screen.queryByRole("img")).toBeNull();
  expect((await screen.findByRole("img")).getAttribute("src")).toBe(data);
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ path: "/api/media?path=%2Froot%2Fuploads%2Fa%2520b.png" }));
  expect(readFileDataUrl).not.toHaveBeenCalled();
});

it("rebinds the same uploaded path on profile change and ignores the previous request", async () => {
  window.__HERMES_RUNTIME__ = { platform: "tauri", backendReady: true };
  window.__TAURI_INTERNALS__ = {};
  let finish!: () => void;
  const old = new Promise<void>(resolve => { finish = resolve; });
  const request = vi.fn(async ({ path }: { path: string }) => {
    if (path.endsWith("profile=one")) await old;
    const data_url = path.endsWith("profile=two") ? "data:image/png;base64,VFdP" : "data:image/png;base64,T05F";
    return { ok: true, status: 200, statusText: "OK", headers: {},
      body: JSON.stringify(path === "/api/version" ? { version: EXPECTED_BACKEND_VERSION } : { data_url }) };
  });
  const readFileDataUrl = vi.fn();
  window.hermesDesktop = { windowType: "tauri", request, readFileDataUrl };
  const view = (profile: string) => <MediaProfileContext.Provider value={profile}>
    <MessageImage image={{ url: "/home/uploads/shared.png" }} />
  </MediaProfileContext.Provider>;
  const { rerender } = render(view("one"));
  await vi.waitFor(() => expect(request).toHaveBeenCalledWith(expect.objectContaining({
    path: "/api/media?path=%2Fhome%2Fuploads%2Fshared.png&profile=one",
  })));
  rerender(view("two"));
  const image = await screen.findByRole("img");
  expect(image.getAttribute("src")).toBe("data:image/png;base64,VFdP");
  finish();
  await old;
  expect(image.getAttribute("src")).toBe("data:image/png;base64,VFdP");
  expect(readFileDataUrl).not.toHaveBeenCalled();
});
