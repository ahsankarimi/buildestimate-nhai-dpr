import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { DocumentType } from "@/db/schema";

export interface DirectUploadTokenPayload {
  v: 1;
  uploadId: string;
  projectId: string;
  storageKey: string;
  fileName: string;
  title: string;
  documentType: DocumentType;
  expectedSizeBytes: number;
  expectedContentType: "application/pdf";
  exp: number;
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    return null;
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  return Buffer.from(mod === 0 ? padded : padded + "=".repeat(4 - mod), "base64");
}

function resolveUploadTokenSecret(explicitSecret?: string): string {
  const candidate =
    explicitSecret ??
    process.env.DEMO_SESSION_SECRET ??
    process.env.S3_SECRET_ACCESS_KEY;

  if (!candidate || candidate.trim().length < 16) {
    throw new Error(
      "Direct upload token signing requires DEMO_SESSION_SECRET or S3_SECRET_ACCESS_KEY."
    );
  }

  return createHash("sha256")
    .update(`nhai-dpr-upload-token:${candidate}`)
    .digest("hex");
}

export function signDirectUploadToken(
  payload: DirectUploadTokenPayload,
  secretOverride?: string
): string {
  const secret = resolveUploadTokenSecret(secretOverride);
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(payloadB64).digest();
  return `${payloadB64}.${toBase64Url(sig)}`;
}

export function verifyDirectUploadToken(
  token: string,
  options?: { secretOverride?: string; nowSeconds?: number }
): DirectUploadTokenPayload | null {
  if (!token) {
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

  let secret: string;
  try {
    secret = resolveUploadTokenSecret(options?.secretOverride);
  } catch {
    return null;
  }

  const providedSig = fromBase64Url(sigB64);
  if (!providedSig) {
    return null;
  }
  const expectedSig = createHmac("sha256", secret).update(payloadB64).digest();
  if (
    providedSig.byteLength !== expectedSig.byteLength ||
    !timingSafeEqual(providedSig, expectedSig)
  ) {
    return null;
  }

  const payloadBuf = fromBase64Url(payloadB64);
  if (!payloadBuf) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      payloadBuf.toString("utf8")
    ) as Partial<DirectUploadTokenPayload>;

    if (
      parsed.v !== 1 ||
      typeof parsed.uploadId !== "string" ||
      typeof parsed.projectId !== "string" ||
      typeof parsed.storageKey !== "string" ||
      typeof parsed.fileName !== "string" ||
      typeof parsed.title !== "string" ||
      typeof parsed.documentType !== "string" ||
      typeof parsed.expectedSizeBytes !== "number" ||
      parsed.expectedContentType !== "application/pdf" ||
      typeof parsed.exp !== "number"
    ) {
      return null;
    }

    const nowSeconds = options?.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSeconds) {
      return null;
    }

    return parsed as DirectUploadTokenPayload;
  } catch {
    return null;
  }
}
