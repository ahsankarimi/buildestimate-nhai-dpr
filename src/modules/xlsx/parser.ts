import type sax from "sax";
import {
  openValidatedZipArchive,
  runXlsxPreflightFromIndex,
  streamEntryWithSax,
  type ZipEntryIndex,
} from "./preflight";
import {
  KNOWN_EXCEL_ERROR_LITERALS,
  XlsxParseError,
  type ParsedXlsxCell,
  type ParsedXlsxHiddenColRange,
  type ParsedXlsxRow,
  type ParsedXlsxWorkbook,
  type ParsedXlsxWorksheet,
  type PreflightWorksheetInfo,
  type XlsxCachedValueState,
  type XlsxCellValueType,
  type XlsxNumberCategory,
} from "./types";

function getAttr(
  attrs: Record<string, string | sax.QualifiedAttribute>,
  key: string
): string | undefined {
  const val = attrs[key];
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && "value" in val) return val.value;
  return undefined;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx;
}

function parseCellAddress(address: string): {
  rowNumber: number;
  colIndex: number;
  colLetter: string;
} {
  const m = address.match(/^([A-Z]+)(\d+)$/i);
  if (!m) {
    throw new XlsxParseError(
      `Invalid cell address '${address}'.`,
      "MALFORMED_XLSX"
    );
  }
  const colLetter = m[1].toUpperCase();
  const rowNumber = Number(m[2]);
  return {
    rowNumber,
    colIndex: colLettersToIndex(colLetter),
    colLetter,
  };
}

/** Built-in OOXML number format IDs for date/time, percentage, and currency detection. */
function classifyNumberFormat(
  numFmtId: number | null,
  formatCode: string | null
): XlsxNumberCategory {
  if (numFmtId !== null) {
    if (
      (numFmtId >= 14 && numFmtId <= 22) ||
      (numFmtId >= 45 && numFmtId <= 47)
    ) {
      return "DATE";
    }
    if (numFmtId === 9 || numFmtId === 10) {
      return "PERCENTAGE";
    }
    if (
      numFmtId === 5 ||
      numFmtId === 6 ||
      numFmtId === 7 ||
      numFmtId === 8 ||
      (numFmtId >= 37 && numFmtId <= 44)
    ) {
      return "CURRENCY";
    }
  }

  if (formatCode) {
    const cleaned = formatCode.replace(/\[[^\]]*\]/g, "").replace(/"[^"]*"/g, "");
    if (/%/.test(cleaned)) return "PERCENTAGE";
    if (/[₹$€£¥]|inr|rs\.?/i.test(formatCode)) return "CURRENCY";
    if (/[ymdhis]/i.test(cleaned) && !/[#0?]/.test(cleaned)) return "DATE";
    if (/[yy|yyyy|mm|dd]/i.test(cleaned) && /[-/]/.test(cleaned)) return "DATE";
  }

  return numFmtId !== null && numFmtId > 0 ? "NUMBER" : "GENERAL";
}

function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) {
    return null;
  }
  // Excel 1900 date system (accounting for 1900 leap-year bug at serial 60)
  const adjusted = serial >= 60 ? serial - 1 : serial;
  const epochMs = Date.UTC(1899, 11, 31) + Math.round(adjusted * 86_400_000);
  return new Date(epochMs).toISOString().slice(0, 10);
}

interface ParsedStyleTable {
  cellXfNumFmtIds: number[];
  customFormats: Map<number, string>;
}

async function parseSharedStrings(index: ZipEntryIndex): Promise<string[]> {
  const entry = index.entries.get("xl/sharedStrings.xml");
  if (!entry) return [];

  const strings: string[] = [];
  let inSi = false;
  let inT = false;
  let inRPh = false;
  let current = "";

  await streamEntryWithSax(index.zipFile, entry, {
    onOpenTag: (tag) => {
      if (tag.name === "si") {
        inSi = true;
        current = "";
      } else if (inSi && tag.name === "rPh") {
        inRPh = true;
      } else if (inSi && !inRPh && tag.name === "t") {
        inT = true;
      }
    },
    onText: (text) => {
      if (inSi && inT && !inRPh) {
        current += text;
      }
    },
    onCloseTag: (tagName) => {
      if (tagName === "t") {
        inT = false;
      } else if (tagName === "rPh") {
        inRPh = false;
      } else if (tagName === "si") {
        strings.push(current);
        inSi = false;
      }
    },
  });

  return strings;
}

