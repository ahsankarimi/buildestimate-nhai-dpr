import { describe, expect, it } from "vitest";
import {
  TesseractCliOcrAdapter,
  type OcrAdapter,
} from "@/modules/documents/ocr/adapter";
import { processPdfDocument } from "@/modules/documents/pdf/processor";
import {
  createCorruptedPdfWithHeaderAndEof,
  createDigitalTextPdf,
  createMixedDigitalAndScannedPdf,
  createMultiPageBoqPdf,
  createMultiPagePdf,
  createScannedImagePdf,
  createTablePdf,
} from "../fixtures/pdf-fixtures";

describe("PDF Processing Engine & OCR Fallback (Integration)", () => {
  it("extracts metadata, dimensions, and selectable text from a digital PDF", async () => {
    const buffer = await createDigitalTextPdf();
    const result = await processPdfDocument(buffer, {
      ocrAdapter: new TesseractCliOcrAdapter({
        provider: "disabled",
        language: "eng",
      }),
    });

    expect(result.pageCount).toBe(1);
    expect(result.metadata.title).toBe("NHAI NH-44 Main DPR Report");
    expect(result.metadata.author).toBe("NHAI Technical Cell");

    const page = result.pages[0];
    expect(page.pageNumber).toBe(1);
    expect(page.widthPoints).toBe(595);
    expect(page.heightPoints).toBe(842);
    expect(page.textSource).toBe("DIGITAL");
    expect(page.ocrRequired).toBe(false);
    expect(page.ocrStatus).toBe("NOT_NEEDED");
    expect(page.rawText).toContain("CHAPTER 1: EXECUTIVE SUMMARY");
    expect(page.rawText).toContain("Km 12.000 to Km 54.500");
  });

  it("preserves original page numbers and per-page dimensions across multi-page PDFs", async () => {
    const buffer = await createMultiPagePdf();
    const result = await processPdfDocument(buffer, {
      ocrAdapter: new TesseractCliOcrAdapter({
        provider: "disabled",
        language: "eng",
      }),
    });

    expect(result.pageCount).toBe(3);
    expect(result.pages.map((p) => p.pageNumber)).toEqual([1, 2, 3]);
    expect(result.pages[0].rawText).toContain("48.50 km on NH-44");
    expect(result.pages[1].rawText).toContain("45 MSA per IRC:37-2018");
    expect(result.pages[2].widthPoints).toBe(1190);
    expect(result.pages[2].heightPoints).toBe(842);
    expect(result.pages[2].rawText).toContain("Yamuna tributary");
  });

  it("extracts multi-column tables from PDF pages", async () => {
    const buffer = await createTablePdf();
    const result = await processPdfDocument(buffer, {
      ocrAdapter: new TesseractCliOcrAdapter({
        provider: "disabled",
        language: "eng",
      }),
    });

    expect(result.totalTables).toBeGreaterThanOrEqual(1);
    const page = result.pages[0];
    expect(page.tables.length).toBeGreaterThanOrEqual(1);

    const table = page.tables[0];
    expect(table.columnCount).toBe(5);
    expect(table.rowCount).toBe(3);
    expect(table.headers).toEqual([
      "Item No",
      "MoRTH Clause",
      "Description",
      "Unit",
      "Quantity",
    ]);
    expect(table.rows[0]).toEqual([
      "1.01",
      "301.1",
      "Clearing and Grubbing",
      "Ha",
      "125.50",
    ]);
    expect(table.rows[2]).toEqual([
      "4.01",
      "507.1",
      "Bituminous Concrete",
      "Cum",
      "32400",
    ]);
  });

  it("extracts multi-page 6-column BOQ tables without mixing headers, units, or numeric quantities", async () => {
    const buffer = await createMultiPageBoqPdf();
    const result = await processPdfDocument(buffer, {
      ocrAdapter: new TesseractCliOcrAdapter({
        provider: "disabled",
        language: "eng",
      }),
    });

    expect(result.pageCount).toBe(2);
    expect(result.totalTables).toBe(2);

    const p1Table = result.pages[0].tables[0];
    expect(p1Table.headers).toEqual([
      "Item",
      "MoRTH",
      "Description",
      "Unit",
      "Quantity",
      "Rate",
    ]);
    expect(p1Table.rows).toEqual([
      ["1.01", "301.1", "Clearing & Grubbing", "Ha", "125.50", "45200.00"],
      ["2.01", "305.1", "Roadway Excavation", "Cum", "184250.25", "245.50"],
      ["2.02", "305.3", "Subgrade Compaction", "Cum", "96400.00", "410.00"],
    ]);

    const p2Table = result.pages[1].tables[0];
    expect(p2Table.headers).toEqual([
      "Item",
      "MoRTH",
      "Description",
      "Unit",
      "Quantity",
      "Rate",
    ]);
    expect(p2Table.rows).toEqual([
      ["3.01", "401.1", "Granular Sub-Base", "Cum", "78500.75", "1680.00"],
      ["4.01", "507.1", "Bituminous Concrete", "Cum", "32400.00", "7450.25"],
      ["5.02", "1700", "RCC M35 Grade", "Cum", "4850.50", "8920.00"],
    ]);
  });

  it("marks scanned/image-only pages as OCR_UNAVAILABLE without inventing text", async () => {
    const buffer = await createScannedImagePdf();
    const result = await processPdfDocument(buffer, {
      ocrAdapter: new TesseractCliOcrAdapter({
        provider: "disabled",
        language: "eng",
      }),
    });

    expect(result.pageCount).toBe(1);
    const page = result.pages[0];
    expect(page.ocrRequired).toBe(true);
    expect(page.ocrStatus).toBe("OCR_UNAVAILABLE");
    expect(page.ocrText).toBeNull();
    expect(page.rawText).toBeNull();
    expect(page.textSource).toBe("NONE");
    expect(page.extractionStatus).toBe("NEEDS_REVIEW");
    expect(page.extractionMeta.hasImages).toBe(true);
    expect(page.ocrError).toBeTruthy();
  });

  it("does not block digital pages when OCR is unavailable on scanned pages in the same PDF", async () => {
    const buffer = await createMixedDigitalAndScannedPdf();
    const result = await processPdfDocument(buffer, {
      ocrAdapter: new TesseractCliOcrAdapter({
        provider: "disabled",
        language: "eng",
      }),
    });

    expect(result.pageCount).toBe(2);
    expect(result.pages[0].extractionStatus).toBe("EXTRACTED");
    expect(result.pages[0].rawText).toContain("Digital Cover Note");
    expect(result.pages[0].ocrStatus).toBe("NOT_NEEDED");

    expect(result.pages[1].ocrRequired).toBe(true);
    expect(result.pages[1].ocrStatus).toBe("OCR_UNAVAILABLE");
    expect(result.pages[1].rawText).toBeNull();
  });

  it("persists OCR text and confidence when an OCR adapter succeeds", async () => {
    const buffer = await createScannedImagePdf();
    const stubOcrAdapter: OcrAdapter = {
      async getAvailability() {
        return {
          available: true,
          provider: "stub-ocr",
          language: "eng",
        };
      },
      async recognizePdfPage() {
        return {
          status: "OCR_COMPLETED",
          language: "eng",
          text: "GENERAL ARRANGEMENT DRAWING - ROB AT CH 14+200",
          confidence: 0.94,
          error: null,
        };
      },
    };

    const result = await processPdfDocument(buffer, {
      ocrAdapter: stubOcrAdapter,
    });

    const page = result.pages[0];
    expect(page.ocrStatus).toBe("OCR_COMPLETED");
    expect(page.textSource).toBe("OCR");
    expect(page.ocrConfidence).toBe(0.94);
    expect(page.rawText).toBe(
      "GENERAL ARRANGEMENT DRAWING - ROB AT CH 14+200"
    );
    expect(page.extractionStatus).toBe("EXTRACTED");
  });

  it("throws a real parser error on corrupted PDFs", async () => {
    const corrupted = createCorruptedPdfWithHeaderAndEof();
    await expect(processPdfDocument(corrupted)).rejects.toThrow();
  });
});
