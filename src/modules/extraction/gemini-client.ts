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

export class GeminiRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiRateLimitError";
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
  if (error instanceof GeminiRateLimitError || error instanceof GeminiTimeoutError) {
    return true;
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
      msg.includes("429") ||
      msg.includes("rate limit") ||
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

export class GeminiExtractionClient implements ExtractionLlmClient {
  readonly modelName: string;
  private readonly apiKey: string | undefined;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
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
    generateFn?: (prompt: string, signal: AbortSignal) => Promise<string>;
  }) {
    const env = getEnv();
    this.apiKey = options?.apiKey ?? env.GEMINI_API_KEY;
    this.modelName = options?.modelName ?? env.GEMINI_MODEL;
    this.timeoutMs = options?.timeoutMs ?? env.GEMINI_TIMEOUT_MS;
    this.maxRetries = options?.maxRetries ?? env.GEMINI_MAX_RETRIES;
    this.baseRetryDelayMs = options?.baseRetryDelayMs ?? 500;
    this.generateFn = options?.generateFn;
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

        let mappedError: Error;
        if (error instanceof GeminiConfigurationError) {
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
            `Gemini request timed out after ${this.timeoutMs} ms for chunk ${params.chunk.chunkIndex + 1}.`
          );
        } else if (error instanceof ApiError && error.status === 429) {
          mappedError = new GeminiRateLimitError(
            "Gemini API rate limit exceeded (HTTP 429)."
          );
        } else if (error instanceof ApiError) {
          mappedError = new GeminiApiError(
            redactSecret(
              `Gemini API error (${error.status}): ${error.message}`,
              this.apiKey
            ),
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
          const delayMs = this.baseRetryDelayMs * Math.pow(2, attempt);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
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
