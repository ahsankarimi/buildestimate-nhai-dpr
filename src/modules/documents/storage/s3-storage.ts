import { createHash, createHmac } from "node:crypto";
import {
  normalizeSafeStorageKey,
  StorageConfigurationError,
  StorageObjectNotFoundError,
  StorageProviderError,
} from "./errors";
import type {
  FileStorageAdapter,
  PresignedDownloadUrlResult,
  PresignedUploadUrlResult,
  PutObjectOptions,
  StorageRangeReader,
  StoredObjectMetadata,
} from "./types";

export interface S3StorageConfig {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  fetchFn?: typeof fetch;
  nowFn?: () => Date;
}

const EMPTY_PAYLOAD_SHA256 =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data).digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeS3KeyPath(storageKey: string): string {
  return storageKey.split("/").map(encodeRfc3986).join("/");
}

function formatAmzDates(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service = "s3"
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

export function redactStorageSecret(
  message: string,
  secrets: { accessKeyId?: string; secretAccessKey?: string }
): string {
  let sanitized = message;
  for (const secret of [secrets.secretAccessKey, secrets.accessKeyId]) {
    if (secret && secret.trim().length > 0) {
      sanitized = sanitized.split(secret).join("[REDACTED]");
    }
  }
  return sanitized;
}

export class S3CompatibleStorage implements FileStorageAdapter {
  readonly providerName = "s3" as const;

  private readonly bucket: string;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly baseEndpoint: URL;
  private readonly forcePathStyle: boolean;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => Date;

  constructor(config: S3StorageConfig) {
    const bucket = config.bucket?.trim();
    const region = (config.region || "auto").trim();
    const accessKeyId = config.accessKeyId?.trim();
    const secretAccessKey = config.secretAccessKey?.trim();

    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new StorageConfigurationError(
        "S3-compatible storage requires S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY."
      );
    }

    const endpointRaw =
      config.endpoint?.trim() || `https://s3.${region}.amazonaws.com`;
    let parsedEndpoint: URL;
    try {
      parsedEndpoint = new URL(endpointRaw);
    } catch {
      throw new StorageConfigurationError(
        "S3_ENDPOINT must be a valid http:// or https:// URL."
      );
    }

    if (
      (parsedEndpoint.protocol !== "https:" &&
        parsedEndpoint.protocol !== "http:") ||
      !parsedEndpoint.hostname
    ) {
      throw new StorageConfigurationError(
        "S3_ENDPOINT must use http:// or https:// with a valid hostname."
      );
    }

    this.bucket = bucket;
    this.region = region;
    this.accessKeyId = accessKeyId;
    this.secretAccessKey = secretAccessKey;
    this.baseEndpoint = parsedEndpoint;
    // Cloudflare R2 and custom S3 endpoints typically use path-style URLs.
    this.forcePathStyle = config.forcePathStyle ?? Boolean(config.endpoint);
    this.fetchFn = config.fetchFn ?? fetch;
    this.nowFn = config.nowFn ?? (() => new Date());
  }

  private buildObjectTarget(storageKey: string): {
    url: URL;
    canonicalUri: string;
    hostHeader: string;
  } {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const encodedKey = encodeS3KeyPath(safeKey);
    const url = new URL(this.baseEndpoint.toString());
    const basePath = url.pathname.replace(/\/+$/, "");

    if (this.forcePathStyle) {
      const canonicalUri = `${basePath}/${encodeRfc3986(this.bucket)}/${encodedKey}`;
      url.pathname = canonicalUri;
      return {
        url,
        canonicalUri,
        hostHeader: url.host,
      };
    }

    url.hostname = `${this.bucket}.${url.hostname}`;
    const canonicalUri = `${basePath}/${encodedKey}`;
    url.pathname = canonicalUri;
    return {
      url,
      canonicalUri,
      hostHeader: url.host,
    };
  }

  private buildSignedHeaders(params: {
    method: string;
    canonicalUri: string;
    hostHeader: string;
    payloadHash: string;
    extraHeaders?: Record<string, string>;
  }): Record<string, string> {
    const { amzDate, dateStamp } = formatAmzDates(this.nowFn());
    const headersMap = new Map<string, string>([
      ["host", params.hostHeader],
      ["x-amz-content-sha256", params.payloadHash],
      ["x-amz-date", amzDate],
    ]);

    for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
      headersMap.set(k.toLowerCase(), v.trim());
    }

    const sortedKeys = Array.from(headersMap.keys()).sort();
    const canonicalHeaders = sortedKeys
      .map((k) => `${k}:${headersMap.get(k)}\n`)
      .join("");
    const signedHeaders = sortedKeys.join(";");

    const canonicalRequest = [
      params.method.toUpperCase(),
      params.canonicalUri,
      "",
      canonicalHeaders,
      signedHeaders,
      params.payloadHash,
    ].join("\n");

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const signingKey = deriveSigningKey(
      this.secretAccessKey,
      dateStamp,
      this.region
    );
    const signature = createHmac("sha256", signingKey)
      .update(stringToSign)
      .digest("hex");

    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const out: Record<string, string> = {
      Authorization: authorization,
      "x-amz-content-sha256": params.payloadHash,
      "x-amz-date": amzDate,
    };

    for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
      out[k] = v;
    }

    return out;
  }

  private async sendSignedRequest(params: {
    method: string;
    storageKey: string;
    body?: Uint8Array;
    extraHeaders?: Record<string, string>;
  }): Promise<Response> {
    const target = this.buildObjectTarget(params.storageKey);
    const payloadHash = params.body
      ? sha256Hex(params.body)
      : EMPTY_PAYLOAD_SHA256;

    const headers = this.buildSignedHeaders({
      method: params.method,
      canonicalUri: target.canonicalUri,
      hostHeader: target.hostHeader,
      payloadHash,
      extraHeaders: params.extraHeaders,
    });

    try {
      return await this.fetchFn(target.url.toString(), {
        method: params.method,
        headers,
        body: params.body ? new Uint8Array(params.body) : undefined,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw new StorageProviderError(
        redactStorageSecret(`S3 storage request failed: ${msg}`, {
          accessKeyId: this.accessKeyId,
          secretAccessKey: this.secretAccessKey,
        })
      );
    }
  }

  async put(
    storageKey: string,
    data: Buffer,
    options?: PutObjectOptions
  ): Promise<StoredObjectMetadata> {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const contentType = options?.contentType ?? "application/pdf";

    const response = await this.sendSignedRequest({
      method: "PUT",
      storageKey: safeKey,
      body: data,
      extraHeaders: {
        "Content-Type": contentType,
        "If-None-Match": "*",
      },
    });

    if (!response.ok) {
      throw new StorageProviderError(
        `Failed to upload object "${safeKey}" (HTTP ${response.status}).`,
        response.status
      );
    }

    const etag = response.headers.get("etag") ?? undefined;
    return {
      storageKey: safeKey,
      sizeBytes: data.byteLength,
      contentType,
      ...(etag ? { etag } : {}),
    };
  }

  async read(storageKey: string): Promise<Buffer> {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const response = await this.sendSignedRequest({
      method: "GET",
      storageKey: safeKey,
    });

    if (response.status === 404) {
      throw new StorageObjectNotFoundError(safeKey);
    }
    if (!response.ok) {
      throw new StorageProviderError(
        `Failed to read object "${safeKey}" (HTTP ${response.status}).`,
        response.status
      );
    }

    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  }

  async delete(storageKey: string): Promise<void> {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const response = await this.sendSignedRequest({
      method: "DELETE",
      storageKey: safeKey,
    });

    if (response.status === 404 || response.status === 204 || response.ok) {
      return;
    }

    throw new StorageProviderError(
      `Failed to delete object "${safeKey}" (HTTP ${response.status}).`,
      response.status
    );
  }

  async exists(storageKey: string): Promise<boolean> {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const response = await this.sendSignedRequest({
      method: "HEAD",
      storageKey: safeKey,
    });

    if (response.status === 404) {
      return false;
    }
    if (response.ok) {
      return true;
    }

    throw new StorageProviderError(
      `Failed to check object existence for "${safeKey}" (HTTP ${response.status}).`,
      response.status
    );
  }

  async stat(storageKey: string): Promise<{
    sizeBytes: number;
    contentType?: string;
    etag?: string;
  }> {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const response = await this.sendSignedRequest({
      method: "HEAD",
      storageKey: safeKey,
    });

    if (response.status === 404) {
      throw new StorageObjectNotFoundError(safeKey);
    }
    if (!response.ok) {
      throw new StorageProviderError(
        `Failed to stat object "${safeKey}" (HTTP ${response.status}).`,
        response.status
      );
    }

    const rawLength = response.headers.get("content-length");
    const sizeBytes = rawLength !== null ? Number(rawLength) : NaN;
    if (!Number.isFinite(sizeBytes) || sizeBytes < 0) {
      throw new StorageProviderError(
        `Missing or invalid Content-Length for object "${safeKey}".`,
        response.status
      );
    }

    const contentType = response.headers.get("content-type") ?? undefined;
    const etag = response.headers.get("etag") ?? undefined;
    return {
      sizeBytes,
      ...(contentType ? { contentType } : {}),
      ...(etag ? { etag } : {}),
    };
  }

  async openRangeReader(storageKey: string): Promise<StorageRangeReader> {
    const safeKey = normalizeSafeStorageKey(storageKey);
    const info = await this.stat(safeKey);
    const sizeBytes = info.sizeBytes;
    let closed = false;

    return {
      sizeBytes,
      readRange: async (begin: number, end: number): Promise<Uint8Array> => {
        if (closed) {
          throw new Error("Range reader is already closed.");
        }
        if (
          !Number.isInteger(begin) ||
          !Number.isInteger(end) ||
          begin < 0 ||
          end < begin ||
          end > sizeBytes
        ) {
          throw new RangeError(
            `Invalid byte range [${begin}, ${end}) for object size ${sizeBytes}.`
          );
        }

        const length = end - begin;
        if (length === 0) {
          return new Uint8Array(0);
        }

        const response = await this.sendSignedRequest({
          method: "GET",
          storageKey: safeKey,
          extraHeaders: {
            Range: `bytes=${begin}-${end - 1}`,
          },
        });

        if (response.status === 404) {
          throw new StorageObjectNotFoundError(safeKey);
        }
        if (response.status !== 206 && response.status !== 200) {
          throw new StorageProviderError(
            `Range read failed for "${safeKey}" (HTTP ${response.status}).`,
            response.status
          );
        }

        const bytes = new Uint8Array(await response.arrayBuffer());
        if (response.status === 200 && bytes.byteLength > length) {
          return bytes.slice(begin, end);
        }
        return bytes;
      },
      close: async (): Promise<void> => {
        closed = true;
      },
    };
  }

  private createPresignedUrl(params: {
    method: "GET" | "PUT";
    storageKey: string;
    expiresInSeconds?: number;
    queryParams?: Record<string, string>;
    signedHeadersMap?: Record<string, string>;
  }): { url: string; expiresAt: string } {
    const target = this.buildObjectTarget(params.storageKey);
    const now = this.nowFn();
    const expiresIn = Math.min(
      Math.max(Math.floor(params.expiresInSeconds ?? 300), 60),
      3600
    );
    const { amzDate, dateStamp } = formatAmzDates(now);
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;

    const headerMap = new Map<string, string>([["host", target.hostHeader]]);
    for (const [k, v] of Object.entries(params.signedHeadersMap ?? {})) {
      headerMap.set(k.toLowerCase(), v.trim());
    }

    const sortedHeaderKeys = Array.from(headerMap.keys()).sort();
    const canonicalHeaders = sortedHeaderKeys
      .map((k) => `${k}:${headerMap.get(k)}\n`)
      .join("");
    const signedHeaders = sortedHeaderKeys.join(";");

    const queryEntries = new Map<string, string>([
      ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
      ["X-Amz-Credential", `${this.accessKeyId}/${credentialScope}`],
      ["X-Amz-Date", amzDate],
      ["X-Amz-Expires", String(expiresIn)],
      ["X-Amz-SignedHeaders", signedHeaders],
    ]);

    for (const [k, v] of Object.entries(params.queryParams ?? {})) {
      queryEntries.set(k, v);
    }

    const canonicalQueryString = Array.from(queryEntries.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join("&");

    const canonicalRequest = [
      params.method,
      target.canonicalUri,
      canonicalQueryString,
      canonicalHeaders,
      signedHeaders,
      "UNSIGNED-PAYLOAD",
    ].join("\n");

    const stringToSign = [
      "AWS4-HMAC-SHA256",
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join("\n");

    const signingKey = deriveSigningKey(
      this.secretAccessKey,
      dateStamp,
      this.region
    );
    const signature = createHmac("sha256", signingKey)
      .update(stringToSign)
      .digest("hex");

    const finalUrl = `${target.url.origin}${target.canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
    const expiresAt = new Date(now.getTime() + expiresIn * 1000).toISOString();
    return { url: finalUrl, expiresAt };
  }

  async createPresignedUploadUrl(params: {
    storageKey: string;
    contentType: string;
    contentLength?: number;
    expiresInSeconds?: number;
  }): Promise<PresignedUploadUrlResult> {
    const headers: Record<string, string> = {
      "Content-Type": params.contentType,
    };
    if (params.contentLength !== undefined) {
      headers["Content-Length"] = String(params.contentLength);
    }

    const signed = this.createPresignedUrl({
      method: "PUT",
      storageKey: params.storageKey,
      expiresInSeconds: params.expiresInSeconds,
      signedHeadersMap: headers,
    });

    return {
      url: signed.url,
      method: "PUT",
      headers,
      expiresAt: signed.expiresAt,
    };
  }

  async createPresignedDownloadUrl(params: {
    storageKey: string;
    fileName?: string;
    download?: boolean;
    expiresInSeconds?: number;
  }): Promise<PresignedDownloadUrlResult> {
    const queryParams: Record<string, string> = {};
    if (params.fileName) {
      const safeDispositionName = params.fileName.replace(/["\\\r\n]/g, "_");
      const dispositionType = params.download ? "attachment" : "inline";
      queryParams["response-content-disposition"] =
        `${dispositionType}; filename="${safeDispositionName}"`;
      queryParams["response-content-type"] = "application/pdf";
    }

    const signed = this.createPresignedUrl({
      method: "GET",
      storageKey: params.storageKey,
      expiresInSeconds: params.expiresInSeconds,
      queryParams,
    });

    return {
      url: signed.url,
      method: "GET",
      expiresAt: signed.expiresAt,
    };
  }
}
