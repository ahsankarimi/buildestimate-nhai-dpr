import { describe, expect, it } from "vitest";
import { processPdfDocument } from "@/modules/documents/pdf/processor";
import {
  buildLinesAndText,
  extractTablesFromLines,
  type PositionedTextRun,
} from "@/modules/documents/pdf/table-extractor";
import { createDigitalTextPdf, createTablePdf } from "../fixtures/pdf-fixtures";

describe("Phase 2B P0-2 & Phase 2F — CAD High-Run-Count Guard & O(N log N) Line Builder", () => {
  it("handles 166,000+ positioned text runs in buildLinesAndText without stalling and preserves text", () => {
    const runs: PositionedTextRun[] = [];
    for (let i = 0; i < 166_072; i++) {
      runs.push({
        str: i % 50 === 0 ? `CH_${i}` : "X",
        x: (i % 100) * 10,
        y: Math.floor(i / 100) * 4 + (i % 3) * 0.8,
        width: 8,
      });
    }

    const startedAt = performance.now();
    const result = buildLinesAndText(runs);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(3000);
    expect(result.lines.length).toBeGreaterThan(100);
    expect(result.text).toContain("CH_0");
    expect(result.text).toContain("CH_166050");
  });

  it("handles 166,072 same-line CAD runs in O(N log N) without O(N^2) string stall", () => {
    const runs: PositionedTextRun[] = [];
    for (let i = 0; i < 166_072; i++) {
      runs.push({
        str: i % 1000 === 0 ? `CAD_${i}` : "X",
        x: i * 10,
        y: 100 + (i % 2) * 0.5,
        width: 8,
      });
    }

    const startedAt = performance.now();
    const result = buildLinesAndText(runs);
    const elapsedMs = performance.now() - startedAt;

    expect(elapsedMs).toBeLessThan(2000);
    expect(result.lines).toHaveLength(1);
    expect(result.text).toContain("CAD_0");
    expect(result.text).toContain("CAD_166000");
  });

  it("preserves cell spacing, deterministic ordering, and table extraction on normal PDFs", async () => {
    const lineResult = buildLinesAndText([
      { str: "  Item   1  ", x: 10, y: 200, width: 30 },
      { str: "Excavation", x: 42, y: 200, width: 40 },
      { str: "Cum", x: 200, y: 200, width: 20 },
      { str: "Header", x: 10, y: 240, width: 30 },
      { str: "Qty", x: 200, y: 240, width: 20 },
    ]);

    expect(lineResult.lines.map((l) => l.fullText)).toEqual([
      "Header  Qty",
      "Item 1 Excavation  Cum",
    ]);
    expect(extractTablesFromLines(lineResult.lines)).toHaveLength(1);

    const digitalPdf = await createDigitalTextPdf({
      title: "Normal PDF",
      bodyText: "Highway Section Km 0.000 to Km 56.230",
    });
    const digitalResult = await processPdfDocument(digitalPdf);
    expect(digitalResult.pageCount).toBe(1);
    expect(digitalResult.pages[0]?.rawText).toContain(
      "Highway Section Km 0.000 to Km 56.230"
    );
    expect(digitalResult.pages[0]?.extractionMeta.tableExtractionSkippedReason).toBeUndefined();

    const tablePdf = await createTablePdf();
    const tableResult = await processPdfDocument(tablePdf);
    expect(tableResult.totalTables).toBeGreaterThanOrEqual(1);
    expect(tableResult.pages[0]?.tables.length).toBeGreaterThanOrEqual(1);
  });

  it("bypasses table extraction on high-run-count pages while preserving complete rawText and skip reason", async () => {
    const pdfBuffer = await createTablePdf();
    const result = await processPdfDocument(pdfBuffer, {
      maxTableExtractionRuns: 2,
    });

    expect(result.pageCount).toBe(1);
    expect(result.totalTables).toBe(0);
    expect(result.pages[0]?.tables).toEqual([]);
    expect(result.pages[0]?.rawText).toContain("BOQ SUMMARY SCHEDULE");
    expect(result.pages[0]?.rawText).toContain("Embankment Construction");
    expect(result.pages[0]?.extractionMeta.tableExtractionSkippedReason).toBe(
      "HIGH_TEXT_RUN_DENSITY_CAD"
    );
  });
});
