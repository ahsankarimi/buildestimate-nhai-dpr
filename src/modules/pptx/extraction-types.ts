import type { PptxPreflightResult } from "./types";

export type PptxContentType =
  | "SLIDE_TITLE"
  | "SLIDE_TEXT"
  | "SPEAKER_NOTE"
  | "TABLE"
  | "CHART_REFERENCE"
  | "MEDIA_REFERENCE"
  | "UNSUPPORTED_OBJECT";

export type PptxExtractionStatus =
  | "EXTRACTED"
  | "EMPTY"
  | "NEEDS_REVIEW"
  | "UNSUPPORTED"
  | "ERROR";

export interface PptxExtractedItem {
  sourceDocumentId?: string;
  sourceFileHash?: string;
  slideNumber: number;
  slideOrder: number;
  sourcePartPath: string;
  shapeId: string | null;
  shapeName: string | null;
  text: string;
  contentType: PptxContentType;
  extractionStatus: PptxExtractionStatus;
  warnings: string[];
}

export interface PptxTableCell {
  rowIndex: number;
  colIndex: number;
  cellText: string;
  isEmpty: boolean;
  gridSpan: number;
  rowSpan: number;
  hMerge: boolean;
  vMerge: boolean;
}

export interface PptxTableRow {
  rowIndex: number;
  cells: PptxTableCell[];
}

export interface PptxExtractedTable {
  sourceDocumentId?: string;
  sourceFileHash?: string;
  slideNumber: number;
  slideOrder: number;
  sourcePartPath: string;
  tableIndex: number;
  shapeId: string | null;
  shapeName: string | null;
  rowCount: number;
  colCount: number;
  hasMergedCells: boolean;
  extractionStatus: PptxExtractionStatus;
  warnings: string[];
  rows: PptxTableRow[];
}

export interface PptxMediaReference {
  slideNumber: number;
  slideOrder: number;
  sourcePartPath: string;
  relationshipId: string;
  targetPartPath: string;
  shapeId: string | null;
  shapeName: string | null;
  mediaType: "IMAGE" | "VIDEO" | "AUDIO" | "UNKNOWN";
}

export interface PptxChartReference {
  slideNumber: number;
  slideOrder: number;
  sourcePartPath: string;
  relationshipId: string;
  chartPartPath: string;
  shapeId: string | null;
  shapeName: string | null;
  chartTitle: string | null;
  seriesNames: string[];
  extractionStatus: PptxExtractionStatus;
  warnings: string[];
}

export interface PptxSlideExtractionResult {
  slideNumber: number;
  slideOrder: number;
  slideId: string;
  sourcePartPath: string;
  notesPartPath: string | null;
  slideTitle: string | null;
  isHidden: boolean;
  extractionStatus: PptxExtractionStatus;
  warnings: string[];
  items: PptxExtractedItem[];
  tables: PptxExtractedTable[];
  notesText: string | null;
  mediaReferences: PptxMediaReference[];
  chartReferences: PptxChartReference[];
  unsupportedObjects: string[];
}

export interface PptxPresentationMetadata {
  title: string | null;
  creator: string | null;
  lastModifiedBy: string | null;
  createdAt: string | null;
  modifiedAt: string | null;
  slideWidthEmu: number | null;
  slideHeightEmu: number | null;
}

export interface PptxParsedPresentation {
  preflight: PptxPreflightResult;
  metadata: PptxPresentationMetadata;
  totalSlides: number;
  hiddenSlideCount: number;
  totalTables: number;
  totalExtractedItems: number;
  slides: PptxSlideExtractionResult[];
  warnings: string[];
}
