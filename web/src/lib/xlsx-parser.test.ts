// @vitest-environment jsdom
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import {
  parseXlsxWorkbook,
  XLSX_DEFAULT_MAX_ROWS,
  XLSX_MAX_CELL_CHARS,
  XLSX_MAX_TOTAL_CELLS,
} from "./xlsx-parser";

async function buildSampleXlsx(options: {
  sheets: Array<{ name: string; xml: string }>;
  sharedStrings?: string[];
  stylesXml?: string;
  date1904?: boolean;
}): Promise<ArrayBuffer> {
  const zip = new JSZip();
  const sheetEntries = options.sheets
    .map(
      (sheet, idx) =>
        `<sheet name="${sheet.name}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join("");
  const relEntries = options.sheets
    .map(
      (_sheet, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join("");

  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
    <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <workbookPr ${options.date1904 ? 'date1904="1"' : ""}/>
      <sheets>${sheetEntries}</sheets>
    </workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      ${relEntries}
    </Relationships>`,
  );

  if (options.sharedStrings) {
    const sis = options.sharedStrings
      .map((str) => `<si><t xml:space="preserve">${str}</t></si>`)
      .join("");
    zip.file(
      "xl/sharedStrings.xml",
      `<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sis}</sst>`,
    );
  }

  if (options.stylesXml) {
    zip.file("xl/styles.xml", options.stylesXml);
  }

  options.sheets.forEach((sheet, idx) => {
    zip.file(`xl/worksheets/sheet${idx + 1}.xml`, sheet.xml);
  });

  return zip.generateAsync({ type: "arraybuffer" });
}

