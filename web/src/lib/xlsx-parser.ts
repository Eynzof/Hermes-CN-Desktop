// Clean-room OOXML (.xlsx / .xlsm) workbook parser powered by lazy-imported `jszip`.
//
// Parses workbook sheets, shared strings (plain and rich text runs), merged cell
// spans, number/date styles (built-in and custom formats across 1900 & 1904 date
// systems), and formula cached values without LibreOffice or heavy runtime deps.

export const XLSX_DEFAULT_MAX_ROWS = 5000;
export const XLSX_MAX_TOTAL_CELLS = 100_000;
export const XLSX_MAX_CELL_CHARS = 4000;
export const XLSX_MAX_XML_BYTES = 20 * 1024 * 1024;
const XLSX_MAX_COLUMNS = 512;

export interface ParsedXlsxCell {
  value: string;
  rawValue: string | number | boolean | null;
  type: "string" | "number" | "boolean" | "date" | "error" | "empty";
  formula?: string;
  truncated?: boolean;
  rowSpan?: number;
  colSpan?: number;
  hiddenByMerge?: boolean;
}

export interface ParsedXlsxMerge {
  ref: string;
  startRow: number;
  startCol: number;
  endRow: number;
  endCol: number;
}

export interface ParsedXlsxSheet {
  name: string;
  rows: ParsedXlsxCell[][];
  columnCount: number;
  totalColumns: number;
  totalRows: number;
  displayedRows: number;
  truncated: boolean;
  merges: ParsedXlsxMerge[];
}

export interface ParsedXlsxWorkbook {
  sheets: ParsedXlsxSheet[];
  date1904: boolean;
}

export interface ParseXlsxOptions {
  maxRows?: number;
  maxCells?: number;
  maxXmlBytes?: number;
  maxCellChars?: number;
}

interface ParsedStyles {
  cellXfNumFmtIds: number[];
  customNumFmts: Map<number, string>;
}

const BUILTIN_DATE_FMT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const BUILTIN_PERCENT_FMT_IDS = new Set([9, 10]);

/** Convert 0-based column index to Excel column label (0 -> A, 25 -> Z, 26 -> AA). */
export function columnIndexToLabel(index: number): string {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function parseCellAddress(ref: string): { row: number; col: number } | null {
  const match = /^([A-Za-z]+)(\d+)$/.exec(ref.trim());
  if (!match) return null;
  const letters = match[1]!.toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  const row = Number.parseInt(match[2]!, 10) - 1;
  if (!Number.isFinite(row) || row < 0 || col <= 0) return null;
  return { row, col: col - 1 };
}

function parseMergeRef(ref: string): ParsedXlsxMerge | null {
  const parts = ref.split(":");
  if (parts.length !== 2) return null;
  const start = parseCellAddress(parts[0]!);
  const end = parseCellAddress(parts[1]!);
  if (!start || !end) return null;
  return {
    ref,
    startRow: Math.min(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    endRow: Math.max(start.row, end.row),
    endCol: Math.max(start.col, end.col),
  };
}

function parseXmlDocument(xml: string): Document {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  const errNode = doc.getElementsByTagName("parsererror")[0];
  if (errNode) {
    throw new Error("工作簿 XML 结构损坏，无法解析。");
  }
  return doc;
}

function localChildren(parent: Element | Document, localName: string): Element[] {
  const out: Element[] = [];
  const children = parent.childNodes;
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    if (node && node.nodeType === 1) {
      const el = node as Element;
      const name = el.localName || el.tagName.split(":").pop();
      if (name === localName) out.push(el);
    }
  }
  return out;
}

function findFirstDescendant(parent: Element | Document, localName: string): Element | null {
  const all = parent.getElementsByTagName("*");
  for (let i = 0; i < all.length; i += 1) {
    const el = all[i]!;
    const name = el.localName || el.tagName.split(":").pop();
    if (name === localName) return el;
  }
  return null;
}

function findDescendants(parent: Element | Document, localName: string): Element[] {
  const out: Element[] = [];
  const all = parent.getElementsByTagName("*");
  for (let i = 0; i < all.length; i += 1) {
    const el = all[i]!;
    const name = el.localName || el.tagName.split(":").pop();
    if (name === localName) out.push(el);
  }
  return out;
}

function getAttrByLocalName(el: Element, localName: string): string | null {
  const direct = el.getAttribute(localName);
  if (direct !== null) return direct;
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i]!;
    const name = attr.localName || attr.name.split(":").pop();
    if (name === localName) return attr.value;
  }
  return null;
}

