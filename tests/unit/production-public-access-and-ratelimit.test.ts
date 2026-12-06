import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CANONICAL_PROJECT_ID, parseEnv } from "../../src/lib/env";
import {
  evaluatePublicDemoRequestAsync,
  isPublicInteractiveDemoActive,
  PUBLIC_DEMO_RATE_LIMITS,
} from "../../src/lib/public-demo";
import {
  checkDistributedRateLimit,
  hashRateLimitIdentifier,
  resetRateLimitBucketsForTest,
} from "../../src/lib/rate-limit";
import { proxy } from "../../src/proxy";

const TEST_SECRET = "test-demo-session-secret-at-least-32-chars!!";
const TEST_PASSWORD = "strong-test-password-123";
const TEST_REDIS_URL = "https://example-redis.upstash.io";
const TEST_REDIS_TOKEN = "example-upstash-rest-token-value";
const ORIGINAL_ENV = { ...process.env };

function createMockUpstashFetch() {
  const counters = new Map<string, { count: number; pttlMs: number }>();

  const fetchMock: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "[]")) as string[];
    const cmd = body[0];
    const key = body[3] ?? "";
    const windowMs = Number(body[4] ?? 60_000);

    if (cmd !== "EVAL") {
      return new Response(JSON.stringify({ error: "Unsupported" }), { status: 400 });
    }

    const existing = counters.get(key);
    const nextCount = (existing?.count ?? 0) + 1;
    const pttlMs = existing?.pttlMs ?? windowMs;
    counters.set(key, { count: nextCount, pttlMs });

    return new Response(JSON.stringify({ result: [nextCount, pttlMs] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  return { fetchMock, counters };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  process.env = { ...ORIGINAL_ENV };
  resetRateLimitBucketsForTest();
});

describe("P1 — Production Public Access Gate & Distributed Rate Limiting", () => {
  it("A: keeps Production password-protected when PUBLIC_INTERACTIVE_DEMO is missing or false, or when Upstash/secret is missing", () => {
    const prodMissingFlag = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SECRET,
      UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
      UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
    });
    expect(isPublicInteractiveDemoActive(prodMissingFlag)).toBe(false);

    const prodFalseFlag = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "false",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SECRET,
      UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
      UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
    });
    expect(isPublicInteractiveDemoActive(prodFalseFlag)).toBe(false);

    const prodMissingRedis = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SECRET,
    });
    expect(isPublicInteractiveDemoActive(prodMissingRedis)).toBe(false);

    expect(
      isPublicInteractiveDemoActive({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        PUBLIC_INTERACTIVE_DEMO: true,
        PUBLIC_CANONICAL_PROJECT_ID: DEFAULT_CANONICAL_PROJECT_ID,
        PUBLIC_SANDBOX_PROJECT_ID: "d0000000-0000-4000-8000-000000000002",
        DEMO_SESSION_SECRET: undefined,
        UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
        UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
      })
    ).toBe(false);

    const prodEnabled = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SECRET,
      UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
      UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
    });
    expect(isPublicInteractiveDemoActive(prodEnabled)).toBe(true);
  });

  it("A: rejects partial or insecure Upstash configuration in parseEnv", () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "file:./data/test.db",
        NODE_ENV: "production",
        DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
        DEMO_SESSION_SECRET: TEST_SECRET,
        UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
      })
    ).toThrow(/UPSTASH_REDIS_REST_TOKEN/);

    expect(() =>
      parseEnv({
        DATABASE_URL: "file:./data/test.db",
        NODE_ENV: "production",
        DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
        DEMO_SESSION_SECRET: TEST_SECRET,
        UPSTASH_REDIS_REST_URL: "http://insecure-redis.local",
        UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
      })
    ).toThrow(/https:\/\//);
  });

  it("C: enforces distributed limits across independent instances, hashes client IP, and returns 429 + Retry-After", async () => {
    const { fetchMock, counters } = createMockUpstashFetch();
    const env = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SECRET,
      UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
      UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
    });

    const rawIp = "203.0.113.42";
    const expectedHash = await hashRateLimitIdentifier(`ip:${rawIp}`);

    // Simulate 8 concurrent workspace requests across two independent instances
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        evaluatePublicDemoRequestAsync(
          "/api/demo/workspace",
          "POST",
          env,
          rawIp,
          null,
          fetchMock
        )
      )
    );
    expect(results.every((r) => r.allowed && r.status === 200)).toBe(true);

    // 9th request from a separate instance hits 429 + Retry-After
    const ninth = await evaluatePublicDemoRequestAsync(
      "/api/demo/workspace",
      "POST",
      env,
      rawIp,
      null,
      fetchMock
    );
    expect(ninth.allowed).toBe(false);
    expect(ninth.status).toBe(429);
    expect(ninth.retryAfterSeconds).toBeGreaterThan(0);

    // Raw IP must never appear in Redis keys
    const keys = Array.from(counters.keys());
    expect(keys.length).toBe(1);
    expect(keys[0]).toContain(expectedHash);
    expect(keys[0]).not.toContain(rawIp);

    // Verify configured bucket limits are preserved
    expect(PUBLIC_DEMO_RATE_LIMITS.workspace).toEqual({
      windowMs: 15 * 60_000,
      maxRequests: 8,
    });
    expect(PUBLIC_DEMO_RATE_LIMITS.run).toEqual({
      windowMs: 5 * 60_000,
      maxRequests: 10,
    });
    expect(PUBLIC_DEMO_RATE_LIMITS.write).toEqual({
      windowMs: 5 * 60_000,
      maxRequests: 30,
    });
    expect(PUBLIC_DEMO_RATE_LIMITS.export).toEqual({
      windowMs: 5 * 60_000,
      maxRequests: 15,
    });
  });

  it("C: fails closed (503) in Production when Upstash times out, returns HTTP 500, or returns malformed JSON", async () => {
    const prodEnv = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SECRET,
      UPSTASH_REDIS_REST_URL: TEST_REDIS_URL,
      UPSTASH_REDIS_REST_TOKEN: TEST_REDIS_TOKEN,
    });

    const timeoutFetch: typeof fetch = async () => {
      throw new DOMException("The operation was aborted", "TimeoutError");
    };
    const resTimeout = await checkDistributedRateLimit({
      bucket: "workspace",
      clientIp: "198.51.100.1",
      rule: PUBLIC_DEMO_RATE_LIMITS.workspace,
      env: prodEnv,
      fetchImpl: timeoutFetch,
    });
    expect(resTimeout.allowed).toBe(false);
    expect(resTimeout.unavailable).toBe(true);

    const errFetch: typeof fetch = async () => new Response("error", { status: 500 });
    const evalErr = await evaluatePublicDemoRequestAsync(
      "/api/demo/workspace",
      "POST",
      prodEnv,
      "198.51.100.1",
      null,
      errFetch
    );
    expect(evalErr.allowed).toBe(false);
    expect(evalErr.status).toBe(503);

    const malformedFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ result: "unexpected" }), { status: 200 });
    const evalMalformed = await evaluatePublicDemoRequestAsync(
      "/api/demo/workspace",
      "POST",
      prodEnv,
      "198.51.100.1",
      null,
      malformedFetch
    );
    expect(evalMalformed.allowed).toBe(false);
    expect(evalMalformed.status).toBe(503);
  });

  it("C & E: proxy allows Production public GET when explicitly enabled with Upstash, and fails closed (503) if Redis is down", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("DATABASE_URL", "file:./data/test.db");
    vi.stubEnv("DEMO_ACCESS_PASSWORD", TEST_PASSWORD);
    vi.stubEnv("DEMO_SESSION_SECRET", TEST_SECRET);
    vi.stubEnv("PUBLIC_INTERACTIVE_DEMO", "true");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", TEST_REDIS_URL);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", TEST_REDIS_TOKEN);

    const { fetchMock } = createMockUpstashFetch();
    vi.stubGlobal("fetch", fetchMock);

    const allowedRes = await proxy(
      new NextRequest(
        `https://prod.example.com/api/projects/${DEFAULT_CANONICAL_PROJECT_ID}/review-dashboard`,
        { headers: { host: "prod.example.com" } }
      )
    );
    expect(allowedRes.status).toBe(200);

    // Admin reset still blocked (401)
    const adminRes = await proxy(
      new NextRequest("https://prod.example.com/api/demo/sandbox/reset", {
        method: "POST",
        headers: {
          host: "prod.example.com",
          origin: "https://prod.example.com",
        },
      })
    );
    expect(adminRes.status).toBe(401);

    // Redis outage in Production -> fail closed 503
    vi.stubGlobal("fetch", async () => {
      throw new Error("ECONNREFUSED");
    });
    const outageRes = await proxy(
      new NextRequest(
        `https://prod.example.com/api/projects/${DEFAULT_CANONICAL_PROJECT_ID}/review-dashboard`,
        { headers: { host: "prod.example.com" } }
      )
    );
    expect(outageRes.status).toBe(503);
  });
});
