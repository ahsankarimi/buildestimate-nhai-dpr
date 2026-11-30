import type {
  XlsxSheetExtractionStatus,
  XlsxSheetVisibilityState,
} from "@/db/schema/xlsx";

export const XLSX_SECURITY_LIMITS = {
  maxFileSizeBytes: 50 * 1024 * 1024, // 50 MB
  maxZipEntries: 5_000,
  maxSingleEntryUncompressedBytes: 100 * 1024 * 1024, // 100 MB
  maxTotalUncompressedBytes: 500 * 1024 * 1024, // 500 MB
  maxCompressionRatio: 100,
} as const;

export const KNOWN_EXCEL_ERROR_LITERALS = new Set([
  "#REF!",
  "#N/A",
  "#DIV/0!",
  "#VALUE!",
  "#NAME?",
  "#NUM!",
  "#NULL!",
]);

export type XlsxErrorCode =
  | "FILE_NOT_FOUND"
  | "FILE_EMPTY"
  | "FILE_TOO_LARGE"
  | "TOO_MANY_ZIP_ENTRIES"
  | "ENTRY_TOO_LARGE"
  | "TOTAL_UNCOMPRESSED_TOO_LARGE"
  | "COMPRESSION_RATIO_EXCEEDED"
  | "EXTERNAL_RELATIONSHIP_REJECTED"
  | "RELATIONSHIP_TRAVERSAL_REJECTED"
  | "DTD_OR_ENTITY_REJECTED"
  | "MALFORMED_XLSX"
  | "UNSUPPORTED_XLSX";

export class XlsxParseError extends Error {
  readonly code: XlsxErrorCode;

  constructor(message: string, code: XlsxErrorCode) {
    super(message);
    this.name = "XlsxParseError";
    this.code = code;
  }
}

export type XlsxCachedValueState =
  | "PRESENT"
  | "EMPTY_ELEMENT"
  | "MISSING_ELEMENT"
  | "NOT_APPLICABLE";

export type XlsxCellValueType =
  | "FORMULA"
  | "NUMBER"
  | "STRING"
  | "BOOLEAN"
  | "DATE"
  | "ERROR"
  | "BLANK";

export type XlsxNumberCategory =
  | "GENERAL"
  | "DATE"
  | "PERCENTAGE"
  | "CURRENCY"
  | "NUMBER";

export interface ParsedXlsxCell {
  address: string;
  rowNumber: number;
  colIndex: number;
  colLetter: string;
  valueType: XlsxCellValueType;
  numberCategory: XlsxNumberCategory;
  rawValue: string | number | boolean | null;
  formattedText: string | null;
  numFmt: string | null;
  numFmtId: number | null;
  formula: string | null;
  cachedValue: string | number | boolean | null;
  cachedValueState: XlsxCachedValueState;
  errorLiteral: string | null;
  isFormulaError: boolean;
  isUnknownError: boolean;
  sharedStringIndex: number | null;
  isMergedAnchor: boolean;
  mergeRange: string | null;
}

export interface ParsedXlsxRow {
  rowNumber: number;
  isHidden: boolean;
  hasFormula: boolean;
  hasError: boolean;
  hasEmptyCachedFormula: boolean;
  cells: ParsedXlsxCell[];
}

export interface ParsedXlsxHiddenColRange {
  min: number;
  max: number;
  count: number;
}

export interface PreflightWorksheetInfo {
  sheetIndex: number;
  sheetName: string;
  visibilityState: XlsxSheetVisibilityState;
  relationshipId: string;
  targetXmlPath: string;
}

export interface XlsxPreflightResult {
  fileSizeBytes: number;
  zipEntryCount: number;
  totalCompressedBytes: number;
  totalUncompressedBytes: number;
  compressionRatio: number;
  hasSharedStrings: boolean;
  hasStyles: boolean;
  worksheets: PreflightWorksheetInfo[];
  hiddenSheetCount: number;
  veryHiddenSheetCount: number;
  unsupportedFeatures: string[];
}

export interface ParsedXlsxWorksheet {
  sheetIndex: number;
  sheetName: string;
  visibilityState: XlsxSheetVisibilityState;
  targetXmlPath: string;
  rowCount: number;
  colCount: number;
  formulaCount: number;
  formulasWithCachedValue: number;
  formulasWithEmptyCachedElement: number;
  formulasWithoutCachedElement: number;
  formulaErrorCount: number;
  nonFormulaErrorCount: number;
  unknownErrorCount: number;
  errorSummary: Record<string, number>;
  mergedRanges: string[];
  hiddenRowIndices: number[];
  hiddenColRanges: ParsedXlsxHiddenColRange[];
  hiddenRowCount: number;
  hiddenColCount: number;
  extractionStatus: XlsxSheetExtractionStatus;
  rows: ParsedXlsxRow[];
}

export interface ParsedXlsxWorkbook {
  preflight: XlsxPreflightResult;
  sharedStringsCount: number;
  totalFormulas: number;
  totalFormulasWithCachedValue: number;
  totalFormulasWithEmptyCachedElement: number;
  totalFormulasWithoutCachedElement: number;
  totalErrorCells: number;
  totalFormulaErrorCells: number;
  totalNonFormulaErrorCells: number;
  totalUnknownErrorCells: number;
  totalMergedRanges: number;
  totalHiddenRows: number;
  totalHiddenCols: number;
  unsupportedFeatures: string[];
  worksheets: ParsedXlsxWorksheet[];
}
