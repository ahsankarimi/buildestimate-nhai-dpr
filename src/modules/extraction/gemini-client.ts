import { ApiError, GoogleGenAI } from "@google/genai";
import type { ExtractionCategory } from "@/db/schema/extraction";
import { getEnv } from "@/lib/env";
import type { ExtractionChunk } from "./chunker";
import {
  chunkExtractionResponseSchema,
  PROMPT_VERSION,
  SCHEMA_VERSION,
  type ChunkExtractionResponse,
} from "./schemas";

export class GeminiConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiConfigurationError";
  }
}

export class GeminiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiTimeoutError";
  }
}

export interface GeminiRateLimitMetadata {
  statusCode?: number;
  providerCode?: string;
  quotaMetric?: string;
  retryAfterMs?: number;
  isQuotaExhausted?: boolean;
}

export class GeminiRateLimitError extends Error {
  readonly statusCode: number;
  readonly providerCode?: string;
  readonly quotaMetric?: string;
  readonly retryAfterMs?: number;
  readonly isQuotaExhausted: boolean;

  constructor(message: string, metadata: GeminiRateLimitMetadata = {}) {
    super(message);
    this.name = "GeminiRateLimitError";
    this.statusCode = metadata.statusCode ?? 429;
    this.providerCode = metadata.providerCode;
    this.quotaMetric = metadata.quotaMetric;
    this.retryAfterMs = metadata.retryAfterMs;
    this.isQuotaExhausted = metadata.isQuotaExhausted ?? false;
  }
}

export class GeminiRequestBudgetExceededError extends Error {
  readonly requestsUsed: number;
  readonly maxRequests: number;

  constructor(requestsUsed: number, maxRequests: number) {
    super(
      `Gemini request budget reached (${requestsUsed}/${maxRequests} requests used in this run).`
    );
    this.name = "GeminiRequestBudgetExceededError";
    this.requestsUsed = requestsUsed;
    this.maxRequests = maxRequests;
  }
}

export class GeminiApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 502) {
    super(message);
    this.name = "GeminiApiError";
    this.statusCode = statusCode;
  }
}

export class GeminiMalformedResponseError extends Error {
  readonly rawText: string;

  constructor(message: string, rawText: string) {
    super(message);
    this.name = "GeminiMalformedResponseError";
    this.rawText = rawText;
  }
}

export interface ExtractChunkParams {
  documentId: string;
  fileName: string;
  documentClassification: string;
  categories: ExtractionCategory[];
  chunk: ExtractionChunk;
}

export interface ExtractChunkOutput {
  modelName: string;
  promptVersion: string;
  schemaVersion: string;
  rawText: string;
  parsed: ChunkExtractionResponse;
}

export interface ExtractionLlmClient {
  readonly modelName: string;
  extractChunk(params: ExtractChunkParams): Promise<ExtractChunkOutput>;
  getRequestsUsed?(): number;
}

const SYSTEM_INSTRUCTION = `You are a civil engineering data extraction engine for NHAI Detailed Project Reports (DPRs).
Extract ONLY facts explicitly stated in the provided document pages.
CRITICAL RULES:
1. Return strictly valid JSON matching the requested schema.
2. Every extracted field/item MUST include: extractedValue, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence (0 to 1), extractionStatus ("EXTRACTED" | "NOT_FOUND" | "NEEDS_REVIEW" | "LOW_CONFIDENCE").
3. If a field is NOT explicitly present in the provided pages, set extractedValue: null, sourcePageNumber: null, evidenceSnippet: null, confidence: 0, extractionStatus: "NOT_FOUND".
4. Never invent quantities, rates, amounts, dimensions, MoRTH/IRC standards, page numbers, or evidence snippets.
5. evidenceSnippet MUST be an exact verbatim quote copied from the referenced "--- PAGE N ---" block.
6. Preserve original units and original source wording inside extractedValue. Do not validate engineering compliance or compute missing totals.`;

