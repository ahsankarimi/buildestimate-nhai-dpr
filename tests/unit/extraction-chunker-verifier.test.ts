import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import type { PageRecord } from "@/db/schema/documents";
import { parseEnv } from "@/lib/env";
import { buildExtractionChunks } from "@/modules/extraction/chunker";
import { classifyDocumentForExtraction } from "@/modules/extraction/classifier";
import {
  GeminiApiError,
  GeminiConfigurationError,
  GeminiExtractionClient,
  GeminiMalformedResponseError,
  GeminiRateLimitError,
  GeminiTimeoutError,
} from "@/modules/extraction/gemini-client";
import { verifyExtractionCandidate } from "@/modules/extraction/verifier";

function makePage(pageNumber: number, rawText: string | null): PageRecord {
  return {
    id: `page-${pageNumber}`,
    documentId: "doc-1",
    pageNumber,
    sectionHeading: null,
    rawText,
    widthPoints: 595,
    heightPoints: 842,
    rotation: 0,
    charCount: rawText?.length ?? 0,
    textSource: rawText ? "DIGITAL" : "NONE",
    ocrRequired: !rawText,
    ocrStatus: rawText ? "NOT_NEEDED" : "OCR_UNAVAILABLE",
    ocrLanguage: null,
    ocrText: null,
    ocrConfidence: null,
    ocrError: null,
    tablesJson: "[]",
    extractionMetaJson: "{}",
    extractionStatus: rawText ? "EXTRACTED" : "NEEDS_REVIEW",
    createdAt: "2026-11-29T00:00:00.000Z",
    updatedAt: "2026-11-29T00:00:00.000Z",
  };
}

