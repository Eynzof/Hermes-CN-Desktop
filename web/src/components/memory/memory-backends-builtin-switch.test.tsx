// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/lib/use-confirm";

const mocks = vi.hoisted(() => ({
  active: "hindsight",
  supported: ["openviking"] as Array<"openviking" | "hindsight">,
  setProvider: vi.fn(),
}));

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
  useMemoryProviders: () => ({ ...query, data: { active: mocks.active, options: [] } }),
  useMemoryProviderStatus: () => query,
  useMemoryProviderConfig: () => query,
  useSaveMemoryProviderConfig: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSetupMemoryProvider: () => ({ data: undefined, isPending: false, mutateAsync: vi.fn() }),
  useSetMemoryProvider: () => ({ isPending: false, mutateAsync: mocks.setProvider }),
}));

vi.mock("@/hooks/use-memory-provider-support", () => ({
  useSupportedMemoryProviders: () => mocks.supported,
}));

import { MemoryBackendsPanel } from "./memory-backends-panel";

function renderConfig() {
  return render(<ConfirmProvider><MemoryRouter><MemoryBackendsPanel view="config" /></MemoryRouter></ConfirmProvider>);
}

afterEach(() => {
  cleanup();
  mocks.active = "hindsight";
  mocks.supported = ["openviking"];
  mocks.setProvider.mockReset();
});

describe("switching an unsupported active provider back to built-in memory (D-0061)", () => {
  it("offers the button and sends an empty provider", async () => {
    mocks.setProvider.mockResolvedValue({ ok: true });
    renderConfig();
    fireEvent.click(screen.getByRole("button", { name: "改用内置记忆" }));
    await waitFor(() => expect(mocks.setProvider).toHaveBeenCalledWith(""));
  });

  it("shows the error when the switch fails", async () => {
    mocks.setProvider.mockRejectedValue(new Error("写入配置失败"));
    renderConfig();
    fireEvent.click(screen.getByRole("button", { name: "改用内置记忆" }));
    expect(await screen.findByText("写入配置失败")).toBeTruthy();
  });

  it("is absent while the active provider is still supported", () => {
    mocks.supported = ["openviking", "hindsight"];
    renderConfig();
    expect(screen.queryByRole("button", { name: "改用内置记忆" })).toBeNull();
  });

  it("is absent on built-in memory", () => {
    mocks.active = "";
    renderConfig();
    expect(screen.queryByRole("button", { name: "改用内置记忆" })).toBeNull();
  });
});