export function buildExtractionUserPrompt(params: ExtractChunkParams): string {
  const categoryInstructions: Record<ExtractionCategory, string> = {
    PROJECT_METADATA: `PROJECT_METADATA: { projectName, nationalHighwayNumber, state, startingLocation, endingLocation, projectCorridorLength, designSpeed, numberOfLanes, projectType, estimatedProjectCost, packageInformation } (each field must be an object { extractedValue, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus })`,
    HIGHWAY_ALIGNMENT: `HIGHWAY_ALIGNMENT: { chainageStart, chainageEnd, existingRoadLength, proposedRoadLength, alignmentSections: { extractedValue: string[] | null, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }, majorJunctions: { extractedValue: string[] | null, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }, rightOfWay } (every field including alignmentSections and majorJunctions must be a wrapped object, never a raw array)`,
    BOQ_INFORMATION: `BOQ_INFORMATION: { items: [{ extractedValue: { itemNumber, morthSpecRef, description, unit, quantity, rate, amount }, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }] }`,
    BRIDGES_STRUCTURES: `BRIDGES_STRUCTURES: { structures: [{ extractedValue: { bridgeIdentification, chainage, structureType, spanArrangement, totalLength, carriagewayWidth, numberOfSpans, foundationType, otherDimensions }, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }] }`,
    PAVEMENT_DESIGN: `PAVEMENT_DESIGN: { layers: [{ extractedValue: { pavementLayer, material, layerThickness, cbrValues, designParameters }, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }] }`,
    GEOTECHNICAL_INFORMATION: `GEOTECHNICAL_INFORMATION: { records: [{ extractedValue: { soilType, boreholeInformation, soilInvestigationResults, groundwaterLevel, cbr, laboratoryTestResults }, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }] }`,
    TECHNICAL_SCHEDULE: `TECHNICAL_SCHEDULE: { activities: [{ extractedValue: { activity, duration, startInfo, endInfo, dependencies, milestones }, sourceDocumentId, sourcePageNumber, evidenceSnippet, confidence, extractionStatus }] }`,
  };

  const requestedBlocks = params.categories
    .map((cat) => `- ${categoryInstructions[cat]}`)
    .join("\n");

  return [
    `Document ID: ${params.documentId}`,
    `Filename: ${params.fileName}`,
    `Classification: ${params.documentClassification}`,
    `Chunk Pages: ${params.chunk.pageStart} to ${params.chunk.pageEnd}`,
    `Always set sourceDocumentId to "${params.documentId}".`,
    "",
    "Extract ONLY these top-level JSON keys:",
    requestedBlocks,
    "",
    "Source Pages:",
    params.chunk.formattedPromptText,
  ].join("\n");
}

function stripJsonCodeFence(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1].trim() : trimmed;
}

export function parseGeminiJsonResponse(rawText: string): ChunkExtractionResponse {
  if (!rawText || rawText.trim().length === 0) {
    throw new GeminiMalformedResponseError(
      "Gemini returned an empty response.",
      rawText ?? ""
    );
  }

  const cleaned = stripJsonCodeFence(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch {
    throw new GeminiMalformedResponseError(
      "Gemini returned malformed JSON.",
      rawText
    );
  }

  const validated = chunkExtractionResponseSchema.safeParse(parsedJson);
  if (!validated.success) {
    const details = validated.error.issues
      .slice(0, 5)
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new GeminiMalformedResponseError(
      `Gemini JSON failed Zod schema validation: ${details}`,
      rawText
    );
  }

  return validated.data;
}

function isRetryableError(error: unknown): boolean {
  if (error instanceof GeminiRateLimitError) {
    return !error.isQuotaExhausted;
  }
  if (error instanceof GeminiTimeoutError) {
    return true;
  }
  if (error instanceof GeminiApiError) {
    return error.statusCode === 429 || error.statusCode >= 500;
  }
  if (error instanceof ApiError) {
    return error.status === 429 || error.status >= 500;
  }
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    return (
      error.name === "AbortError" ||
      msg.includes("timeout") ||
      msg.includes("timed out") ||
      msg.includes("econnreset") ||
      msg.includes("etimedout")
    );
  }
  return false;
}

