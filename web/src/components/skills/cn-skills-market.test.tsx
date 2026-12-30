// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetRemoteConfigClientForTests,
  __setRemoteConfigIdentityOverrideForTests,
} from "@/lib/remote-config";
import { SkillMarket } from "@/routes/skills-panels";

const transportMocks = vi.hoisted(() => ({
  fetchJSON: vi.fn(),
  postJSON: vi.fn(),
}));

vi.mock("@/lib/transport", () => ({
  fetchJSON: (...args: unknown[]) => transportMocks.fetchJSON(...args),
  postJSON: (...args: unknown[]) => transportMocks.postJSON(...args),
}));

vi.mock("@/hooks/use-profiles", () => ({
  useActiveProfileName: () => "default",
}));

vi.mock("@/hooks/use-commands-catalog", () => ({
  invalidateCommandsCatalogCache: vi.fn(),
}));

vi.mock("@/lib/telemetry-features", () => ({
  recordFeatureUsed: vi.fn(),
}));

function renderMarket(props: { profileOverride?: string | null } = {}) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
  const utils = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <SkillMarket profileOverride={props.profileOverride} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...utils, qc, invalidateSpy };
}

beforeEach(() => {
  transportMocks.fetchJSON.mockReset();
  transportMocks.postJSON.mockReset();
  __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: true });
  __resetRemoteConfigClientForTests();
});

afterEach(() => {
  cleanup();
  __setRemoteConfigIdentityOverrideForTests(null);
  __resetRemoteConfigClientForTests();
});

