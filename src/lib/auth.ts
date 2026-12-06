import { createHash, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import type { AppEnv } from "./env";

export const DEMO_SESSION_COOKIE_NAME = "nhai_dpr_demo_session";
export const DEMO_SESSION_MAX_AGE_SECONDS = 12 * 60 * 60; // 12 hours

export const VISITOR_WORKSPACE_COOKIE_NAME = "nhai_dpr_visitor_workspace";
export const VISITOR_WORKSPACE_MAX_AGE_SECONDS = 4 * 60 * 60; // 4 hours

export interface DemoSessionPayload {
  v: 1;
  sub: "demo-reviewer";
  iat: number;
  exp: number;
  jti: string;
}

export interface VisitorWorkspacePayload {
  v: 1;
  sub: "visitor-workspace";
  wid: string;
  pid: string;
  iat: number;
  exp: number;
  jti: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const normalized =
    mod === 0 ? padded : padded + "=".repeat(4 - mod);
  return new Uint8Array(Buffer.from(normalized, "base64"));
}

async function importHmacKey(
  secret: string,
  usage: "sign" | "verify"
): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage]
  );
}

/**
 * Compares a candidate password against the configured demo password in
 * constant time by hashing both inputs to fixed 32-byte SHA-256 digests.
 */
export function verifyDemoPassword(
  candidate: string,
  expectedPassword: string
): boolean {
  if (!candidate || !expectedPassword) {
    return false;
  }
  const candidateDigest = createHash("sha256").update(candidate, "utf8").digest();
  const expectedDigest = createHash("sha256")
    .update(expectedPassword, "utf8")
    .digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

export async function createDemoSessionToken(
  secret: string,
  options?: { nowSeconds?: number; ttlSeconds?: number }
): Promise<string> {
  if (!secret || secret.trim().length < 32) {
    throw new Error("DEMO_SESSION_SECRET must be at least 32 characters.");
  }

  const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = options?.ttlSeconds ?? DEMO_SESSION_MAX_AGE_SECONDS;

  const payload: DemoSessionPayload = {
    v: 1,
    sub: "demo-reviewer",
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    jti: globalThis.crypto.randomUUID(),
  };

  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, "sign");
  const signature = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(payloadB64)
  );

  return `${payloadB64}.${toBase64Url(new Uint8Array(signature))}`;
}

export async function verifyDemoSessionToken(
  token: string | undefined | null,
  secret: string,
  options?: { nowSeconds?: number }
): Promise<DemoSessionPayload | null> {
  if (!token || !secret || secret.trim().length < 32) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return null;
  }

  const signatureBytes = fromBase64Url(sigB64);
  if (!signatureBytes || signatureBytes.byteLength !== 32) {
    return null;
  }

  try {
    const key = await importHmacKey(secret, "verify");
    const validSig = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      new Uint8Array(signatureBytes),
      textEncoder.encode(payloadB64)
    );
    if (!validSig) {
      return null;
    }

    const payloadBytes = fromBase64Url(payloadB64);
    if (!payloadBytes) {
      return null;
    }

    const parsed = JSON.parse(
      textDecoder.decode(payloadBytes)
    ) as Partial<DemoSessionPayload>;

    if (
      parsed.v !== 1 ||
      parsed.sub !== "demo-reviewer" ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.jti !== "string" ||
      parsed.jti.length === 0
    ) {
      return null;
    }

    const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSeconds) {
      return null;
    }

    return parsed as DemoSessionPayload;
  } catch {
    return null;
  }
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function createVisitorWorkspaceToken(
  secret: string,
  params: {
    workspaceId: string;
    projectId: string;
    jti?: string;
    nowSeconds?: number;
    ttlSeconds?: number;
  }
): Promise<{ token: string; jti: string; expiresAtSeconds: number }> {
  if (!secret || secret.trim().length < 32) {
    throw new Error("DEMO_SESSION_SECRET must be at least 32 characters.");
  }
  if (!UUID_REGEX.test(params.workspaceId) || !UUID_REGEX.test(params.projectId)) {
    throw new Error("Workspace and project IDs must be valid UUIDs.");
  }

  const nowSeconds = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = params.ttlSeconds ?? VISITOR_WORKSPACE_MAX_AGE_SECONDS;
  const jti = params.jti ?? globalThis.crypto.randomUUID();
  const expiresAtSeconds = nowSeconds + ttlSeconds;

  const payload: VisitorWorkspacePayload = {
    v: 1,
    sub: "visitor-workspace",
    wid: params.workspaceId.toLowerCase(),
    pid: params.projectId.toLowerCase(),
    iat: nowSeconds,
    exp: expiresAtSeconds,
    jti,
  };

  const payloadB64 = toBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret, "sign");
  const signature = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    textEncoder.encode(payloadB64)
  );

  return {
    token: `${payloadB64}.${toBase64Url(new Uint8Array(signature))}`,
    jti,
    expiresAtSeconds,
  };
}