describe("xlsx-parser clean-room OOXML workbook parser", () => {
  it("parses multiple sheets, sharedStrings, merged cells, dates, percentages, and formula cached values", async () => {
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1">
          <numFmt numFmtId="164" formatCode="yyyy-mm-dd"/>
        </numFmts>
        <cellXfs count="4">
          <xf numFmtId="0"/>
          <xf numFmtId="14"/>
          <xf numFmtId="10"/>
          <xf numFmtId="164"/>
        </cellXfs>
      </styleSheet>`;

    const sheet1Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="C1" t="inlineStr"><is><t>内联文本</t></is></c>
          </row>
          <row r="2">
            <c r="A2" s="1"><v>46022</v></c>
            <c r="B2" s="2"><v>0.255</v></c>
            <c r="C2"><f>SUM(10,20)</f><v>30</v></c>
          </row>
          <row r="3">
            <c r="A3" t="b"><v>1</v></c>
            <c r="B3" t="e"><v>#DIV/0!</v></c>
            <c r="C3" s="3"><v>46023</v></c>
          </row>
        </sheetData>
        <mergeCells count="1">
          <mergeCell ref="A1:B1"/>
        </mergeCells>
      </worksheet>`;

    const sheet2Xml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>1</v></c>
          </row>
        </sheetData>
      </worksheet>`;

    const buf = await buildSampleXlsx({
      sharedStrings: ["销售汇总", "第二页"],
      stylesXml,
      sheets: [
        { name: "总览", xml: sheet1Xml },
        { name: "明细", xml: sheet2Xml },
      ],
    });

    const wb = await parseXlsxWorkbook(buf);
    expect(wb.sheets).toHaveLength(2);
    expect(wb.sheets[0]?.name).toBe("总览");
    expect(wb.sheets[1]?.name).toBe("明细");

    const s1 = wb.sheets[0]!;
    expect(s1.totalRows).toBe(3);
    expect(s1.truncated).toBe(false);
    expect(s1.merges).toEqual([{ ref: "A1:B1", startRow: 0, startCol: 0, endRow: 0, endCol: 1 }]);

    // Merged master cell A1 spans 2 columns; covered B1 is flagged hiddenByMerge
    expect(s1.rows[0]?.[0]?.value).toBe("销售汇总");
    expect(s1.rows[0]?.[0]?.colSpan).toBe(2);
    expect(s1.rows[0]?.[1]?.hiddenByMerge).toBe(true);
    expect(s1.rows[0]?.[2]?.value).toBe("内联文本");

    // Date serial 46022 = 2025-12-31, percentage 0.255 = 25.50%, formula cached value = 30
    expect(s1.rows[1]?.[0]?.type).toBe("date");
    expect(s1.rows[1]?.[0]?.value).toBe("2025-12-31");
    expect(s1.rows[1]?.[1]?.value).toBe("25.50%");
    expect(s1.rows[1]?.[2]?.value).toBe("30");
    expect(s1.rows[1]?.[2]?.formula).toBe("SUM(10,20)");

    // Boolean, error, custom numFmtId date (46023 = 2026-01-01)
    expect(s1.rows[2]?.[0]?.value).toBe("TRUE");
    expect(s1.rows[2]?.[1]?.value).toBe("#DIV/0!");
    expect(s1.rows[2]?.[2]?.value).toBe("2026-01-01");

    expect(wb.sheets[1]?.rows[0]?.[0]?.value).toBe("第二页");
  });

  it("truncates sheets past 5000 rows while preserving the true totalRows count", async () => {
    const total = XLSX_DEFAULT_MAX_ROWS + 125;
    const rowsXml: string[] = [];
    for (let r = 1; r <= total; r += 1) {
      rowsXml.push(`<row r="${r}"><c r="A${r}"><v>${r}</v></c></row>`);
    }
    const buf = await buildSampleXlsx({
      sheets: [
        {
          name: "大表",
          xml: `<?xml version="1.0" encoding="UTF-8"?>
            <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
              <sheetData>${rowsXml.join("")}</sheetData>
            </worksheet>`,
        },
      ],
    });

    const wb = await parseXlsxWorkbook(buf);
    const sheet = wb.sheets[0]!;
    expect(sheet.truncated).toBe(true);
    expect(sheet.displayedRows).toBe(XLSX_DEFAULT_MAX_ROWS);
    expect(sheet.rows).toHaveLength(XLSX_DEFAULT_MAX_ROWS);
    expect(sheet.totalRows).toBe(total);
    expect(sheet.rows[0]?.[0]?.value).toBe("1");
    expect(sheet.rows[XLSX_DEFAULT_MAX_ROWS - 1]?.[0]?.value).toBe(String(XLSX_DEFAULT_MAX_ROWS));
  });

  it("P2-1: caps sparse wide sheets to cell budget, trims trailing empties, truncates giant cells, guards NaN dates, and blocks XML zip bombs", async () => {
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>
      </styleSheet>`;

    // Sparse wide sheet: A1 + SR5000 (col 512, row 5000 -> 2.56M raw grid!) + out-of-range Excel date serial + huge 6000-char cell + trailing empty row
    const hugeText = "超长文本".repeat(1500);
    const wideXml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>${hugeText}</t></is></c>
            <c r="B1" s="1"><v>999999999999</v></c>
          </row>
          <row r="5000">
            <c r="SR5000"><v>7</v></c>
          </row>
          <row r="5001">
            <c r="A5001"/>
          </row>
        </sheetData>
      </worksheet>`;

    const buf = await buildSampleXlsx({
      stylesXml,
      sheets: [{ name: "稀疏宽表", xml: wideXml }],
    });
    const wb = await parseXlsxWorkbook(buf);
    const sheet = wb.sheets[0]!;

    // Total materialized cells must stay within XLSX_MAX_TOTAL_CELLS
    const renderedCells = sheet.rows.length * sheet.columnCount;
    expect(renderedCells).toBeLessThanOrEqual(XLSX_MAX_TOTAL_CELLS);
    expect(sheet.truncated).toBe(true);
    expect(sheet.totalRows).toBe(5000);

    // Giant cell truncated to <= XLSX_MAX_CELL_CHARS + suffix
    const a1 = sheet.rows[0]?.[0]!;
    expect(a1.value.length).toBeLessThanOrEqual(XLSX_MAX_CELL_CHARS + 16);
    expect(a1.value).toContain("已截断");

    // Out-of-range date serial falls back cleanly, NEVER "NaN-NaN-NaN"
    const b1 = sheet.rows[0]?.[1]!;
    expect(b1.value).not.toContain("NaN");
    expect(b1.value).toBe("999999999999");

    // XML decompression size limit rejects oversized XML entry
    const tinyLimitPromise = parseXlsxWorkbook(buf, { maxXmlBytes: 2048 });
    await expect(tinyLimitPromise).rejects.toThrow(/安全上限/);
  });
});
