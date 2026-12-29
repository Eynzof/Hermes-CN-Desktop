// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn().mockResolvedValue({}),
  fetchExternalJSON: vi.fn().mockRejectedValue(new Error("offline")),
  downloadExternalImageFile: vi.fn().mockRejectedValue(new Error("offline")),
}));

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: transportMocks.fetchJSON,
    fetchExternalJSON: transportMocks.fetchExternalJSON,
    downloadExternalImageFile: transportMocks.downloadExternalImageFile,
  };
});

import { __resetAboutConfigForTests } from "@/hooks/use-about-config";
import { __resetCommunityFeedForTests } from "@/hooks/use-community-feed";
import { parseAboutConfig } from "@/lib/about-config";
import {
  clearRemoteConfigLkgCache,
  getRemoteConfigState,
  setRemoteConfigState,
} from "@/lib/remote-config";
import { AboutSection } from "./settings";

beforeEach(() => {
  localStorage.clear();
  clearRemoteConfigLkgCache();
  __resetAboutConfigForTests();
  __resetCommunityFeedForTests();
  transportMocks.fetchExternalJSON.mockRejectedValue(new Error("offline"));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderAbout() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AboutSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("AboutSection (/about) enterprise services, legal policies, footer & cloud config", () => {
  it("renders WeChat GuWang_17 without legacy email, shows legal policy card, and uses wanderminds.cn footer", async () => {
    await act(async () => {
      renderAbout();
    });

    expect(screen.getByText("商务合作、企业服务")).toBeTruthy();
    expect(screen.getByText("微信号：")).toBeTruthy();
    expect(screen.getByText("GuWang_17")).toBeTruthy();
    expect(screen.queryByText(/hello@wanderminds\.ai/i)).toBeNull();

    expect(screen.getByText("企业商业授权")).toBeTruthy();
    expect(screen.getByText(/青岛万德缦思出具正规商业许可协议与增值税专用发票/)).toBeTruthy();
    expect(screen.getByText("内网私有化分发")).toBeTruthy();
    expect(screen.getByText(/支持企业内网分发与自建更新源/)).toBeTruthy();
    expect(screen.getByText("消息平台集成与企业定制落地")).toBeTruthy();
    expect(screen.getByText(/飞书 \/ 企业微信 \/ 钉钉工作流/)).toBeTruthy();

    const enterpriseLink = screen.getByRole("link", {
      name: /查看企业服务与商业授权详情/,
    }) as HTMLAnchorElement;
    expect(enterpriseLink.getAttribute("href")).toBe("https://hermesagent.org.cn/enterprise");
    expect(enterpriseLink.getAttribute("target")).toBe("_blank");
    expect(enterpriseLink.getAttribute("rel")).toBe("noopener noreferrer");

    // Legal & policy section
    expect(screen.getByRole("heading", { name: "条款与政策" })).toBeTruthy();
    const termsLink = screen.getByRole("link", { name: "服务条款" }) as HTMLAnchorElement;
    expect(termsLink.getAttribute("href")).toBe("https://hermesagent.org.cn/terms");
    expect(termsLink.getAttribute("target")).toBe("_blank");
    expect(termsLink.getAttribute("rel")).toBe("noopener noreferrer");

    const privacyLink = screen.getByRole("link", { name: "隐私政策" }) as HTMLAnchorElement;
    expect(privacyLink.getAttribute("href")).toBe("https://hermesagent.org.cn/privacy");
    expect(privacyLink.getAttribute("target")).toBe("_blank");
    expect(privacyLink.getAttribute("rel")).toBe("noopener noreferrer");

    // Revisit onboarding guide entry on About page
    expect(screen.getByRole("button", { name: /重温新手指南/ })).toBeTruthy();

    // Footer attribution & copyright
    const creditLink = screen.getByTitle("Wanderminds · wanderminds.cn") as HTMLAnchorElement;
    expect(creditLink.getAttribute("href")).toBe("https://wanderminds.cn");
    expect(screen.getByText("© 2026 青岛万德缦思网络科技有限公司 · wanderminds.cn")).toBeTruthy();
    expect(screen.queryByText(/Wanderminds, LLC/i)).toBeNull();
  });

  it("applies remote about.json overrides and filters out unsafe non-https URLs", async () => {
    const parsed = parseAboutConfig({
      schemaVersion: 1,
      updatedAt: "2026-12-30",
      announcement: {
        title: "运营公告",
        body: "新版桌面端支持云端配置热更新。",
        linkLabel: "了解更多",
        linkHref: "https://hermesagent.org.cn/docs",
      },
      business: {
        contact: { label: "微信号", value: "GuWang_17_Cloud" },
      },
      legal: {
        title: "条款与政策",
        items: [
          { id: "xss", label: "非法协议项", href: "javascript:alert(1)" },
          { id: "terms", label: "服务条款", href: "https://hermesagent.org.cn/terms" },
          { id: "privacy", label: "隐私政策", href: "https://hermesagent.org.cn/privacy" },
          { id: "license", label: "桌面版许可", href: "https://hermesagent.org.cn/desktop/license" },
        ],
      },
    });
    expect(parsed).not.toBeNull();
    setRemoteConfigState({
      ...getRemoteConfigState(),
      about: parsed!,
    });

    await act(async () => {
      renderAbout();
    });

    expect(screen.getByText("运营公告")).toBeTruthy();
    expect(screen.getByText("新版桌面端支持云端配置热更新。")).toBeTruthy();
    expect(screen.getByText("GuWang_17_Cloud")).toBeTruthy();
    expect(screen.queryByText("非法协议项")).toBeNull();
    expect(screen.getByRole("link", { name: "桌面版许可" }).getAttribute("href")).toBe(
      "https://hermesagent.org.cn/desktop/license",
    );
  });

  it("falls back silently to bundled defaults when remote about.json is malformed", async () => {
    expect(parseAboutConfig({ schemaVersion: 999, broken: true })).toBeNull();

    await act(async () => {
      renderAbout();
    });

    expect(screen.getByText("GuWang_17")).toBeTruthy();
    expect(screen.getByRole("link", { name: "服务条款" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "隐私政策" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