describe("CnSkillsMarketPanel (via SkillMarket)", () => {
  it("detects cn-registry, browses/searches/filters, installs via POST /api/skills/hub/install, invalidates queries, and shows secondary external links", async () => {
    const installed: Record<string, unknown> = {
      "cn/already-there": { name: "already-there", identifier: "cn/already-there" },
    };

    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/hub/sources")) {
        return {
          sources: [
            {
              id: "cn-registry",
              label: "中文社区技能库",
              available: true,
              searchable: true,
              count: 3,
              stale_expired: false,
              revoked: [],
            },
          ],
          index_available: false,
          featured: [],
          installed: { ...installed },
        };
      }
      if (path.startsWith("/api/skills/hub/search")) {
        const url = new URL(path, "http://localhost");
        const q = url.searchParams.get("q") ?? "";
        const all = [
          {
            name: "daily-brief",
            description: "Daily news",
            source: "cn-registry",
            identifier: "cn/daily-brief",
            trust_level: "trusted",
            tags: ["资讯", "效率"],
            title_zh: "每日资讯速览",
            summary_zh: "一键聚合中文科技与行业日报",
            category: "productivity",
            bundled: false,
            version: "1.0.0",
            license: "MIT",
            stale_expired: false,
          },
          {
            name: "builtin-helper",
            description: "Bundled helper",
            source: "cn-registry",
            identifier: "cn/builtin-helper",
            trust_level: "trusted",
            tags: ["开发"],
            title_zh: "内置辅助技能",
            summary_zh: "随桌面端内置的技能条目",
            category: "software-development",
            bundled: true,
            version: "2.1.0",
            license: "Apache-2.0",
            stale_expired: false,
          },
          {
            name: "already-there",
            description: "Already installed",
            source: "cn-registry",
            identifier: "cn/already-there",
            trust_level: "trusted",
            tags: [],
            title_zh: "已安装示例技能",
            summary_zh: "用于验证已安装状态徽章",
            category: "software-development",
            bundled: false,
            version: "1.3.0",
            license: "MIT",
            stale_expired: false,
          },
        ];
        const filtered = q
          ? all.filter((item) =>
              `${item.title_zh} ${item.summary_zh} ${item.name}`.toLowerCase().includes(q.toLowerCase()),
            )
          : all;
        return {
          results: filtered,
          source_counts: { "cn-registry": filtered.length },
          timed_out: [],
          installed: { ...installed },
        };
      }
      if (path.startsWith("/api/actions/skills-install-cn-daily-brief/status")) {
        return {
          name: "skills-install-cn-daily-brief",
          running: false,
          exit_code: 0,
          lines: ["Installed cn/daily-brief"],
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    transportMocks.postJSON.mockImplementation(async (path: string, body: unknown) => {
      expect(path).toBe("/api/skills/hub/install?profile=work");
      expect(body).toEqual({ identifier: "cn/daily-brief", profile: "work" });
      installed["cn/daily-brief"] = { name: "daily-brief", identifier: "cn/daily-brief" };
      return { ok: true, pid: 1001, name: "skills-install-cn-daily-brief" };
    });

    const { invalidateSpy } = renderMarket({ profileOverride: "work" });

    expect(await screen.findByTestId("cn-skills-market")).toBeTruthy();
    expect(await screen.findByText("每日资讯速览")).toBeTruthy();
    expect(screen.getByText("已内置")).toBeTruthy();
    expect(screen.getByText("已安装")).toBeTruthy();
    expect(screen.getByText("v1.0.0")).toBeTruthy();
    expect(screen.getAllByText("MIT").length).toBeGreaterThan(0);

    // Secondary heading for existing 4 external marketplaces appears below.
    expect(screen.getByRole("heading", { name: "更多社区技能目录" })).toBeTruthy();
    expect(screen.getByText("虾评")).toBeTruthy();
    expect(screen.getByText("SkillHub")).toBeTruthy();
    expect(screen.getByText("Skills.sh")).toBeTruthy();
    expect(screen.getByText("SkillsMP")).toBeTruthy();

    // Scoped profile query parameter was passed to both sources and search!
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/sources?profile=work",
      expect.anything(),
      expect.anything(),
    );
    expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
      "/api/skills/hub/search?source=cn-registry&q=&limit=100&profile=work",
      expect.anything(),
      expect.anything(),
    );

    // Category filter works cleanly.
    fireEvent.click(screen.getByRole("button", { name: /效率工具/ }));
    expect(screen.getByTestId("cn-skill-card-daily-brief")).toBeTruthy();
    expect(screen.queryByTestId("cn-skill-card-builtin-helper")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /全部/ }));

    // Live search passes q to /api/skills/hub/search.
    fireEvent.change(screen.getByLabelText("搜索中文社区技能"), { target: { value: "日报" } });
    await waitFor(() => {
      expect(transportMocks.fetchJSON).toHaveBeenCalledWith(
        expect.stringContaining("/api/skills/hub/search?source=cn-registry&q=%E6%97%A5%E6%8A%A5&limit=100&profile=work"),
        expect.anything(),
        expect.anything(),
      );
    });

    // One-click install calls POST /api/skills/hub/install and invalidates queries.
    const installBtn = await screen.findByRole("button", { name: "安装 每日资讯速览" });
    fireEvent.click(installBtn);
    await waitFor(() => {
      expect(transportMocks.postJSON).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/已安装「每日资讯速览」/)).toBeTruthy();
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["skills"] });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["skills-hub"] });
  });

  it("surfaces error feedback when hub install action fails with non-zero exit code", async () => {
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/hub/sources")) {
        return {
          sources: [{ id: "cn-registry", available: true, count: 1, stale_expired: false, revoked: [] }],
          index_available: false,
          featured: [],
          installed: {},
        };
      }
      if (path.startsWith("/api/skills/hub/search")) {
        return {
          results: [
            {
              name: "broken-skill",
              description: "Fails install",
              source: "cn-registry",
              identifier: "cn/broken-skill",
              trust_level: "trusted",
              tags: [],
              title_zh: "异常技能",
              summary_zh: "用于测试安装失败提示",
              category: "productivity",
              bundled: false,
              version: "1.0.0",
              license: "MIT",
              stale_expired: false,
            },
          ],
          source_counts: { "cn-registry": 1 },
          timed_out: [],
          installed: {},
        };
      }
      if (path.startsWith("/api/actions/skills-install-cn-broken/status")) {
        return {
          name: "skills-install-cn-broken",
          running: false,
          exit_code: 1,
          lines: ["Not installed: checksum mismatch"],
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    transportMocks.postJSON.mockResolvedValueOnce({
      ok: true,
      pid: 2002,
      name: "skills-install-cn-broken",
    });

    renderMarket();
    const installBtn = await screen.findByRole("button", { name: "安装 异常技能" });
    fireEvent.click(installBtn);

    expect(await screen.findByText(/安装「异常技能」失败：Not installed: checksum mismatch/)).toBeTruthy();
  });

  it("shows stale_expired banner & disables install, and shows revoked warning banner without deleting files", async () => {
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/hub/sources")) {
        return {
          sources: [
            {
              id: "cn-registry",
              label: "中文社区技能库",
              available: true,
              searchable: true,
              count: 1,
              stale_expired: true,
              revoked: [
                {
                  identifier: "cn/compromised",
                  name: "compromised",
                  action: "disable",
                  reason_zh: "检测到异常外联，已安全撤回",
                  issued_at: "2026-12-31T00:00:00Z",
                },
              ],
            },
          ],
          index_available: false,
          featured: [],
          installed: {},
        };
      }
      if (path.startsWith("/api/skills/hub/search")) {
        return {
          results: [
            {
              name: "cached-skill",
              description: "Cached entry",
              source: "cn-registry",
              identifier: "cn/cached-skill",
              trust_level: "trusted",
              tags: [],
              title_zh: "缓存技能",
              summary_zh: "缓存过期后仍可浏览，不可安装",
              category: "productivity",
              bundled: false,
              version: "1.0.0",
              license: "MIT",
              stale_expired: true,
            },
          ],
          source_counts: { "cn-registry": 1 },
          timed_out: [],
          installed: {},
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    renderMarket();

    expect(await screen.findByTestId("cn-skills-stale-banner")).toBeTruthy();
    const revokedBanner = screen.getByTestId("cn-skills-revoked-banner");
    expect(revokedBanner.textContent).toContain("检测到异常外联，已安全撤回");
    expect(revokedBanner.textContent).toContain("目录缓存已过期，待联网核验后自动停用");
    expect(revokedBanner.textContent).not.toContain("已自动停用（本地文件未删除）");

    // Browse remains readable, while install button is disabled.
    const installBtn = (await screen.findByRole("button", {
      name: "安装 缓存技能",
    })) as HTMLButtonElement;
    expect(installBtn.disabled).toBe(true);
    fireEvent.click(installBtn);
    expect(transportMocks.postJSON).not.toHaveBeenCalled();
  });

  it("distinguishes fresh disable, fresh warn, and expired disable accurately in revocation banner (P1-3)", async () => {
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/hub/sources")) {
        return {
          sources: [
            {
              id: "cn-registry",
              label: "中文社区技能库",
              available: true,
              count: 0,
              stale_expired: false,
              revoked: [
                {
                  identifier: "cn/disabled-skill",
                  name: "disabled-skill",
                  action: "disable",
                  reason_zh: "高危漏洞",
                },
                {
                  identifier: "cn/warned-skill",
                  name: "warned-skill",
                  action: "warn",
                  reason_zh: "上游镜像变更，请核对配置",
                },
              ],
            },
          ],
          index_available: false,
          featured: [],
          installed: {},
        };
      }
      if (path.startsWith("/api/skills/hub/search")) {
        return { results: [], source_counts: { "cn-registry": 0 }, timed_out: [], installed: {} };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    renderMarket();
    const banner = await screen.findByTestId("cn-skills-revoked-banner");
    const items = banner.querySelectorAll("li");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("disabled-skill");
    expect(items[0]?.textContent).toContain("已自动停用（本地文件未删除）");
    expect(items[0]?.textContent).toContain("高危漏洞");
    expect(items[1]?.textContent).toContain("warned-skill");
    expect(items[1]?.textContent).toContain("安全提醒（未自动停用，请核查）");
    expect(items[1]?.textContent).not.toContain("已自动停用");
  });

  it("resets stale cards and blocks search/install when switching profiles with pending reads (P1-2)", async () => {
    const firstCatalog = {
      results: [
        {
          name: "sample",
          description: "Sample from first profile",
          source: "cn-registry",
          identifier: "cn/sample",
          trust_level: "trusted",
          tags: [],
          title_zh: "首个档案技能",
          summary_zh: "仅属于 first 档案",
          category: "productivity",
          bundled: false,
          version: "1.0.0",
          license: "MIT",
          stale_expired: false,
        },
      ],
      source_counts: { "cn-registry": 1 },
      timed_out: [],
      installed: {},
    };

    const secondPending = new Promise<never>(() => {});
    transportMocks.fetchJSON.mockImplementation((path: string) => {
      if (path.includes("profile=second")) return secondPending;
      if (path.startsWith("/api/skills/hub/sources")) {
        return Promise.resolve({
          sources: [{ id: "cn-registry", available: true, count: 1, stale_expired: false, revoked: [] }],
          index_available: false,
          featured: [],
          installed: {},
        });
      }
      if (path.startsWith("/api/skills/hub/search")) {
        return Promise.resolve(firstCatalog);
      }
      return Promise.reject(new Error(`Unexpected GET ${path}`));
    });

    const { rerender, qc } = renderMarket({ profileOverride: "first" });
    expect(await screen.findByText("首个档案技能")).toBeTruthy();

    // Switch to second profile while second profile's reads remain pending.
    rerender(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <SkillMarket profileOverride="second" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Old profile's card MUST disappear immediately, no search for second may fire before sources completes, and zero POSTs occur!
    expect(screen.queryByText("首个档案技能")).toBeNull();
    expect(screen.queryByRole("button", { name: "安装 首个档案技能" })).toBeNull();
    const calledPaths = transportMocks.fetchJSON.mock.calls.map((call) => String(call[0]));
    expect(calledPaths.some((p) => p.startsWith("/api/skills/hub/search") && p.includes("profile=second"))).toBe(false);
    expect(transportMocks.postJSON).not.toHaveBeenCalled();
  });

  it("reports unconfirmed warning when action status returns 404 or null exit_code without installed confirmation, and confirms when installed map verifies identifier (P2-1)", async () => {
    let statusMode: "404" | "null-exit" | "404-but-installed" = "404";
    const installed: Record<string, unknown> = {};

    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/hub/sources")) {
        return {
          sources: [{ id: "cn-registry", available: true, count: 1, stale_expired: false, revoked: [] }],
          index_available: false,
          featured: [],
          installed: { ...installed },
        };
      }
      if (path.startsWith("/api/skills/hub/search")) {
        return {
          results: [
            {
              name: "uncertain-skill",
              description: "Uncertain outcome",
              source: "cn-registry",
              identifier: "cn/uncertain-skill",
              trust_level: "trusted",
              tags: [],
              title_zh: "待确认技能",
              summary_zh: "用于测试未知安装状态",
              category: "productivity",
              bundled: false,
              version: "1.0.0",
              license: "MIT",
              stale_expired: false,
            },
          ],
          source_counts: { "cn-registry": 1 },
          timed_out: [],
          installed: { ...installed },
        };
      }
      if (path.startsWith("/api/actions/skills-install-uncertain/status")) {
        if (statusMode === "null-exit") {
          return { name: "skills-install-uncertain", running: false, exit_code: null, lines: [] };
        }
        throw new Error("HTTP 404: Unknown action");
      }
      throw new Error(`Unexpected GET ${path}`);
    });
    transportMocks.postJSON.mockResolvedValue({ ok: true, pid: 3001, name: "skills-install-uncertain" });

    // Case 1: 404 status + empty installed -> warning, NOT 已安装
    const first = renderMarket();
    fireEvent.click(await screen.findByRole("button", { name: "安装 待确认技能" }));
    expect(await screen.findByText(/安装结果未确认，请稍后刷新查看/)).toBeTruthy();
    expect(screen.queryByText(/已安装「待确认技能」/)).toBeNull();
    first.unmount();

    // Case 2: stopped action with exit_code: null + empty installed -> warning, NOT 已安装
    statusMode = "null-exit";
    const second = renderMarket();
    fireEvent.click(await screen.findByRole("button", { name: "安装 待确认技能" }));
    expect(await screen.findByText(/安装结果未确认，请稍后刷新查看/)).toBeTruthy();
    expect(screen.queryByText(/已安装「待确认技能」/)).toBeNull();
    second.unmount();

    // Case 3: 404 status BUT fresh sources installed map confirms exact identifier -> confirmed success
    statusMode = "404-but-installed";
    transportMocks.postJSON.mockImplementationOnce(async () => {
      installed["cn/uncertain-skill"] = { name: "uncertain-skill", identifier: "cn/uncertain-skill" };
      return { ok: true, pid: 3002, name: "skills-install-uncertain" };
    });
    renderMarket();
    fireEvent.click(await screen.findByRole("button", { name: "安装 待确认技能" }));
    expect(await screen.findByText(/已安装「待确认技能」/)).toBeTruthy();
  });

  it("matches installed state strictly by identifier and shows separate conflict badge when another source owns the same local name (P2-2)", async () => {
    const installed = {
      "clawhub/sample": { name: "sample", identifier: "clawhub/sample" },
    };
    transportMocks.fetchJSON.mockImplementation(async (path: string) => {
      if (path.startsWith("/api/skills/hub/sources")) {
        return {
          sources: [{ id: "cn-registry", available: true, count: 1, stale_expired: false, revoked: [] }],
          index_available: false,
          featured: [],
          installed,
        };
      }
      if (path.startsWith("/api/skills/hub/search")) {
        return {
          results: [
            {
              name: "sample",
              description: "CN sample",
              source: "cn-registry",
              identifier: "cn/sample",
              trust_level: "trusted",
              tags: [],
              title_zh: "同名中文技能",
              summary_zh: "与 clawhub/sample 同名但来源不同",
              category: "productivity",
              bundled: false,
              version: "1.0.0",
              license: "MIT",
              stale_expired: false,
            },
          ],
          source_counts: { "cn-registry": 1 },
          timed_out: [],
          installed,
        };
      }
      throw new Error(`Unexpected GET ${path}`);
    });

    renderMarket();
    expect(await screen.findByTestId("cn-skill-conflict-sample")).toBeTruthy();
    expect(screen.getByText("同名技能已存在")).toBeTruthy();
    expect(screen.queryByText("已安装")).toBeNull();
  });

  it("degrades gracefully to the 4 external marketplaces on older Core, HTTP 404/error, or Enterprise/Pure builds", async () => {
    // Case 1: older Core without cn-registry in sources
    transportMocks.fetchJSON.mockResolvedValueOnce({
      sources: [{ id: "official", label: "Official catalog", available: true }],
      index_available: false,
      featured: [],
      installed: {},
    });
    const first = renderMarket();
    await waitFor(() => expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("cn-skills-market")).toBeNull();
    expect(screen.getByText("去哪找好用的技能？")).toBeTruthy();
    expect(screen.getByText("虾评")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    first.unmount();

    // Case 2: HTTP 404 / error from /api/skills/hub/sources
    transportMocks.fetchJSON.mockRejectedValueOnce(new Error("HTTP 404: Not Found"));
    const second = renderMarket();
    await waitFor(() => expect(transportMocks.fetchJSON).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("cn-skills-market")).toBeNull();
    expect(screen.getByText("去哪找好用的技能？")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    second.unmount();

    // Case 3: Enterprise / Pure build -> does NOT even probe /api/skills/hub/sources
    transportMocks.fetchJSON.mockClear();
    __setRemoteConfigIdentityOverrideForTests({ communityFeaturesEnabled: false });
    renderMarket();
    expect(screen.queryByTestId("cn-skills-market")).toBeNull();
    expect(screen.getByText("去哪找好用的技能？")).toBeTruthy();
    expect(transportMocks.fetchJSON).not.toHaveBeenCalled();
  });
});
