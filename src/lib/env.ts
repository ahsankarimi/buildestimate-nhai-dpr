import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const DEFAULT_CANONICAL_PROJECT_ID =
  "81cac681-a30f-440d-8330-443059aa49e8";
export const DEFAULT_SANDBOX_PROJECT_ID =
  "d0000000-0000-4000-8000-000000000002";

const VERCEL_ENVS = ["production", "preview", "development"] as const;
const LOG_LEVELS = ["debug", "info", "warn", "error"] as const;
const OCR_PROVIDERS = ["auto", "tesseract-cli", "disabled"] as const;
const STORAGE_PROVIDERS = ["local", "s3", "disabled"] as const;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLocalDatabaseUrl(url: string): boolean {
  return url === ":memory:" || url.startsWith("file:");
}

export function isRemoteDatabaseUrl(url: string): boolean {
  return (
    url.startsWith("libsql://") ||
    url.startsWith("https://") ||
    url.startsWith("http://")
  );
}

export function requiresDatabaseAuthToken(url: string): boolean {
  if (!isRemoteDatabaseUrl(url)) {
    return false;
  }
  if (url.startsWith("http://")) {
    try {
      const parsed = new URL(url);
      return !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
      return true;
    }
  }
  return true;
}

export function validateDatabaseConfig(
  url: string,
  authToken?: string
): string | null {
  const trimmedUrl = url.trim();
  if (!trimmedUrl) {
    return "DATABASE_URL is required and must not be empty.";
  }

  if (isLocalDatabaseUrl(trimmedUrl)) {
    return null;
  }

  if (!isRemoteDatabaseUrl(trimmedUrl)) {
    return "DATABASE_URL must start with file:, libsql://, http://, https://, or be :memory:.";
  }

  try {
    const parsed = new URL(trimmedUrl);
    if (!parsed.hostname) {
      return "DATABASE_URL must include a valid hostname for remote libSQL/Turso connections.";
    }
  } catch {
    return "DATABASE_URL is not a valid remote libSQL/Turso URL.";
  }

  if (requiresDatabaseAuthToken(trimmedUrl) && (!authToken || !authToken.trim())) {
    return "DATABASE_AUTH_TOKEN is required when DATABASE_URL points to a remote libSQL/Turso endpoint.";
  }

  return null;
}

