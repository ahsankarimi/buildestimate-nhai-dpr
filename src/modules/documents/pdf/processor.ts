import path from "node:path";
import { pathToFileURL } from "node:url";
import type {
  OcrStatus,
  PageExtractionStatus,
  PageTextSource,
} from "@/db/schema/documents";
import { createDefaultOcrAdapter, type OcrAdapter, type OcrPageResult } from "../ocr/adapter";
import type { StorageRangeReader } from "../storage/types";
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
    tableExtractionSkippedReason?: string;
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
export const DEFAULT_MAX_TABLE_EXTRACTION_RUNS = 15_000;
export const DEFAULT_PAGE_BATCH_SIZE = 5;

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

export type PdfInputSource = Buffer | { rangeReader: StorageRangeReader };

const RANGE_INITIAL_CHUNK_BYTES = 65_536;
const OCR_BUFFER_FALLBACK_MAX_BYTES = 52_428_800;

export async function processPdfDocument(
  source: PdfInputSource,
  options?: {
    ocrAdapter?: OcrAdapter;
    maxTableExtractionRuns?: number;
    pageBatchSize?: number;
    onBatch?: (batch: ProcessedPdfPage[]) => Promise<void>;
    onHeartbeat?: () => Promise<void>;
  }
): Promise<ProcessedPdfDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const ocrAdapter = options?.ocrAdapter ?? createDefaultOcrAdapter();
  const maxTableExtractionRuns =
    options?.maxTableExtractionRuns ?? DEFAULT_MAX_TABLE_EXTRACTION_RUNS;
  const pageBatchSize = Math.max(
    1,
    options?.pageBatchSize ?? DEFAULT_PAGE_BATCH_SIZE
  );

  let loadingTask: ReturnType<typeof pdfjs.getDocument>;
  if (Buffer.isBuffer(source)) {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(source),
      standardFontDataUrl: getStandardFontDataUrl(),
      useWorkerFetch: false,
      disableFontFace: true,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    });
  } else {
    const { rangeReader } = source;
    const initialLen = Math.min(RANGE_INITIAL_CHUNK_BYTES, rangeReader.sizeBytes);
    const initialData = await rangeReader.readRange(0, initialLen);

    class StoragePdfRangeTransport extends pdfjs.PDFDataRangeTransport {
      requestDataRange(begin: number, end: number): void {
        const clampedEnd = Math.min(end, rangeReader.sizeBytes);
        rangeReader
          .readRange(begin, clampedEnd)
          .then((chunk) => {
            this.onDataRange(begin, chunk);
          })
          .catch(() => {
            // pdfjs rejects loading/page promises if range chunk is not delivered.
          });
      }
    }

    const transport = new StoragePdfRangeTransport(
      rangeReader.sizeBytes,
      initialData
    );

    loadingTask = pdfjs.getDocument({
      length: rangeReader.sizeBytes,
      range: transport,
      disableAutoFetch: true,
      disableStream: true,
      standardFontDataUrl: getStandardFontDataUrl(),
      useWorkerFetch: false,
      disableFontFace: true,
      verbosity: pdfjs.VerbosityLevel.ERRORS,
    } as Parameters<typeof pdfjs.getDocument>[0]);
  }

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
    let batch: ProcessedPdfPage[] = [];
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
        const skipTableExtraction = runs.length > maxTableExtractionRuns;
        const tables = skipTableExtraction ? [] : extractTablesFromLines(lines);
        totalTables += tables.length;

        const processedPage: ProcessedPdfPage = {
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
            ...(skipTableExtraction
              ? { tableExtractionSkippedReason: "HIGH_TEXT_RUN_DENSITY_CAD" }
              : {}),
          },
        };
        pages.push(processedPage);
        batch.push(processedPage);
      } else {
        let ocrResult: OcrPageResult;
        if (Buffer.isBuffer(source)) {
          ocrResult = await ocrAdapter.recognizePdfPage(source, pageNumber);
        } else if (
          source.rangeReader.filePath &&
          ocrAdapter.recognizePdfFilePage
        ) {
          ocrResult = await ocrAdapter.recognizePdfFilePage(
            source.rangeReader.filePath,
            pageNumber
          );
        } else if (
          source.rangeReader.filePath &&
          source.rangeReader.sizeBytes <= OCR_BUFFER_FALLBACK_MAX_BYTES
        ) {
          const bytes = await source.rangeReader.readRange(
            0,
            source.rangeReader.sizeBytes
          );
          ocrResult = await ocrAdapter.recognizePdfPage(
            Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
            pageNumber
          );
        } else {
          const availability = await ocrAdapter.getAvailability();
          ocrResult = {
            status: "OCR_UNAVAILABLE",
            language: availability.language,
            text: null,
            confidence: null,
            error:
              availability.reason ??
              "Range-based PDF input cannot allocate full-buffer OCR for large files.",
          };
        }
        const ocrHasText = Boolean(
          ocrResult.text && ocrResult.text.trim().length > 0
        );
        const finalText = ocrHasText
          ? ocrResult.text
          : digitalText.length > 0
            ? digitalText
            : null;

        const processedPage: ProcessedPdfPage = {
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
        };
        pages.push(processedPage);
        batch.push(processedPage);
      }

      page.cleanup();

      if (batch.length >= pageBatchSize) {
        if (options?.onBatch) {
          await options.onBatch(batch);
        } else if (options?.onHeartbeat) {
          await options.onHeartbeat();
        }
        batch = [];
      }
    }

    if (batch.length > 0 && options?.onBatch) {
      await options.onBatch(batch);
      batch = [];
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
