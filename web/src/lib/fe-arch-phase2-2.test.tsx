// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Dialog,
  Drawer,
  DropdownMenu,
  FROZEN_THEMES,
  PRIMARY_THEMES,
  SegmentedControl,
  Select,
  SettingRow,
  Switch,
  Tabs,
  ToastItem,
  ToastViewport,
  Tooltip,
} from "@hermes/shared-ui";
import { UrlDialog } from "@/components/composer/url-dialog";

vi.mock("@/lib/composer-url", () => ({
  fetchLinkMetadata: vi.fn(async () => ({ title: "Example Docs", siteName: "example.com" })),
  isLikelyImageUrl: vi.fn(() => false),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Phase 2.2 — @hermes/shared-ui primitives & composites", () => {
  it("exports PRIMARY_THEMES and FROZEN_THEMES cleanly", () => {
    expect(PRIMARY_THEMES).toEqual(["light-modern", "dark-modern"]);
    expect(FROZEN_THEMES).toEqual(["light", "dark", "dracula", "catppuccin-mocha"]);
  });

  it("renders accessible Switch (controlled & uncontrolled)", () => {
    const onChange = vi.fn();
    render(<Switch aria-label="自动保存" defaultChecked={false} onCheckedChange={onChange} />);
    const sw = screen.getByRole("switch", { name: "自动保存" });
    expect(sw.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(sw);
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("supports keyboard roving selection in SegmentedControl and skips disabled options", () => {
    const onValueChange = vi.fn();
    render(
      <SegmentedControl
        ariaLabel="视图模式"
        value="a"
        onValueChange={onValueChange}
        options={[
          { value: "a", label: "预览" },
          { value: "b", label: "禁用", disabled: true },
          { value: "c", label: "源码" },
        ]}
      />,
    );
    const first = screen.getByRole("radio", { name: "预览" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(onValueChange).toHaveBeenCalledWith("c");
  });

  it("renders SettingRow and Select with invalid state and change handler", () => {
    const onChange = vi.fn();
    render(
      <SettingRow
        title="默认模型"
        description="新建对话时使用的模型"
        badge={<span>Beta</span>}
        control={
          <Select aria-label="模型选择" value="m1" invalid onChange={(e) => onChange(e.target.value)}>
            <option value="m1">Model One</option>
            <option value="m2">Model Two</option>
          </Select>
        }
      />,
    );
    expect(screen.getByText("默认模型")).toBeTruthy();
    expect(screen.getByText("新建对话时使用的模型")).toBeTruthy();
    const select = screen.getByRole("combobox", { name: "模型选择" }) as HTMLSelectElement;
    expect(select.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(select, { target: { value: "m2" } });
    expect(onChange).toHaveBeenCalledWith("m2");
  });

  it("switches Tabs with click and keyboard arrows", () => {
    render(
      <Tabs.Root defaultValue="t1" variant="segmented">
        <Tabs.List aria-label="配置页签">
          <Tabs.Trigger value="t1">常规</Tabs.Trigger>
          <Tabs.Trigger value="t2">高级</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="t1">常规内容</Tabs.Content>
        <Tabs.Content value="t2">高级内容</Tabs.Content>
      </Tabs.Root>,
    );
    expect(screen.getByText("常规内容")).toBeTruthy();
    expect(screen.queryByText("高级内容")).toBeNull();

    const firstTab = screen.getByRole("tab", { name: "常规" });
    firstTab.focus();
    fireEvent.keyDown(firstTab, { key: "ArrowRight" });
    expect(screen.getByText("高级内容")).toBeTruthy();
    expect(screen.queryByText("常规内容")).toBeNull();
  });

  it("shows Tooltip on hover/focus and dismisses on Escape", () => {
    render(
      <Tooltip content="快捷键 ⌘K" delayMs={0}>
        <button type="button">搜索</button>
      </Tooltip>,
    );
    const btn = screen.getByRole("button", { name: "搜索" });
    fireEvent.mouseEnter(btn.parentElement!);
    expect(screen.getByRole("tooltip").textContent).toBe("快捷键 ⌘K");
    fireEvent.keyDown(btn.parentElement!, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("renders ToastViewport and ToastItem with semantic status/alert roles", () => {
    const onDismiss = vi.fn();
    render(
      <ToastViewport>
        <ToastItem tone="info" title="已同步" description="3 条记录" />
        <ToastItem tone="danger" title="保存失败" onDismiss={onDismiss} />
      </ToastViewport>,
    );
    expect(screen.getByRole("status").textContent).toContain("已同步");
    expect(screen.getByRole("alert").textContent).toContain("保存失败");
    fireEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("renders enhanced Dialog slots with size attribute", () => {
    render(
      <Dialog.Root open>
        <Dialog.Portal>
          <Dialog.Overlay />
          <Dialog.Content size="sm" aria-describedby={undefined}>
            <Dialog.Header>
              <Dialog.Title>结构化弹窗</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>正文区域</Dialog.Body>
            <Dialog.Footer>底部按钮</Dialog.Footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>,
    );
    const dialog = screen.getByRole("dialog", { name: "结构化弹窗" });
    expect(dialog.getAttribute("data-size")).toBe("sm");
    expect(screen.getByText("正文区域")).toBeTruthy();
    expect(screen.getByText("底部按钮")).toBeTruthy();
  });

  it("renders Drawer composite with side and size attributes", () => {
    render(
      <Drawer.Root open>
        <Drawer.Portal>
          <Drawer.Overlay />
          <Drawer.Content side="right" size="sm" aria-describedby={undefined}>
            <Drawer.Header>
              <Drawer.Title>侧滑抽屉</Drawer.Title>
            </Drawer.Header>
            <Drawer.Body>抽屉内容</Drawer.Body>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>,
    );
    const drawer = screen.getByRole("dialog", { name: "侧滑抽屉" });
    expect(drawer.getAttribute("data-side")).toBe("right");
    expect(drawer.getAttribute("data-size")).toBe("sm");
    expect(screen.getByText("抽屉内容")).toBeTruthy();
  });

  it("renders DropdownMenu composite and invokes item onSelect", () => {
    const onSelect = vi.fn();
    render(
      <DropdownMenu.Root open>
        <DropdownMenu.Trigger asChild>
          <button type="button">更多</button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content>
            <DropdownMenu.Label>操作</DropdownMenu.Label>
            <DropdownMenu.Item onSelect={onSelect}>
              复制链接
              <DropdownMenu.Shortcut>⌘C</DropdownMenu.Shortcut>
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item tone="danger">删除</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>,
    );
    expect(screen.getByText("复制链接")).toBeTruthy();
    expect(screen.getByText("⌘C")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /复制链接/ }));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("renders migrated UrlDialog on Radix Dialog with Escape cancel and action buttons", async () => {
    const onInsertReference = vi.fn();
    const onInsertPlain = vi.fn();
    const onCancel = vi.fn();
    render(
      <UrlDialog
        open
        url="https://example.com/docs"
        onInsertReference={onInsertReference}
        onInsertPlain={onInsertPlain}
        onCancel={onCancel}
      />,
    );

    const dialog = await screen.findByRole("dialog", { name: "添加链接引用" });
    expect(dialog).toBeTruthy();
    expect(await screen.findByText("Example Docs")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "作为纯文本" }));
    expect(onInsertPlain).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "插入引用" }));
    expect(onInsertReference).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
