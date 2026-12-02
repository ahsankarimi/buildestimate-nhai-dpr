import { ApiError } from "@google/genai";
import { describe, expect, it } from "vitest";
import type { ExtractionChunk } from "@/modules/extraction/chunker";
import {
  GeminiApiError,
  GeminiConfigurationError,
  GeminiExtractionClient,
  GeminiMalformedResponseError,
  GeminiRateLimitError,
  GeminiRequestBudgetExceededError,
  GeminiTimeoutError,
} from "@/modules/extraction/gemini-client";
import { PROMPT_VERSION, SCHEMA_VERSION } from "@/modules/extraction/schemas";

const SAMPLE_CHUNK: ExtractionChunk = {
  chunkIndex: 0,
  pageStart: 1,
  pageEnd: 2,
  charCount: 120,
  segments: [
    {
      pageNumber: 1,
      pageId: "page-1",
      text: "Project Name: NH-753B 4-Laning Corridor Length: 48.5 km",
    },
  ],
  formattedPromptText:
    "--- PAGE 1 ---\nProject Name: NH-753B 4-Laning Corridor Length: 48.5 km",
};

const BASE_PARAMS = {
  documentId: "doc-123",
  fileName: "sample.pdf",
  documentClassification: "Main DPR Technical Report",
  categories: ["BOQ_INFORMATION" as const],
  chunk: SAMPLE_CHUNK,
};

function validGeminiJsonResponse(): string {
  return JSON.stringify({
    BOQ_INFORMATION: {
      items: [
        {
          extractedValue: {
            itemNumber: "1.01",
            morthSpecRef: "301.1",
            description: "Clearing and Grubbing",
            unit: "Ha",
            quantity: 125.5,
            rate: 45200,
            amount: 5672600,
          },
          sourceDocumentId: "doc-123",
          sourcePageNumber: 1,
          evidenceSnippet: "Project Name: NH-753B 4-Laning Corridor Length: 48.5 km",
          confidence: 0.95,
          extractionStatus: "EXTRACTED",
        },
      ],
    },
  });
}

