// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Provider as JotaiProvider, createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MessagingPlatformInfo, OAuthProvider } from "@hermes/protocol";
import { activeProfileAtom } from "@/stores/ui";
import { fetchJSON } from "@/lib/transport";
import { refreshAfterOAuthChange } from "./use-oauth-providers";
import {
  messagingPlatformsQueryKey,
  useImPlatformCapabilities,
  useMessagingPlatform,
} from "./use-im-onboarding";

vi.mock("@/lib/transport", () => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
  deleteJSON: vi.fn(),
  raceAbort: vi.fn(),
}));

const mockFetchJSON = vi.mocked(fetchJSON);

beforeEach(() => {
  mockFetchJSON.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("OAuth multi-profile cache isolation", () => {
  it("updates only the active profile key on bypass refresh without overwriting other cached profiles", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const defaultProviders: OAuthProvider[] = [
      { id: "nous", name: "Nous Portal", flow: "device_code", status: { logged_in: false } },
    ];
    const workProvidersBefore: OAuthProvider[] = [
      { id: "nous", name: "Nous Portal", flow: "device_code", status: { logged_in: false } },
    ];
    const workProvidersAfter: OAuthProvider[] = [
      { id: "nous", name: "Nous Portal", flow: "device_code", status: { logged_in: true } },
    ];

    qc.setQueryData(["oauth-providers", "default"], defaultProviders);
    qc.setQueryData(["oauth-providers", "work"], workProvidersBefore);

    mockFetchJSON.mockResolvedValueOnce({ providers: workProvidersAfter } as never);

    await refreshAfterOAuthChange(qc, "work", { bypassServerCache: true });

    expect(mockFetchJSON).toHaveBeenCalledWith(
      "/api/providers/oauth?refresh=true&profile=work",
      undefined,
      expect.anything(),
    );
    expect(qc.getQueryData(["oauth-providers", "work"])).toEqual(workProvidersAfter);
    // Inactive profile must remain completely untouched.
    expect(qc.getQueryData(["oauth-providers", "default"])).toEqual(defaultProviders);
  });
});

describe("IM messaging platforms query deduplication", () => {
  it("shares a single /api/messaging/platforms fetch between useMessagingPlatform and useImPlatformCapabilities", async () => {
    const store = createStore();
    store.set(activeProfileAtom, "work");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const platforms: MessagingPlatformInfo[] = [
      {
        id: "feishu",
        label: "Feishu",
        configured: true,
        state: "connected",
        env_vars: [],
      } as unknown as MessagingPlatformInfo,
      {
        id: "dingtalk",
        label: "DingTalk",
        configured: false,
        state: "not_configured",
        env_vars: [{ key: "DINGTALK_DM_POLICY", required: false }] as unknown as MessagingPlatformInfo["env_vars"],
      } as unknown as MessagingPlatformInfo,
    ];
    mockFetchJSON.mockResolvedValue({ platforms } as never);

    const wrapper = ({ children }: { children: ReactNode }) => (
      <JotaiProvider store={store}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </JotaiProvider>
    );

    const { result } = renderHook(
      () => ({
        feishu: useMessagingPlatform("feishu"),
        capabilities: useImPlatformCapabilities(),
      }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.feishu.data?.id).toBe("feishu");
      expect(result.current.capabilities?.dingtalk).toBe(true);
    });

    // Exactly one network call despite two hook consumers.
    expect(mockFetchJSON).toHaveBeenCalledTimes(1);
    expect(qc.getQueryData(messagingPlatformsQueryKey("work"))).toEqual(platforms);

    await act(async () => {
      qc.clear();
    });
  });
});
