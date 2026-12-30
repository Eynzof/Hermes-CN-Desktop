// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __resetDesktopPreviewBridgeForTests,
  __setPreviewInvokeForTests,
} from "@/lib/desktop-preview-bridge";
import { TabularPreview } from "./tabular-preview";

afterEach(() => {
  cleanup();
  __resetDesktopPreviewBridgeForTests();
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  vi.restoreAllMocks();
});

describe("TabularPreview", () => {
  it("displays encoding badge from Rust bridge and sorts rows numerically ascending and descending", async () => {
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
    __setPreviewInvokeForTests(vi.fn(async (cmd: string) => {
      if (cmd === "read_tabular_preview") {
        return {
          encoding: "GB18030",
          delimiter: ",",
          headers: ["城市", "营收"],
          rows: [
            ["上海", "120"],
            ["北京", "30"],
            ["深圳", "1000"],
          ],
          totalRows: 3,
          truncated: false,
          columnCount: 2,
        };
      }
      return null;
    }));

    render(
      <TabularPreview
        filePath="/ws/sales.csv"
        workspaceRoot="/ws"
      />,
    );

    expect(await screen.findByText("GB18030")).toBeTruthy();
    const tbody = screen.getByTestId("tabular-preview-tbody");
    const firstColumnValues = () =>
      Array.from(tbody.querySelectorAll("tr")).map((tr) => tr.querySelectorAll("td")[1]?.textContent);

    expect(firstColumnValues()).toEqual(["上海", "北京", "深圳"]);

    // Click 营收 column header -> ascending numeric sort (30, 120, 1000)
    const revenueHeader = screen.getByRole("button", { name: /按 营收 排序/ });
    fireEvent.click(revenueHeader);
    expect(firstColumnValues()).toEqual(["北京", "上海", "深圳"]);

    // Click again -> descending numeric sort (1000, 120, 30)
    fireEvent.click(revenueHeader);
    expect(firstColumnValues()).toEqual(["深圳", "上海", "北京"]);

    // Click third time -> restore original row order
    fireEvent.click(revenueHeader);
    expect(firstColumnValues()).toEqual(["上海", "北京", "深圳"]);
  });

  it("falls back to pure-Web UTF-8 TSV parsing when Rust bridge is absent", async () => {
    render(
      <TabularPreview
        filePath="/ws/metrics.tsv"
        workspaceRoot="/ws"
        fallbackText={"指标\t数值\n延迟\t45\n吞吐\t920"}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("UTF-8")).toBeTruthy();
      expect(screen.getByText("延迟")).toBeTruthy();
      expect(screen.getByText("920")).toBeTruthy();
    });
  });
});
