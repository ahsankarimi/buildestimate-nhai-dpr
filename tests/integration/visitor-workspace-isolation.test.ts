import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postSandboxReset } from "../../src/app/api/demo/sandbox/reset/route";
import {
  DELETE as deleteWorkspaceRoute,
  GET as getWorkspaceRoute,
  POST as postWorkspaceRoute,
} from "../../src/app/api/demo/workspace/route";
import {
  DELETE as deleteDocumentRoute,
  GET as getDocumentDetailsRoute,
} from "../../src/app/api/documents/[documentId]/route";
import { GET as getProjectAuditLogs } from "../../src/app/api/projects/[projectId]/audit-logs/route";
import { GET as getProjectDatasets } from "../../src/app/api/projects/[projectId]/datasets/route";
import { GET as getProjectKmzList } from "../../src/app/api/projects/[projectId]/kmz/route";
import { GET as getProjectKmzDetail } from "../../src/app/api/projects/[projectId]/kmz/[kmzDocumentId]/route";
import { GET as getProjectKmzBlocks } from "../../src/app/api/projects/[projectId]/kmz/[kmzDocumentId]/placemarks/[placemarkId]/blocks/route";
import { GET as getProjectPptxList } from "../../src/app/api/projects/[projectId]/pptx/route";
import { GET as getProjectPptxDetail } from "../../src/app/api/projects/[projectId]/pptx/[presentationId]/route";
import { GET as getProjectXlsxList } from "../../src/app/api/projects/[projectId]/xlsx/route";
import { GET as getProjectXlsxDetail } from "../../src/app/api/projects/[projectId]/xlsx/[workbookId]/route";
import { GET as getProjectXlsxRows } from "../../src/app/api/projects/[projectId]/xlsx/[workbookId]/worksheets/[worksheetId]/rows/route";
import { PATCH as patchFindingReview } from "../../src/app/api/findings/[findingId]/review/route";
import { POST as postCrossDocFindingReview } from "../../src/app/api/projects/[projectId]/cross-doc/findings/[findingId]/review/route";
import { POST as postCrossDocRun } from "../../src/app/api/projects/[projectId]/cross-doc/run/route";
import { GET as getExportPdf } from "../../src/app/api/projects/[projectId]/export/pdf/route";
import { GET as getExportXlsx } from "../../src/app/api/projects/[projectId]/export/xlsx/route";
import { GET as getProjectFindings } from "../../src/app/api/projects/[projectId]/findings/route";
import { POST as postObservation } from "../../src/app/api/projects/[projectId]/observations/route";
import { GET as getReviewDashboard } from "../../src/app/api/projects/[projectId]/review-dashboard/route";
import { POST as postValidate } from "../../src/app/api/projects/[projectId]/validate/route";
import {
  GET as getProjects,
  POST as postProjects,
} from "../../src/app/api/projects/route";
import { POST as postValidationRules } from "../../src/app/api/validation/rules/route";
import { createDatabaseConnection } from "../../src/db";
import { runMigrations } from "../../src/db/migrate";
import { crossDocFindings } from "../../src/db/schema/cross-doc";
import { documents } from "../../src/db/schema/documents";
import { projects } from "../../src/db/schema/projects";
import { validationFindings } from "../../src/db/schema/validation";
import { visitorWorkspaces } from "../../src/db/schema/workspaces";
import {
  createVisitorWorkspaceToken,
  verifyVisitorWorkspaceToken,
  VISITOR_WORKSPACE_COOKIE_NAME,
} from "../../src/lib/auth";
import { DEFAULT_CANONICAL_PROJECT_ID } from "../../src/lib/env";
import { resetRateLimitBucketsForTest } from "../../src/lib/rate-limit";
import {
  cleanupExpiredVisitorWorkspaces,
  createIsolatedVisitorWorkspace,
  isTransientSqliteBusyError,
  MAX_ACTIVE_WORKSPACES_PER_IP,
  WorkspaceBusyError,
  WorkspaceQuotaExceededError,
} from "../../src/modules/workspaces/service";
import { proxy } from "../../src/proxy";

const TEST_SESSION_SECRET = "test-demo-session-secret-at-least-32-chars!!";
const TEST_PASSWORD = "strong-test-password-123";
const CANONICAL_DOC_ID = "11111111-1111-4111-8111-111111111111";