function extractTextFromRichContainer(container: Element): string {
  const tNodes = findDescendants(container, "t");
  if (tNodes.length === 0) return container.textContent ?? "";
  let text = "";
  for (const t of tNodes) {
    text += t.textContent ?? "";
  }
  return text;
}

function parseSharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  const doc = parseXmlDocument(xml);
  const sst = doc.documentElement;
  if (!sst) return [];
  return localChildren(sst, "si").map((si) => extractTextFromRichContainer(si));
}

function parseStyles(xml: string | null): ParsedStyles {
  const customNumFmts = new Map<number, string>();
  const cellXfNumFmtIds: number[] = [];
  if (!xml) return { cellXfNumFmtIds, customNumFmts };

  const doc = parseXmlDocument(xml);
  const numFmtsEl = findFirstDescendant(doc, "numFmts");
  if (numFmtsEl) {
    for (const fmt of localChildren(numFmtsEl, "numFmt")) {
      const id = Number.parseInt(fmt.getAttribute("numFmtId") ?? "", 10);
      const code = fmt.getAttribute("formatCode") ?? "";
      if (Number.isFinite(id) && code) customNumFmts.set(id, code);
    }
  }

  const cellXfsEl = findFirstDescendant(doc, "cellXfs");
  if (cellXfsEl) {
    for (const xf of localChildren(cellXfsEl, "xf")) {
      const numFmtId = Number.parseInt(xf.getAttribute("numFmtId") ?? "0", 10);
      cellXfNumFmtIds.push(Number.isFinite(numFmtId) ? numFmtId : 0);
    }
  }
  return { cellXfNumFmtIds, customNumFmts };
}

function stripFormatLiterals(code: string): string {
  // Remove quoted literals, escaped chars, and bracketed color/locale metadata.
  return code
    .split(";")[0]!
    .replace(/"[^"]*"/g, "")
    .replace(/\\./g, "")
    .replace(/\[[^\]]*\]/g, "");
}

