import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  OcrStatus,
  PageExtractionStatus,
  PageTextSource,
} from "@/db/schema/documents";
import { createDefaultOcrAdapter, type OcrAdapter } from "../ocr/adapter";
import {
  buildLinesAndText,
  extractSectionHeading,
  extractTablesFromLines,
  type ExtractedTable,
  type PositionedTextRun,
} from "./table-extractor";

export interface PdfDocumentMetadata {
  title: string | null;
  author: string | null;
  subject: string | null;
  creator: string | null;
  producer: string | null;
  pdfFormatVersion: string | null;
  creationDate: string | null;
  modificationDate: string | null;
}

export interface ProcessedPdfPage {
  pageNumber: number;
  widthPoints: number;
  heightPoints: number;
  rotation: number;
  sectionHeading: string | null;
  rawText: string | null;
  charCount: number;
  textSource: PageTextSource;
  ocrRequired: boolean;
  ocrStatus: OcrStatus;
  ocrLanguage: string | null;
  ocrText: string | null;
  ocrConfidence: number | null;
  ocrError: string | null;
  tables: ExtractedTable[];
  extractionStatus: PageExtractionStatus;
  extractionMeta: {
    hasImages: boolean;
    textItemCount: number;
    tableCount: number;
    isScanned: boolean;
    error?: string;
  };
}

export interface ProcessedPdfDocument {
  pageCount: number;
  totalTables: number;
  metadata: PdfDocumentMetadata;
  pages: ProcessedPdfPage[];
}

const SCANNED_TEXT_THRESHOLD = 25;

function getStandardFontDataUrl(): string {
  const fontDir = path.join(
    /*turbopackIgnore: true*/ process.cwd(),
    "node_modules",
    "pdfjs-dist",
    "standard_fonts"
  );
  return `${pathToFileURL(fontDir).href}/`;
}

function asNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function processPdfDocument(
  pdfBuffer: Buffer,
  options?: {
    ocrAdapter?: OcrAdapter;
  }
): Promise<ProcessedPdfDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const ocrAdapter = options?.ocrAdapter ?? createDefaultOcrAdapter();

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(pdfBuffer),
    standardFontDataUrl: getStandardFontDataUrl(),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });

  const pdfDoc = await loadingTask.promise;

  try {
    const pageCount = pdfDoc.numPages;
    if (!Number.isInteger(pageCount) || pageCount <= 0) {
      throw new Error("PDF document contains zero pages.");
    }

    const rawMeta = await pdfDoc.getMetadata().catch(() => null);
    const info = (rawMeta?.info ?? {}) as Record<string, unknown>;

    const metadata: PdfDocumentMetadata = {
      title: asNullableString(info.Title),
      author: asNullableString(info.Author),
      subject: asNullableString(info.Subject),
      creator: asNullableString(info.Creator),
      producer: asNullableString(info.Producer),
      pdfFormatVersion: asNullableString(info.PDFFormatVersion),
      creationDate: asNullableString(info.CreationDate),
      modificationDate: asNullableString(info.ModDate),
    };

    const pages: ProcessedPdfPage[] = [];
    let totalTables = 0;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await pdfDoc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1.0 });
      const widthPoints = Number(viewport.width.toFixed(2));
      const heightPoints = Number(viewport.height.toFixed(2));
      const rotation = Number.isFinite(page.rotate) ? page.rotate : 0;

      const textContent = await page.getTextContent();
      const runs: PositionedTextRun[] = [];

      for (const item of textContent.items) {
        if (
          typeof item === "object" &&
          item !== null &&
          "str" in item &&
          "transform" in item &&
          Array.isArray(item.transform)
        ) {
          runs.push({
            str: String(item.str),
            x: Number(item.transform[4] ?? 0),
            y: Number(item.transform[5] ?? 0),
            width: "width" in item ? Number(item.width ?? 0) : 0,
          });
        }
      }

      const operatorList = await page
        .getOperatorList()
        .catch(() => ({ fnArray: [] as number[] }));

      const hasImages = operatorList.fnArray.some(
        (fn) =>
          fn === pdfjs.OPS.paintImageXObject ||
          fn === pdfjs.OPS.paintInlineImageXObject ||
          fn === pdfjs.OPS.paintImageMaskXObject
      );

      const { lines, text: digitalText } = buildLinesAndText(runs);
      const nonWhitespaceCount = digitalText.replace(/\s+/g, "").length;
      const isScanned =
        nonWhitespaceCount < SCANNED_TEXT_THRESHOLD &&
        (hasImages || nonWhitespaceCount === 0);

      if (!isScanned && nonWhitespaceCount > 0) {
        const tables = extractTablesFromLines(lines);
        totalTables += tables.length;

        pages.push({
          pageNumber,
          widthPoints,
          heightPoints,
          rotation,
          sectionHeading: extractSectionHeading(lines),
          rawText: digitalText,
          charCount: digitalText.length,
          textSource: "DIGITAL",
          ocrRequired: false,
          ocrStatus: "NOT_NEEDED",
          ocrLanguage: null,
          ocrText: null,
          ocrConfidence: null,
          ocrError: null,
          tables,
          extractionStatus: "EXTRACTED",
          extractionMeta: {
            hasImages,
            textItemCount: runs.length,
            tableCount: tables.length,
            isScanned: false,
          },
        });
      } else {
        const ocrResult = await ocrAdapter.recognizePdfPage(
          pdfBuffer,
          pageNumber
        );
        const ocrHasText = Boolean(
          ocrResult.text && ocrResult.text.trim().length > 0
        );
        const finalText = ocrHasText
          ? ocrResult.text
          : digitalText.length > 0
            ? digitalText
            : null;

        pages.push({
          pageNumber,
          widthPoints,
          heightPoints,
          rotation,
          sectionHeading: extractSectionHeading(lines),
          rawText: finalText,
          charCount: finalText ? finalText.length : 0,
          textSource: ocrHasText
            ? "OCR"
            : digitalText.length > 0
              ? "DIGITAL"
              : "NONE",
          ocrRequired: true,
          ocrStatus: ocrResult.status,
          ocrLanguage: ocrResult.language,
          ocrText: ocrResult.text,
          ocrConfidence: ocrResult.confidence,
          ocrError: ocrResult.error,
          tables: [],
          extractionStatus:
            ocrResult.status === "OCR_COMPLETED" && ocrHasText
              ? "EXTRACTED"
              : "NEEDS_REVIEW",
          extractionMeta: {
            hasImages,
            textItemCount: runs.length,
            tableCount: 0,
            isScanned: true,
            ...(ocrResult.error ? { error: ocrResult.error } : {}),
          },
        });
      }

      page.cleanup();
    }

    return {
      pageCount,
      totalTables,
      metadata,
      pages,
    };
  } finally {
    await pdfDoc.cleanup().catch(() => {});
    await loadingTask.destroy().catch(() => {});
  }
}