describe("GeminiExtractionClient 429 resilience & error handling", () => {
  it("preserves HTTP 429 quota metadata on non-exhausted rate limit and retries up to maxRetries", async () => {
    let attempts = 0;
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      modelName: "gemini-2.5-flash",
      maxRetries: 2,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        attempts += 1;
        throw new ApiError({
          status: 429,
          message: JSON.stringify({
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "Rate limit exceeded for requests per minute.",
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                  violations: [
                    {
                      quotaMetric: "generativelanguage.googleapis.com/generate_content_requests_per_minute",
                      quotaValue: "15",
                    },
                  ],
                },
              ],
            },
          }),
        });
      },
    });

    let caught: unknown;
    try {
      await client.extractChunk(BASE_PARAMS);
    } catch (err) {
      caught = err;
    }

    expect(attempts).toBe(3);
    expect(caught).toBeInstanceOf(GeminiRateLimitError);
    const rateErr = caught as GeminiRateLimitError;
    expect(rateErr.statusCode).toBe(429);
    expect(rateErr.providerCode).toBe("RESOURCE_EXHAUSTED");
    expect(rateErr.quotaMetric).toBe(
      "generativelanguage.googleapis.com/generate_content_requests_per_minute"
    );
    expect(rateErr.isQuotaExhausted).toBe(false);
  });

  it("respects bounded RetryInfo retryDelay on 429 and succeeds on retry", async () => {
    let attempts = 0;
    const t0 = Date.now();
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 1,
      baseRetryDelayMs: 0,
      maxRetryDelayMs: 2000,
      maxRpm: 0,
      generateFn: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new ApiError({
            status: 429,
            message: JSON.stringify({
              error: {
                code: 429,
                status: "RESOURCE_EXHAUSTED",
                message: "Please retry in 25ms.",
                details: [
                  {
                    "@type": "type.googleapis.com/google.rpc.RetryInfo",
                    retryDelay: "25ms",
                  },
                ],
              },
            }),
          });
        }
        return validGeminiJsonResponse();
      },
    });

    const out = await client.extractChunk(BASE_PARAMS);
    expect(attempts).toBe(2);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(20);
    expect(out.parsed.BOQ_INFORMATION?.items[0]?.extractedValue?.itemNumber).toBe(
      "1.01"
    );
  });

  it("handles 429 with malformed or non-JSON message safely without throwing parse errors", async () => {
    let attempts = 0;
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 1,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        attempts += 1;
        throw new ApiError({
          status: 429,
          message: "Plain text 429 response {not valid json",
        });
      },
    });

    let caught: unknown;
    try {
      await client.extractChunk(BASE_PARAMS);
    } catch (err) {
      caught = err;
    }

    expect(attempts).toBe(2);
    expect(caught).toBeInstanceOf(GeminiRateLimitError);
    const rateErr = caught as GeminiRateLimitError;
    expect(rateErr.isQuotaExhausted).toBe(false);
    expect(rateErr.message).toContain("Plain text 429 response");
  });

  it("stops retrying immediately when confirmed daily quota exhaustion is detected", async () => {
    let attempts = 0;
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 3,
      baseRetryDelayMs: 100,
      maxRpm: 0,
      generateFn: async () => {
        attempts += 1;
        throw new ApiError({
          status: 429,
          message: JSON.stringify({
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "You exceeded your current quota, please check your plan and billing details.",
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.QuotaFailure",
                  violations: [
                    {
                      quotaMetric: "generativelanguage.googleapis.com/generate_requests_per_model_per_day",
                      quotaValue: "0",
                    },
                  ],
                },
              ],
            },
          }),
        });
      },
    });

    let caught: unknown;
    try {
      await client.extractChunk(BASE_PARAMS);
    } catch (err) {
      caught = err;
    }

    expect(attempts).toBe(1);
    expect(caught).toBeInstanceOf(GeminiRateLimitError);
    expect((caught as GeminiRateLimitError).isQuotaExhausted).toBe(true);
  });

  it("retries HTTP 503 service unavailable and recovers or throws GeminiApiError(503)", async () => {
    let attempts = 0;
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 2,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new ApiError({
            status: 503,
            message: "Service temporarily unavailable",
          });
        }
        return validGeminiJsonResponse();
      },
    });

    const ok = await client.extractChunk(BASE_PARAMS);
    expect(attempts).toBe(3);
    expect(ok.modelName).toBe("gemini-2.5-flash");

    const failingClient = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 1,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        throw new ApiError({ status: 503, message: "Backend down" });
      },
    });
    await expect(failingClient.extractChunk(BASE_PARAMS)).rejects.toBeInstanceOf(
      GeminiApiError
    );
  });

  it("retries timeout / AbortError and throws GeminiTimeoutError after maxRetries", async () => {
    let attempts = 0;
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      timeoutMs: 1000,
      maxRetries: 1,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        attempts += 1;
        const err = new Error("The operation was aborted");
        err.name = "AbortError";
        throw err;
      },
    });

    await expect(client.extractChunk(BASE_PARAMS)).rejects.toBeInstanceOf(
      GeminiTimeoutError
    );
    expect(attempts).toBe(2);
  });

  it("does not retry malformed JSON responses and redacts API key secrets from errors", async () => {
    const secret = "AIzaSySecretKeyDoNotLeak999";
    let malformedAttempts = 0;
    const malformedClient = new GeminiExtractionClient({
      apiKey: secret,
      maxRetries: 2,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        malformedAttempts += 1;
        return "{not-valid-json";
      },
    });

    await expect(malformedClient.extractChunk(BASE_PARAMS)).rejects.toBeInstanceOf(
      GeminiMalformedResponseError
    );
    expect(malformedAttempts).toBe(1);

    const leakyClient = new GeminiExtractionClient({
      apiKey: secret,
      maxRetries: 0,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      generateFn: async () => {
        throw new ApiError({
          status: 429,
          message: `Quota exceeded for key=${secret}`,
        });
      },
    });

    let caught: unknown;
    try {
      await leakyClient.extractChunk(BASE_PARAMS);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(GeminiRateLimitError);
    expect((caught as Error).message).not.toContain(secret);
    expect((caught as Error).message).toContain("[REDACTED]");
  });

  it("enforces sequential request pacing when maxRpm > 0 and preserves successful extraction output", async () => {
    const timestamps: number[] = [];
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 0,
      baseRetryDelayMs: 0,
      maxRpm: 1200, // 50ms minimum interval between requests
      generateFn: async () => {
        timestamps.push(Date.now());
        return validGeminiJsonResponse();
      },
    });

    const first = await client.extractChunk(BASE_PARAMS);
    const second = await client.extractChunk(BASE_PARAMS);

    expect(timestamps).toHaveLength(2);
    expect(timestamps[1] - timestamps[0]).toBeGreaterThanOrEqual(40);
    expect(first.promptVersion).toBe(PROMPT_VERSION);
    expect(first.schemaVersion).toBe(SCHEMA_VERSION);
    expect(second.parsed.BOQ_INFORMATION?.items[0]?.extractedValue?.itemNumber).toBe(
      "1.01"
    );
  });

  it("enforces maxRequests budget including retries before invoking SDK", async () => {
    let sdkCalls = 0;
    const client = new GeminiExtractionClient({
      apiKey: "test-secret-key-123",
      maxRetries: 3,
      baseRetryDelayMs: 0,
      maxRpm: 0,
      maxRequests: 2,
      generateFn: async () => {
        sdkCalls += 1;
        throw new ApiError({
          status: 503,
          message: "Service temporarily unavailable",
        });
      },
    });

    await expect(client.extractChunk(BASE_PARAMS)).rejects.toBeInstanceOf(
      GeminiRequestBudgetExceededError
    );
    expect(sdkCalls).toBe(2);
    expect(client.getRequestsUsed()).toBe(2);
  });

  it("rejects zero, negative, or non-integer maxRequests budgets with GeminiConfigurationError", () => {
    for (const invalid of [0, -1, Number.NaN, 501]) {
      expect(
        () =>
          new GeminiExtractionClient({
            apiKey: "test-secret-key-123",
            maxRequests: invalid,
            generateFn: async () => validGeminiJsonResponse(),
          })
      ).toThrow(GeminiConfigurationError);
    }
  });
});
