import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";

describe("parseEnv", () => {
  it("parses valid local SQLite configuration and applies defaults", () => {
    const env = parseEnv({
      DATABASE_URL: "file:./data/nhai-dpr.db",
      DATABASE_AUTH_TOKEN: "",
    });

    expect(env.DATABASE_URL).toBe("file:./data/nhai-dpr.db");
    expect(env.DATABASE_AUTH_TOKEN).toBeUndefined();
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.APP_NAME).toBe("BuildEstimate AI - NHAI DPR Intelligence");
  });

  it("accepts remote libsql URL with auth token", () => {
    const env = parseEnv({
      DATABASE_URL: "libsql://example-db.turso.io",
      DATABASE_AUTH_TOKEN: "sample-token-value",
      LOG_LEVEL: "debug",
      NODE_ENV: "production",
      DEMO_ACCESS_PASSWORD: "Strong-Demo-Password-2026!",
      DEMO_SESSION_SECRET: "0123456789abcdef0123456789abcdef0123456789abcdef",
    });

    expect(env.DATABASE_URL).toBe("libsql://example-db.turso.io");
    expect(env.DATABASE_AUTH_TOKEN).toBe("sample-token-value");
    expect(env.LOG_LEVEL).toBe("debug");
    expect(env.NODE_ENV).toBe("production");
  });

  it("throws when remote libsql or https URL is missing DATABASE_AUTH_TOKEN", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "libsql://example-db.turso.io",
      })
    ).toThrow(/DATABASE_AUTH_TOKEN/i);

    expect(() =>
      parseEnv({
        DATABASE_URL: "https://example-db.turso.io",
        DATABASE_AUTH_TOKEN: "   ",
      })
    ).toThrow(/DATABASE_AUTH_TOKEN/i);
  });

  it("rejects malformed remote libSQL URLs without hostname", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "libsql://",
        DATABASE_AUTH_TOKEN: "sample-token-value",
      })
    ).toThrow(/DATABASE_URL/i);
  });

  it("never exposes DATABASE_AUTH_TOKEN in parseEnv error messages", () => {
    const secretToken = "super-secret-turso-token-12345";
    let caughtMessage = "";
    try {
      parseEnv({
        DATABASE_URL: "postgres://invalid-host/db",
        DATABASE_AUTH_TOKEN: secretToken,
      });
    } catch (error) {
      caughtMessage = error instanceof Error ? error.message : String(error);
    }

    expect(caughtMessage).toContain("DATABASE_URL");
    expect(caughtMessage).not.toContain(secretToken);
  });

  it("throws when DATABASE_URL is missing or empty", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL/i);
    expect(() => parseEnv({ DATABASE_URL: "   " })).toThrow(/DATABASE_URL/i);
  });

  it("throws when DATABASE_URL uses an unsupported scheme", () => {
    expect(() =>
      parseEnv({ DATABASE_URL: "postgres://localhost:5432/db" })
    ).toThrow(/DATABASE_URL/i);
  });

  it("defaults EXTRACTION_MAX_REQUESTS_PER_RUN to 10, allows valid overrides, and rejects zero/negative/invalid values", () => {
    const defaultEnv = parseEnv({ DATABASE_URL: "file:./data/demo.db" });
    expect(defaultEnv.EXTRACTION_MAX_REQUESTS_PER_RUN).toBe(10);

    const overrideEnv = parseEnv({
      DATABASE_URL: "file:./data/demo.db",
      EXTRACTION_MAX_REQUESTS_PER_RUN: "12",
    });
    expect(overrideEnv.EXTRACTION_MAX_REQUESTS_PER_RUN).toBe(12);

    for (const invalid of ["0", "-1", "", "abc", "501"]) {
      expect(() =>
        parseEnv({
          DATABASE_URL: "file:./data/demo.db",
          EXTRACTION_MAX_REQUESTS_PER_RUN: invalid,
        })
      ).toThrow(/EXTRACTION_MAX_REQUESTS_PER_RUN/i);
    }
  });
});
