import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getDemoStatus } from "../../src/app/api/demo/status/route";
import { POST as postSandboxReset } from "../../src/app/api/demo/sandbox/reset/route";
import { GET as getDocumentDetailsRoute } from "../../src/app/api/documents/[documentId]/route";
import { PATCH as patchFindingReview } from "../../src/app/api/findings/[findingId]/review/route";
import { POST as postCrossDocFindingReview } from "../../src/app/api/projects/[projectId]/cross-doc/findings/[findingId]/review/route";
import { POST as postCrossDocRun } from "../../src/app/api/projects/[projectId]/cross-doc/run/route";
import { POST as postObservation } from "../../src/app/api/projects/[projectId]/observations/route";
import { GET as getReviewDashboard } from "../../src/app/api/projects/[projectId]/review-dashboard/route";
import { POST as postValidate } from "../../src/app/api/projects/[projectId]/validate/route";
import { POST as postWorkspaceRoute } from "../../src/app/api/demo/workspace/route";
import { GET as getProjects } from "../../src/app/api/projects/route";
import { createDatabaseConnection } from "../../src/db";
import { runMigrations } from "../../src/db/migrate";
import { crossDocFindings } from "../../src/db/schema/cross-doc";
import { documents } from "../../src/db/schema/documents";
import { projects } from "../../src/db/schema/projects";
import { validationFindings, validationJobs } from "../../src/db/schema/validation";
import {
  createDemoSessionToken,
  DEMO_SESSION_COOKIE_NAME,
} from "../../src/lib/auth";
import {
  DEFAULT_CANONICAL_PROJECT_ID,
  DEFAULT_SANDBOX_PROJECT_ID,
  parseEnv,
} from "../../src/lib/env";
import { isPublicInteractiveDemoActive } from "../../src/lib/public-demo";
import { resetRateLimitBucketsForTest } from "../../src/lib/rate-limit";
import { ensureSandboxInitialized } from "../../src/modules/demo-sandbox/service";
import { proxy } from "../../src/proxy";

const TEST_SESSION_SECRET = "test-demo-session-secret-at-least-32-chars!!";
const TEST_PASSWORD = "strong-test-password-123";
const PRIVATE_PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PRIVATE_DOC_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CANONICAL_FINDING_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CANONICAL_JOB_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const ORIGINAL_ENV = { ...process.env };
const tempDirs: string[] = [];

function makeTempDbUrl(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "public-demo-test-"));
  tempDirs.push(dir);
  return `file:${path.join(dir, "test.db")}`;
}

