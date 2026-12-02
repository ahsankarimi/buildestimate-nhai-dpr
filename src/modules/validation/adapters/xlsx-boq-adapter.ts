import { and, asc, eq, gt } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { xlsxSheetRows, xlsxWorkbooks, xlsxWorksheets } from "@/db/schema/xlsx";
import type { ExtractedBoqValidationRow } from "@/modules/validation/types";

const XLSX_BOQ_BATCH_SIZE = 250;
const XLSX_BOQ_MAX_ROWS_PER_SHEET = 2000;

interface ParsedXlsxCell {
  address?: string;
  rowNumber?: number;
  colIndex?: number;
  colLetter?: string;
  valueType?: string;
  rawValue?: unknown;
  formattedText?: string | null;
  formula?: string | null;
  cachedValue?: unknown;
  cachedValueState?: string | null;
  isFormulaError?: boolean;
}

interface DetectedBoqColumns {
  srNoCol: string | null;
  qtyCol: string | null;
  unitCol: string | null;
  rateUnitCol: string | null;
  refCol: string | null;
  descCol: string;
  rateCol: string | null;
  amountCol: string;
}

function indexToColLetter(colIndex: number): string {
  let index = colIndex;
  let letter = "";
  while (index >= 0) {
    letter = String.fromCharCode((index % 26) + 65) + letter;
    index = Math.floor(index / 26) - 1;
  }
  return letter;
}

function colLetterToIndex(colLetter: string): number {
  let index = 0;
  for (let i = 0; i < colLetter.length; i++) {
    index = index * 26 + (colLetter.charCodeAt(i) - 64);
  }
  return index - 1;
}

function resolveCellColLetter(cell: ParsedXlsxCell): string | null {
  if (typeof cell.colLetter === "string" && cell.colLetter.trim().length > 0) {
    return cell.colLetter.trim().toUpperCase();
  }
  if (typeof cell.address === "string") {
    const match = cell.address.trim().match(/^([A-Za-z]+)\d+$/);
    if (match) {
      return match[1].toUpperCase();
    }
  }
  if (typeof cell.colIndex === "number" && Number.isInteger(cell.colIndex) && cell.colIndex >= 0) {
    return indexToColLetter(cell.colIndex);
  }
  return null;
}

function readCellText(cell: ParsedXlsxCell | undefined): string | null {
  if (!cell) {
    return null;
  }
  if (typeof cell.formattedText === "string" && cell.formattedText.trim().length > 0) {
    return cell.formattedText.trim();
  }
  if (cell.cachedValue !== undefined && cell.cachedValue !== null) {
    const s = String(cell.cachedValue).trim();
    if (s.length > 0) {
      return s;
    }
  }
  if (cell.rawValue !== undefined && cell.rawValue !== null) {
    const s = String(cell.rawValue).trim();
    if (s.length > 0) {
      return s;
    }
  }
  return null;
}

