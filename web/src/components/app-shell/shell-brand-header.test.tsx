// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SoftwareUpdateState } from "@hermes/protocol";
import { DESKTOP_VERSION, versionLabel } from "@/lib/build-info";
import { INITIAL_UPDATE_STATE } from "@/lib/software-update";
import { RailBrandHeader, ShellBrandHeader, resolveVersionTag } from "./shell-brand-header";

const updateMock = vi.hoisted(() => ({
  supported: true,
  state: null as SoftwareUpdateState | null,
}));

vi.mock("@/hooks/use-software-update", () => ({
  useSoftwareUpdate: () => ({
    state: updateMock.state ?? INITIAL_UPDATE_STATE,
    supported: updateMock.supported,
  }),
}));

const CSS_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "shell-brand-header.module.css",
);

function LocationEcho() {
  const { pathname } = useLocation();
  return <div data-testid="location">{pathname}</div>;
}

function renderHeader(
  phase: SoftwareUpdateState["phase"] = "idle",
  extra: Partial<SoftwareUpdateState> = {},
) {
  updateMock.state = {
    ...INITIAL_UPDATE_STATE,
    currentVersion: "1.0.7",
    phase,
    ...extra,
  };
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <ShellBrandHeader />
      <Routes>
        <Route path="*" element={<LocationEcho />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("ShellBrandHeader", () => {
  afterEach(cleanup);
  beforeEach(() => {
    updateMock.supported = true;
    updateMock.state = null;
  });

  it("renders inline same-font borderless brand title and neutral version tag linking to /updates", () => {
    renderHeader("idle");

    const brand = screen.getByRole("link", { name: "打开 Hermes Agent 中文社区官网" });
    const title = screen.getByTestId("shell-brand-title");
    const wordmark = screen.getByTestId("shell-brand-wordmark");
    const edition = screen.getByTestId("shell-brand-edition");

    expect(title.contains(wordmark)).toBe(true);
    expect(title.contains(edition)).toBe(true);
    expect(wordmark.textContent).toBe("Hermes Agent");
    expect(edition.textContent).toBe("中文社区桌面版");
    expect(brand.textContent).not.toContain("hermesagent.org.cn");
    expect(brand.getAttribute("title")).toContain("hermesagent.org.cn");
    expect(screen.queryByTestId("sidebar-pin-toggle")).toBeNull();

    const versionTag = screen.getByTestId("shell-version-pill");
    expect(versionTag.textContent).toBe("v1.0.7");
    expect(versionTag.textContent).not.toContain("内核");
    expect(versionTag.getAttribute("data-tone")).toBe("neutral");
    expect(versionTag.getAttribute("data-has-icon")).toBe("false");
    expect(versionTag.getAttribute("data-attention")).toBe("false");
    expect(screen.queryByTestId("shell-version-icon")).toBeNull();
    expect(screen.queryByTestId("shell-update-widget")).toBeNull();

    fireEvent.click(versionTag);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("switches the same version tag to blue tint with leading upgrade icon and target version on available", () => {
    renderHeader("available", {
      targets: [
        {
          kind: "app",
          version: "1.0.8",
          currentVersion: "1.0.7",
          notes: null,
          publishedAt: null,
          size: null,
        },
      ],
    });

    const versionTag = screen.getByTestId("shell-version-pill");
    const icon = screen.getByTestId("shell-version-icon");

    expect(versionTag.textContent).toBe("v1.0.8");
    expect(versionTag.getAttribute("data-phase")).toBe("available");
    expect(versionTag.getAttribute("data-tone")).toBe("available");
    expect(versionTag.getAttribute("data-has-icon")).toBe("true");
    expect(versionTag.getAttribute("data-icon-kind")).toBe("arrow");
    expect(versionTag.getAttribute("data-attention")).toBe("true");
    expect(versionTag.getAttribute("title")).toBe("发现新版本 v1.0.8，点击前往更新");
    expect(icon.getAttribute("data-hermes-icon")).toBe("ctrl-arrow-up");
    expect(screen.queryByTestId("shell-update-widget")).toBeNull();

    fireEvent.click(versionTag);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("renders solid cobalt blue ready tag with leading upgrade icon (no green styling) and links to /updates", () => {
    renderHeader("ready", {
      targets: [
        {
          kind: "app",
          version: "1.0.8",
          currentVersion: "1.0.7",
          notes: null,
          publishedAt: null,
          size: null,
        },
      ],
    });

    const versionTag = screen.getByTestId("shell-version-pill");
    const icon = screen.getByTestId("shell-version-icon");

    expect(versionTag.textContent).toBe("v1.0.8");
    expect(versionTag.getAttribute("data-phase")).toBe("ready");
    expect(versionTag.getAttribute("data-tone")).toBe("ready");
    expect(versionTag.getAttribute("data-has-icon")).toBe("true");
    expect(versionTag.getAttribute("data-icon-kind")).toBe("arrow");
    expect(versionTag.getAttribute("data-attention")).toBe("true");
    expect(versionTag.getAttribute("title")).toBe("新版本 v1.0.8 已就绪，点击重启更新");
    expect(icon.getAttribute("data-hermes-icon")).toBe("ctrl-arrow-up");

    fireEvent.click(versionTag);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("renders downloading progress and falls back cleanly when targets are omitted", () => {
    renderHeader("downloading", { progress: 64.8 });
    const dlTag = screen.getByTestId("shell-version-pill");
    expect(dlTag.textContent).toBe("64%");
    expect(dlTag.getAttribute("data-tone")).toBe("downloading");
    expect(screen.getByTestId("shell-version-icon").getAttribute("data-hermes-icon")).toBe(
      "ctrl-spinner",
    );

    cleanup();
    renderHeader("ready");
    const readyFallback = screen.getByTestId("shell-version-pill");
    expect(readyFallback.textContent).toBe("待重启");
    expect(readyFallback.getAttribute("data-tone")).toBe("ready");

    cleanup();
    renderHeader("available");
    expect(screen.getByTestId("shell-version-pill").textContent).toBe("有更新");
  });

  it("returns to neutral version tag on completed or unsupported environments", () => {
    renderHeader("completed");
    const completedTag = screen.getByTestId("shell-version-pill");
    expect(completedTag.textContent).toBe("v1.0.7");
    expect(completedTag.getAttribute("data-tone")).toBe("neutral");
    expect(screen.queryByTestId("shell-version-icon")).toBeNull();

    cleanup();
    updateMock.supported = false;
    renderHeader("available");
    const unsupportedTag = screen.getByTestId("shell-version-pill");
    expect(unsupportedTag.textContent).toBe(versionLabel(DESKTOP_VERSION));
    expect(unsupportedTag.getAttribute("data-tone")).toBe("neutral");
    expect(screen.queryByTestId("shell-version-icon")).toBeNull();
  });

  it("enforces same-font borderless edition, UI tabular-nums tag (no mono/pill), and no green ready styles in CSS", () => {
    const css = fs.readFileSync(CSS_PATH, "utf8");
    const editionRule = css.match(/\.edition\s*\{[^}]*\}/)?.[0] ?? "";
    const wordmarkRule = css.match(/\.wordmark\s*\{[^}]*\}/)?.[0] ?? "";
    const versionTagRule = css.match(/\.versionTag\s*\{[^}]*\}/)?.[0] ?? "";
    const versionTextRule = css.match(/\.versionText\s*\{[^}]*\}/)?.[0] ?? "";
    const readyRule = css.match(/\.versionTag\[data-tone="ready"\]\s*\{[^}]*\}/)?.[0] ?? "";

    expect(editionRule).toContain("font-family: inherit");
    expect(editionRule).toContain("font-size: inherit");
    expect(editionRule).not.toMatch(/\bborder\s*:/);
    expect(editionRule).not.toMatch(/\bbackground\s*:/);
    expect(wordmarkRule).toContain("font-family: inherit");
    expect(wordmarkRule).toContain("font-size: inherit");

    expect(versionTagRule).toContain("font-family: var(--h-font-ui)");
    expect(versionTagRule).toContain("font-variant-numeric: tabular-nums");
    expect(versionTagRule).toContain("border-radius: var(--h-radius-sm)");
    expect(versionTextRule).toContain("text-box-trim: trim-both");
    expect(versionTextRule).toContain("text-box-edge: cap alphabetic");
    expect(versionTextRule).toContain("text-box: trim-both cap alphabetic");
    expect(css).not.toContain("--h-font-mono");
    expect(css).not.toContain("--h-radius-pill");
    expect(css).not.toContain("--h-color-success");
    expect(readyRule).toContain("var(--h-user-bubble-bg)");
    expect(readyRule).toContain("var(--h-user-bubble-fg)");

    // R3: compact .versionText disables text-box-trim cap-height clipping for CJK labels
    const compactVersionTextRule =
      css.match(/\.versionTag\[data-compact="true"\]\s+\.versionText\s*\{[^}]*\}/)?.[0] ?? "";
    expect(compactVersionTextRule).toContain("text-box-trim: none");
    expect(compactVersionTextRule).toMatch(/line-height:\s*(?:14px|16px)/);

    // H282b: brand shrinks cleanly, versionTag stays non-shrinking, and edition hides below 380px
    const brandRule = css.match(/\.brand\s*\{[^}]*\}/)?.[0] ?? "";
    const brandTitleRule = css.match(/\.brandTitle\s*\{[^}]*\}/)?.[0] ?? "";
    expect(brandRule).toContain("flex: 1 1 auto");
    expect(brandRule).toContain("min-width: 0");
    expect(brandRule).toContain("overflow: hidden");
    expect(brandTitleRule).toContain("min-width: 0");
    expect(brandTitleRule).toContain("overflow: hidden");
    expect(brandTitleRule).toContain("text-overflow: ellipsis");
    // Preserve descenders (g/p/q/y/j) inside overflow: hidden single-line brand title
    expect(brandTitleRule).toContain("line-height: 16px");
    expect(brandTitleRule).not.toMatch(/line-height:\s*(?:1(?:\.0+)?|100%)\s*(?:;|$)/);
    expect(versionTagRule).toContain("flex: 0 0 auto");
    expect(css).toMatch(
      /@container\s+sidebar-brand-strip\s+\(width\s*<\s*380px\)[\s\S]*?\.edition\s*\{[^}]*display:\s*none/s,
    );

    const appShellCss = fs.readFileSync(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "app-shell.module.css"),
      "utf8",
    );
    expect(appShellCss).toMatch(
      /\.sidebarTopStrip\s*\{[^}]*container:\s*sidebar-brand-strip\s*\/\s*inline-size/s,
    );

    const headerRule = css.match(/(?:^|\n)\.header\s*\{[^}]*\}/)?.[0] ?? "";
    expect(headerRule).toContain("padding: 0 12px;");
    expect(headerRule).not.toContain("padding-top:");
    const macHeaderRule =
      css.match(
        /:global\(body\[data-hermes-host-os="macos"\]\[data-hermes-window-type="tauri"\]\)\s+\.header\s*\{[^}]*\}/,
      )?.[0] ?? "";
    expect(macHeaderRule).toContain("padding-top: 4px;");
    expect(macHeaderRule).not.toContain("transform:");
  });

  it("renders RailBrandHeader and compact version tag states within 72px rail budget without losing full title/aria-label", () => {
    const baseState: SoftwareUpdateState = {
      ...INITIAL_UPDATE_STATE,
      currentVersion: "1.0.8",
    };

    expect(
      resolveVersionTag(
        {
          ...baseState,
          phase: "available",
          targets: [
            { kind: "app", version: "1.0.9", currentVersion: "1.0.8", notes: null, publishedAt: null, size: null },
          ],
        },
        true,
        "v1.0.8",
        { compact: true },
      ),
    ).toMatchObject({
      tone: "available",
      iconKind: "arrow",
      label: "1.0.9",
      title: "发现新版本 v1.0.9，点击前往更新",
      ariaLabel: "发现新版本 v1.0.9，点击前往更新",
    });

    expect(
      resolveVersionTag({ ...baseState, phase: "available" }, true, "v1.0.8", { compact: true }),
    ).toMatchObject({ label: "有更新", iconKind: "arrow" });

    // P2-4: long runtime version strings (e.g. 0.21.0-cn.18 or >7 chars) fall back to 有更新 in 72px rail
    expect(
      resolveVersionTag(
        {
          ...baseState,
          phase: "available",
          targets: [
            {
              kind: "runtime",
              version: "0.21.0-cn.18",
              currentVersion: "0.21.0-cn.17",
              notes: null,
              publishedAt: null,
              size: null,
            },
          ],
        },
        true,
        "v1.0.8",
        { compact: true },
      ),
    ).toMatchObject({
      tone: "available",
      iconKind: "arrow",
      label: "有更新",
      title: "发现新版本 v0.21.0-cn.18，点击前往更新",
      ariaLabel: "发现新版本 v0.21.0-cn.18，点击前往更新",
    });

    expect(
      resolveVersionTag({ ...baseState, phase: "downloading", progress: null }, true, "v1.0.8", {
        compact: true,
      }),
    ).toMatchObject({ label: "下载", iconKind: "spinner" });

    expect(
      resolveVersionTag({ ...baseState, phase: "applying" }, true, "v1.0.8", { compact: true }),
    ).toMatchObject({ label: "升级", iconKind: "spinner" });

    expect(
      resolveVersionTag({ ...baseState, phase: "waiting" }, true, "v1.0.8", { compact: true }),
    ).toMatchObject({ label: "待升级", iconKind: "arrow" });

    expect(
      resolveVersionTag(
        {
          ...baseState,
          phase: "error",
          error: { code: "download_failed", message: "下载失败", detail: "" },
        },
        true,
        "v1.0.8",
        { compact: true },
      ),
    ).toMatchObject({ label: "失败", iconKind: "warn", tone: "error" });

    updateMock.state = {
      ...baseState,
      phase: "ready",
      targets: [
        { kind: "app", version: "1.0.9", currentVersion: "1.0.8", notes: null, publishedAt: null, size: null },
      ],
    };
    render(
      <MemoryRouter initialEntries={["/"]}>
        <RailBrandHeader />
        <Routes>
          <Route path="*" element={<LocationEcho />} />
        </Routes>
      </MemoryRouter>,
    );

    const header = screen.getByTestId("rail-brand-header");
    expect(header.querySelector("svg")?.getAttribute("width")).toBe("24");
    const pill = screen.getByTestId("shell-version-pill");
    expect(pill.getAttribute("data-compact")).toBe("true");
    expect(pill.textContent).toBe("待重启");
    expect(pill.getAttribute("title")).toBe("新版本 v1.0.9 已就绪，点击重启更新");
    fireEvent.click(pill);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("keeps calm neutral version tag with tooltip on passive background check failures (RC1-P3-03)", () => {
    const baseState: SoftwareUpdateState = {
      ...INITIAL_UPDATE_STATE,
      currentVersion: "1.1.0",
    };

    const unconfiguredError = {
      code: "source_unconfigured",
      message: "当前环境尚未配置更新服务，可在高级更新选项中查看。",
      detail: "内测设备令牌未配置，请重新导入邀请配置",
    };
    const offlineCheckError = {
      code: "update_failed",
      message: "更新未完成，请稍后重试；详细原因可在高级选项中查看。",
      detail: "error sending request for url (https://updates.example.com/v1/check)",
    };

    // Case 1: unconfigured / missing invite token (both standard header and compact rail).
    for (const compact of [false, true]) {
      const tag = resolveVersionTag(
        {
          ...baseState,
          phase: "error",
          targets: [],
          warnings: [unconfiguredError],
          error: unconfiguredError,
        },
        true,
        "v1.1.0",
        { compact },
      );
      expect(tag).toEqual({
        tone: "neutral",
        iconKind: "none",
        label: "v1.1.0",
        ariaLabel: "当前版本 v1.1.0 · 自动检查更新暂未连上，点击前往软件更新查看",
        title: "当前版本 v1.1.0 · 自动检查更新暂未连上，点击前往软件更新查看",
        attention: false,
      });
    }

    // Case 2: offline / unreachable background check where Rust check emits update_failed from warnings[0].
    renderHeader("error", {
      currentVersion: "1.1.0",
      targets: [],
      warnings: [offlineCheckError],
      error: offlineCheckError,
    });
    const pill = screen.getByTestId("shell-version-pill");
    expect(pill.textContent).toBe("v1.1.0");
    expect(pill.getAttribute("data-tone")).toBe("neutral");
    expect(pill.getAttribute("data-icon-kind")).toBe("none");
    expect(pill.getAttribute("data-has-icon")).toBe("false");
    expect(pill.getAttribute("data-attention")).toBe("false");
    expect(pill.getAttribute("title")).toBe(
      "当前版本 v1.1.0 · 自动检查更新暂未连上，点击前往软件更新查看",
    );
    expect(screen.queryByTestId("shell-version-icon")).toBeNull();

    // Clicking still navigates directly to /updates for details and manual retry.
    fireEvent.click(pill);
    expect(screen.getByTestId("location").textContent).toBe("/updates");
  });

  it("preserves red error alert badge for active download/verify/apply/rollback failures or pending targets (RC1-P3-03)", () => {
    const baseState: SoftwareUpdateState = {
      ...INITIAL_UPDATE_STATE,
      currentVersion: "1.1.0",
    };

    const activeCases: Array<{ name: string; state: SoftwareUpdateState }> = [
      {
        name: "download_failed without targets",
        state: {
          ...baseState,
          phase: "error",
          error: { code: "download_failed", message: "下载失败", detail: "network reset" },
        },
      },
      {
        name: "apply_failed without targets",
        state: {
          ...baseState,
          phase: "error",
          error: { code: "apply_failed", message: "安装失败", detail: "exit code 1" },
        },
      },
      {
        name: "draft_save_failed",
        state: {
          ...baseState,
          phase: "error",
          error: { code: "draft_save_failed", message: "草稿还没保存", detail: "flush failed" },
        },
      },
      {
        name: "verification_failed",
        state: {
          ...baseState,
          phase: "error",
          error: { code: "verification_failed", message: "校验未通过", detail: "sha256 mismatch" },
        },
      },
      {
        name: "storage_failed",
        state: {
          ...baseState,
          phase: "error",
          error: { code: "storage_failed", message: "磁盘空间不足", detail: "ENOSPC" },
        },
      },
      {
        name: "rollback update_failed (warnings empty)",
        state: {
          ...baseState,
          phase: "error",
          targets: [],
          warnings: [],
          error: { code: "update_failed", message: "更新未完成", detail: "rollback failed" },
        },
      },
      {
        name: "source_unconfigured or update_failed while targets are already pending",
        state: {
          ...baseState,
          phase: "error",
          targets: [
            {
              kind: "app",
              version: "1.1.1",
              currentVersion: "1.1.0",
              notes: null,
              publishedAt: null,
              size: 1024,
            },
          ],
          warnings: [{ code: "source_unconfigured", message: "未配置", detail: "token missing" }],
          error: { code: "source_unconfigured", message: "未配置", detail: "token missing" },
        },
      },
      {
        name: "multi-component check where warnings contains verification_failed alongside source_unconfigured",
        state: {
          ...baseState,
          phase: "error",
          targets: [],
          warnings: [
            { code: "source_unconfigured", message: "未配置", detail: "token missing" },
            { code: "verification_failed", message: "校验未通过", detail: "signature mismatch" },
          ],
          error: { code: "source_unconfigured", message: "未配置", detail: "token missing" },
        },
      },
      {
        name: "generic network_error without matching check warnings",
        state: {
          ...baseState,
          phase: "error",
          targets: [],
          warnings: [],
          error: { code: "network_error", message: "网络异常", detail: "connection reset" },
        },
      },
    ];

    for (const item of activeCases) {
      expect(resolveVersionTag(item.state, true, "v1.1.0"), item.name).toMatchObject({
        tone: "error",
        iconKind: "warn",
        label: "更新失败",
        attention: true,
      });
      expect(
        resolveVersionTag(item.state, true, "v1.1.0", { compact: true }),
        `${item.name} (compact)`,
      ).toMatchObject({
        tone: "error",
        iconKind: "warn",
        label: "失败",
        attention: true,
      });
    }

    // Generic check-stage error WITH matching warnings[0] remains passive neutral.
    const checkNetworkWarning = {
      code: "network_error",
      message: "网络异常",
      detail: "dns lookup failed",
    };
    expect(
      resolveVersionTag(
        {
          ...baseState,
          phase: "error",
          targets: [],
          warnings: [checkNetworkWarning],
          error: checkNetworkWarning,
        },
        true,
        "v1.1.0",
      ),
    ).toMatchObject({
      tone: "neutral",
      iconKind: "none",
      label: "v1.1.0",
      attention: false,
    });
  });
});