function makeRequest(
  url: string,
  options: { method?: string; body?: unknown; cookie?: string } = {}
): NextRequest {
  const method = options.method ?? "GET";
  const headers = new Headers({
    host: "preview.example.com",
    "x-forwarded-host": "preview.example.com",
    "x-forwarded-proto": "https",
    origin: "https://preview.example.com",
  });
  if (options.cookie) {
    headers.set("cookie", options.cookie);
  }
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return new NextRequest(url, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

async function seedCanonicalAndPrivateFixtures(dbUrl: string) {
  const conn = createDatabaseConnection({ url: dbUrl });
  await runMigrations(conn);
  const now = "2026-12-01T00:00:00.000Z";

  await conn.db.insert(projects).values({
    id: DEFAULT_CANONICAL_PROJECT_ID,
    projectCode: "NHAI-NH753B-2026-V01",
    name: "NH-753B Canonical Showcase",
    highwayNumber: "NH-753B",
    state: "Gujarat",
    corridorLengthKm: 56.23,
    projectType: "HAM",
    dprStage: "DRAFT",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });

  await conn.db.insert(projects).values({
    id: PRIVATE_PROJECT_ID,
    projectCode: "NHAI-PRIVATE-99",
    name: "Private Unexposed Project",
    highwayNumber: "NH-99",
    state: "Delhi",
    corridorLengthKm: 10,
    projectType: "EPC",
    dprStage: "APPROVED",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });

  await conn.db.insert(documents).values({
    id: PRIVATE_DOC_ID,
    projectId: PRIVATE_PROJECT_ID,
    title: "Private Doc",
    documentType: "MAIN_REPORT",
    fileName: "private.pdf",
    storageKey: "private/private.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 1000,
    sha256Checksum: "1111111111111111111111111111111111111111111111111111111111111111",
    ingestionStatus: "PARSED",
    createdAt: now,
    updatedAt: now,
  });

  await conn.db.insert(validationJobs).values({
    id: CANONICAL_JOB_ID,
    projectId: DEFAULT_CANONICAL_PROJECT_ID,
    status: "COMPLETED",
    checkScopesJson: JSON.stringify(["BOQ"]),
    inputSnapshotHash: "canonical-snap-1",
    createdAt: now,
    updatedAt: now,
  });

  await conn.db.insert(validationFindings).values({
    id: CANONICAL_FINDING_ID,
    jobId: CANONICAL_JOB_ID,
    projectId: DEFAULT_CANONICAL_PROJECT_ID,
    findingCode: "DET-BOQ-001",
    checkCategory: "BOQ",
    validationStatus: "FAIL",
    severity: "MAJOR",
    findingSeverity: "HIGH",
    title: "Canonical Finding (Immutable)",
    description: "Should never be mutated by public visitors",
    dedupKey: "canonical:boq:1",
    reviewerAction: "PENDING_REVIEW",
    status: "OPEN",
    createdAt: now,
    updatedAt: now,
  });

  conn.client.close();
}

beforeEach(async () => {
  resetRateLimitBucketsForTest();
  const dbUrl = makeTempDbUrl();
  await seedCanonicalAndPrivateFixtures(dbUrl);

  vi.stubEnv("DATABASE_URL", dbUrl);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("PUBLIC_INTERACTIVE_DEMO", "true");
  vi.stubEnv("STORAGE_PROVIDER", "disabled");
  vi.stubEnv("OCR_PROVIDER", "disabled");
  vi.stubEnv("DEMO_ACCESS_PASSWORD", TEST_PASSWORD);
  vi.stubEnv("DEMO_SESSION_SECRET", TEST_SESSION_SECRET);
  vi.stubEnv("PUBLIC_CANONICAL_PROJECT_ID", DEFAULT_CANONICAL_PROJECT_ID);
  vi.stubEnv("PUBLIC_SANDBOX_PROJECT_ID", DEFAULT_SANDBOX_PROJECT_ID);
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...ORIGINAL_ENV };
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Best-effort Windows cleanup
    }
  }
});