function readCellNumericValue(cell: ParsedXlsxCell | undefined): number | null {
  if (!cell || cell.isFormulaError) {
    return null;
  }
  if (typeof cell.cachedValue === "number") {
    return Number.isFinite(cell.cachedValue) ? cell.cachedValue : null;
  }
  if (typeof cell.rawValue === "number") {
    return Number.isFinite(cell.rawValue) ? cell.rawValue : null;
  }
  const text = readCellText(cell);
  if (!text) {
    return null;
  }
  const cleaned = text
    .replace(/,/g, "")
    .replace(/\/-\s*$/g, "")
    .replace(/₹|rs\.?|inr/gi, "")
    .trim();
  if (!/^[-+]?\d+(\.\d+)?$/.test(cleaned)) {
    return null;
  }
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function extractRawAndNumeric(cell: ParsedXlsxCell | undefined): {
  raw: string | null;
  numeric: number | null;
  hasAnyContent: boolean;
  isError: boolean;
} {
  if (!cell) {
    return { raw: null, numeric: null, hasAnyContent: false, isError: false };
  }
  if (cell.isFormulaError) {
    const errText = readCellText(cell) ?? "#FORMULA_ERROR!";
    return {
      raw: errText,
      numeric: null,
      hasAnyContent: true,
      isError: true,
    };
  }
  const rawText = readCellText(cell);
  const numeric = readCellNumericValue(cell);
  const raw = rawText ?? (numeric !== null ? String(numeric) : null);
  const hasAnyContent = raw !== null || (typeof cell.formula === "string" && cell.formula.trim().length > 0);
  return {
    raw,
    numeric,
    hasAnyContent,
    isError: false,
  };
}

/**
 * Returns true for visible abstract BOQ sheets (`Abs-*` / `ABS *`) and excludes
 * `RECAP` summary sheets or non-BOQ geometry sheets (`HCR`, `VCR`, etc.).
 */
export function isAbstractBoqSheetName(sheetName: string): boolean {
  const trimmed = sheetName.trim();
  if (!trimmed || /recap/i.test(trimmed)) {
    return false;
  }
  return /^abs(?:tract)?[\s\-_.:]/i.test(trimmed);
}

function detectHeaderColumns(cellsByCol: Map<string, ParsedXlsxCell>): DetectedBoqColumns | null {
  let srNoCol: string | null = null;
  let qtyCol: string | null = null;
  let unitCol: string | null = null;
  let rateUnitCol: string | null = null;
  let refCol: string | null = null;
  let descCol: string | null = null;
  let rateCol: string | null = null;
  let amountCol: string | null = null;

  for (const [col, cell] of cellsByCol.entries()) {
    const text = (readCellText(cell) ?? "").replace(/\s+/g, " ").trim();
    if (!text) {
      continue;
    }
    if (!srNoCol && /^(?:sr\.?\s*no\.?|s\.?\s*no\.?|item\s*no\.?)$/i.test(text)) {
      srNoCol = col;
    } else if (!qtyCol && /^(?:qty\.?|quantity)$/i.test(text)) {
      qtyCol = col;
    } else if (/^unit\.?$/i.test(text)) {
      if (!unitCol) {
        unitCol = col;
      } else if (!rateUnitCol) {
        rateUnitCol = col;
      }
    } else if (!refCol && /^(?:ref(?:erence)?\.?|morth\s*ref\.?|sor\s*ref\.?)$/i.test(text)) {
      refCol = col;
    } else if (!descCol && /\bdescription\b/i.test(text)) {
      descCol = col;
    } else if (!rateCol && /^rate(?:\s*\(.*\))?$/i.test(text)) {
      rateCol = col;
    } else if (!amountCol && /^amount(?:\s*\(.*\))?$/i.test(text)) {
      amountCol = col;
    }
  }

  if (!descCol || !amountCol || (!qtyCol && !rateCol)) {
    return null;
  }

  return {
    srNoCol,
    qtyCol,
    unitCol,
    rateUnitCol,
    refCol,
    descCol,
    rateCol,
    amountCol,
  };
}

function isColumnNumberingSubHeaderRow(
  cellsByCol: Map<string, ParsedXlsxCell>,
  desc: string
): boolean {
  const descTrimmed = desc.trim();
  if (!/^[1-9]\d?$/.test(descTrimmed)) {
    return false;
  }
  const descNum = Number(descTrimmed);
  if (descNum < 1 || descNum > 20) {
    return false;
  }

  const populated = Array.from(cellsByCol.entries())
    .map(([col, cell]) => ({
      colIdx: colLetterToIndex(col),
      text: readCellText(cell),
    }))
    .filter((entry): entry is { colIdx: number; text: string } => entry.text !== null)
    .sort((a, b) => a.colIdx - b.colIdx);

  if (populated.length < 4) {
    return false;
  }

  let prev = 0;
  for (const entry of populated) {
    if (!/^[1-9]\d?$/.test(entry.text)) {
      return false;
    }
    const num = Number(entry.text);
    if (num < 1 || num > 20 || num <= prev) {
      return false;
    }
    prev = num;
  }

  return true;
}

function isExcludedSummaryText(description: string, srNo: string | null): boolean {
  const descTrimmed = description.trim();
  const srTrimmed = (srNo ?? "").trim();

  if (
    /^(?:sub[\s-]*total|total|grand\s*total|abstract\s*total|say\b|carry\s*forward|brought\s*forward)/i.test(
      descTrimmed
    ) ||
    /\b(?:sub[\s-]*total|grand\s*total|total\s+(?:amount|cost|civil\s+cost)|recap)\b/i.test(descTrimmed)
  ) {
    return true;
  }

  if (srTrimmed && /^(?:sub[\s-]*total|total|grand\s*total)$/i.test(srTrimmed)) {
    return true;
  }

  return false;
}

/**
 * Read-only in-memory adapter that extracts genuine BOQ line items from already-ingested
 * `PARSED` XLSX abstract sheets (`Abs-*` / `ABS *`) for a project.
 *
 * Excludes hidden sheets, hidden rows, RECAP summaries, title/header rows, section headings,
 * blank rows, subtotals, and formula-only summary rows. Never invents or mutates values.
 */
export async function loadXlsxBoqValidationRows(
  db: AppDatabase,
  projectId: string
): Promise<ExtractedBoqValidationRow[]> {
  const workbooks = await db
    .select()
    .from(xlsxWorkbooks)
    .where(and(eq(xlsxWorkbooks.projectId, projectId), eq(xlsxWorkbooks.ingestionStatus, "PARSED")))
    .orderBy(asc(xlsxWorkbooks.fileName), asc(xlsxWorkbooks.id));

  if (workbooks.length === 0) {
    return [];
  }

  const results: ExtractedBoqValidationRow[] = [];

  for (const wb of workbooks) {
    const worksheets = await db
      .select()
      .from(xlsxWorksheets)
      .where(and(eq(xlsxWorksheets.workbookId, wb.id), eq(xlsxWorksheets.visibilityState, "visible")))
      .orderBy(asc(xlsxWorksheets.sheetIndex), asc(xlsxWorksheets.id));

    for (const ws of worksheets) {
      if (!isAbstractBoqSheetName(ws.sheetName)) {
        continue;
      }

      let columns: DetectedBoqColumns | null = null;
      let scannedRows = 0;
      let lastRowNumber = 0;

      while (scannedRows < XLSX_BOQ_MAX_ROWS_PER_SHEET) {
        const remaining = XLSX_BOQ_MAX_ROWS_PER_SHEET - scannedRows;
        const limit = Math.min(XLSX_BOQ_BATCH_SIZE, remaining);
        const batch = await db
          .select()
          .from(xlsxSheetRows)
          .where(and(eq(xlsxSheetRows.worksheetId, ws.id), gt(xlsxSheetRows.rowNumber, lastRowNumber)))
          .orderBy(asc(xlsxSheetRows.rowNumber))
          .limit(limit);

        if (batch.length === 0) {
          break;
        }

        scannedRows += batch.length;
        lastRowNumber = batch[batch.length - 1].rowNumber;

        for (const row of batch) {
          if (row.isHidden) {
            continue;
          }

          let parsedCells: ParsedXlsxCell[] = [];
          try {
            const rawParsed = JSON.parse(row.cellsJson);
            if (Array.isArray(rawParsed)) {
              parsedCells = rawParsed as ParsedXlsxCell[];
            }
          } catch {
            continue;
          }

          const cellsByCol = new Map<string, ParsedXlsxCell>();
          for (const cell of parsedCells) {
            const col = resolveCellColLetter(cell);
            if (col) {
              cellsByCol.set(col, cell);
            }
          }

          if (!columns) {
            columns = detectHeaderColumns(cellsByCol);
            continue;
          }

          // Skip repeated header rows if present on multi-page print layouts.
          const headerLike = detectHeaderColumns(cellsByCol);
          if (headerLike) {
            columns = headerLike;
            continue;
          }

          const srNo = columns.srNoCol ? readCellText(cellsByCol.get(columns.srNoCol)) : null;
          const desc = readCellText(cellsByCol.get(columns.descCol));
          const ref = columns.refCol ? readCellText(cellsByCol.get(columns.refCol)) : null;

          const primaryUnit = columns.unitCol ? readCellText(cellsByCol.get(columns.unitCol)) : null;
          const secondaryUnit = columns.rateUnitCol
            ? readCellText(cellsByCol.get(columns.rateUnitCol))
            : null;
          const unit = primaryUnit ?? secondaryUnit ?? null;

          const qty = columns.qtyCol
            ? extractRawAndNumeric(cellsByCol.get(columns.qtyCol))
            : { raw: null, numeric: null, hasAnyContent: false, isError: false };
          const rate = columns.rateCol
            ? extractRawAndNumeric(cellsByCol.get(columns.rateCol))
            : { raw: null, numeric: null, hasAnyContent: false, isError: false };
          const amount = extractRawAndNumeric(cellsByCol.get(columns.amountCol));

          // Exclude blank rows and formula-only summary rows lacking a description.
          if (!desc || desc.trim().length === 0) {
            continue;
          }

          // Exclude section headings (description only, no numeric/formula cells).
          if (!qty.hasAnyContent && !rate.hasAnyContent && !amount.hasAnyContent) {
            continue;
          }

          // Exclude column-numbering sub-header rows (e.g., 1 | 2 | 3 | 4 | 5 | 6 | 7).
          if (isColumnNumberingSubHeaderRow(cellsByCol, desc)) {
            continue;
          }

          // Exclude subtotals, totals, recap lines, and "Say" summary rows.
          if (isExcludedSummaryText(desc, srNo)) {
            continue;
          }

          const hasError = row.hasError || qty.isError || rate.isError || amount.isError;
          const sheetPrefix = ws.sheetName.trim();

          results.push({
            id: `xlsx:${ws.id}:${row.rowNumber}`,
            extractionResultId: null,
            documentId: wb.documentId ?? null,
            sourcePageNumber: null,
            itemNumber: srNo ? `${sheetPrefix}:${srNo}` : null,
            morthSpecRef: ref,
            description: desc,
            unit,
            rawQuantity: qty.raw,
            rawRate: rate.raw,
            rawAmount: amount.raw,
            normalizedQuantity: qty.numeric,
            normalizedRateInr: rate.numeric,
            normalizedAmountInr: amount.numeric,
            extractionStatus: hasError ? "NEEDS_REVIEW" : "EXTRACTED",
            xlsxSource: {
              workbookId: wb.id,
              fileName: wb.fileName,
              worksheetId: ws.id,
              sheetName: ws.sheetName,
              rowNumber: row.rowNumber,
            },
          });
        }

        if (batch.length < limit) {
          break;
        }
      }
    }
  }

  return results;
}
