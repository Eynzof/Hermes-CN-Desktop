// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownText } from "./markdown-renderer";

const openWorkspacePath = vi.fn();
const revealInFileManager = vi.fn();
const writeText = vi.fn();

beforeEach(() => {
  openWorkspacePath.mockReset().mockResolvedValue({
    ok: true,
    status: 200,
    statusText: "OK",
    headers: {},
    body: "",
  });
  revealInFileManager.mockReset().mockResolvedValue(undefined);
  writeText.mockReset().mockResolvedValue(undefined);

  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });

  window.__HERMES_RUNTIME__ = {
    platform: "tauri",
    connectionMode: "managed",
    backendReady: true,
  };
  (window as unknown as { hermesDesktop?: unknown }).hermesDesktop = {
    windowType: "tauri",
    request: vi.fn(),
    openWorkspacePath,
    revealInFileManager,
  };
});

afterEach(() => {
  cleanup();
  delete window.__HERMES_RUNTIME__;
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop;
});

describe("MarkdownText clickable local file paths (#602)", () => {
  it("opens macOS, Linux, and Windows local paths rendered in inline code via openWorkspacePath", async () => {
    render(
      <MarkdownText
        text={[
          "macOS 报告：`/Users/enzo/Desktop/report.pdf`",
          "Linux 产物：`/home/enzo/output/summary.csv`",
          String.raw`Windows 文档：\`C:\Users\enzo\Documents\plan.docx\``.replace(/\\`/g, "`"),
        ].join("\n\n")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /\/Users\/enzo\/Desktop\/report\.pdf/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/Users/enzo/Desktop/report.pdf" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /\/home\/enzo\/output\/summary\.csv/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/home/enzo/output/summary.csv" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /C:\\Users\\enzo\\Documents\\plan\.docx/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "C:\\Users\\enzo\\Documents\\plan.docx" }),
    );
  });

  it("opens explicit local file markdown links (including decoded spaces, Chinese, and Windows links) without breaking web URLs", async () => {
    render(
      <MarkdownText
        text={[
          "请查看 [季度报告](/Users/enzo/report.md) 或访问 [官网](https://example.com/Users/docs)。",
          "空格链接：[空格文档](</tmp/a b.pdf>)，编码空格：[编码文档](/tmp/c%20d.pdf)，中文：[中文报告](/tmp/%E6%8A%A5%E5%91%8A.pdf)。",
          String.raw`Windows 链接：[Win文档](C:\test\a.md)。`,
          "文件已保存到 /tmp/hermes-summary.txt，请查收。",
        ].join("\n\n")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /季度报告/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/Users/enzo/report.md" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /空格文档/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/tmp/a b.pdf" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /编码文档/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/tmp/c d.pdf" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /中文报告/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/tmp/报告.pdf" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Win文档/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "C:\\test\\a.md" }),
    );

    fireEvent.click(screen.getByRole("button", { name: /\/tmp\/hermes-summary\.txt/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({ path: "/tmp/hermes-summary.txt" }),
    );

    const externalLink = screen.getByRole("link", { name: "官网" });
    expect(externalLink.getAttribute("href")).toBe("https://example.com/Users/docs");
  });

  it("blocks protocol-relative and traversal markdown links BEFORE rehype normalization", () => {
    render(
      <MarkdownText
        text={[
          "[proto-rel](//server/tmp/test.txt)",
          "[raw-trav](/tmp/a/../b.pdf)",
          "[enc-trav](/tmp/a/%2e%2e/b.pdf)",
          "[enc-ctrl](/tmp/a%20%0Ab.pdf)",
          "[xss](javascript:alert(1)) [vbs](vbscript:msgbox(1)) [data](data:text/html,<h1>x</h1>)",
        ].join("\n\n")}
      />,
    );

    expect(screen.queryByRole("button", { name: /proto-rel/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /raw-trav/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /enc-trav/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /enc-ctrl/ })).toBeNull();
    expect(document.querySelector('a[href="/tmp/test.txt"]')).toBeNull();
    expect(document.querySelector('a[href="/tmp/b.pdf"]')).toBeNull();
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(document.querySelector('a[href^="vbscript:"]')).toBeNull();
    expect(document.querySelector('a[href^="data:"]')).toBeNull();
    expect(openWorkspacePath).not.toHaveBeenCalled();
  });

  it("preserves Windows link examples inside fenced code blocks and inline code verbatim", () => {
    const { container } = render(
      <MarkdownText
        text={[
          "行内示例：`[doc](C:\\test\\a.md)`",
          "```markdown\n[doc](C:\\test\\a.md)\n```",
        ].join("\n\n")}
      />,
    );

    const textContent = container.textContent ?? "";
    expect(textContent).toContain("[doc](C:\\test\\a.md)");
    expect(textContent).not.toContain("/C:/test/a.md");
    expect(screen.queryByRole("button", { name: /doc/ })).toBeNull();
  });

  it("degrades home-relative ~/... paths to clipboard copy and never passes literal ~ to openWorkspacePath", async () => {
    render(
      <MarkdownText
        text={[
          "主目录链接：[文档](~/Documents/test.pdf)",
          "主目录代码：`~/Downloads/notes.md`",
        ].join("\n\n")}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /文档/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("~/Documents/test.pdf"));

    fireEvent.click(screen.getByRole("button", { name: /notes\.md/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("~/Downloads/notes.md"));

    expect(openWorkspacePath).not.toHaveBeenCalled();
    expect(revealInFileManager).not.toHaveBeenCalled();
  });

  it("blocks dangerous inline paths and routes executable/bundle targets to reveal instead of openWorkspacePath", async () => {
    render(
      <MarkdownText
        text={[
          "危险代码：`javascript:alert(1)`、`vbscript:msgbox(1)`、`data:text/plain,abc`、`\\\\evil-host\\share\\payload.exe`、`/Users/enzo/../etc/passwd`",
          "脚本与安装包：`/Users/enzo/Downloads/setup.exe`、`/Applications/Demo.app`、`/tmp/tool.jar`、`/tmp/panel.prefPane`",
        ].join("\n\n")}
      />,
    );

    expect(screen.queryByRole("button", { name: /javascript:/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /vbscript:/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /data:/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /evil-host/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /\.\./ })).toBeNull();

    for (const target of [
      { re: /setup\.exe/, path: "/Users/enzo/Downloads/setup.exe" },
      { re: /Demo\.app/, path: "/Applications/Demo.app" },
      { re: /tool\.jar/, path: "/tmp/tool.jar" },
      { re: /panel\.prefPane/, path: "/tmp/panel.prefPane" },
    ]) {
      revealInFileManager.mockClear();
      fireEvent.click(screen.getByRole("button", { name: target.re }));
      await waitFor(() => expect(revealInFileManager).toHaveBeenCalledWith(target.path));
    }
    expect(openWorkspacePath).not.toHaveBeenCalled();
  });

  it("gracefully degrades to copying path in Remote mode and never calls native open IPC", async () => {
    window.__HERMES_RUNTIME__ = {
      platform: "tauri",
      connectionMode: "remote",
      backendReady: true,
    };

    render(<MarkdownText text="远端产物：`/Users/enzo/Desktop/remote-out.pdf`" />);
    const btn = screen.getByRole("button", { name: /remote-out\.pdf/ });
    fireEvent.click(btn);

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("/Users/enzo/Desktop/remote-out.pdf"),
    );
    expect(openWorkspacePath).not.toHaveBeenCalled();
    expect(revealInFileManager).not.toHaveBeenCalled();
  });

  it("does not turn paths inside fenced code blocks into buttons and preserves spaces in inline code paths", async () => {
    render(
      <MarkdownText
        text={[
          "带空格路径：`/Users/enzo/My Reports/Q4 Summary.pdf`",
          "```bash\ncat /Users/enzo/Desktop/in-fence.txt\n```",
        ].join("\n\n")}
      />,
    );

    expect(screen.queryByRole("button", { name: /in-fence\.txt/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Q4 Summary\.pdf/ }));
    await waitFor(() =>
      expect(openWorkspacePath).toHaveBeenCalledWith({
        path: "/Users/enzo/My Reports/Q4 Summary.pdf",
      }),
    );
  });
});
