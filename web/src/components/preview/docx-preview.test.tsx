// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxPreview } from "./docx-preview";

vi.mock("mammoth", () => ({
  default: {
    convertToHtml: vi.fn(async () => ({
      value:
        '<h1>季度复盘</h1><p>核心结论</p><script>window.__xss=1</script><img src="data:image/svg+xml;base64,PHN2Zy8+" /><img src="x" onerror="alert(1)" /><a href="javascript:alert(2)">危险链接</a><a href="https://example.com/report">外部报告</a>',
      messages: [{ type: "warning", message: "Unrecognised style" }],
    })),
  },
  convertToHtml: vi.fn(async () => ({
    value:
      '<h1>季度复盘</h1><p>核心结论</p><script>window.__xss=1</script><img src="data:image/svg+xml;base64,PHN2Zy8+" /><img src="x" onerror="alert(1)" /><a href="javascript:alert(2)">危险链接</a><a href="https://example.com/report">外部报告</a>',
    messages: [{ type: "warning", message: "Unrecognised style" }],
  })),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DocxPreview", () => {
  it("converts DOCX via lazy mammoth and strips XSS payloads with DOMPurify", async () => {
    render(
      <DocxPreview
        filePath="/ws/summary.docx"
        loadBytes={async () => new Uint8Array([80, 75, 3, 4]).buffer}
      />,
    );

    const content = await screen.findByTestId("docx-preview-content");
    expect(content.textContent).toContain("季度复盘");
    expect(content.textContent).toContain("核心结论");
    expect(content.querySelector("script")).toBeNull();
    expect(content.innerHTML).not.toContain("onerror");
    expect(content.innerHTML).not.toContain("javascript:");
    expect(content.innerHTML).not.toContain("data:image/svg+xml");

    const externalLink = content.querySelector('a[href="https://example.com/report"]');
    expect(externalLink).not.toBeNull();
    expect(externalLink?.getAttribute("target")).toBe("_blank");
    expect(externalLink?.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("shows clear fallback with external open CTA when file bytes cannot be loaded", async () => {
    const onOpenExternal = vi.fn();
    render(
      <DocxPreview
        filePath="/ws/missing.docx"
        loadBytes={async () => null}
        onOpenExternal={onOpenExternal}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText(/无法读取 Word 文档/)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /用系统默认应用打开/ }));
    expect(onOpenExternal).toHaveBeenCalledWith("/ws/missing.docx");
  });
});