function redactSecret(message: string, secret?: string): string {
  if (!secret) return message;
  return message.split(secret).join("[REDACTED]");
}

function parseRetryDelayMs(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const msMatch = /^(\d+(?:\.\d+)?)ms$/i.exec(trimmed);
  if (msMatch) {
    const ms = Math.ceil(Number(msMatch[1]));
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  }
  const secMatch = /^(\d+(?:\.\d+)?)s$/i.exec(trimmed);
  if (secMatch) {
    const ms = Math.ceil(Number(secMatch[1]) * 1000);
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  }
  if (/^\d+$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  }
  return undefined;
}

interface ParsedProviderError {
  providerCode?: string;
  providerMessage?: string;
  quotaMetric?: string;
  retryAfterMs?: number;
  isQuotaExhausted: boolean;
}

function tryParseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      try {
        const parsed = JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function parseGeminiProviderError(
  error: ApiError,
  apiKey?: string
): ParsedProviderError {
  const redactedRaw = redactSecret(error.message ?? "", apiKey);
  const root = tryParseJsonObject(redactedRaw);
  const errObj =
    root && root.error && typeof root.error === "object" && !Array.isArray(root.error)
      ? (root.error as Record<string, unknown>)
      : root;

  const providerCode =
    errObj && typeof errObj.status === "string" ? errObj.status : undefined;
  const providerMessage =
    errObj && typeof errObj.message === "string"
      ? redactSecret(errObj.message, apiKey)
      : redactedRaw || undefined;

  let quotaMetric: string | undefined;
  let retryAfterMs: number | undefined;
  let hasZeroQuotaValue = false;

  const details = errObj && Array.isArray(errObj.details) ? errObj.details : [];
  for (const detail of details) {
    if (!detail || typeof detail !== "object") continue;
    const d = detail as Record<string, unknown>;
    if (Array.isArray(d.violations) && d.violations.length > 0) {
      const v = d.violations[0] as Record<string, unknown>;
      if (typeof v.quotaMetric === "string") {
        quotaMetric = v.quotaMetric;
      } else if (typeof v.quotaId === "string") {
        quotaMetric = v.quotaId;
      }
      if (v.quotaValue === "0" || v.quotaValue === 0) {
        hasZeroQuotaValue = true;
      }
    }
    if (typeof d.retryDelay === "string" && retryAfterMs === undefined) {
      retryAfterMs = parseRetryDelayMs(d.retryDelay);
    }
  }

  // Defensively check runtime headers if attached (not declared on exported ApiError)
  if (retryAfterMs === undefined) {
    const maybeHeaders = (error as { headers?: { get?: (name: string) => string | null } }).headers;
    const headerVal = maybeHeaders?.get?.("retry-after");
    if (headerVal) {
      retryAfterMs = parseRetryDelayMs(headerVal);
    }
  }

  const combinedText = `${quotaMetric ?? ""} ${providerMessage ?? ""}`;
  const isQuotaExhausted =
    hasZeroQuotaValue ||
    /\b(per_?day|perday|daily|rpd|tpd)\b/i.test(combinedText) ||
    /exceeded your current quota/i.test(combinedText) ||
    /limit:\s*0\b/i.test(combinedText);

  return {
    providerCode,
    providerMessage,
    quotaMetric,
    retryAfterMs,
    isQuotaExhausted,
  };
}

export class GeminiExtractionClient implements ExtractionLlmClient {
  readonly modelName: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly maxRpm: number;
  private readonly maxRequests: number;
  private lastRequestAtMs = 0;
  private requestsUsed = 0;
  private readonly generateFn?: (
    prompt: string,
    signal: AbortSignal
  ) => Promise<string>;

  constructor(options?: {
    apiKey?: string;
    modelName?: string;
    timeoutMs?: number;
    maxRetries?: number;
    baseRetryDelayMs?: number;
    maxRetryDelayMs?: number;
    maxRpm?: number;
    maxRequests?: number;
    generateFn?: (prompt: string, signal: AbortSignal) => Promise<string>;
  }) {
    const env = getEnv();
    this.apiKey = options?.apiKey ?? env.GEMINI_API_KEY;
    this.modelName = options?.modelName ?? env.GEMINI_MODEL;
    this.timeoutMs = options?.timeoutMs ?? env.GEMINI_TIMEOUT_MS;
    this.maxRetries = options?.maxRetries ?? env.GEMINI_MAX_RETRIES;
    this.baseRetryDelayMs =
      options?.baseRetryDelayMs ?? env.GEMINI_RETRY_BASE_DELAY_MS;
    this.maxRetryDelayMs =
      options?.maxRetryDelayMs ?? env.GEMINI_RETRY_MAX_DELAY_MS;
    this.maxRpm =
      options?.maxRpm ?? (options?.generateFn ? 0 : env.GEMINI_MAX_RPM);
    const rawMaxRequests =
      options?.maxRequests ?? env.EXTRACTION_MAX_REQUESTS_PER_RUN;
    if (
      !Number.isInteger(rawMaxRequests) ||
      rawMaxRequests < 1 ||
      rawMaxRequests > 500
    ) {
      throw new GeminiConfigurationError(
        `Invalid maxRequests budget (${String(rawMaxRequests)}). Must be an integer between 1 and 500.`
      );
    }
    this.maxRequests = rawMaxRequests;
    this.generateFn = options?.generateFn;
  }

  getRequestsUsed(): number {
    return this.requestsUsed;
  }

  private async waitForPacingSlot(): Promise<void> {
    if (this.maxRpm <= 0 || this.lastRequestAtMs === 0) {
      this.lastRequestAtMs = Date.now();
      return;
    }
    const minIntervalMs = Math.ceil(60_000 / this.maxRpm);
    const elapsed = Date.now() - this.lastRequestAtMs;
    const waitMs = minIntervalMs - elapsed;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    this.lastRequestAtMs = Date.now();
  }

  private async invokeSdk(prompt: string, signal: AbortSignal): Promise<string> {
    if (this.generateFn) {
      return this.generateFn(prompt, signal);
    }

    if (!this.apiKey) {
      throw new GeminiConfigurationError(
        "GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in .env to run Gemini extraction."
      );
    }

    const ai = new GoogleGenAI({
      apiKey: this.apiKey,
      apiVersion: "v1beta",
      httpOptions: { timeout: this.timeoutMs },
    });

    const response = await ai.models.generateContent({
      model: this.modelName,
      contents: prompt,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: "application/json",
        temperature: 0.1,
        abortSignal: signal,
      },
    });

    return response.text ?? "";
  }

  async extractChunk(params: ExtractChunkParams): Promise<ExtractChunkOutput> {
    if (!this.generateFn && !this.apiKey) {
      throw new GeminiConfigurationError(
        "GEMINI_API_KEY is not configured. Set GEMINI_API_KEY in .env to run Gemini extraction."
      );
    }

    const prompt = buildExtractionUserPrompt(params);
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.requestsUsed >= this.maxRequests) {
        throw new GeminiRequestBudgetExceededError(
          this.requestsUsed,
          this.maxRequests
        );
      }
      await this.waitForPacingSlot();
      if (this.requestsUsed >= this.maxRequests) {
        throw new GeminiRequestBudgetExceededError(
          this.requestsUsed,
          this.maxRequests
        );
      }
      this.requestsUsed += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const rawText = await this.invokeSdk(prompt, controller.signal);
        clearTimeout(timer);

        const parsed = parseGeminiJsonResponse(rawText);
        return {
          modelName: this.modelName,
          promptVersion: PROMPT_VERSION,
          schemaVersion: SCHEMA_VERSION,
          rawText,
          parsed,
        };
      } catch (error) {
        clearTimeout(timer);

        const requestMeta = `model=${this.modelName}, chunk=${params.chunk.chunkIndex + 1} (p.${params.chunk.pageStart}-${params.chunk.pageEnd}), attempt=${attempt + 1}/${this.maxRetries + 1}, promptChars=${prompt.length}`;

        let mappedError: Error;
        if (
          error instanceof GeminiConfigurationError ||
          error instanceof GeminiRequestBudgetExceededError
        ) {
          throw error;
        } else if (error instanceof GeminiMalformedResponseError) {
          mappedError = error;
        } else if (
          error instanceof Error &&
          (error.name === "AbortError" ||
            error.message.toLowerCase().includes("abort") ||
            error.message.toLowerCase().includes("timeout"))
        ) {
          mappedError = new GeminiTimeoutError(
            `Gemini request timed out after ${this.timeoutMs} ms (${requestMeta}).`
          );
        } else if (error instanceof ApiError && error.status === 429) {
          const parsedErr = parseGeminiProviderError(error, this.apiKey);
          const parts = [
            "Gemini API rate limit exceeded (HTTP 429)",
            parsedErr.providerCode ? `code=${parsedErr.providerCode}` : null,
            parsedErr.quotaMetric ? `quotaMetric=${parsedErr.quotaMetric}` : null,
            parsedErr.retryAfterMs !== undefined
              ? `retryAfterMs=${parsedErr.retryAfterMs}`
              : null,
            parsedErr.isQuotaExhausted ? "quotaExhausted=true" : null,
            requestMeta,
            parsedErr.providerMessage
              ? `detail=${parsedErr.providerMessage.slice(0, 300)}`
              : null,
          ].filter(Boolean);
          mappedError = new GeminiRateLimitError(parts.join("; "), {
            statusCode: 429,
            providerCode: parsedErr.providerCode,
            quotaMetric: parsedErr.quotaMetric,
            retryAfterMs: parsedErr.retryAfterMs,
            isQuotaExhausted: parsedErr.isQuotaExhausted,
          });
        } else if (error instanceof ApiError) {
          const parsedErr = parseGeminiProviderError(error, this.apiKey);
          const detail = parsedErr.providerMessage
            ? parsedErr.providerMessage.slice(0, 300)
            : redactSecret(error.message, this.apiKey);
          mappedError = new GeminiApiError(
            `Gemini API error (${error.status}; ${requestMeta}): ${detail}`,
            error.status
          );
        } else if (error instanceof Error) {
          mappedError = new Error(redactSecret(error.message, this.apiKey));
          mappedError.name = error.name;
        } else {
          mappedError = new GeminiApiError("Unknown Gemini API failure.");
        }

        lastError = mappedError;

        if (attempt < this.maxRetries && isRetryableError(mappedError)) {
          const retryAfterMs =
            mappedError instanceof GeminiRateLimitError
              ? mappedError.retryAfterMs
              : undefined;
          if (retryAfterMs !== undefined && retryAfterMs > this.maxRetryDelayMs) {
            throw mappedError;
          }
          const expDelay = Math.min(
            this.maxRetryDelayMs,
            this.baseRetryDelayMs * Math.pow(2, attempt)
          );
          const jitteredDelay =
            expDelay === 0
              ? 0
              : Math.round(expDelay * 0.5 + Math.random() * expDelay * 0.5);
          const delayMs =
            retryAfterMs !== undefined
              ? Math.min(this.maxRetryDelayMs, Math.max(jitteredDelay, retryAfterMs))
              : jitteredDelay;
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
          continue;
        }

        throw mappedError;
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new GeminiApiError("Gemini extraction failed after retries.");
  }
}