async function parseStyles(index: ZipEntryIndex): Promise<ParsedStyleTable> {
  const entry = index.entries.get("xl/styles.xml");
  if (!entry) {
    return { cellXfNumFmtIds: [], customFormats: new Map() };
  }

  const customFormats = new Map<number, string>();
  const cellXfNumFmtIds: number[] = [];
  let inCellXfs = false;

  await streamEntryWithSax(index.zipFile, entry, {
    onOpenTag: (tag) => {
      if (tag.name === "numFmt") {
        const idStr = getAttr(tag.attributes, "numFmtId");
        const code = getAttr(tag.attributes, "formatCode");
        if (idStr && code !== undefined) {
          const id = Number(idStr);
          if (Number.isInteger(id)) customFormats.set(id, code);
        }
      } else if (tag.name === "cellXfs") {
        inCellXfs = true;
      } else if (inCellXfs && tag.name === "xf") {
        const fmtIdStr = getAttr(tag.attributes, "numFmtId");
        cellXfNumFmtIds.push(fmtIdStr ? Number(fmtIdStr) : 0);
      }
    },
    onCloseTag: (tagName) => {
      if (tagName === "cellXfs") {
        inCellXfs = false;
      }
    },
  });

  return { cellXfNumFmtIds, customFormats };
}

