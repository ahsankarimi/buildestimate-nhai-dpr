import { describe, expect, it } from "vitest";
import type { PageRecord } from "@/db/schema/documents";
import { getEnv } from "@/lib/env";
import { buildExtractionChunks } from "@/modules/extraction/chunker";
import { GeminiExtractionClient } from "@/modules/extraction/gemini-client";

let hasGeminiKey = Boolean(process.env.GEMINI_API_KEY);
if (!hasGeminiKey && process.env.RUN_LIVE_GEMINI_SMOKE === "true") {
  try {
    hasGeminiKey = Boolean(getEnv().GEMINI_API_KEY);
  } catch {
    hasGeminiKey = false;
  }
}

const RUN_LIVE_GEMINI_SMOKE =
  process.env.RUN_LIVE_GEMINI_SMOKE === "true" && hasGeminiKey;

describe.skipIf(!RUN_LIVE_GEMINI_SMOKE)(
  "Optional Live Gemini API Smoke Test (explicitly enabled only)",
  () => {
    it("extracts project metadata from a real sample page via Gemini API", async () => {
      const samplePage: PageRecord = {
        id: "smoke-page-1",
        documentId: "smoke-doc-1",
        pageNumber: 1,
        sectionHeading: "Project Brief",
        rawText:
          "Project Name: 4-Laning of Panipat - Jalandhar Section of NH-44 in Haryana. Corridor Length: 42.5 km. Design Speed: 100 km/h. Project Type: HAM.",
        widthPoints: 595,
        heightPoints: 842,
        rotation: 0,
        charCount: 145,
        textSource: "DIGITAL",
        ocrRequired: false,
        ocrStatus: "NOT_NEEDED",
        ocrLanguage: null,
        ocrText: null,
        ocrConfidence: null,
        ocrError: null,
        tablesJson: "[]",
        extractionMetaJson: "{}",
        extractionStatus: "EXTRACTED",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const { chunks } = buildExtractionChunks([samplePage], {
        maxPages: 1,
        maxChars: 5000,
      });

      const client = new GeminiExtractionClient();
      const response = await client.extractChunk({
        documentId: "smoke-doc-1",
        fileName: "smoke.pdf",
        documentClassification: "Main DPR Technical Report",
        categories: ["PROJECT_METADATA"],
        chunk: chunks[0],
      });

      expect(response.parsed.PROJECT_METADATA?.nationalHighwayNumber.extractedValue).toContain(
        "NH-44"
      );
    }, 60_000);
  }
);