describe("Option 2 — Public Interactive Demo + Canonical Read-Only NH-753B", () => {
  it("1 & 13: fails closed in Production and unverified production environments", () => {
    const prodEnv = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SESSION_SECRET,
    });
    expect(isPublicInteractiveDemoActive(prodEnv)).toBe(false);

    const unverifiedProdEnv = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SESSION_SECRET,
    });
    expect(isPublicInteractiveDemoActive(unverifiedProdEnv)).toBe(false);

    const previewEnv = parseEnv({
      DATABASE_URL: "file:./data/test.db",
      NODE_ENV: "production",
      VERCEL_ENV: "preview",
      PUBLIC_INTERACTIVE_DEMO: "true",
      DEMO_ACCESS_PASSWORD: TEST_PASSWORD,
      DEMO_SESSION_SECRET: TEST_SESSION_SECRET,
    });
    expect(isPublicInteractiveDemoActive(previewEnv)).toBe(true);
  });

  it("blocks public access in proxy when VERCEL_ENV is production", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const res = await proxy(
      makeRequest(`https://preview.example.com/projects/${DEFAULT_CANONICAL_PROJECT_ID}/review`)
    );
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");

    const apiRes = await proxy(
      makeRequest(`https://preview.example.com/api/projects/${DEFAULT_CANONICAL_PROJECT_ID}/review-dashboard`)
    );
    expect(apiRes.status).toBe(401);
  });

  it("1, 2, 7, 8: allows anonymous read of canonical NH-753B & sandbox, blocks canonical mutations (403) and other projects (403)", async () => {
    // 1. Canonical showcase page & API allowed
    const pageRes = await proxy(
      makeRequest(`https://preview.example.com/projects/${DEFAULT_CANONICAL_PROJECT_ID}/review`)
    );
    expect(pageRes.status).toBe(200);

    const listRes = await getProjects(
      makeRequest("https://preview.example.com/api/projects")
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { projects: Array<{ id: string }> };
    const listedIds = listJson.projects.map((p) => p.id);
    expect(listedIds).toContain(DEFAULT_CANONICAL_PROJECT_ID);
    expect(listedIds).not.toContain(DEFAULT_SANDBOX_PROJECT_ID);
    expect(listedIds).not.toContain(PRIVATE_PROJECT_ID);

    const canonicalDash = await getReviewDashboard(
      makeRequest(
        `https://preview.example.com/api/projects/${DEFAULT_CANONICAL_PROJECT_ID}/review-dashboard`
      ),
      { params: Promise.resolve({ projectId: DEFAULT_CANONICAL_PROJECT_ID }) }
    );
    expect(canonicalDash.status).toBe(200);

    // 2 & 7. Canonical project mutations rejected with 403
    for (const pathSuffix of ["validate", "cross-doc/run", "observations"]) {
      const mutRes = await proxy(
        makeRequest(
          `https://preview.example.com/api/projects/${DEFAULT_CANONICAL_PROJECT_ID}/${pathSuffix}`,
          { method: "POST", body: {} }
        )
      );
      expect(mutRes.status).toBe(403);
    }

    // 8. Access to third-party/private project rejected with 403
    const privatePage = await proxy(
      makeRequest(`https://preview.example.com/projects/${PRIVATE_PROJECT_ID}/review`)
    );
    expect(privatePage.status).toBe(403);

    const privateApi = await proxy(
      makeRequest(`https://preview.example.com/api/projects/${PRIVATE_PROJECT_ID}/review-dashboard`)
    );
    expect(privateApi.status).toBe(403);
  });

  it("3, 4, 5, 6: supports anonymous isolated workspace creation, validation run, cross-doc run, and review actions", async () => {
    const wsRes = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: true },
      })
    );
    expect(wsRes.status).toBe(201);
    const setCookie = wsRes.headers.get("set-cookie") ?? "";
    const wsCookieMatch = /nhai_dpr_visitor_workspace=([^;]+)/.exec(setCookie);
    expect(wsCookieMatch).not.toBeNull();
    const wsCookie = `nhai_dpr_visitor_workspace=${wsCookieMatch![1]}`;
    const wsProjectId = ((await wsRes.json()) as { project: { id: string } }).project.id;

    const conn = createDatabaseConnection();

    const wsPage = await proxy(
      makeRequest(`https://preview.example.com/projects/${wsProjectId}/review`, {
        cookie: wsCookie,
      })
    );
    expect(wsPage.status).toBe(200);

    // Run validation in isolated workspace
    const valProxy = await proxy(
      makeRequest(
        `https://preview.example.com/api/projects/${wsProjectId}/validate`,
        { method: "POST", body: { force: true }, cookie: wsCookie }
      )
    );
    expect(valProxy.status).toBe(200);

    const valRes = await postValidate(
      makeRequest(
        `https://preview.example.com/api/projects/${wsProjectId}/validate`,
        { method: "POST", body: { force: true }, cookie: wsCookie }
      ),
      { params: Promise.resolve({ projectId: wsProjectId }) }
    );
    expect([200, 201]).toContain(valRes.status);

    // Run cross-doc in isolated workspace
    const xdocRes = await postCrossDocRun(
      makeRequest(
        `https://preview.example.com/api/projects/${wsProjectId}/cross-doc/run`,
        { method: "POST", body: { force: true }, cookie: wsCookie }
      ),
      { params: Promise.resolve({ projectId: wsProjectId }) }
    );
    expect(xdocRes.status).toBe(200);

    // Review a validation finding in isolated workspace
    const [sandboxFinding] = await conn.db
      .select({ id: validationFindings.id })
      .from(validationFindings)
      .where(eq(validationFindings.projectId, wsProjectId))
      .limit(1);
    expect(sandboxFinding).toBeDefined();

    const reviewRes = await patchFindingReview(
      makeRequest(
        `https://preview.example.com/api/findings/${sandboxFinding!.id}/review?projectId=${wsProjectId}`,
        {
          method: "PATCH",
          body: { action: "ACKNOWLEDGED", comment: "Isolated workspace test review" },
          cookie: wsCookie,
        }
      ),
      { params: Promise.resolve({ findingId: sandboxFinding!.id }) }
    );
    expect(reviewRes.status).toBe(200);

    // Review a cross-doc finding in isolated workspace
    const [sandboxXdocFinding] = await conn.db
      .select({ id: crossDocFindings.id })
      .from(crossDocFindings)
      .where(eq(crossDocFindings.projectId, wsProjectId))
      .limit(1);
    expect(sandboxXdocFinding).toBeDefined();
    const xdocFindingId = sandboxXdocFinding!.id;
    const xdocReviewRes = await postCrossDocFindingReview(
      makeRequest(
        `https://preview.example.com/api/projects/${wsProjectId}/cross-doc/findings/${xdocFindingId}/review`,
        {
          method: "POST",
          body: { action: "ACKNOWLEDGED", comment: "Isolated workspace cross-doc review" },
          cookie: wsCookie,
        }
      ),
      {
        params: Promise.resolve({
          projectId: wsProjectId,
          findingId: xdocFindingId,
        }),
      }
    );
    expect(xdocReviewRes.status).toBe(200);

    // Create observation in isolated workspace
    const obsRes = await postObservation(
      makeRequest(
        `https://preview.example.com/api/projects/${wsProjectId}/observations`,
        {
          method: "POST",
          body: {
            observationType: "REVIEW_NOTE",
            comment: "Visitor Workspace Note: Testing observation workflow.",
          },
          cookie: wsCookie,
        }
      ),
      { params: Promise.resolve({ projectId: wsProjectId }) }
    );
    expect(obsRes.status).toBe(201);
  });

  it("9: rejects IDOR attempts using canonical finding or private document IDs", async () => {
    const conn = createDatabaseConnection();
    await ensureSandboxInitialized(conn.db);

    // Spoofing ?projectId=sandboxId with canonical findingId must return 403
    const idorFinding = await patchFindingReview(
      makeRequest(
        `https://preview.example.com/api/findings/${CANONICAL_FINDING_ID}/review?projectId=${DEFAULT_SANDBOX_PROJECT_ID}`,
        {
          method: "PATCH",
          body: { action: "DISMISSED", comment: "IDOR attempt" },
        }
      ),
      { params: Promise.resolve({ findingId: CANONICAL_FINDING_ID }) }
    );
    expect(idorFinding.status).toBe(403);

    // Accessing private document directly without projectId must return 403
    const idorDoc = await getDocumentDetailsRoute(
      makeRequest(`https://preview.example.com/api/documents/${PRIVATE_DOC_ID}`),
      { params: Promise.resolve({ documentId: PRIVATE_DOC_ID }) }
    );
    expect(idorDoc.status).toBe(403);
  });

  it("10, 11, 12: blocks anonymous reset (401), allows authenticated admin reset without touching canonical NH-753B, and preserves authenticated routes", async () => {
    const conn = createDatabaseConnection();
    await ensureSandboxInitialized(conn.db);

    // 10. Anonymous reset blocked in proxy and route handler
    const anonProxy = await proxy(
      makeRequest("https://preview.example.com/api/demo/sandbox/reset", {
        method: "POST",
      })
    );
    expect(anonProxy.status).toBe(401);

    const anonRoute = await postSandboxReset(
      makeRequest("https://preview.example.com/api/demo/sandbox/reset", {
        method: "POST",
      })
    );
    expect(anonRoute.status).toBe(401);

    // 11. Authenticated admin reset succeeds and leaves canonical NH-753B intact
    const token = await createDemoSessionToken(TEST_SESSION_SECRET);
    const cookie = `${DEMO_SESSION_COOKIE_NAME}=${token}`;

    const adminResetProxy = await proxy(
      makeRequest("https://preview.example.com/api/demo/sandbox/reset", {
        method: "POST",
        cookie,
      })
    );
    expect(adminResetProxy.status).toBe(200);

    const adminResetRes = await postSandboxReset(
      makeRequest("https://preview.example.com/api/demo/sandbox/reset", {
        method: "POST",
        cookie,
      })
    );
    expect(adminResetRes.status).toBe(200);

    const [canonicalCheck] = await conn.db
      .select({ reviewerAction: validationFindings.reviewerAction })
      .from(validationFindings)
      .where(eq(validationFindings.id, CANONICAL_FINDING_ID))
      .limit(1);
    expect(canonicalCheck?.reviewerAction).toBe("PENDING_REVIEW");

    // 12. Existing authenticated routes still work for signed-in reviewers
    const authCreateProj = await proxy(
      makeRequest("https://preview.example.com/api/projects", {
        method: "POST",
        cookie,
      })
    );
    expect(authCreateProj.status).toBe(200);
  });

  it("14: keeps upload, raw file download, OCR/process, Gemini extract, filesystem ingest, and global rules blocked (401) for public visitors", async () => {
    const protectedEndpoints: Array<{ method: string; path: string }> = [
      { method: "POST", path: "/api/projects" },
      { method: "POST", path: "/api/validation/rules" },
      {
        method: "POST",
        path: `/api/projects/${DEFAULT_SANDBOX_PROJECT_ID}/documents`,
      },
      {
        method: "POST",
        path: `/api/projects/${DEFAULT_SANDBOX_PROJECT_ID}/documents/upload-url`,
      },
      {
        method: "GET",
        path: `/api/documents/${PRIVATE_DOC_ID}/file`,
      },
      {
        method: "POST",
        path: `/api/documents/${PRIVATE_DOC_ID}/process`,
      },
      {
        method: "POST",
        path: `/api/documents/${PRIVATE_DOC_ID}/extract`,
      },
      {
        method: "POST",
        path: `/api/projects/${DEFAULT_SANDBOX_PROJECT_ID}/datasets/register`,
      },
      {
        method: "POST",
        path: `/api/projects/${DEFAULT_SANDBOX_PROJECT_ID}/xlsx/${PRIVATE_DOC_ID}/ingest`,
      },
    ];

    for (const ep of protectedEndpoints) {
      const res = await proxy(
        makeRequest(`https://preview.example.com${ep.path}`, {
          method: ep.method,
        })
      );
      expect(res.status, `${ep.method} ${ep.path} should be 401`).toBe(401);
    }

    // Demo status endpoint reports disabled storage/OCR truthfully
    const statusRes = await getDemoStatus(
      makeRequest("https://preview.example.com/api/demo/status")
    );
    expect(statusRes.status).toBe(200);
    const statusJson = (await statusRes.json()) as {
      publicInteractiveDemo: boolean;
      storageDisabled: boolean;
      ocrDisabled: boolean;
    };
    expect(statusJson.publicInteractiveDemo).toBe(true);
    expect(statusJson.storageDisabled).toBe(true);
    expect(statusJson.ocrDisabled).toBe(true);
  });
});