async function parseWorksheet(
  index: ZipEntryIndex,
  sheetInfo: PreflightWorksheetInfo,
  sharedStrings: string[],
  styles: ParsedStyleTable
): Promise<ParsedXlsxWorksheet> {
  const entry = index.entries.get(sheetInfo.targetXmlPath);
  if (!entry) {
    throw new XlsxParseError(
      `Worksheet XML '${sheetInfo.targetXmlPath}' missing for '${sheetInfo.sheetName}'.`,
      "MALFORMED_XLSX"
    );
  }

  const rows: ParsedXlsxRow[] = [];
  const mergedRanges: string[] = [];
  const hiddenRowIndices: number[] = [];
  const hiddenColRanges: ParsedXlsxHiddenColRange[] = [];
  const errorSummary: Record<string, number> = {};

  let maxColIndex = 0;
  let formulaCount = 0;
  let formulasWithCachedValue = 0;
  let formulasWithEmptyCachedElement = 0;
  let formulasWithoutCachedElement = 0;
  let formulaErrorCount = 0;
  let nonFormulaErrorCount = 0;
  let unknownErrorCount = 0;
  let hiddenColCount = 0;

  let currentRowNumber = 0;
  let currentRowHidden = false;
  let currentRowCells: ParsedXlsxCell[] = [];
  let inRow = false;

  let inCell = false;
  let cellAddress = "";
  let cellTypeAttr: string | undefined;
  let cellStyleIdx: number | null = null;
  let hasFormula = false;
  let inFormula = false;
  let formulaText = "";
  let hasVElement = false;
  let inV = false;
  let vText = "";
  let inInlineStr = false;
  let inInlineT = false;
  let inlineStrText = "";

  await streamEntryWithSax(index.zipFile, entry, {
    onOpenTag: (tag) => {
      switch (tag.name) {
        case "col": {
          const hidden = getAttr(tag.attributes, "hidden");
          if (hidden === "1" || hidden === "true") {
            const minStr = getAttr(tag.attributes, "min");
            const maxStr = getAttr(tag.attributes, "max");
            const min = minStr ? Number(minStr) : 1;
            const max = maxStr ? Number(maxStr) : min;
            if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) {
              throw new XlsxParseError(
                `Invalid hidden <col> range min='${minStr}' max='${maxStr}' in '${sheetInfo.sheetName}'.`,
                "MALFORMED_XLSX"
              );
            }
            const count = max - min + 1;
            hiddenColCount += count;
            hiddenColRanges.push({ min, max, count });
          }
          break;
        }
        case "mergeCell": {
          const ref = getAttr(tag.attributes, "ref");
          if (ref) mergedRanges.push(ref);
          break;
        }
        case "row": {
          const rAttr = getAttr(tag.attributes, "r");
          const hidden = getAttr(tag.attributes, "hidden");
          currentRowNumber = rAttr ? Number(rAttr) : rows.length + 1;
          currentRowHidden = hidden === "1" || hidden === "true";
          currentRowCells = [];
          inRow = true;
          if (currentRowHidden) {
            hiddenRowIndices.push(currentRowNumber);
          }
          break;
        }
        case "c": {
          if (!inRow) break;
          inCell = true;
          cellAddress = getAttr(tag.attributes, "r") ?? "";
          cellTypeAttr = getAttr(tag.attributes, "t");
          const sAttr = getAttr(tag.attributes, "s");
          cellStyleIdx = sAttr !== undefined ? Number(sAttr) : null;
          hasFormula = false;
          inFormula = false;
          formulaText = "";
          hasVElement = false;
          inV = false;
          vText = "";
          inInlineStr = false;
          inInlineT = false;
          inlineStrText = "";
          break;
        }
        case "f": {
          if (inCell) {
            hasFormula = true;
            inFormula = true;
          }
          break;
        }
        case "v": {
          if (inCell) {
            hasVElement = true;
            inV = true;
          }
          break;
        }
        case "is": {
          if (inCell) {
            inInlineStr = true;
          }
          break;
        }
        case "t": {
          if (inCell && inInlineStr) {
            inInlineT = true;
          }
          break;
        }
      }
    },
    onText: (text) => {
      if (inFormula) {
        formulaText += text;
      } else if (inV) {
        vText += text;
      } else if (inInlineStr && inInlineT) {
        inlineStrText += text;
      }
    },
    onCloseTag: (tagName) => {
      switch (tagName) {
        case "f":
          inFormula = false;
          break;
        case "v":
          inV = false;
          break;
        case "t":
          inInlineT = false;
          break;
        case "is":
          inInlineStr = false;
          break;
        case "c": {
          if (!inCell) break;
          inCell = false;

          const { rowNumber, colIndex, colLetter } = cellAddress
            ? parseCellAddress(cellAddress)
            : {
                rowNumber: currentRowNumber,
                colIndex: currentRowCells.length + 1,
                colLetter: "",
              };

          if (colIndex > maxColIndex) maxColIndex = colIndex;

          const numFmtId =
            cellStyleIdx !== null &&
            cellStyleIdx >= 0 &&
            cellStyleIdx < styles.cellXfNumFmtIds.length
              ? styles.cellXfNumFmtIds[cellStyleIdx]
              : null;
          const numFmt =
            numFmtId !== null ? (styles.customFormats.get(numFmtId) ?? null) : null;
          const numberCategory = classifyNumberFormat(numFmtId, numFmt);

          let valueType: XlsxCellValueType = "BLANK";
          let rawValue: string | number | boolean | null = null;
          let formattedText: string | null = null;
          let cachedValue: string | number | boolean | null = null;
          let cachedValueState: XlsxCachedValueState = "NOT_APPLICABLE";
          let errorLiteral: string | null = null;
          let isFormulaError = false;
          let isUnknownError = false;
          let sharedStringIndex: number | null = null;

          const trimmedV = vText.trim();
          const isKnownErr = KNOWN_EXCEL_ERROR_LITERALS.has(trimmedV);

          if (hasFormula) {
            formulaCount += 1;
            valueType = "FORMULA";

            if (!hasVElement) {
              formulasWithoutCachedElement += 1;
              cachedValueState = "MISSING_ELEMENT";
              cachedValue = null;
            } else if (vText.length === 0) {
              formulasWithEmptyCachedElement += 1;
              cachedValueState = "EMPTY_ELEMENT";
              cachedValue = null;
            } else {
              formulasWithCachedValue += 1;
              cachedValueState = "PRESENT";
              if (cellTypeAttr === "e" || isKnownErr) {
                isFormulaError = true;
                formulaErrorCount += 1;
                if (isKnownErr) {
                  errorLiteral = trimmedV;
                  errorSummary[trimmedV] = (errorSummary[trimmedV] ?? 0) + 1;
                } else {
                  isUnknownError = true;
                  unknownErrorCount += 1;
                  errorLiteral = "UNKNOWN_ERROR";
                }
                cachedValue = trimmedV || null;
                formattedText = trimmedV || null;
              } else if (cellTypeAttr === "b") {
                cachedValue = trimmedV === "1" || trimmedV.toLowerCase() === "true";
                formattedText = String(cachedValue);
              } else if (cellTypeAttr === "str" || cellTypeAttr === "d") {
                cachedValue = vText;
                formattedText = vText;
              } else if (cellTypeAttr === "s") {
                const idx = Number(trimmedV);
                sharedStringIndex = idx;
                cachedValue = sharedStrings[idx] ?? vText;
                formattedText = String(cachedValue);
              } else {
                const num = Number(trimmedV);
                cachedValue = Number.isFinite(num) ? num : vText;
                if (typeof cachedValue === "number" && numberCategory === "DATE") {
                  formattedText = excelSerialToIsoDate(cachedValue) ?? String(cachedValue);
                } else {
                  formattedText = String(cachedValue);
                }
              }
            }
            rawValue = cachedValue;
          } else if (cellTypeAttr === "e" || isKnownErr) {
            valueType = "ERROR";
            nonFormulaErrorCount += 1;
            if (isKnownErr) {
              errorLiteral = trimmedV;
              errorSummary[trimmedV] = (errorSummary[trimmedV] ?? 0) + 1;
            } else {
              isUnknownError = true;
              unknownErrorCount += 1;
              errorLiteral = "UNKNOWN_ERROR";
            }
            rawValue = trimmedV || null;
            formattedText = trimmedV || null;
          } else if (cellTypeAttr === "s") {
            valueType = "STRING";
            const idx = Number(trimmedV);
            sharedStringIndex = idx;
            const resolved = sharedStrings[idx] ?? "";
            rawValue = resolved;
            formattedText = resolved;
          } else if (cellTypeAttr === "inlineStr") {
            valueType = "STRING";
            rawValue = inlineStrText;
            formattedText = inlineStrText;
          } else if (cellTypeAttr === "b") {
            valueType = "BOOLEAN";
            rawValue = trimmedV === "1" || trimmedV.toLowerCase() === "true";
            formattedText = String(rawValue);
          } else if (cellTypeAttr === "d") {
            valueType = "DATE";
            rawValue = vText;
            formattedText = vText;
          } else if (hasVElement && vText.length > 0) {
            const num = Number(trimmedV);
            if (Number.isFinite(num)) {
              rawValue = num;
              if (numberCategory === "DATE") {
                valueType = "DATE";
                formattedText = excelSerialToIsoDate(num) ?? trimmedV;
              } else {
                valueType = "NUMBER";
                formattedText = trimmedV;
              }
            } else {
              valueType = "STRING";
              rawValue = vText;
              formattedText = vText;
            }
          }

          currentRowCells.push({
            address: cellAddress,
            rowNumber,
            colIndex,
            colLetter,
            valueType,
            numberCategory,
            rawValue,
            formattedText,
            numFmt,
            numFmtId,
            formula: hasFormula ? formulaText : null,
            cachedValue,
            cachedValueState,
            errorLiteral,
            isFormulaError,
            isUnknownError,
            sharedStringIndex,
            isMergedAnchor: false,
            mergeRange: null,
          });
          break;
        }
        case "row": {
          if (!inRow) break;
          inRow = false;
          if (currentRowCells.length > 0 || currentRowHidden) {
            rows.push({
              rowNumber: currentRowNumber,
              isHidden: currentRowHidden,
              hasFormula: currentRowCells.some((c) => c.valueType === "FORMULA"),
              hasError: currentRowCells.some(
                (c) => c.isFormulaError || c.valueType === "ERROR"
              ),
              hasEmptyCachedFormula: currentRowCells.some(
                (c) =>
                  c.valueType === "FORMULA" &&
                  (c.cachedValueState === "EMPTY_ELEMENT" ||
                    c.cachedValueState === "MISSING_ELEMENT")
              ),
              cells: currentRowCells,
            });
          }
          break;
        }
      }
    },
  });

  // Annotate merged anchor cells without mutating cell values
  if (mergedRanges.length > 0) {
    const anchorToRange = new Map<string, string>();
    for (const range of mergedRanges) {
      const anchor = range.split(":")[0]?.trim();
      if (anchor) anchorToRange.set(anchor, range);
    }
    for (const row of rows) {
      for (const cell of row.cells) {
        const range = anchorToRange.get(cell.address);
        if (range) {
          cell.isMergedAnchor = true;
          cell.mergeRange = range;
        }
      }
    }
  }

  const hasIssues =
    formulaErrorCount > 0 ||
    nonFormulaErrorCount > 0 ||
    unknownErrorCount > 0 ||
    formulasWithEmptyCachedElement > 0 ||
    formulasWithoutCachedElement > 0;

  const extractionStatus =
    rows.length === 0
      ? ("EMPTY" as const)
      : hasIssues
        ? ("NEEDS_REVIEW" as const)
        : ("PARSED" as const);

  return {
    sheetIndex: sheetInfo.sheetIndex,
    sheetName: sheetInfo.sheetName,
    visibilityState: sheetInfo.visibilityState,
    targetXmlPath: sheetInfo.targetXmlPath,
    rowCount: rows.length,
    colCount: maxColIndex,
    formulaCount,
    formulasWithCachedValue,
    formulasWithEmptyCachedElement,
    formulasWithoutCachedElement,
    formulaErrorCount,
    nonFormulaErrorCount,
    unknownErrorCount,
    errorSummary,
    mergedRanges,
    hiddenRowIndices,
    hiddenColRanges,
    hiddenRowCount: hiddenRowIndices.length,
    hiddenColCount,
    extractionStatus,
    rows,
  };
}