describe("Module 3 Chunker, Classifier, Evidence Verifier & Gemini Client", () => {
  it("validates Gemini environment configuration without hardcoding keys", () => {
    const env = parseEnv({
      DATABASE_URL: ":memory:",
      GEMINI_API_KEY: "",
      GEMINI_MODEL: "gemini-2.5-flash",
    });

    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.GEMINI_MODEL).toBe("gemini-2.5-flash");
    expect(env.EXTRACTION_CHUNK_MAX_PAGES).toBe(2);
    expect(env.EXTRACTION_CHUNK_MAX_CHARS).toBe(10_000);
    expect(env.GEMINI_TIMEOUT_MS).toBe(60_000);
    expect(env.GEMINI_MAX_RETRIES).toBe(1);
    expect(env.GEMINI_MAX_RPM).toBe(3);
    expect(env.EXTRACTION_MAX_REQUESTS_PER_RUN).toBe(10);
    expect(env.EXTRACTION_LOW_CONFIDENCE_THRESHOLD).toBe(0.7);
  });

  it("chunks large multi-page documents by page and char limits while skipping empty pages", () => {
    const pages = [
      makePage(1, "A".repeat(600)),
      makePage(2, null),
      makePage(3, "B".repeat(600)),
      makePage(4, "C".repeat(600)),
      makePage(5, "Line1\nLine2\nLine3\n" + "D".repeat(900)),
    ];

    const { chunks, skippedPageNumbers } = buildExtractionChunks(pages, {
      maxPages: 2,
      maxChars: 1100,
    });

    expect(skippedPageNumbers).toEqual([2]);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    expect(chunks[0].pageStart).toBe(1);
    expect(chunks.some((c) => c.pageStart === 5 && c.pageEnd === 5)).toBe(
      true
    );
  });

  it("classifies DPR documents using metadata and text signals", () => {
    const boqClassification = classifyDocumentForExtraction("BOQ", [
      makePage(1, "Bill of Quantities Item 1.01 MoRTH 301.1 Unit Rate Amount"),
    ]);
    expect(boqClassification.recommendedCategories).toContain(
      "BOQ_INFORMATION"
    );

    const geotechClassification = classifyDocumentForExtraction("GEOTECH", [
      makePage(1, "Borehole BH-1 SPT N-value Groundwater Level CBR 8%"),
    ]);
    expect(geotechClassification.recommendedCategories).toContain(
      "GEOTECHNICAL_INFORMATION"
    );
  });

  it("verifies evidence snippets, detects mismatches, missing pages, and low confidence", () => {
    const pagesByNumber = new Map<number, PageRecord>([
      [
        1,
        makePage(
          1,
          "Four-laning of NH-44 corridor from Km 12.000 to Km 54.500 in Haryana.\nDesign Speed: 100 km/h."
        ),
      ],
    ]);

    const verified = verifyExtractionCandidate(
      {
        category: "PROJECT_METADATA",
        fieldKey: "designSpeed",
        itemLabel: "Design Speed",
        extractedValue: "100 km/h",
        sourceDocumentId: "doc-1",
        sourcePageNumber: 1,
        evidenceSnippet: "Design Speed:   100 km/h.",
        confidence: 0.92,
        extractionStatus: "EXTRACTED",
        rawModelOutput: {},
        dedupKey: "PROJECT_METADATA:designSpeed",
      },
      {
        actualDocumentId: "doc-1",
        pagesByNumber,
        lowConfidenceThreshold: 0.7,
      }
    );
    expect(verified.extractionStatus).toBe("EXTRACTED");
    expect(verified.verificationStatus).toBe("VERIFIED");
    expect(verified.verificationMethod).toBe("WHITESPACE_NORMALIZED");
    expect(verified.normalizedValue).toEqual({
      numericValue: 100,
      unit: "km/h",
      rule: "speed-kmph",
    });

    const wrongPage = verifyExtractionCandidate(
      {
        category: "PROJECT_METADATA",
        fieldKey: "state",
        itemLabel: "State",
        extractedValue: "Haryana",
        sourceDocumentId: "doc-1",
        sourcePageNumber: 99,
        evidenceSnippet: "Haryana",
        confidence: 0.95,
        extractionStatus: "EXTRACTED",
        rawModelOutput: {},
        dedupKey: "PROJECT_METADATA:state",
      },
      {
        actualDocumentId: "doc-1",
        pagesByNumber,
        lowConfidenceThreshold: 0.7,
      }
    );
    expect(wrongPage.extractionStatus).toBe("NEEDS_REVIEW");
    expect(wrongPage.verificationStatus).toBe("PAGE_NOT_FOUND");

    const mismatch = verifyExtractionCandidate(
      {
        category: "PROJECT_METADATA",
        fieldKey: "state",
        itemLabel: "State",
        extractedValue: "Punjab",
        sourceDocumentId: "doc-1",
        sourcePageNumber: 1,
        evidenceSnippet: "located in Punjab state",
        confidence: 0.95,
        extractionStatus: "EXTRACTED",
        rawModelOutput: {},
        dedupKey: "PROJECT_METADATA:state",
      },
      {
        actualDocumentId: "doc-1",
        pagesByNumber,
        lowConfidenceThreshold: 0.7,
      }
    );
    expect(mismatch.extractionStatus).toBe("NEEDS_REVIEW");
    expect(mismatch.verificationStatus).toBe("SNIPPET_MISMATCH");

    const lowConf = verifyExtractionCandidate(
      {
        category: "PROJECT_METADATA",
        fieldKey: "state",
        itemLabel: "State",
        extractedValue: "Haryana",
        sourceDocumentId: "doc-1",
        sourcePageNumber: 1,
        evidenceSnippet: "in Haryana.",
        confidence: 0.45,
        extractionStatus: "EXTRACTED",
        rawModelOutput: {},
        dedupKey: "PROJECT_METADATA:state",
      },
      {
        actualDocumentId: "doc-1",
        pagesByNumber,
        lowConfidenceThreshold: 0.7,
      }
    );
    expect(lowConf.extractionStatus).toBe("LOW_CONFIDENCE");
    expect(lowConf.verificationStatus).toBe("VERIFIED");

    const notFound = verifyExtractionCandidate(
      {
        category: "PROJECT_METADATA",
        fieldKey: "packageInformation",
        itemLabel: "Package Information",
        extractedValue: null,
        sourceDocumentId: "doc-1",
        sourcePageNumber: null,
        evidenceSnippet: null,
        confidence: 0,
        extractionStatus: "NOT_FOUND",
        rawModelOutput: {},
        dedupKey: "PROJECT_METADATA:packageInformation",
      },
      {
        actualDocumentId: "doc-1",
        pagesByNumber,
        lowConfidenceThreshold: 0.7,
      }
    );
    expect(notFound.extractionStatus).toBe("NOT_FOUND");
    expect(notFound.verificationStatus).toBe("NOT_APPLICABLE");
  });

  it("handles missing API key, malformed JSON, invalid Zod payload, timeouts, rate limits, and API errors", async () => {
    const chunk = buildExtractionChunks([makePage(1, "Sample DPR text")], {
      maxPages: 1,
      maxChars: 5000,
    }).chunks[0];

    const baseParams = {
      documentId: "doc-1",
      fileName: "sample.pdf",
      documentClassification: "Main DPR Technical Report",
      categories: ["BOQ_INFORMATION"] as ["BOQ_INFORMATION"],
      chunk,
    };

    const noKeyClient = new GeminiExtractionClient({ apiKey: "" });
    await expect(noKeyClient.extractChunk(baseParams)).rejects.toThrow(
      GeminiConfigurationError
    );

    const badJsonClient = new GeminiExtractionClient({
      apiKey: "secret-key-value",
      maxRetries: 0,
      generateFn: async () => "{not-valid-json",
    });
    await expect(badJsonClient.extractChunk(baseParams)).rejects.toThrow(
      GeminiMalformedResponseError
    );

    const badZodClient = new GeminiExtractionClient({
      apiKey: "secret-key-value",
      maxRetries: 0,
      generateFn: async () =>
        JSON.stringify({
          BOQ_INFORMATION: { items: [{ invalidField: true }] },
        }),
    });
    await expect(badZodClient.extractChunk(baseParams)).rejects.toThrow(
      GeminiMalformedResponseError
    );

    const timeoutClient = new GeminiExtractionClient({
      apiKey: "secret-key-value",
      timeoutMs: 25,
      maxRetries: 1,
      baseRetryDelayMs: 5,
      generateFn: async (_prompt, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    });
    await expect(timeoutClient.extractChunk(baseParams)).rejects.toThrow(
      GeminiTimeoutError
    );

    let rateAttempts = 0;
    const rateRetrySuccessClient = new GeminiExtractionClient({
      apiKey: "secret-key-value",
      maxRetries: 2,
      baseRetryDelayMs: 5,
      generateFn: async () => {
        rateAttempts += 1;
        if (rateAttempts === 1) {
          throw new ApiError({ message: "Quota exceeded", status: 429 });
        }
        return JSON.stringify({ BOQ_INFORMATION: { items: [] } });
      },
    });
    const retried = await rateRetrySuccessClient.extractChunk(baseParams);
    expect(rateAttempts).toBe(2);
    expect(retried.parsed.BOQ_INFORMATION?.items).toEqual([]);

    const rateExhaustedClient = new GeminiExtractionClient({
      apiKey: "secret-key-value",
      maxRetries: 1,
      baseRetryDelayMs: 5,
      generateFn: async () => {
        throw new ApiError({ message: "Rate limit", status: 429 });
      },
    });
    await expect(rateExhaustedClient.extractChunk(baseParams)).rejects.toThrow(
      GeminiRateLimitError
    );

    const apiSecretClient = new GeminiExtractionClient({
      apiKey: "MY-SECRET-API-KEY-123",
      maxRetries: 0,
      generateFn: async () => {
        throw new ApiError({
          message: "Rejected key MY-SECRET-API-KEY-123",
          status: 403,
        });
      },
    });
    await expect(apiSecretClient.extractChunk(baseParams)).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GeminiApiError &&
        !err.message.includes("MY-SECRET-API-KEY-123")
    );
  });
});
