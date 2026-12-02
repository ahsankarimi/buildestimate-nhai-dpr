import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkDatabaseHealth,
  configureSqlitePragmas,
  createDatabaseConnection,
  getDatabaseConnection,
  redactDatabaseSecret,
} from "@/db";
import {
  isLocalDatabaseUrl,
  isRemoteDatabaseUrl,
  requiresDatabaseAuthToken,
} from "@/lib/env";

describe("database configuration and remote libSQL compatibility", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalAuthToken = process.env.DATABASE_AUTH_TOKEN;

  afterEach(() => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }

    if (originalAuthToken === undefined) {
      delete process.env.DATABASE_AUTH_TOKEN;
    } else {
      process.env.DATABASE_AUTH_TOKEN = originalAuthToken;
    }
  });

  it("classifies local vs remote database URLs accurately", () => {
    expect(isLocalDatabaseUrl("file:./data/nhai-dpr.db")).toBe(true);
    expect(isLocalDatabaseUrl(":memory:")).toBe(true);
    expect(isRemoteDatabaseUrl("file:./data/nhai-dpr.db")).toBe(false);

    expect(isRemoteDatabaseUrl("libsql://example-db.turso.io")).toBe(true);
    expect(isRemoteDatabaseUrl("https://example-db.turso.io")).toBe(true);
    expect(requiresDatabaseAuthToken("libsql://example-db.turso.io")).toBe(true);
    expect(requiresDatabaseAuthToken("https://example-db.turso.io")).toBe(true);
    expect(requiresDatabaseAuthToken("http://127.0.0.1:8080")).toBe(false);
    expect(requiresDatabaseAuthToken("http://remote.example.com:8080")).toBe(true);
  });

  it("creates an in-memory local SQLite connection and checks health without touching disk", async () => {
    const conn = createDatabaseConnection({ url: "file::memory:" });
    try {
      const health = await checkDatabaseHealth(conn);
      expect(health.connected).toBe(true);
      expect(health.schemaReady).toBe(false);
      expect(health.dialect).toBe("sqlite");
    } finally {
      conn.client.close();
    }
  });

  it("fails clearly when remote URL is configured without authToken and never falls back to local", () => {
    expect(() =>
      createDatabaseConnection({
        url: "libsql://example-db.turso.io",
      })
    ).toThrow(/DATABASE_AUTH_TOKEN/i);

    process.env.DATABASE_URL = "libsql://example-db.turso.io";
    delete process.env.DATABASE_AUTH_TOKEN;

    expect(() => getDatabaseConnection()).toThrow(/DATABASE_AUTH_TOKEN/i);
  });

  it("fails clearly on invalid or malformed database URLs", () => {
    expect(() =>
      createDatabaseConnection({
        url: "postgres://localhost:5432/nhai",
      })
    ).toThrow(/Invalid database configuration/i);

    expect(() =>
      createDatabaseConnection({
        url: "libsql://",
        authToken: "sample-token",
      })
    ).toThrow(/Invalid database configuration/i);
  });

  it("creates a remote libSQL client lazily without making network calls when constructed", () => {
    const conn = createDatabaseConnection({
      url: "libsql://example-db.turso.io",
      authToken: "sample-remote-token",
    });

    try {
      expect(conn.url).toBe("libsql://example-db.turso.io");
      expect(conn.client).toBeDefined();
      expect(conn.db).toBeDefined();
      expect(JSON.stringify({ url: conn.url })).not.toContain(
        "sample-remote-token"
      );
    } finally {
      conn.client.close();
    }
  });

  it("applies WAL and busy_timeout pragmas only for file-backed SQLite, not remote libSQL", async () => {
    const localExecuted: string[] = [];
    const localMockClient = {
      execute: vi.fn(async (stmt: string) => {
        localExecuted.push(stmt);
        return { rows: [] };
      }),
    };
    await configureSqlitePragmas(
      localMockClient as never,
      "file:./data/sample.db"
    );
    expect(localExecuted).toEqual([
      "PRAGMA foreign_keys = ON;",
      "PRAGMA journal_mode = WAL;",
      "PRAGMA busy_timeout = 5000;",
    ]);

    const remoteExecuted: string[] = [];
    const remoteMockClient = {
      execute: vi.fn(async (stmt: string) => {
        remoteExecuted.push(stmt);
        return { rows: [] };
      }),
    };
    await configureSqlitePragmas(
      remoteMockClient as never,
      "libsql://example-db.turso.io"
    );
    expect(remoteExecuted).toEqual(["PRAGMA foreign_keys = ON;"]);
  });

  it("redacts auth tokens and Bearer credentials from error messages", () => {
    const secret = "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.fake";
    const redacted = redactDatabaseSecret(
      `Auth failed with Bearer ${secret} and raw ${secret}`,
      secret
    );
    expect(redacted).not.toContain(secret);
    expect(redacted).toContain("Bearer [REDACTED]");
    expect(redacted).toContain("[REDACTED]");
  });
});