export function validateStorageConfig(raw: {
  STORAGE_PROVIDER: "local" | "s3" | "disabled";
  S3_ENDPOINT?: string;
  S3_BUCKET?: string;
  S3_REGION: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
}): Array<{ field: string; message: string }> {
  if (raw.STORAGE_PROVIDER === "local" || raw.STORAGE_PROVIDER === "disabled") {
    return [];
  }

  const issues: Array<{ field: string; message: string }> = [];

  if (!raw.S3_BUCKET) {
    issues.push({
      field: "S3_BUCKET",
      message: "S3_BUCKET is required when STORAGE_PROVIDER is set to s3.",
    });
  }

  if (!raw.S3_ACCESS_KEY_ID) {
    issues.push({
      field: "S3_ACCESS_KEY_ID",
      message:
        "S3_ACCESS_KEY_ID is required when STORAGE_PROVIDER is set to s3.",
    });
  }

  if (!raw.S3_SECRET_ACCESS_KEY) {
    issues.push({
      field: "S3_SECRET_ACCESS_KEY",
      message:
        "S3_SECRET_ACCESS_KEY is required when STORAGE_PROVIDER is set to s3.",
    });
  }

  if (raw.S3_ENDPOINT) {
    try {
      const parsed = new URL(raw.S3_ENDPOINT);
      if (
        (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
        !parsed.hostname
      ) {
        issues.push({
          field: "S3_ENDPOINT",
          message:
            "S3_ENDPOINT must be a valid http:// or https:// URL with a hostname.",
        });
      }
    } catch {
      issues.push({
        field: "S3_ENDPOINT",
        message: "S3_ENDPOINT must be a valid http:// or https:// URL.",
      });
    }
  }

  return issues;
}

const WEAK_AUTH_VALUES = new Set([
  "password",
  "changeme",
  "secret",
  "admin",
  "demo",
  "123456",
  "12345678",
  "your-demo-password",
  "your-session-secret",
]);

export function validateDemoAuthConfig(raw: {
  NODE_ENV: "development" | "test" | "production";
  DEMO_ACCESS_PASSWORD?: string;
  DEMO_SESSION_SECRET?: string;
}): Array<{ field: string; message: string }> {
  const issues: Array<{ field: string; message: string }> = [];
  const hasPassword = Boolean(raw.DEMO_ACCESS_PASSWORD);
  const hasSecret = Boolean(raw.DEMO_SESSION_SECRET);

  if (hasPassword !== hasSecret) {
    if (!hasPassword) {
      issues.push({
        field: "DEMO_ACCESS_PASSWORD",
        message:
          "DEMO_ACCESS_PASSWORD is required when DEMO_SESSION_SECRET is configured.",
      });
    }
    if (!hasSecret) {
      issues.push({
        field: "DEMO_SESSION_SECRET",
        message:
          "DEMO_SESSION_SECRET is required when DEMO_ACCESS_PASSWORD is configured.",
      });
    }
    return issues;
  }

  if (raw.NODE_ENV === "production" && (!hasPassword || !hasSecret)) {
    if (!hasPassword) {
      issues.push({
        field: "DEMO_ACCESS_PASSWORD",
        message:
          "DEMO_ACCESS_PASSWORD is required in production to protect the private demo.",
      });
    }
    if (!hasSecret) {
      issues.push({
        field: "DEMO_SESSION_SECRET",
        message:
          "DEMO_SESSION_SECRET is required in production to sign demo sessions.",
      });
    }
    return issues;
  }

  if (hasPassword && raw.DEMO_ACCESS_PASSWORD) {
    if (
      raw.NODE_ENV === "production" &&
      (raw.DEMO_ACCESS_PASSWORD.length < 12 ||
        WEAK_AUTH_VALUES.has(raw.DEMO_ACCESS_PASSWORD.toLowerCase()))
    ) {
      issues.push({
        field: "DEMO_ACCESS_PASSWORD",
        message:
          "DEMO_ACCESS_PASSWORD must be at least 12 characters and not a weak placeholder in production.",
      });
    }
  }

  if (hasSecret && raw.DEMO_SESSION_SECRET) {
    if (
      raw.DEMO_SESSION_SECRET.length < 32 ||
      WEAK_AUTH_VALUES.has(raw.DEMO_SESSION_SECRET.toLowerCase())
    ) {
      issues.push({
        field: "DEMO_SESSION_SECRET",
        message:
          "DEMO_SESSION_SECRET must be at least 32 characters and not a weak placeholder.",
      });
    }
    if (
      raw.DEMO_ACCESS_PASSWORD &&
      raw.DEMO_SESSION_SECRET === raw.DEMO_ACCESS_PASSWORD
    ) {
      issues.push({
        field: "DEMO_SESSION_SECRET",
        message:
          "DEMO_SESSION_SECRET must be distinct from DEMO_ACCESS_PASSWORD.",
      });
    }
  }

  return issues;
}

export function validateUpstashRedisConfig(raw: {
  NODE_ENV: "development" | "test" | "production";
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
}): Array<{ field: string; message: string }> {
  const issues: Array<{ field: string; message: string }> = [];
  const hasUrl = Boolean(raw.UPSTASH_REDIS_REST_URL);
  const hasToken = Boolean(raw.UPSTASH_REDIS_REST_TOKEN);

  if (hasUrl !== hasToken) {
    if (!hasUrl) {
      issues.push({
        field: "UPSTASH_REDIS_REST_URL",
        message:
          "UPSTASH_REDIS_REST_URL is required when UPSTASH_REDIS_REST_TOKEN is configured.",
      });
    }
    if (!hasToken) {
      issues.push({
        field: "UPSTASH_REDIS_REST_TOKEN",
        message:
          "UPSTASH_REDIS_REST_TOKEN is required when UPSTASH_REDIS_REST_URL is configured.",
      });
    }
    return issues;
  }

  if (raw.UPSTASH_REDIS_REST_URL) {
    try {
      const parsed = new URL(raw.UPSTASH_REDIS_REST_URL);
      const allowHttp = raw.NODE_ENV !== "production";
      const validProto =
        parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:");
      if (!validProto || !parsed.hostname) {
        issues.push({
          field: "UPSTASH_REDIS_REST_URL",
          message:
            "UPSTASH_REDIS_REST_URL must be a valid https:// URL with a hostname.",
        });
      }
    } catch {
      issues.push({
        field: "UPSTASH_REDIS_REST_URL",
        message: "UPSTASH_REDIS_REST_URL must be a valid URL.",
      });
    }
  }

  return issues;
}

const envSchema = z
  .object({
    DATABASE_URL: z
      .string()
      .trim()
      .min(1, "DATABASE_URL is required and must not be empty.")
      .refine(
        (value) => isLocalDatabaseUrl(value) || isRemoteDatabaseUrl(value),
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
    STORAGE_PROVIDER: z.enum(STORAGE_PROVIDERS).default("local"),
    STORAGE_ROOT: z
      .string()
      .trim()
      .min(1)
      .default("./storage/uploads"),
    S3_ENDPOINT: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    S3_BUCKET: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    S3_REGION: z
      .string()
      .trim()
      .min(1)
      .default("auto"),
    S3_ACCESS_KEY_ID: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    S3_SECRET_ACCESS_KEY: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .optional()
      .transform((value) =>
        value === undefined ? undefined : value === "true"
      ),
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
    DEMO_ACCESS_PASSWORD: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    DEMO_SESSION_SECRET: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    PUBLIC_INTERACTIVE_DEMO: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    VERCEL_ENV: z
      .enum(VERCEL_ENVS)
      .optional(),
    PUBLIC_CANONICAL_PROJECT_ID: z
      .string()
      .uuid()
      .default(DEFAULT_CANONICAL_PROJECT_ID),
    PUBLIC_SANDBOX_PROJECT_ID: z
      .string()
      .uuid()
      .default(DEFAULT_SANDBOX_PROJECT_ID),
    UPSTASH_REDIS_REST_URL: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
    UPSTASH_REDIS_REST_TOKEN: z
      .string()
      .trim()
      .optional()
      .transform((value) => (value && value.length > 0 ? value : undefined)),
  })
  .superRefine((data, ctx) => {
    const dbError = validateDatabaseConfig(
      data.DATABASE_URL,
      data.DATABASE_AUTH_TOKEN
    );
    if (dbError) {
      const field = dbError.includes("DATABASE_AUTH_TOKEN")
        ? "DATABASE_AUTH_TOKEN"
        : "DATABASE_URL";
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: dbError,
      });
    }

    for (const storageIssue of validateStorageConfig(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [storageIssue.field],
        message: storageIssue.message,
      });
    }

    for (const authIssue of validateDemoAuthConfig(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [authIssue.field],
        message: authIssue.message,
      });
    }

    for (const redisIssue of validateUpstashRedisConfig(data)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [redisIssue.field],
        message: redisIssue.message,
      });
    }

    if (data.PUBLIC_CANONICAL_PROJECT_ID === data.PUBLIC_SANDBOX_PROJECT_ID) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["PUBLIC_SANDBOX_PROJECT_ID"],
        message:
          "PUBLIC_SANDBOX_PROJECT_ID must be distinct from PUBLIC_CANONICAL_PROJECT_ID.",
      });
    }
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