/**
 * Streams and parses an XLSX workbook with strict ZIP/XML pre-flight checks,
 * preserving exact formula, cached-value state, error, visibility, and merge metadata.
 */
export async function parseXlsxWorkbookStreaming(
  filePath: string,
  options?: {
    onWorksheet?: (worksheet: ParsedXlsxWorksheet) => Promise<void> | void;
    collectRowsInMemory?: boolean;
  }
): Promise<ParsedXlsxWorkbook> {
  const { fileSizeBytes, index } = await openValidatedZipArchive(filePath);
  try {
    const preflight = await runXlsxPreflightFromIndex(fileSizeBytes, index);
    const sharedStrings = await parseSharedStrings(index);
    const styles = await parseStyles(index);

    const collectRows = options?.collectRowsInMemory ?? true;
    const worksheets: ParsedXlsxWorksheet[] = [];

    let totalFormulas = 0;
    let totalFormulasWithCachedValue = 0;
    let totalFormulasWithEmptyCachedElement = 0;
    let totalFormulasWithoutCachedElement = 0;
    let totalFormulaErrorCells = 0;
    let totalNonFormulaErrorCells = 0;
    let totalUnknownErrorCells = 0;
    let totalMergedRanges = 0;
    let totalHiddenRows = 0;
    let totalHiddenCols = 0;

    for (const sheetInfo of preflight.worksheets) {
      const ws = await parseWorksheet(index, sheetInfo, sharedStrings, styles);

      totalFormulas += ws.formulaCount;
      totalFormulasWithCachedValue += ws.formulasWithCachedValue;
      totalFormulasWithEmptyCachedElement += ws.formulasWithEmptyCachedElement;
      totalFormulasWithoutCachedElement += ws.formulasWithoutCachedElement;
      totalFormulaErrorCells += ws.formulaErrorCount;
      totalNonFormulaErrorCells += ws.nonFormulaErrorCount;
      totalUnknownErrorCells += ws.unknownErrorCount;
      totalMergedRanges += ws.mergedRanges.length;
      totalHiddenRows += ws.hiddenRowCount;
      totalHiddenCols += ws.hiddenColCount;

      if (options?.onWorksheet) {
        await options.onWorksheet(ws);
      }
      if (collectRows) {
        worksheets.push(ws);
      } else {
        worksheets.push({ ...ws, rows: [] });
      }
    }

    return {
      preflight,
      sharedStringsCount: sharedStrings.length,
      totalFormulas,
      totalFormulasWithCachedValue,
      totalFormulasWithEmptyCachedElement,
      totalFormulasWithoutCachedElement,
      totalErrorCells: totalFormulaErrorCells + totalNonFormulaErrorCells,
      totalFormulaErrorCells,
      totalNonFormulaErrorCells,
      totalUnknownErrorCells,
      totalMergedRanges,
      totalHiddenRows,
      totalHiddenCols,
      unsupportedFeatures: preflight.unsupportedFeatures,
      worksheets,
    };
  } finally {
    index.zipFile.close();
  }
}
