import ReactDOMServer from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";

const setupResult = { ok: true, provider: "hindsight", results: [{ status: "restart_required" }] };

const query = {
  data: undefined,
  error: null,
  isError: false,
  isFetching: false,
  isLoading: false,
  refetch: vi.fn().mockResolvedValue({ data: undefined }),
};

vi.mock("@/hooks/use-memory", () => ({
  VISIBLE_MEMORY_PROVIDERS: ["openviking", "hindsight"],
  useMemoryProviders: () => ({
    ...query,
    data: {
      active: "",
      options: [
        { name: "openviking", available: true },
        { name: "hindsight", available: false },
      ],
    },
  }),
  useMemoryProviderStatus: () => query,
  useMemoryProviderConfig: () => ({
    ...query,
    data: {
      name: "openviking",
      label: "OpenViking",
      fields: [],
      setup: { dependencies_installed: true },
    },
  }),
  useSaveMemoryProviderConfig: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSetupMemoryProvider: () => ({ data: setupResult, isPending: false, mutateAsync: vi.fn() }),
  useSetMemoryProvider: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

const supportMock = vi.hoisted(() => ({ providers: ["openviking", "hindsight"] as Array<"openviking" | "hindsight"> }));
vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => supportMock.providers,
}));

import { MemoryBackendsPanel } from "./memory-backends-panel";

describe("MemoryBackendsPanel", () => {
  it("shows the restart notice on the provider that was installed", () => {
    const page = (view: "hindsight" | "openviking") => ReactDOMServer.renderToStaticMarkup(
      <ConfirmProvider><MemoryRouter><MemoryBackendsPanel view={view} /></MemoryRouter></ConfirmProvider>,
    );
    expect(page("hindsight")).toContain("重启 Hermes 后生效");
    expect(page("openviking")).not.toContain("重启 Hermes 后生效");
  });

  it("renders the two supported backends as links on the config page", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <ConfirmProvider><MemoryRouter><MemoryBackendsPanel view="config" /></MemoryRouter></ConfirmProvider>,
    );

    expect(html).toContain("OpenViking");
    expect(html).toContain("Hindsight");
    expect(html).toContain("/openviking");
    expect(html).toContain("/hindsight");
    expect(html).not.toContain("Honcho");
    expect(html).not.toContain("Mem0");
    expect(html).not.toContain("Supermemory");
  });

  it("renders provider controls only on the provider page", () => {
    const html = ReactDOMServer.renderToStaticMarkup(
      <ConfirmProvider><MemoryRouter><MemoryBackendsPanel view="openviking" /></MemoryRouter></ConfirmProvider>,
    );

    expect(html).toContain("OpenViking 控制台");
    expect(html).toContain("设为当前");
    expect(html).not.toContain("深度控制台");
  });

  it("hides Hindsight on the config page when the kernel cannot run it (D-0061)", () => {
    supportMock.providers = ["openviking"];
    try {
      const html = ReactDOMServer.renderToStaticMarkup(
        <ConfirmProvider><MemoryRouter><MemoryBackendsPanel view="config" /></MemoryRouter></ConfirmProvider>,
      );
      expect(html).toContain("OpenViking");
      expect(html).not.toContain("Hindsight");
    } finally {
      supportMock.providers = ["openviking", "hindsight"];
    }
  });
});
