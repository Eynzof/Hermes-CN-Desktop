// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/transport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/transport")>();
  return {
    ...actual,
    fetchJSON: vi.fn().mockResolvedValue({}),
  };
});

import { AboutSection } from "./settings";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AboutSection (/about) enterprise services block", () => {
  it("preserves email copy line and renders enterprise service details with official enterprise link", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AboutSection />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByText("商务合作、企业服务")).toBeTruthy();
    expect(screen.getByText("hello@wanderminds.ai")).toBeTruthy();
    expect(screen.getByText("企业商业授权")).toBeTruthy();
    expect(screen.getByText(/青岛万德缦思出具正规商业许可协议与增值税专用发票/)).toBeTruthy();
    expect(screen.getByText("内网私有化分发")).toBeTruthy();
    expect(screen.getByText(/支持企业内网分发与自建更新源/)).toBeTruthy();
    expect(screen.getByText("IM 集成与 FDE 定制落地")).toBeTruthy();
    expect(screen.getByText(/飞书 \/ 企业微信 \/ 钉钉工作流/)).toBeTruthy();

    const enterpriseLink = screen.getByRole("link", {
      name: /查看企业服务与商业授权详情/,
    }) as HTMLAnchorElement;
    expect(enterpriseLink.getAttribute("href")).toBe("https://hermesagent.org.cn/enterprise");
    expect(enterpriseLink.getAttribute("target")).toBe("_blank");
    expect(enterpriseLink.getAttribute("rel")).toBe("noopener noreferrer");
  });
});