export async function verifyVisitorWorkspaceToken(
  token: string | undefined | null,
  secret: string,
  options?: { nowSeconds?: number }
): Promise<VisitorWorkspacePayload | null> {
  if (!token || !secret || secret.trim().length < 32) {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) {
    return null;
  }

  const signatureBytes = fromBase64Url(sigB64);
  if (!signatureBytes || signatureBytes.byteLength !== 32) {
    return null;
  }

  try {
    const key = await importHmacKey(secret, "verify");
    const validSig = await globalThis.crypto.subtle.verify(
      "HMAC",
      key,
      new Uint8Array(signatureBytes),
      textEncoder.encode(payloadB64)
    );
    if (!validSig) {
      return null;
    }

    const payloadBytes = fromBase64Url(payloadB64);
    if (!payloadBytes) {
      return null;
    }

    const parsed = JSON.parse(
      textDecoder.decode(payloadBytes)
    ) as Partial<VisitorWorkspacePayload>;

    if (
      parsed.v !== 1 ||
      parsed.sub !== "visitor-workspace" ||
      typeof parsed.wid !== "string" ||
      !UUID_REGEX.test(parsed.wid) ||
      typeof parsed.pid !== "string" ||
      !UUID_REGEX.test(parsed.pid) ||
      typeof parsed.iat !== "number" ||
      typeof parsed.exp !== "number" ||
      typeof parsed.jti !== "string" ||
      parsed.jti.length === 0
    ) {
      return null;
    }

    const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSeconds) {
      return null;
    }

    return parsed as VisitorWorkspacePayload;
  } catch {
    return null;
  }
}

export function sanitizeRedirectPath(rawNext: string | null | undefined): string {
  if (!rawNext) {
    return "/";
  }
  const trimmed = rawNext.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    /[\r\n\0]/.test(trimmed)
  ) {
    return "/";
  }
  // Prevent redirecting to /login in a loop
  if (trimmed === "/login" || trimmed.startsWith("/login?")) {
    return "/";
  }
  return trimmed;
}

function resolveExpectedRequestOrigin(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    request.nextUrl.protocol.replace(/:$/, "");
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  const host = request.headers.get("host")?.trim();
  if (host) {
    return `${forwardedProto}://${host}`;
  }
  return request.nextUrl.origin;
}

/**
 * Validates that state-changing requests originate from the same origin.
 * Rejects cross-site requests and mismatched Origin/Referer headers.
 */
export function validateSameOriginRequest(request: NextRequest): boolean {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite === "cross-site") {
    return false;
  }

  const expectedOrigin = resolveExpectedRequestOrigin(request);

  const origin = request.headers.get("origin");
  if (origin) {
    try {
      return new URL(origin).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  return true;
}

export function buildSessionCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax" as const,
    path: "/",
    maxAge: DEMO_SESSION_MAX_AGE_SECONDS,
  };
}

export function buildVisitorWorkspaceCookieOptions(
  isProduction: boolean,
  maxAgeSeconds: number = VISITOR_WORKSPACE_MAX_AGE_SECONDS
) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}

export function buildClearedSessionCookieOptions(isProduction: boolean) {
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax" as const,
    path: "/",
    maxAge: 0,
  };
}

export function isDemoAuthActive(env: Pick<AppEnv, "NODE_ENV" | "DEMO_ACCESS_PASSWORD" | "DEMO_SESSION_SECRET">): boolean {
  if (env.NODE_ENV === "production") {
    return true;
  }
  return Boolean(env.DEMO_ACCESS_PASSWORD && env.DEMO_SESSION_SECRET);
}
