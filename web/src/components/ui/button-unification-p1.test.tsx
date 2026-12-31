// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  CloseButton,
  CopyButton,
  IconButton,
  SegmentedControl,
} from "@hermes/shared-ui";
import { ChatCopyIcon } from "@hermes/icons";
import { DiagnosticCopyButton } from "./diagnostic-copy-button";

const REPO_ROOT = path.resolve(__dirname, "../../../..");

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Button unification Phase 1 — shared-ui primitives", () => {
  it("supports active (preserving explicit aria-pressed), link, hoverTone, and width-locked loading labels", () => {
    const { rerender } = render(
      <Button
        variant="ghost"
        hoverTone="danger"
        active
        loadingLabel="正在保存…"
        reserveLabels={["已保存"]}
      >
        保存
      </Button>,
    );

    const btn = screen.getByRole("button", { name: "保存" });
    expect(btn.getAttribute("data-active")).toBe("true");
    expect(btn.getAttribute("aria-pressed")).toBeNull();
    expect(btn.getAttribute("data-hover-tone")).toBe("danger");
    expect(btn.getAttribute("data-variant")).toBe("ghost");
    expect(btn.querySelector('[data-loading-indicator="true"]')).toBeNull();

    const ghosts = Array.from(btn.querySelectorAll('[aria-hidden="true"][data-ghost-layer]')).map(
      (el) => el.textContent,
    );
    expect(ghosts).toEqual(["保存", "正在保存…", "已保存"]);

    rerender(
      <Button variant="link" tone="accent" active aria-pressed={false}>
        查看详情
      </Button>,
    );
    const linkBtn = screen.getByRole("button", { name: "查看详情" });
    expect(linkBtn.getAttribute("data-variant")).toBe("link");
    expect(linkBtn.getAttribute("data-tone")).toBe("accent");
    expect(linkBtn.getAttribute("aria-pressed")).toBe("false");

    rerender(
      <Button loading loadingLabel="正在保存…" reserveLabels={["已保存"]}>
        保存
      </Button>,
    );
    const busyBtn = screen.getByRole("button", { name: "正在保存…" });
    expect(busyBtn.getAttribute("aria-busy")).toBe("true");
    expect(busyBtn.hasAttribute("disabled")).toBe(true);
    expect(busyBtn.querySelector('[data-loading-indicator="true"]')).toBeTruthy();
  });

  it("supports IconButton micro hit-target mode and CloseButton default preset", () => {
    const { rerender } = render(
      <IconButton size="xs" micro active hoverTone="danger" aria-label="清除搜索">
        <ChatCopyIcon size={12} aria-hidden="true" />
      </IconButton>,
    );

    const iconBtn = screen.getByRole("button", { name: "清除搜索" });
    expect(iconBtn.getAttribute("data-icon-only")).toBe("true");
    expect(iconBtn.getAttribute("data-size")).toBe("xs");
    expect(iconBtn.getAttribute("data-micro")).toBe("true");
    expect(iconBtn.getAttribute("data-active")).toBe("true");
    expect(iconBtn.getAttribute("data-hover-tone")).toBe("danger");

    rerender(<CloseButton iconSize={14} />);
    const closeCustom = screen.getByRole("button", { name: "关闭" }).querySelector("svg");
    expect(closeCustom?.style.width).toBe("14px");
    expect(closeCustom?.style.height).toBe("14px");

    rerender(<CloseButton />);
    const closeBtn = screen.getByRole("button", { name: "关闭" });
    expect(closeBtn.getAttribute("data-variant")).toBe("ghost");
    expect(closeBtn.getAttribute("data-size")).toBe("sm");
    expect(closeBtn.getAttribute("data-icon-only")).toBe("true");
    const closeSvg = closeBtn.querySelector("svg");
    expect(closeSvg?.getAttribute("width")).toBe("12");
    expect(closeSvg?.getAttribute("height")).toBe("12");
  });

  it("aligns CopyButton statusIconSize with button size (12px for sm, 16px for md)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const { rerender } = render(
      <CopyButton size="sm" text="hello">
        复制
      </CopyButton>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制" }));
    });
    const smCheck = screen.getByRole("button", { name: "已复制" }).querySelector("svg");
    expect(smCheck?.getAttribute("width")).toBe("12");

    rerender(<DiagnosticCopyButton text="{}" />);
    const mdIdleIcon = screen.getByRole("button", { name: "复制诊断信息" }).querySelector("svg");
    expect(mdIdleIcon?.getAttribute("width")).toBe("16");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制诊断信息" }));
    });
    const mdCheck = screen.getByRole("button", { name: "已复制" }).querySelector("svg");
    expect(mdCheck?.getAttribute("width")).toBe("16");
  });

  it("supports SegmentedControl icon, count, and surface variant", () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        ariaLabel="视图"
        surface="subtle"
        size="md"
        value="all"
        onValueChange={onValueChange}
        options={[
          { value: "all", label: "全部", icon: <ChatCopyIcon size={12} />, count: 12 },
          { value: "errors", label: "错误", count: 3 },
        ]}
      />,
    );

    const group = screen.getByRole("radiogroup", { name: "视图" });
    expect(group.getAttribute("data-surface")).toBe("subtle");
    expect(group.getAttribute("data-size")).toBe("md");

    const allRadio = screen.getByRole("radio", { name: /全部/ });
    expect(allRadio.textContent).toContain("12");
    expect(allRadio.querySelector("svg")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: /错误/ }));
    expect(onValueChange).toHaveBeenCalledWith("errors");
  });

  it("locks token and CSS contract fixes from Phase 1 without violating H189", () => {
    const btnCss = fs.readFileSync(
      path.join(REPO_ROOT, "packages/shared-ui/src/components/button/button.module.css"),
      "utf8",
    );
    expect(btnCss).toContain("font-weight: 500;");
    expect(btnCss).not.toContain("font-weight: 550;");
    expect(btnCss).toContain('[data-tone="neutral"][data-variant="solid"]');
    expect(btnCss).toContain("var(--h-focus-shadow)");
    expect(btnCss).toContain("var(--h-button-icon-size)");

    const componentTokens = fs.readFileSync(
      path.join(REPO_ROOT, "packages/shared-ui/src/tokens/component.css"),
      "utf8",
    );
    expect(componentTokens).toContain("--h-button-font-size-sm: 12px;");
    expect(componentTokens).toContain("--h-segment-thumb-bg: var(--h-bg-thumb);");

    const previewCss = fs.readFileSync(
      path.join(REPO_ROOT, "web/src/components/chat/preview-rail/preview-rail.module.css"),
      "utf8",
    );
    expect(previewCss).toContain(".reviewRow:focus-within .reviewRowActions");
    expect(previewCss).not.toMatch(/\.reviewModalBtn\[data-variant="danger"\][\s\S]*?#fff/);

    const sessionActionsCss = fs.readFileSync(
      path.join(REPO_ROOT, "web/src/components/session-actions/session-actions.module.css"),
      "utf8",
    );
    expect(sessionActionsCss).toContain("color: var(--h-color-fg-on-accent);");
    expect(sessionActionsCss).not.toMatch(/\.confirmDanger\s*\{[^}]*cursor:\s*default/);

    const themeSection = fs.readFileSync(
      path.join(REPO_ROOT, "web/src/routes/settings-sections/theme-section.tsx"),
      "utf8",
    );
    expect(themeSection).toContain('aria-label="恢复默认名称"');

    const termCss = fs.readFileSync(
      path.join(REPO_ROOT, "web/src/components/console/terminal-workspace.module.css"),
      "utf8",
    );
    expect(termCss).toContain(".tabCloseBtn::after");
  });
});
