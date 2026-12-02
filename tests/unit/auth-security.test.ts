import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import {
  createDemoSessionToken,
  DEMO_SESSION_COOKIE_NAME,
  DEMO_SESSION_MAX_AGE_SECONDS,
  sanitizeRedirectPath,
  validateSameOriginRequest,
  verifyDemoPassword,
  verifyDemoSessionToken,
} from "@/lib/auth";
import { parseEnv } from "@/lib/env";
import { proxy } from "@/proxy";

const TEST_PASSWORD = "Strong-Demo-Password-2026!";
const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

describe("Phase 2U — Private Demo Authentication & API Security", () => {
  const envBackup = { ...process.env };

  afterEach(() => {
    process.env = { ...envBackup };
  });

  function setConfiguredAuthEnv(nodeEnv: "development" | "test" | "production" = "test") {
    process.env.DATABASE_URL = "file:./data/nhai-dpr.db";
    Object.assign(process.env, { NODE_ENV: nodeEnv });
    process.env.DEMO_ACCESS_PASSWORD = TEST_PASSWORD;
    process.env.DEMO_SESSION_SECRET = TEST_SECRET;
  }

  it("verifies passwords in constant time and rejects incorrect passwords", () => {
    expect(verifyDemoPassword(TEST_PASSWORD, TEST_PASSWORD)).toBe(true);
    expect(verifyDemoPassword("wrong-password", TEST_PASSWORD)).toBe(false);
    expect(verifyDemoPassword("", TEST_PASSWORD)).toBe(false);
  });

  it("creates signed session tokens with unique jti and rejects tampered or expired tokens", async () => {
    const now = 1_700_000_000;
    const token1 = await createDemoSessionToken(TEST_SECRET, {
      nowSeconds: now,
      ttlSeconds: 3600,
    });
    const token2 = await createDemoSessionToken(TEST_SECRET, {
      nowSeconds: now,
      ttlSeconds: 3600,
    });

    expect(token1).not.toBe(token2);
    expect(token1).not.toContain(TEST_PASSWORD);
    expect(token1).not.toContain(TEST_SECRET);

    const verified = await verifyDemoSessionToken(token1, TEST_SECRET, {
      nowSeconds: now + 60,
    });
    expect(verified).not.toBeNull();
    expect(verified?.sub).toBe("demo-reviewer");
    expect(verified?.jti).toBeTruthy();

    // Expired token
    expect(
      await verifyDemoSessionToken(token1, TEST_SECRET, {
        nowSeconds: now + 3601,
      })
    ).toBeNull();

    // Tampered payload
    const [payloadB64, sigB64] = token1.split(".");
    const tamperedPayload = `${payloadB64.slice(0, -1)}${payloadB64.endsWith("A") ? "B" : "A"}`;
    expect(
      await verifyDemoSessionToken(`${tamperedPayload}.${sigB64}`, TEST_SECRET, {
        nowSeconds: now + 60,
      })
    ).toBeNull();

    // Wrong signing secret
    expect(
      await verifyDemoSessionToken(
        token1,
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        { nowSeconds: now + 60 }
      )
    ).toBeNull();

    // Malformed token
    expect(await verifyDemoSessionToken("not-a-token", TEST_SECRET)).toBeNull();
  });

  it("rejects open redirect targets cleanly", () => {
    expect(sanitizeRedirectPath("/projects/123?tab=findings")).toBe(
      "/projects/123?tab=findings"
    );
    expect(sanitizeRedirectPath("//evil.example.com")).toBe("/");
    expect(sanitizeRedirectPath("/\\evil.example.com")).toBe("/");
    expect(sanitizeRedirectPath("https://evil.example.com")).toBe("/");
    expect(sanitizeRedirectPath("/login")).toBe("/");
    expect(sanitizeRedirectPath(undefined)).toBe("/");
  });

  it("enforces same-origin validation on state-changing requests", () => {
    const sameOriginReq = new NextRequest("https://demo.example.com/api/projects", {
      method: "POST",
      headers: {
        origin: "https://demo.example.com",
        host: "demo.example.com",
      },
    });
    expect(validateSameOriginRequest(sameOriginReq)).toBe(true);

    const crossOriginReq = new NextRequest("https://demo.example.com/api/projects", {
      method: "POST",
      headers: {
        origin: "https://attacker.example.com",
        host: "demo.example.com",
      },
    });
    expect(validateSameOriginRequest(crossOriginReq)).toBe(false);

    const secFetchCrossSiteReq = new NextRequest(
      "https://demo.example.com/api/auth/login",
      {
        method: "POST",
        headers: {
          "sec-fetch-site": "cross-site",
          host: "demo.example.com",
        },
      }
    );
    expect(validateSameOriginRequest(secFetchCrossSiteReq)).toBe(false);
  });

  it("validates login, sets secure HttpOnly cookie attributes, prevents open redirect, and supports logout", async () => {
    setConfiguredAuthEnv("production");

    // Wrong password -> 401 without secret leakage
    const badReq = new NextRequest("https://demo.example.com/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://demo.example.com",
        host: "demo.example.com",
      },
      body: JSON.stringify({ password: "wrong-password" }),
    });
    const badRes = await loginPost(badReq);
    expect(badRes.status).toBe(401);
    const badText = await badRes.text();
    expect(badText).not.toContain(TEST_PASSWORD);
    expect(badText).not.toContain(TEST_SECRET);

    // Cross-origin login -> 403
    const csrfReq = new NextRequest("https://demo.example.com/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example.com",
        host: "demo.example.com",
      },
      body: JSON.stringify({ password: TEST_PASSWORD }),
    });
    const csrfRes = await loginPost(csrfReq);
    expect(csrfRes.status).toBe(403);

    // Correct password + attempted open redirect -> 200 with sanitized "/"
    const goodReq = new NextRequest("https://demo.example.com/api/auth/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://demo.example.com",
        host: "demo.example.com",
      },
      body: JSON.stringify({
        password: TEST_PASSWORD,
        next: "//evil.example.com",
      }),
    });
    const goodRes = await loginPost(goodReq);
    expect(goodRes.status).toBe(200);
    const goodBody = (await goodRes.json()) as {
      authenticated: boolean;
      redirectTo: string;
    };
    expect(goodBody.authenticated).toBe(true);
    expect(goodBody.redirectTo).toBe("/");

    const setCookie = goodRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${DEMO_SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toMatch(/SameSite=lax/i);
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain(`Max-Age=${DEMO_SESSION_MAX_AGE_SECONDS}`);
    expect(setCookie).not.toContain(TEST_PASSWORD);
    expect(setCookie).not.toContain(TEST_SECRET);

    // Logout clears cookie
    const logoutReq = new NextRequest("https://demo.example.com/api/auth/logout", {
      method: "POST",
      headers: {
        origin: "https://demo.example.com",
        host: "demo.example.com",
      },
    });
    const logoutRes = await logoutPost(logoutReq);
    expect(logoutRes.status).toBe(200);
    const logoutCookie = logoutRes.headers.get("set-cookie") ?? "";
    expect(logoutCookie).toContain("Max-Age=0");
  });

  it("protects pages and sensitive API routes via proxy while keeping login and health public", async () => {
    setConfiguredAuthEnv("production");

    // Public /login and /api/health allowed
    const loginPageRes = await proxy(
      new NextRequest("https://demo.example.com/login")
    );
    expect(loginPageRes.status).toBe(200);

    const healthRes = await proxy(
      new NextRequest("https://demo.example.com/api/health")
    );
    expect(healthRes.status).toBe(200);

    // Unauthenticated page redirects to /login
    const homeRes = await proxy(
      new NextRequest("https://demo.example.com/projects/p1/review")
    );
    expect(homeRes.status).toBe(307);
    expect(homeRes.headers.get("location")).toBe(
      "https://demo.example.com/login?next=%2Fprojects%2Fp1%2Freview"
    );

    // Unauthenticated sensitive API routes return 401
    for (const apiPath of [
      "/api/projects",
      "/api/documents/doc-1/file",
      "/api/documents/doc-1/process",
      "/api/projects/p1/validate",
      "/api/projects/p1/export/pdf",
      "/api/projects/p1/export/xlsx",
    ]) {
      const apiRes = await proxy(
        new NextRequest(`https://demo.example.com${apiPath}`)
      );
      expect(apiRes.status).toBe(401);
    }

    // Authenticated requests succeed
    const token = await createDemoSessionToken(TEST_SECRET);
    const authHomeRes = await proxy(
      new NextRequest("https://demo.example.com/projects/p1/review", {
        headers: {
          cookie: `${DEMO_SESSION_COOKIE_NAME}=${token}`,
        },
      })
    );
    expect(authHomeRes.status).toBe(200);

    const authApiRes = await proxy(
      new NextRequest("https://demo.example.com/api/projects/p1/export/pdf", {
        headers: {
          cookie: `${DEMO_SESSION_COOKIE_NAME}=${token}`,
        },
      })
    );
    expect(authApiRes.status).toBe(200);
  });

  it("rejects missing or weak production auth secrets and fails closed in proxy", async () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: "file:./data/nhai-dpr.db",
        NODE_ENV: "production",
      })
    ).toThrow(/DEMO_ACCESS_PASSWORD.*DEMO_SESSION_SECRET/i);

    expect(() =>
      parseEnv({
        DATABASE_URL: "file:./data/nhai-dpr.db",
        NODE_ENV: "production",
        DEMO_ACCESS_PASSWORD: "password",
        DEMO_SESSION_SECRET: "short-secret",
      })
    ).toThrow(/DEMO_ACCESS_PASSWORD/i);

    // Misconfigured production environment fails closed with 503
    process.env.DATABASE_URL = "file:./data/nhai-dpr.db";
    Object.assign(process.env, { NODE_ENV: "production" });
    delete process.env.DEMO_ACCESS_PASSWORD;
    delete process.env.DEMO_SESSION_SECRET;

    const failClosedRes = await proxy(
      new NextRequest("https://demo.example.com/api/projects")
    );
    expect(failClosedRes.status).toBe(503);
  });
});