function isDateFormat(numFmtId: number, customCode?: string): boolean {
  if (BUILTIN_DATE_FMT_IDS.has(numFmtId)) return true;
  if (!customCode) return false;
  const cleaned = stripFormatLiterals(customCode).toLowerCase();
  return /[ymdhs]/.test(cleaned) && !/[#0?]/.test(cleaned.replace(/s\.0+/g, "s"));
}

function isPercentFormat(numFmtId: number, customCode?: string): boolean {
  if (BUILTIN_PERCENT_FMT_IDS.has(numFmtId)) return true;
  if (!customCode) return false;
  return stripFormatLiterals(customCode).includes("%");
}

function formatExcelDate(serial: number, date1904: boolean, customCode?: string): string | null {
  if (!Number.isFinite(serial)) return null;
  const wholeDays = Math.floor(serial);
  const fraction = serial - wholeDays;
  let utcMs: number;
  if (date1904) {
    utcMs = Date.UTC(1904, 0, 1) + wholeDays * 86_400_000;
  } else {
    // Excel 1900 date system treats 1900-02-29 as day 60 (Lotus 1-2-3 quirk).
    const adjustedDays = wholeDays > 59 ? wholeDays - 1 : wholeDays;
    utcMs = Date.UTC(1899, 11, 31) + adjustedDays * 86_400_000;
  }
  const totalSeconds = Math.round(fraction * 86_400);
  const date = new Date(utcMs + totalSeconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");

  const hasTime =
    fraction > 1e-6 ||
    (customCode ? /[hs]/i.test(stripFormatLiterals(customCode)) : false);
  if (!hasTime) {
    return `${yyyy}-${mm}-${dd}`;
  }
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function truncateCellDisplay(text: string, maxChars: number): { value: string; truncated: boolean } {
  if (text.length <= maxChars) return { value: text, truncated: false };
  let end = maxChars;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return { value: `${text.slice(0, end)}…（已截断）`, truncated: true };
}

function formatNumberValue(
  num: number,
  numFmtId: number,
  styles: ParsedStyles,
  date1904: boolean,
): { value: string; type: "number" | "date" } {
  const customCode = styles.customNumFmts.get(numFmtId);
  if (isDateFormat(numFmtId, customCode)) {
    const formattedDate = formatExcelDate(num, date1904, customCode);
    if (formattedDate !== null) {
      return { value: formattedDate, type: "date" };
    }
    return { value: String(num), type: "number" };
  }
  if (isPercentFormat(numFmtId, customCode)) {
    const decimals = numFmtId === 9 ? 0 : customCode && /\.(0+)/.test(customCode)
      ? (customCode.match(/\.(0+)/)?.[1]?.length ?? 2)
      : 2;
    return { value: `${(num * 100).toFixed(decimals)}%`, type: "number" };
  }
  if (numFmtId === 3 || numFmtId === 4 || (customCode && /#,##0/.test(customCode))) {
    const decimals = numFmtId === 4 || (customCode && /\.00/.test(customCode)) ? 2 : 0;
    return {
      value: num.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }),
      type: "number",
    };
  }
  return { value: Number.isInteger(num) ? String(num) : String(Number(num.toPrecision(12))), type: "number" };
}

function normalizeZipTargetPath(target: string): string {
  const cleaned = target.trim().replace(/\\/g, "/");
  if (cleaned.startsWith("/")) return cleaned.slice(1);
  if (cleaned.startsWith("xl/")) return cleaned;
  return `xl/${cleaned.replace(/^\.\//, "")}`;
}

function createEmptyCell(): ParsedXlsxCell {
  return { value: "", rawValue: null, type: "empty" };
}

function parseWorksheet(
  name: string,
  xml: string,
  sharedStrings: string[],
  styles: ParsedStyles,
  date1904: boolean,
  maxRows: number,
  maxCells: number,
  maxCellChars: number,
): ParsedXlsxSheet {
  const doc = parseXmlDocument(xml);
  const sheetData = findFirstDescendant(doc, "sheetData");
  const rowElements = sheetData ? localChildren(sheetData, "row") : [];

  const merges: ParsedXlsxMerge[] = [];
  const mergeCellsEl = findFirstDescendant(doc, "mergeCells");
  if (mergeCellsEl) {
    for (const mc of localChildren(mergeCellsEl, "mergeCell")) {
      const ref = mc.getAttribute("ref");
      if (!ref) continue;
      const parsed = parseMergeRef(ref);
      if (parsed) merges.push(parsed);
    }
  }

  let maxNonEmptyRowIndex = -1;
  let maxNonEmptyColIndex = -1;
  const sparseRows = new Map<number, Map<number, ParsedXlsxCell>>();

  for (let i = 0; i < rowElements.length; i += 1) {
    const rowEl = rowElements[i]!;
    const rAttr = Number.parseInt(rowEl.getAttribute("r") ?? "", 10);
    const rowIndex = Number.isFinite(rAttr) && rAttr > 0 ? rAttr - 1 : i;
    const cellElements = localChildren(rowEl, "c");

    let rowHasContent = false;
    let nextImplicitCol = 0;
    for (const cellEl of cellElements) {
      const ref = cellEl.getAttribute("r");
      const parsedAddr = ref ? parseCellAddress(ref) : null;
      const colIndex = parsedAddr ? parsedAddr.col : nextImplicitCol;
      nextImplicitCol = colIndex + 1;
      if (colIndex < 0 || colIndex >= XLSX_MAX_COLUMNS) continue;

      const cellType = cellEl.getAttribute("t") ?? "";
      const fNode = localChildren(cellEl, "f")[0];
      const vNode = localChildren(cellEl, "v")[0];
      const isNode = localChildren(cellEl, "is")[0];
      const formula = fNode?.textContent?.trim() || undefined;
      const rawV = vNode?.textContent ?? "";

      const isEmptyRaw = !formula && rawV === "" && cellType !== "inlineStr";
      if (isEmptyRaw) continue;

      if (rowIndex >= maxRows) {
        rowHasContent = true;
        if (colIndex > maxNonEmptyColIndex) maxNonEmptyColIndex = colIndex;
        continue;
      }

      const styleIdx = Number.parseInt(cellEl.getAttribute("s") ?? "", 10);
      const numFmtId =
        Number.isFinite(styleIdx) && styleIdx >= 0
          ? (styles.cellXfNumFmtIds[styleIdx] ?? 0)
          : 0;

      let cell: ParsedXlsxCell;
      if (cellType === "s") {
        const ssIdx = Number.parseInt(rawV, 10);
        const text = Number.isFinite(ssIdx) ? (sharedStrings[ssIdx] ?? "") : "";
        cell = { value: text, rawValue: text, type: "string", ...(formula ? { formula } : {}) };
      } else if (cellType === "inlineStr") {
        const text = isNode ? extractTextFromRichContainer(isNode) : rawV;
        cell = { value: text, rawValue: text, type: "string", ...(formula ? { formula } : {}) };
      } else if (cellType === "b") {
        const boolVal = rawV.trim() === "1" || rawV.trim().toLowerCase() === "true";
        cell = {
          value: boolVal ? "TRUE" : "FALSE",
          rawValue: boolVal,
          type: "boolean",
          ...(formula ? { formula } : {}),
        };
      } else if (cellType === "e") {
        cell = { value: rawV, rawValue: rawV, type: "error", ...(formula ? { formula } : {}) };
      } else if (cellType === "str") {
        cell = { value: rawV, rawValue: rawV, type: "string", ...(formula ? { formula } : {}) };
      } else if (rawV !== "") {
        const num = Number(rawV);
        if (Number.isFinite(num)) {
          const formatted = formatNumberValue(num, numFmtId, styles, date1904);
          cell = {
            value: formatted.value,
            rawValue: num,
            type: formatted.type,
            ...(formula ? { formula } : {}),
          };
        } else {
          cell = { value: rawV, rawValue: rawV, type: "string", ...(formula ? { formula } : {}) };
        }
      } else {
        cell = { value: "", rawValue: null, type: "empty", ...(formula ? { formula } : {}) };
      }

      if (cell.value === "" && !cell.formula) continue;

      if (cell.value.length > maxCellChars) {
        const clipped = truncateCellDisplay(cell.value, maxCellChars);
        cell.value = clipped.value;
        cell.truncated = clipped.truncated;
      }

      rowHasContent = true;
      if (colIndex > maxNonEmptyColIndex) maxNonEmptyColIndex = colIndex;

      let rowMap = sparseRows.get(rowIndex);
      if (!rowMap) {
        rowMap = new Map<number, ParsedXlsxCell>();
        sparseRows.set(rowIndex, rowMap);
      }
      rowMap.set(colIndex, cell);
    }

    if (rowHasContent && rowIndex > maxNonEmptyRowIndex) {
      maxNonEmptyRowIndex = rowIndex;
    }
  }

  for (const merge of merges) {
    if (merge.startRow < maxRows && merge.endCol < XLSX_MAX_COLUMNS) {
      const hasMasterContent = sparseRows.get(merge.startRow)?.has(merge.startCol);
      if (hasMasterContent) {
        if (merge.endCol > maxNonEmptyColIndex) maxNonEmptyColIndex = merge.endCol;
        if (merge.endRow > maxNonEmptyRowIndex) maxNonEmptyRowIndex = merge.endRow;
      }
    }
  }

  const totalRows = Math.max(0, maxNonEmptyRowIndex + 1);
  const totalColumns = Math.max(0, maxNonEmptyColIndex + 1);
  let displayedRows = Math.min(totalRows, maxRows);
  let columnCount = totalColumns;
  let truncated = totalRows > maxRows;

  // Guard against sparse wide sheets exploding into millions of DOM <td> nodes.
  if (displayedRows > 0 && columnCount > 0 && displayedRows * columnCount > maxCells) {
    const allowedRows = Math.floor(maxCells / columnCount);
    if (allowedRows >= 1) {
      displayedRows = Math.min(displayedRows, allowedRows);
    } else {
      displayedRows = 1;
      columnCount = Math.max(1, Math.min(columnCount, maxCells));
    }
    truncated = true;
  }

  const rows: ParsedXlsxCell[][] = Array.from({ length: displayedRows }, (_, rIdx) => {
    const rowMap = sparseRows.get(rIdx);
    return Array.from({ length: columnCount }, (_, cIdx) => {
      return rowMap?.get(cIdx) ?? createEmptyCell();
    });
  });

  // Apply merged cell spans within the displayed window.
  for (const merge of merges) {
    if (merge.startRow >= displayedRows || merge.startCol >= columnCount) continue;
    const endRow = Math.min(merge.endRow, displayedRows - 1);
    const endCol = Math.min(merge.endCol, columnCount - 1);
    const master = rows[merge.startRow]?.[merge.startCol];
    if (!master) continue;
    const rowSpan = endRow - merge.startRow + 1;
    const colSpan = endCol - merge.startCol + 1;
    if (rowSpan > 1) master.rowSpan = rowSpan;
    if (colSpan > 1) master.colSpan = colSpan;
    for (let r = merge.startRow; r <= endRow; r += 1) {
      for (let c = merge.startCol; c <= endCol; c += 1) {
        if (r === merge.startRow && c === merge.startCol) continue;
        const covered = rows[r]?.[c];
        if (covered) covered.hiddenByMerge = true;
      }
    }
  }

  return {
    name,
    rows,
    columnCount,
    totalColumns,
    totalRows,
    displayedRows,
    truncated,
    merges,
  };
}

interface ZipEntryLike {
  name: string;
  _data?: { uncompressedSize?: number };
  async(type: "uint8array"): Promise<Uint8Array>;
  internalStream?(type: "uint8array"): {
    on(event: "data", cb: (chunk: Uint8Array) => void): void;
    on(event: "error", cb: (err: Error) => void): void;
    on(event: "end", cb: () => void): void;
    pause(): void;
    resume(): void;
  };
}

async function readZipXmlWithLimit(
  entry: ZipEntryLike,
  label: string,
  maxBytes: number,
): Promise<string> {
  const hintedSize = entry._data?.uncompressedSize;
  if (typeof hintedSize === "number" && hintedSize > maxBytes) {
    throw new Error(`工作簿内部 XML（${label}）解压体积超过安全上限，已中止解析。`);
  }

  const bytes =
    typeof entry.internalStream === "function"
      ? await new Promise<Uint8Array>((resolve, reject) => {
          const stream = entry.internalStream!("uint8array");
          const chunks: Uint8Array[] = [];
          let total = 0;
          let failed = false;
          stream.on("data", (chunk) => {
            if (failed) return;
            total += chunk.byteLength;
            if (total > maxBytes) {
              failed = true;
              stream.pause();
              reject(new Error(`工作簿内部 XML（${label}）解压体积超过安全上限，已中止解析。`));
              return;
            }
            chunks.push(chunk);
          });
          stream.on("error", (err) => {
            if (!failed) {
              failed = true;
              reject(err);
            }
          });
          stream.on("end", () => {
            if (failed) return;
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const c of chunks) {
              merged.set(c, offset);
              offset += c.byteLength;
            }
            resolve(merged);
          });
          stream.resume();
        })
      : await entry.async("uint8array");

  if (bytes.byteLength > maxBytes) {
    throw new Error(`工作簿内部 XML（${label}）解压体积超过安全上限，已中止解析。`);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Parse an OOXML `.xlsx` / `.xlsm` workbook buffer into structured sheets.
 * Dynamically imports `jszip` so spreadsheet support stays out of the main bundle.
 */
export async function parseXlsxWorkbook(
  data: ArrayBuffer | Uint8Array,
  options?: ParseXlsxOptions,
): Promise<ParsedXlsxWorkbook> {
  const maxRows = Math.max(1, options?.maxRows ?? XLSX_DEFAULT_MAX_ROWS);
  const maxCells = Math.max(1, options?.maxCells ?? XLSX_MAX_TOTAL_CELLS);
  const maxXmlBytes = Math.max(1024, options?.maxXmlBytes ?? XLSX_MAX_XML_BYTES);
  const maxCellChars = Math.max(16, options?.maxCellChars ?? XLSX_MAX_CELL_CHARS);
  const JSZipModule = await import("jszip");
  const JSZip = JSZipModule.default ?? JSZipModule;

  let zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new Error("无法解压工作簿，请确认文件是有效的 .xlsx / .xlsm 格式。");
  }

  const workbookEntry = zip.file("xl/workbook.xml") as ZipEntryLike | null;
  if (!workbookEntry) {
    throw new Error("未在文件中找到 xl/workbook.xml，暂不支持旧版二进制 .xls 或加密工作簿。");
  }

  const workbookXml = await readZipXmlWithLimit(workbookEntry, "xl/workbook.xml", maxXmlBytes);
  const workbookDoc = parseXmlDocument(workbookXml);
  const workbookPr = findFirstDescendant(workbookDoc, "workbookPr");
  const date1904 =
    workbookPr?.getAttribute("date1904") === "1" ||
    workbookPr?.getAttribute("date1904")?.toLowerCase() === "true";

  const relsEntry = zip.file("xl/_rels/workbook.xml.rels") as ZipEntryLike | null;
  const relMap = new Map<string, string>();
  if (relsEntry) {
    const relsDoc = parseXmlDocument(
      await readZipXmlWithLimit(relsEntry, "xl/_rels/workbook.xml.rels", maxXmlBytes),
    );
    for (const rel of findDescendants(relsDoc, "Relationship")) {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target");
      if (id && target) relMap.set(id, normalizeZipTargetPath(target));
    }
  }

  const sharedStringsEntry = zip.file("xl/sharedStrings.xml") as ZipEntryLike | null;
  const sharedStrings = parseSharedStrings(
    sharedStringsEntry
      ? await readZipXmlWithLimit(sharedStringsEntry, "xl/sharedStrings.xml", maxXmlBytes)
      : null,
  );

  const stylesEntry = zip.file("xl/styles.xml") as ZipEntryLike | null;
  const styles = parseStyles(
    stylesEntry ? await readZipXmlWithLimit(stylesEntry, "xl/styles.xml", maxXmlBytes) : null,
  );

  const sheetNodes = findDescendants(workbookDoc, "sheet");
  const sheets: ParsedXlsxSheet[] = [];

  for (let idx = 0; idx < sheetNodes.length; idx += 1) {
    const node = sheetNodes[idx]!;
    const name = node.getAttribute("name")?.trim() || `Sheet${idx + 1}`;
    const relId = getAttrByLocalName(node, "id");
    const targetPath =
      (relId ? relMap.get(relId) : undefined) ?? `xl/worksheets/sheet${idx + 1}.xml`;
    const sheetFile = zip.file(targetPath) as ZipEntryLike | null;
    if (!sheetFile) continue;
    const sheetXml = await readZipXmlWithLimit(sheetFile, targetPath, maxXmlBytes);
    sheets.push(
      parseWorksheet(name, sheetXml, sharedStrings, styles, date1904, maxRows, maxCells, maxCellChars),
    );
  }

  if (sheets.length === 0) {
    throw new Error("工作簿中未找到可预览的工作表。");
  }

  return { sheets, date1904 };
}