const ORIGINAL_ENV = { ...process.env };
const tempDirs: string[] = [];

function makeTempDbUrl(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "visitor-ws-test-"));
  tempDirs.push(dir);
  return `file:${path.join(dir, "test.db")}`;
}

function makeRequest(
  url: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    ip?: string;
  } = {}
): NextRequest {
  const method = options.method ?? "GET";
  const headers = new Headers({
    host: "preview.example.com",
    "x-forwarded-host": "preview.example.com",
    "x-forwarded-proto": "https",
    origin: "https://preview.example.com",
    "x-forwarded-for": options.ip ?? "203.0.113.10",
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

function extractWorkspaceCookie(response: Response): string {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${VISITOR_WORKSPACE_COOKIE_NAME}=([^;]+)`).exec(
    setCookie
  );
  if (!match) {
    throw new Error("Expected visitor workspace cookie in response.");
  }
  return `${VISITOR_WORKSPACE_COOKIE_NAME}=${match[1]}`;
}

beforeEach(async () => {
  resetRateLimitBucketsForTest();
  const dbUrl = makeTempDbUrl();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("DATABASE_URL", dbUrl);
  vi.stubEnv("DEMO_ACCESS_PASSWORD", TEST_PASSWORD);
  vi.stubEnv("DEMO_SESSION_SECRET", TEST_SESSION_SECRET);
  vi.stubEnv("PUBLIC_INTERACTIVE_DEMO", "true");
  vi.stubEnv("STORAGE_PROVIDER", "disabled");
  vi.stubEnv("OCR_PROVIDER", "disabled");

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
  await conn.db.insert(documents).values({
    id: CANONICAL_DOC_ID,
    projectId: DEFAULT_CANONICAL_PROJECT_ID,
    title: "NH-753B Canonical Report",
    documentType: "MAIN_REPORT",
    fileName: "nh753b.pdf",
    storageKey: "canonical/nh753b.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 5000,
    sha256Checksum: "a".repeat(64),
    ingestionStatus: "PARSED",
    createdAt: now,
    updatedAt: now,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...ORIGINAL_ENV };
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
});

describe("Phase 1 — Per-Visitor Workspace Isolation & Auth Hardening", () => {
  it("mints and verifies signed HttpOnly workspace cookies and rejects tampered tokens", async () => {
    const wsId = "11111111-2222-4333-8444-555555555555";
    const projId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const { token } = await createVisitorWorkspaceToken(TEST_SESSION_SECRET, {
      workspaceId: wsId,
      projectId: projId,
    });

    const verified = await verifyVisitorWorkspaceToken(token, TEST_SESSION_SECRET);
    expect(verified?.wid).toBe(wsId);
    expect(verified?.pid).toBe(projId);

    // Tamper signature
    const tampered = `${token.slice(0, -4)}AAAA`;
    expect(await verifyVisitorWorkspaceToken(tampered, TEST_SESSION_SECRET)).toBeNull();
  });

  it("isolates Visitor A and Visitor B across projects, findings, reviews, observations, documents, and exports", async () => {
    // Visitor A creates workspace
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { name: "Visitor A Workspace", seedSampleData: true },
        ip: "198.51.100.1",
      })
    );
    expect(resA.status).toBe(201);
    const cookieA = extractWorkspaceCookie(resA);
    const setCookieHeader = resA.headers.get("set-cookie") ?? "";
    expect(setCookieHeader.toLowerCase()).toContain("httponly");
    const jsonA = (await resA.json()) as { project: { id: string } };
    const projectA = jsonA.project.id;

    // Visitor B creates workspace
    const resB = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { name: "Visitor B Workspace", seedSampleData: true },
        ip: "198.51.100.2",
      })
    );
    expect(resB.status).toBe(201);
    const cookieB = extractWorkspaceCookie(resB);
    const jsonB = (await resB.json()) as { project: { id: string } };
    const projectB = jsonB.project.id;

    expect(projectA).not.toBe(projectB);

    // Visitor A lists projects: sees ONLY canonical + projectA (NOT projectB)
    const listA = await getProjects(
      makeRequest("https://preview.example.com/api/projects", { cookie: cookieA })
    );
    const listAIds = ((await listA.json()) as { projects: Array<{ id: string }> }).projects.map(
      (p) => p.id
    );
    expect(listAIds).toContain(DEFAULT_CANONICAL_PROJECT_ID);
    expect(listAIds).toContain(projectA);
    expect(listAIds).not.toContain(projectB);

    // Visitor A can run validate, cross-doc, observation, and exports in projectA
    const valA = await postValidate(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/validate`, {
        method: "POST",
        body: { force: true },
        cookie: cookieA,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect([200, 201]).toContain(valA.status);

    const xdocA = await postCrossDocRun(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/cross-doc/run`, {
        method: "POST",
        body: { force: true },
        cookie: cookieA,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(xdocA.status).toBe(200);

    const obsA = await postObservation(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/observations`, {
        method: "POST",
        body: { observationType: "REVIEW_NOTE", comment: "Private to A" },
        cookie: cookieA,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(obsA.status).toBe(201);

    const pdfA = await getExportPdf(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/export/pdf`, {
        cookie: cookieA,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(pdfA.status).toBe(200);

    const xlsxA = await getExportXlsx(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/export/xlsx`, {
        cookie: cookieA,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(xlsxA.status).toBe(200);

    // Cross-workspace IDOR checks: Visitor B tries to read or mutate Visitor A's project & entities
    const bReadsADash = await getReviewDashboard(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/review-dashboard`, {
        cookie: cookieB,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(bReadsADash.status).toBe(403);

    const bReadsAFindings = await getProjectFindings(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/findings`, {
        cookie: cookieB,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(bReadsAFindings.status).toBe(403);

    const bExportsAPdf = await getExportPdf(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/export/pdf`, {
        cookie: cookieB,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(bExportsAPdf.status).toBe(403);

    const bMutatesAValidate = await postValidate(
      makeRequest(`https://preview.example.com/api/projects/${projectA}/validate`, {
        method: "POST",
        body: { force: true },
        cookie: cookieB,
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(bMutatesAValidate.status).toBe(403);

    const bProxyPageA = await proxy(
      makeRequest(`https://preview.example.com/projects/${projectA}/review`, {
        cookie: cookieB,
      })
    );
    expect(bProxyPageA.status).toBe(403);

    // Entity-level IDOR: Visitor B tries to read Visitor A's document or review Visitor A's finding
    const conn = createDatabaseConnection();
    const [docA] = await conn.db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.projectId, projectA))
      .limit(1);
    const [findingA] = await conn.db
      .select({ id: validationFindings.id })
      .from(validationFindings)
      .where(eq(validationFindings.projectId, projectA))
      .limit(1);
    const [xdocFindingA] = await conn.db
      .select({ id: crossDocFindings.id })
      .from(crossDocFindings)
      .where(eq(crossDocFindings.projectId, projectA))
      .limit(1);

    if (docA) {
      const bDocRes = await getDocumentDetailsRoute(
        makeRequest(`https://preview.example.com/api/documents/${docA.id}`, {
          cookie: cookieB,
        }),
        { params: Promise.resolve({ documentId: docA.id }) }
      );
      expect(bDocRes.status).toBe(403);
    }

    if (findingA) {
      const bReviewRes = await patchFindingReview(
        makeRequest(
          `https://preview.example.com/api/findings/${findingA.id}/review?projectId=${projectB}`,
          {
            method: "PATCH",
            body: { action: "ACKNOWLEDGED", comment: "IDOR attempt" },
            cookie: cookieB,
          }
        ),
        { params: Promise.resolve({ findingId: findingA.id }) }
      );
      expect(bReviewRes.status).toBe(403);
    }

    if (xdocFindingA) {
      const bXdocReview = await postCrossDocFindingReview(
        makeRequest(
          `https://preview.example.com/api/projects/${projectA}/cross-doc/findings/${xdocFindingA.id}/review`,
          {
            method: "POST",
            body: { action: "ACKNOWLEDGED", comment: "IDOR attempt" },
            cookie: cookieB,
          }
        ),
        { params: Promise.resolve({ projectId: projectA, findingId: xdocFindingA.id }) }
      );
      expect(bXdocReview.status).toBe(403);
    }
  });

  it("keeps canonical NH-753B strictly read-only and admin endpoints protected", async () => {
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: {},
      })
    );
    const cookieA = extractWorkspaceCookie(resA);

    const canonMut = await postValidate(
      makeRequest(
        `https://preview.example.com/api/projects/${DEFAULT_CANONICAL_PROJECT_ID}/validate`,
        { method: "POST", body: {}, cookie: cookieA }
      ),
      { params: Promise.resolve({ projectId: DEFAULT_CANONICAL_PROJECT_ID }) }
    );
    expect(canonMut.status).toBe(403);

    const resetAnon = await postSandboxReset(
      makeRequest("https://preview.example.com/api/demo/sandbox/reset", {
        method: "POST",
        cookie: cookieA,
      })
    );
    expect(resetAnon.status).toBe(401);

    const rulesAnon = await proxy(
      makeRequest("https://preview.example.com/api/validation/rules", {
        method: "POST",
        body: {},
        cookie: cookieA,
      })
    );
    expect(rulesAnon.status).toBe(401);
  });

  it("expires and safely cleans up visitor workspaces without touching canonical NH-753B", async () => {
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: true },
      })
    );
    const cookieA = extractWorkspaceCookie(resA);
    const { project } = (await resA.json()) as { project: { id: string } };

    // Run cross-doc + review so cross_doc_finding_reviews (ON DELETE RESTRICT) exists
    await postCrossDocRun(
      makeRequest(`https://preview.example.com/api/projects/${project.id}/cross-doc/run`, {
        method: "POST",
        body: { force: true },
        cookie: cookieA,
      }),
      { params: Promise.resolve({ projectId: project.id }) }
    );

    const conn = createDatabaseConnection();
    // Force expiration in the past
    await conn.db
      .update(visitorWorkspaces)
      .set({ expiresAt: "2020-01-01T00:00:00.000Z" })
      .where(eq(visitorWorkspaces.projectId, project.id));

    // Expired workspace is immediately rejected on GET /api/demo/workspace
    const wsCheck = await getWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        cookie: cookieA,
      })
    );
    const wsCheckJson = (await wsCheck.json()) as { workspace: unknown };
    expect(wsCheckJson.workspace).toBeNull();

    // Cleanup removes expired workspace & project, preserves canonical NH-753B
    const cleanup = await cleanupExpiredVisitorWorkspaces(conn.db, {
      nowIso: new Date().toISOString(),
    });
    expect(cleanup.deletedProjectIds).toContain(project.id);
    expect(cleanup.deletedProjectIds).not.toContain(DEFAULT_CANONICAL_PROJECT_ID);

    const [canonicalStillExists] = await conn.db
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, DEFAULT_CANONICAL_PROJECT_ID));
    expect(canonicalStillExists?.id).toBe(DEFAULT_CANONICAL_PROJECT_ID);
  });

  it("enforces per-IP active workspace quota and allows owner delete", async () => {
    const ip = "198.51.100.77";
    let lastCookie = "";
    for (let i = 0; i < MAX_ACTIVE_WORKSPACES_PER_IP; i++) {
      const res = await postWorkspaceRoute(
        makeRequest("https://preview.example.com/api/demo/workspace", {
          method: "POST",
          body: { seedSampleData: false },
          ip,
        })
      );
      expect(res.status).toBe(201);
      lastCookie = extractWorkspaceCookie(res);
    }

    const overQuota = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: false },
        ip,
      })
    );
    expect(overQuota.status).toBe(429);

    const delRes = await deleteWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "DELETE",
        cookie: lastCookie,
        ip,
      })
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { deleted: boolean }).deleted).toBe(true);
  });

  it("enforces per-IP quota under concurrent Promise.all workspace creation bursts and excludes expired workspaces", async () => {
    const ip = "198.51.100.88";
    const burst = await Promise.all(
      Array.from({ length: 8 }, () =>
        postWorkspaceRoute(
          makeRequest("https://preview.example.com/api/demo/workspace", {
            method: "POST",
            body: { seedSampleData: false },
            ip,
          })
        )
      )
    );

    const createdCount = burst.filter((r) => r.status === 201).length;
    const quotaRejectedCount = burst.filter((r) => r.status === 429).length;
    expect(createdCount).toBeLessThanOrEqual(MAX_ACTIVE_WORKSPACES_PER_IP);
    expect(createdCount).toBeGreaterThanOrEqual(1);
    expect(createdCount + quotaRejectedCount).toBe(8);

    const conn = createDatabaseConnection();
    const allWs = await conn.db.select().from(visitorWorkspaces);
    const allProjects = await conn.db.select().from(projects);
    expect(allWs.length).toBe(createdCount);
    expect(allProjects.length).toBe(createdCount + 1);

    await conn.db
      .update(visitorWorkspaces)
      .set({ expiresAt: "2020-01-01T00:00:00.000Z" });

    const afterExpiry = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: false },
        ip,
      })
    );
    expect(afterExpiry.status).toBe(201);
  });

  it("blocks cross-workspace IDOR on nested GET routes (audit-logs, datasets, kmz, pptx, xlsx) and L2 document probe", async () => {
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: true },
        ip: "198.51.100.11",
      })
    );
    const projectA = ((await resA.json()) as { project: { id: string } }).project.id;

    const resB = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: false },
        ip: "198.51.100.12",
      })
    );
    const cookieB = extractWorkspaceCookie(resB);
    const dummyId = "99999999-9999-4999-8999-999999999999";

    const checks = await Promise.all([
      getProjectAuditLogs(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/audit-logs`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA }) }
      ),
      getProjectDatasets(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/datasets`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA }) }
      ),
      getProjectKmzList(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/kmz`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA }) }
      ),
      getProjectKmzDetail(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/kmz/${dummyId}`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA, kmzDocumentId: dummyId }) }
      ),
      getProjectKmzBlocks(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/kmz/${dummyId}/placemarks/${dummyId}/blocks`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA, kmzDocumentId: dummyId, placemarkId: dummyId }) }
      ),
      getProjectPptxList(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/pptx`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA }) }
      ),
      getProjectPptxDetail(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/pptx/${dummyId}`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA, presentationId: dummyId }) }
      ),
      getProjectXlsxList(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/xlsx`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA }) }
      ),
      getProjectXlsxDetail(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/xlsx/${dummyId}`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA, workbookId: dummyId }) }
      ),
      getProjectXlsxRows(
        makeRequest(`https://preview.example.com/api/projects/${projectA}/xlsx/${dummyId}/worksheets/${dummyId}/rows`, { cookie: cookieB }),
        { params: Promise.resolve({ projectId: projectA, workbookId: dummyId, worksheetId: dummyId }) }
      ),
      getDocumentDetailsRoute(
        makeRequest(`https://preview.example.com/api/documents/${dummyId}?projectId=${projectA}`, { cookie: cookieB }),
        { params: Promise.resolve({ documentId: dummyId }) }
      ),
    ]);

    for (const res of checks) {
      expect(res.status).toBe(403);
    }
  });

  it("blocks anonymous direct route calls on POST /api/projects, POST /api/validation/rules, DELETE /api/documents/[id], and tampered workspace DELETE", async () => {
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "POST",
        body: { seedSampleData: true },
        ip: "198.51.100.21",
      })
    );
    const cookieA = extractWorkspaceCookie(resA);
    const { workspace: wsA, project: projA } = (await resA.json()) as {
      workspace: { id: string };
      project: { id: string };
    };

    const projPost = await postProjects(
      makeRequest("https://preview.example.com/api/projects", {
        method: "POST",
        body: { projectCode: "ANON-1", name: "Anon", highwayNumber: "NH-1", state: "DL", corridorLengthKm: 10, projectType: "HAM" },
        cookie: cookieA,
      })
    );
    expect(projPost.status).toBe(401);

    const rulesPost = await postValidationRules(
      makeRequest("https://preview.example.com/api/validation/rules", {
        method: "POST",
        body: { ruleCode: "ANON-RULE" },
        cookie: cookieA,
      })
    );
    expect(rulesPost.status).toBe(401);

    const docDel = await deleteDocumentRoute(
      makeRequest(`https://preview.example.com/api/documents/${CANONICAL_DOC_ID}`, {
        method: "DELETE",
        cookie: cookieA,
      }),
      { params: Promise.resolve({ documentId: CANONICAL_DOC_ID }) }
    );
    expect(docDel.status).toBe(401);

    const tamperedPayload = Buffer.from(
      JSON.stringify({
        v: 1,
        sub: "visitor-workspace",
        wid: wsA.id,
        pid: projA.id,
        jti: "00000000-0000-4000-8000-000000000000",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      })
    ).toString("base64url");
    const tamperedDelete = await deleteWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", {
        method: "DELETE",
        cookie: `${VISITOR_WORKSPACE_COOKIE_NAME}=${tamperedPayload}.invalid_signature_bytes_1234567890123456`,
      })
    );
    expect(tamperedDelete.status).toBe(200);
    expect(((await tamperedDelete.json()) as { deleted: boolean }).deleted).toBe(false);

    const stillActive = await getWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", { cookie: cookieA })
    );
    expect(((await stillActive.json()) as { workspace: { id: string } | null }).workspace?.id).toBe(wsA.id);
  });

  it("rolls back project and visitor_workspaces rows cleanly when sample DPR seeding fails mid-transaction", async () => {
    const conn = createDatabaseConnection();

    await expect(
      createIsolatedVisitorWorkspace(conn.db, {
        jti: "11111111-1111-4111-8111-111111111199",
        clientIp: "198.51.100.91",
        seedSampleData: true,
        onBeforeSeedSample: () => {
          throw new Error("Simulated mid-seed failure");
        },
      })
    ).rejects.toThrow("Simulated mid-seed failure");

    // Zero orphan project or workspace rows remain
    const remainingProjects = await conn.db.select().from(projects);
    const remainingWorkspaces = await conn.db.select().from(visitorWorkspaces);
    expect(remainingProjects.map((p) => p.id)).toEqual([
      DEFAULT_CANONICAL_PROJECT_ID,
    ]);
    expect(remainingWorkspaces).toHaveLength(0);

    // Subsequent valid workspace creation still succeeds
    const created = await createIsolatedVisitorWorkspace(conn.db, {
      jti: "22222222-2222-4222-8222-222222222299",
      clientIp: "198.51.100.91",
      seedSampleData: true,
    });
    expect(created.workspace.status).toBe("ACTIVE");
    const afterProjects = await conn.db.select().from(projects);
    expect(afterProjects).toHaveLength(2);
  });

  it("retries transient SQLITE_BUSY/SQLITE_LOCKED errors with bounded backoff, does not retry quota errors, and throws WorkspaceBusyError on exhaustion", async () => {
    expect(isTransientSqliteBusyError({ code: "SQLITE_BUSY", message: "database is locked" })).toBe(true);
    expect(isTransientSqliteBusyError({ code: "SQLITE_LOCKED", message: "table locked" })).toBe(true);
    expect(isTransientSqliteBusyError(new Error("database is busy"))).toBe(true);
    expect(isTransientSqliteBusyError(new WorkspaceQuotaExceededError("quota"))).toBe(false);
    expect(isTransientSqliteBusyError({ code: "SQLITE_CONSTRAINT", message: "UNIQUE failed" })).toBe(false);

    const conn = createDatabaseConnection();
    const originalTx = conn.db.transaction.bind(conn.db);
    let txCalls = 0;

    // Simulate 2 transient SQLITE_BUSY failures followed by success on attempt 3
    vi.spyOn(conn.db, "transaction").mockImplementation(((...args: unknown[]) => {
      txCalls += 1;
      if (txCalls <= 2) {
        return Promise.reject(
          Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" })
        );
      }
      return (originalTx as (...a: unknown[]) => unknown)(...args);
    }) as typeof conn.db.transaction);

    const recovered = await createIsolatedVisitorWorkspace(conn.db, {
      jti: "33333333-3333-4333-8333-333333333399",
      clientIp: "198.51.100.92",
      seedSampleData: false,
    });
    expect(txCalls).toBe(3);
    expect(recovered.workspace.status).toBe("ACTIVE");

    // Simulate persistent SQLITE_BUSY across all 4 attempts -> throws WorkspaceBusyError (503)
    vi.restoreAllMocks();
    let exhaustCalls = 0;
    vi.spyOn(conn.db, "transaction").mockImplementation((() => {
      exhaustCalls += 1;
      return Promise.reject(
        Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" })
      );
    }) as typeof conn.db.transaction);

    await expect(
      createIsolatedVisitorWorkspace(conn.db, {
        jti: "44444444-4444-4444-8444-444444444499",
        clientIp: "198.51.100.93",
        seedSampleData: false,
      })
    ).rejects.toBeInstanceOf(WorkspaceBusyError);
    expect(exhaustCalls).toBe(4);
    vi.restoreAllMocks();
  });
});
