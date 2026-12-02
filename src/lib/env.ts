import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
const OCR_PROVIDERS = ["auto", "tesseract-cli", "disabled"] as const;

const envSchema = z.object({
  DATABASE_URL: z
    .string()
    .trim()
    .min(1, "DATABASE_URL is required and must not be empty.")
    .refine(
      (value) =>
        value === ":memory:" ||
        value.startsWith("file:") ||
        value.startsWith("libsql://") ||
        value.startsWith("https://") ||
        value.startsWith("http://"),
      {
        message:
          "DATABASE_URL must start with file:, libsql://, http://, https://, or be :memory:.",
      }
    ),
  DATABASE_AUTH_TOKEN: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
  APP_NAME: z
    .string()
    .trim()
    .min(1)
    .default("BuildEstimate AI - NHAI DPR Intelligence"),
  LOG_LEVEL: z.enum(LOG_LEVELS).default("info"),
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  STORAGE_ROOT: z
    .string()
    .trim()
    .min(1)
    .default("./storage/uploads"),
  MAX_UPLOAD_SIZE_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .max(524_288_000)
    .default(52_428_800),
  OCR_PROVIDER: z.enum(OCR_PROVIDERS).default("auto"),
  OCR_LANGUAGE: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_+]+$/, "OCR_LANGUAGE must contain valid language codes.")
    .default("eng"),
  GEMINI_API_KEY: z
    .string()
    .trim()
    .optional()
    .transform((value) => (value && value.length > 0 ? value : undefined)),
  GEMINI_MODEL: z
    .string()
    .trim()
    .min(1)
    .default("gemini-2.5-flash"),
  GEMINI_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300_000)
    .default(60_000),
  GEMINI_MAX_RETRIES: z.coerce
    .number()
    .int()
    .min(0)
    .max(6)
    .default(1),
  GEMINI_MAX_RPM: z.coerce
    .number()
    .int()
    .min(0)
    .max(1000)
    .default(3),
  GEMINI_RETRY_BASE_DELAY_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(60_000)
    .default(2_000),
  GEMINI_RETRY_MAX_DELAY_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(300_000)
    .default(60_000),
  EXTRACTION_CONSECUTIVE_429_ABORT_THRESHOLD: z.coerce
    .number()
    .int()
    .min(1)
    .max(20)
    .default(3),
  EXTRACTION_MAX_REQUESTS_PER_RUN: z.coerce
    .number()
    .int()
    .min(1)
    .max(500)
    .default(10),
  EXTRACTION_CHUNK_MAX_PAGES: z.coerce
    .number()
    .int()
    .min(1)
    .max(20)
    .default(2),
  EXTRACTION_CHUNK_MAX_CHARS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(100_000)
    .default(10_000),
  EXTRACTION_LOW_CONFIDENCE_THRESHOLD: z.coerce
    .number()
    .min(0)
    .max(1)
    .default(0.7),
});

export type AppEnv = z.infer<typeof envSchema>;

function loadDotEnvIfNeeded(source: NodeJS.ProcessEnv): void {
  if (source.DATABASE_URL || typeof process.loadEnvFile !== "function") {
    return;
  }

  const envPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), ".env");
  if (existsSync(envPath)) {
    process.loadEnvFile(envPath);
  }
}

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const parsed = envSchema.safeParse(rawEnv);

  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => {
        const field = issue.path.join(".") || "env";
        return `${field}: ${issue.message}`;
      })
      .join("; ");

    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return parsed.data;
}

export function getEnv(): AppEnv {
  loadDotEnvIfNeeded(process.env);
  return parseEnv(process.env);
}
