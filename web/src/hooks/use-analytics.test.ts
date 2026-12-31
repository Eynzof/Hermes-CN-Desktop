// @vitest-environment jsdom
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetSessionProfilesForTests,
  setExplicitProfileRouting,
} from "@/lib/session-profile";
import { activeProfileAtom } from "@/stores/ui";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn(),
  };
});

import { fetchJSON } from "@/lib/transport";
import { analyticsPath, useAnalytics } from "./use-analytics";

const EMPTY_ANALYTICS = {
  daily: [],
  by_model: [],
  totals: {
    total_input: 0,
    total_output: 0,
    total_tokens: 0,
    total_cache_read: 0,
    total_cache_write: 0,
    total_reasoning: 0,
    total_sessions: 0,
    total_api_calls: 0,
    avg_tokens_per_session: 0,
  },
  comparison: { previous_totals: {} },
  period_days: 30,
};

afterEach(() => {
  getDefaultStore().set(activeProfileAtom, "default");
  __resetSessionProfilesForTests();
  vi.clearAllMocks();
});

describe("analyticsPath", () => {
  it("scopes analytics to an explicitly managed profile", () => {
    expect(analyticsPath(30, "research team"))
      .toBe("/api/analytics/usage?days=30&profile=research+team");
  });

  it("keeps the current dashboard profile behavior without an override", () => {
    expect(analyticsPath(7)).toBe("/api/analytics/usage?days=7");
  });

  it("explicitly includes default and non-default profiles under canonical multi-profile routing", () => {
    setExplicitProfileRouting(true);
    expect(analyticsPath(30, "default")).toBe("/api/analytics/usage?days=30&profile=default");
    expect(analyticsPath(30, "chief-of-staff")).toBe("/api/analytics/usage?days=30&profile=chief-of-staff");
  });
});

describe("useAnalytics (H307-2)", () => {
  it("forwards active non-default profile via wireProfile when profileOverride is omitted", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "chief-of-staff");
    vi.mocked(fetchJSON).mockResolvedValue(EMPTY_ANALYTICS);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const { rerender } = renderHook(({ days }) => useAnalytics(days), {
      initialProps: { days: 30 },
      wrapper,
    });

    await waitFor(() => {
      expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
        "/api/analytics/usage?days=30&profile=chief-of-staff",
        expect.anything(),
        expect.anything(),
      );
    });

    getDefaultStore().set(activeProfileAtom, "default");
    rerender({ days: 7 });

    await waitFor(() => {
      expect(vi.mocked(fetchJSON)).toHaveBeenCalledWith(
        "/api/analytics/usage?days=7&profile=default",
        expect.anything(),
        expect.anything(),
      );
    });
  });

  it("H307-R2 P2-2: keeps placeholderData when changing days within the same profile, but clears stale data when switching profiles", async () => {
    setExplicitProfileRouting(true);
    getDefaultStore().set(activeProfileAtom, "chief-of-staff");

    const cosAnalytics = {
      ...EMPTY_ANALYTICS,
      totals: { ...EMPTY_ANALYTICS.totals, total_tokens: 9_999, total_api_calls: 12 },
    };
    const defaultAnalytics = {
      ...EMPTY_ANALYTICS,
      totals: { ...EMPTY_ANALYTICS.totals, total_tokens: 42, total_api_calls: 1 },
    };

    const sameProfileGate: { resolve: (() => void) | null } = { resolve: null };
    const otherProfileGate: { resolve: (() => void) | null } = { resolve: null };

    vi.mocked(fetchJSON).mockImplementation(async (path: string) => {
      if (path === "/api/analytics/usage?days=30&profile=chief-of-staff") {
        return cosAnalytics;
      }
      if (path === "/api/analytics/usage?days=7&profile=chief-of-staff") {
        await new Promise<void>((resolve) => {
          sameProfileGate.resolve = resolve;
        });
        return { ...cosAnalytics, period_days: 7 };
      }
      if (path === "/api/analytics/usage?days=7&profile=default") {
        await new Promise<void>((resolve) => {
          otherProfileGate.resolve = resolve;
        });
        return { ...defaultAnalytics, period_days: 7 };
      }
      return EMPTY_ANALYTICS;
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);

    const { result, rerender } = renderHook(
      ({ days, profile }: { days: number; profile: string }) => useAnalytics(days, profile),
      { initialProps: { days: 30, profile: "chief-of-staff" }, wrapper },
    );

    await waitFor(() => {
      expect(result.current.data?.totals.total_tokens).toBe(9_999);
    });

    // Same profile, different days -> placeholder keeps previous data while pending.
    rerender({ days: 7, profile: "chief-of-staff" });
    await waitFor(() => expect(sameProfileGate.resolve).not.toBeNull());
    expect(result.current.data?.totals.total_tokens).toBe(9_999);
    sameProfileGate.resolve?.();
    await waitFor(() => expect(result.current.data?.period_days).toBe(7));

    // Switch profile -> MUST NOT leak previous profile's 9_999 tokens while pending.
    rerender({ days: 7, profile: "default" });
    await waitFor(() => expect(otherProfileGate.resolve).not.toBeNull());
    expect(result.current.data).toBeUndefined();
    otherProfileGate.resolve?.();
    await waitFor(() => {
      expect(result.current.data?.totals.total_tokens).toBe(42);
    });
  });
});
