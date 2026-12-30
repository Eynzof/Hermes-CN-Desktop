// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpreadsheetPreview } from "./spreadsheet-preview";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function makeWorkbookBuffer(): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets>
        <sheet name="季度汇总" sheetId="1" r:id="rId1"/>
        <sheet name="地区明细" sheetId="2" r:id="rId2"/>
      </sheets>
    </workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
    </Relationships>`,
  );
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>标题合并</t></si>
      <si><t>华东区</t></si>
    </sst>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>0</v></c></row>
        <row r="2"><c r="A2"><f>10+20</f><v>30</v></c><c r="B2"><v>42</v></c></row>
      </sheetData>
      <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
    </worksheet>`,
  );
  zip.file(
    "xl/worksheets/sheet2.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetData>
        <row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1"><v>888</v></c></row>
      </sheetData>
    </worksheet>`,
  );
  return zip.generateAsync({ type: "arraybuffer" });
}

describe("SpreadsheetPreview", () => {
  it("renders multi-sheet tabs, merged colSpan cells, and formula tooltips", async () => {
    const buffer = await makeWorkbookBuffer();
    render(
      <SpreadsheetPreview
        filePath="/ws/report.xlsx"
        loadBytes={async () => buffer}
      />,
    );

    const mergedCell = await screen.findByText("标题合并");
    expect(mergedCell.closest("td")?.getAttribute("colspan")).toBe("2");
    expect(screen.getByText("30").closest("td")?.getAttribute("title")).toContain("=10+20");

    // Switch to second sheet tab
    fireEvent.click(screen.getByRole("tab", { name: "地区明细" }));
    await waitFor(() => {
      expect(screen.getByText("华东区")).toBeTruthy();
      expect(screen.getByText("888")).toBeTruthy();
    });
  });

  it("shows fallback notice with external open button when workbook fails to load", async () => {
    const onOpenExternal = vi.fn();
    render(
      <SpreadsheetPreview
        filePath="/ws/corrupt.xlsx"
        loadBytes={async () => null}
        onOpenExternal={onOpenExternal}
      />,
    );

    expect(await screen.findByText(/无法读取工作簿文件/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /用系统默认应用打开/ }));
    expect(onOpenExternal).toHaveBeenCalledWith("/ws/corrupt.xlsx");
  });

  it("H281b: keeps spreadsheet sheetTab font-weight invariant on active toggle to prevent sibling shift", () => {
    const css = fs.readFileSync(
      path.resolve(process.cwd(), "src/components/preview/spreadsheet-preview.module.css"),
      "utf8",
    );
    const activeMatch = css.match(/\.sheetTab\[data-active="true"\]\s*\{([^}]*)\}/);
    expect(activeMatch).not.toBeNull();
    expect(activeMatch![1]).not.toMatch(/font-weight\s*:/);
    expect(css).toMatch(/\.sheetTab\s*\{[^}]*font-weight:\s*500;/s);
  });
});
