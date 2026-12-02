import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/env";
import {
  createStorageAdapter,
  LocalFileStorage,
  normalizeSafeStorageKey,
  redactStorageSecret,
  S3CompatibleStorage,
  StorageConfigurationError,
  StorageObjectNotFoundError,
  StoragePathError,
  StorageProviderError,
} from "@/modules/documents/storage";

describe("object storage provider abstraction & S3/R2 compatibility", () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    process.env = { ...envBackup };
  });

  it("defaults to local storage provider and preserves local behavior", () => {
    const env = parseEnv({
      DATABASE_URL: "file:./data/nhai-dpr.db",
    });

    expect(env.STORAGE_PROVIDER).toBe("local");
    expect(env.STORAGE_ROOT).toBe("./storage/uploads");

    process.env.DATABASE_URL = "file:./data/nhai-dpr.db";
    delete process.env.STORAGE_PROVIDER;
    const adapter = createStorageAdapter();
    expect(adapter).toBeInstanceOf(LocalFileStorage);
    expect(adapter.providerName).toBe("local");
  });

  it("fails clearly when STORAGE_PROVIDER=s3 is missing required credentials and never falls back to local", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "file:./data/nhai-dpr.db",
        STORAGE_PROVIDER: "s3",
      })
    ).toThrow(/S3_BUCKET.*S3_ACCESS_KEY_ID.*S3_SECRET_ACCESS_KEY/i);

    process.env.DATABASE_URL = "file:./data/nhai-dpr.db";
    process.env.STORAGE_PROVIDER = "s3";
    delete process.env.S3_BUCKET;
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;

    expect(() => createStorageAdapter()).toThrow(/S3_BUCKET/i);

    expect(
      () =>
        new S3CompatibleStorage({
          bucket: "",
          region: "auto",
          accessKeyId: "",
          secretAccessKey: "",
        })
    ).toThrow(StorageConfigurationError);
  });

  it("rejects invalid S3_ENDPOINT URLs and never leaks S3_SECRET_ACCESS_KEY in parseEnv errors", () => {
    const secret = "r2-secret-key-should-never-leak";
    let caught = "";
    try {
      parseEnv({
        DATABASE_URL: "file:./data/nhai-dpr.db",
        STORAGE_PROVIDER: "s3",
        S3_BUCKET: "nhai-dpr",
        S3_ACCESS_KEY_ID: "access-123",
        S3_SECRET_ACCESS_KEY: secret,
        S3_ENDPOINT: "not-a-valid-url",
      });
    } catch (error) {
      caught = error instanceof Error ? error.message : String(error);
    }

    expect(caught).toContain("S3_ENDPOINT");
    expect(caught).not.toContain(secret);
  });

  it("selects S3CompatibleStorage when STORAGE_PROVIDER=s3 is validly configured", () => {
    process.env.DATABASE_URL = "file:./data/nhai-dpr.db";
    process.env.STORAGE_PROVIDER = "s3";
    process.env.S3_ENDPOINT = "https://acct.r2.cloudflarestorage.com";
    process.env.S3_BUCKET = "nhai-dpr-demo";
    process.env.S3_REGION = "auto";
    process.env.S3_ACCESS_KEY_ID = "test-access-key";
    process.env.S3_SECRET_ACCESS_KEY = "test-secret-key";

    const adapter = createStorageAdapter();
    expect(adapter).toBeInstanceOf(S3CompatibleStorage);
    expect(adapter.providerName).toBe("s3");
  });

  it("rejects path traversal and invalid storage keys consistently", () => {
    expect(normalizeSafeStorageKey("projects/p1/doc1.pdf")).toBe(
      "projects/p1/doc1.pdf"
    );
    expect(() => normalizeSafeStorageKey("../secret.pdf")).toThrow(
      StoragePathError
    );
    expect(() => normalizeSafeStorageKey("/etc/passwd")).toThrow(
      StoragePathError
    );
    expect(() => normalizeSafeStorageKey("bad\0key.pdf")).toThrow(
      StoragePathError
    );
  });

  it("handles put, stat, exists, read, delete, and HTTP Range reads against mocked S3/R2 responses", async () => {
    const store = new Map<string, { body: Buffer; contentType: string }>();
    const recordedRequests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
    }> = [];

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      recordedRequests.push({ url, method, headers });

      const key = new URL(url).pathname.replace(/^\/nhai-dpr-demo\//, "");

      if (method === "PUT") {
        const buf = Buffer.from(init?.body as Uint8Array);
        store.set(key, {
          body: buf,
          contentType: headers["Content-Type"] ?? "application/pdf",
        });
        return new Response(null, {
          status: 200,
          headers: { etag: '"etag-123"' },
        });
      }

      const entry = store.get(key);
      if (!entry) {
        return new Response(null, { status: 404 });
      }

      if (method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(entry.body.byteLength),
            "content-type": entry.contentType,
            etag: '"etag-123"',
          },
        });
      }

      if (method === "DELETE") {
        store.delete(key);
        return new Response(null, { status: 204 });
      }

      if (method === "GET") {
        const rangeHeader = headers.Range ?? headers.range;
        if (rangeHeader) {
          const match = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
          if (match) {
            const start = Number(match[1]);
            const end = Number(match[2]);
            const slice = entry.body.subarray(start, end + 1);
            return new Response(new Uint8Array(slice), {
              status: 206,
              headers: {
                "content-length": String(slice.byteLength),
                "content-range": `bytes ${start}-${end}/${entry.body.byteLength}`,
              },
            });
          }
        }
        return new Response(new Uint8Array(entry.body), {
          status: 200,
          headers: {
            "content-length": String(entry.body.byteLength),
            "content-type": entry.contentType,
          },
        });
      }

      return new Response(null, { status: 405 });
    });

    const storage = new S3CompatibleStorage({
      bucket: "nhai-dpr-demo",
      region: "auto",
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      fetchFn: mockFetch,
      nowFn: () => new Date("2026-12-02T10:00:00.000Z"),
    });

    const payload = Buffer.from("%PDF-1.7 sample-bytes-0123456789");
    const putMeta = await storage.put("projects/p1/d1.pdf", payload, {
      contentType: "application/pdf",
    });

    expect(putMeta.storageKey).toBe("projects/p1/d1.pdf");
    expect(putMeta.sizeBytes).toBe(payload.byteLength);
    expect(putMeta.etag).toBe('"etag-123"');
    expect(recordedRequests[0].url).toBe(
      "https://acct.r2.cloudflarestorage.com/nhai-dpr-demo/projects/p1/d1.pdf"
    );
    expect(recordedRequests[0].headers.Authorization).toContain(
      "AWS4-HMAC-SHA256"
    );
    expect(recordedRequests[0].headers["If-None-Match"]).toBe("*");

    expect(await storage.exists("projects/p1/d1.pdf")).toBe(true);
    expect(await storage.exists("projects/p1/missing.pdf")).toBe(false);

    const stat = await storage.stat("projects/p1/d1.pdf");
    expect(stat.sizeBytes).toBe(payload.byteLength);
    expect(stat.contentType).toBe("application/pdf");

    const rangeReader = await storage.openRangeReader("projects/p1/d1.pdf");
    expect(rangeReader.sizeBytes).toBe(payload.byteLength);
    const slice = await rangeReader.readRange(0, 8);
    expect(Buffer.from(slice).toString("utf8")).toBe("%PDF-1.7");
    await expect(rangeReader.readRange(0, payload.byteLength + 1)).rejects.toThrow(
      RangeError
    );
    await rangeReader.close();
    await expect(rangeReader.readRange(0, 4)).rejects.toThrow(/closed/i);

    const fullRead = await storage.read("projects/p1/d1.pdf");
    expect(fullRead.equals(payload)).toBe(true);

    await storage.delete("projects/p1/d1.pdf");
    expect(await storage.exists("projects/p1/d1.pdf")).toBe(false);
    await expect(storage.read("projects/p1/d1.pdf")).rejects.toThrow(
      StorageObjectNotFoundError
    );
  });

  it("generates SigV4 presigned upload and download URLs without exposing secretAccessKey", async () => {
    const secret = "super-secret-r2-key";
    const storage = new S3CompatibleStorage({
      bucket: "nhai-dpr-demo",
      region: "auto",
      accessKeyId: "test-access-key",
      secretAccessKey: secret,
      endpoint: "https://acct.r2.cloudflarestorage.com",
      nowFn: () => new Date("2026-12-02T10:00:00.000Z"),
    });

    const upload = await storage.createPresignedUploadUrl({
      storageKey: "projects/p1/large.pdf",
      contentType: "application/pdf",
      contentLength: 1024,
      expiresInSeconds: 300,
    });
    expect(upload.method).toBe("PUT");
    expect(upload.headers["Content-Type"]).toBe("application/pdf");
    expect(upload.url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
    expect(upload.url).toContain("X-Amz-Signature=");
    expect(upload.url).not.toContain(secret);

    const download = await storage.createPresignedDownloadUrl({
      storageKey: "projects/p1/large.pdf",
      fileName: "NH 753B.pdf",
      download: true,
      expiresInSeconds: 300,
    });
    expect(download.method).toBe("GET");
    expect(download.url).toContain("response-content-disposition=");
    expect(download.url).toContain("X-Amz-Signature=");
    expect(download.url).not.toContain(secret);
  });

  it("redacts storage secrets on network/provider errors", async () => {
    const secret = "secret-access-key-999";
    const storage = new S3CompatibleStorage({
      bucket: "nhai-dpr-demo",
      region: "auto",
      accessKeyId: "access-key-999",
      secretAccessKey: secret,
      endpoint: "https://acct.r2.cloudflarestorage.com",
      fetchFn: vi.fn(async () => {
        throw new Error(`network failure with ${secret}`);
      }),
    });

    await expect(storage.exists("projects/p1/d1.pdf")).rejects.toThrow(
      StorageProviderError
    );

    const redacted = redactStorageSecret(`failed ${secret}`, {
      secretAccessKey: secret,
    });
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("[REDACTED]");
  });
});
