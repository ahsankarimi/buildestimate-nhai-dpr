import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  crossDocFindings,
  crossDocJobs,
  projects,
  validationFindings,
} from "@/db/schema";

let activeTestConn: DatabaseConnection;

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    getDb: () => activeTestConn.db,
  };
});

import { GET as getAuditLogsRoute } from "@/app/api/projects/[projectId]/audit-logs/route";
import { PATCH as patchObservationRoute } from "@/app/api/projects/[projectId]/observations/[observationId]/route";
import {
  GET as getObservationsRoute,
  POST as postObservationsRoute,
} from "@/app/api/projects/[projectId]/observations/route";
import { GET as getReviewDashboardRoute } from "@/app/api/projects/[projectId]/review-dashboard/route";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "src/db/migrations");

function createPartialMigrationsDir(maxIdx: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `rev-api-${maxIdx}-`));
  const metaDir = path.join(dir, "meta");
  mkdirSync(metaDir, { recursive: true });

  const journal = JSON.parse(
    readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8")
  ) as {
    version: string;
    dialect: string;
    entries: Array<{ idx: number; tag: string }>;
  };
  const filteredEntries = journal.entries.filter((e) => e.idx <= maxIdx);
  writeFileSync(
    path.join(metaDir, "_journal.json"),
    JSON.stringify({ ...journal, entries: filteredEntries }, null, 2)
  );

  for (const entry of filteredEntries) {
    copyFileSync(
      path.join(MIGRATIONS_DIR, `${entry.tag}.sql`),
      path.join(dir, `${entry.tag}.sql`)
    );
  }
  return dir;
}

describe("Module 6 Step 3 — Review Dashboard API Routes", () => {
  const tempDirs: string[] = [];
  const conns: DatabaseConnection[] = [];
  const now = "2026-11-30T10:00:00.000Z";
  const projA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const projB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const missingProj = "99999999-9999-4999-8999-999999999999";

  afterEach(() => {
    for (const c of conns) {
      c.client.close();
    }
    conns.length = 0;
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
    tempDirs.length = 0;
  });

  async function setupDb(maxIdx: number): Promise<DatabaseConnection> {
    const dir =
      maxIdx >= 9 ? MIGRATIONS_DIR : createPartialMigrationsDir(maxIdx);
    if (maxIdx < 9) tempDirs.push(dir);
    const conn = createDatabaseConnection({ url: "file::memory:" });
    conns.push(conn);
    activeTestConn = conn;
    await runMigrations(conn, dir);

    await conn.db.insert(projects).values([
      {
        id: projA,
        projectCode: "PROJ-A",
        name: "Project A",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 56.23,
        projectType: "HAM",
        dprStage: "IN_REVIEW",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: projB,
        projectCode: "PROJ-B",
        name: "Project B",
        highwayNumber: "NH-44",
        state: "Haryana",
        corridorLengthKm: 42.5,
        projectType: "EPC",
        dprStage: "DRAFT",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    return conn;
  }

  it("handles 0000–0007 and 0000–0008 availability flags, crossDoc: null, and 503 on crossDocFindingId", async () => {
    await setupDb(7);

    const ov0007 = await getReviewDashboardRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/review-dashboard`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(ov0007.status).toBe(200);
    const ov0007Json = await ov0007.json();
    expect(ov0007Json.crossDocAvailability.available).toBe(false);
    expect(ov0007Json.crossDoc).toBeNull();

    const post503 = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`, {
        method: "POST",
        body: JSON.stringify({
          observationType: "TECHNICAL_QUERY",
          comment: "Link without 0008",
          crossDocFindingId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        }),
      }),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(post503.status).toBe(503);

    const get503 = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?crossDocFindingId=cccccccc-cccc-4ccc-8ccc-cccccccccccc`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(get503.status).toBe(503);

    // 0000-0008: crossDoc available, observation link unavailable -> 503
    await setupDb(8);
    const ov0008 = await getReviewDashboardRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/review-dashboard`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(ov0008.status).toBe(200);
    const ov0008Json = await ov0008.json();
    expect(ov0008Json.crossDocAvailability.available).toBe(true);
    expect(ov0008Json.crossDocObservationLinkAvailability.available).toBe(false);

    const getObs0008 = await getObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(getObs0008.status).toBe(200);

    const post503_0008 = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`, {
        method: "POST",
        body: JSON.stringify({
          observationType: "TECHNICAL_QUERY",
          comment: "Link without 0009",
          crossDocFindingId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        }),
      }),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(post503_0008.status).toBe(503);

    const get503_0008 = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?crossDocFindingId=cccccccc-cccc-4ccc-8ccc-cccccccccccc`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(get503_0008.status).toBe(503);
  });

  it("handles full 0000–0009 lifecycle, validation (400), IDOR (404), transitions (409), and audit logs", async () => {
    const conn = await setupDb(9);

    const valFindingA = "12121212-1212-4212-8212-121212121212";
    const jobA = "34343434-3434-4434-8434-343434343434";
    const cdfA = "56565656-5656-4656-8656-565656565656";

    await conn.db.insert(validationFindings).values({
      id: valFindingA,
      projectId: projA,
      findingCode: "VAL-1",
      severity: "MAJOR",
      title: "Val Finding",
      description: "Desc",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(crossDocJobs).values({
      id: jobA,
      projectId: projA,
      status: "COMPLETED",
      identityStatus: "MISMATCH_BLOCKED",
      inputSnapshotHash: "h1",
      ruleSetVersion: "1.0.0",
      leaseOwnerId: "w1",
      heartbeatAt: now,
      leaseExpiresAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(crossDocFindings).values({
      id: cdfA,
      jobId: jobA,
      projectId: projA,
      ruleCode: "XDOC-META-001",
      ruleVersion: "1.0.0",
      domainCategory: "PROJECT_METADATA",
      severityDomain: "DATA_INTEGRITY",
      classification: "CONFIRMED_DISCREPANCY",
      severity: "CRITICAL",
      verificationStatus: "VERIFIED",
      title: "Mismatch",
      explanation: "Test",
      dedupKey: "k1",
      createdAt: now,
      updatedAt: now,
    });

    // Missing project -> 404
    const notFoundProj = await getReviewDashboardRoute(
      new NextRequest(
        `http://localhost/api/projects/${missingProj}/review-dashboard`
      ),
      { params: Promise.resolve({ projectId: missingProj }) }
    );
    expect(notFoundProj.status).toBe(404);

    // Invalid UUID -> 400
    const badUuid = await getObservationsRoute(
      new NextRequest("http://localhost/api/projects/not-a-uuid/observations"),
      { params: Promise.resolve({ projectId: "not-a-uuid" }) }
    );
    expect(badUuid.status).toBe(400);

    // Malformed JSON -> 400
    const badJsonPost = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`, {
        method: "POST",
        body: "{bad json",
      }),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(badJsonPost.status).toBe(400);

    // Invalid body -> 400
    const badBody = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`, {
        method: "POST",
        body: JSON.stringify({
          observationType: "TECHNICAL_QUERY",
          comment: "Both links",
          findingId: valFindingA,
          crossDocFindingId: cdfA,
        }),
      }),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(badBody.status).toBe(400);

    // Cross-project referenced ID -> 404
    const idorPost = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projB}/observations`, {
        method: "POST",
        body: JSON.stringify({
          observationType: "TECHNICAL_QUERY",
          comment: "IDOR attempt",
          crossDocFindingId: cdfA,
        }),
      }),
      { params: Promise.resolve({ projectId: projB }) }
    );
    expect(idorPost.status).toBe(404);

    // Valid POST -> 201
    const createdRes = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`, {
        method: "POST",
        body: JSON.stringify({
          observationType: "NON_CONFORMANCE",
          comment: "Cross-doc observation",
          crossDocFindingId: cdfA,
        }),
      }),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(createdRes.status).toBe(201);
    const created = await createdRes.json();
    expect(created.crossDocFindingId).toBe(cdfA);
    expect(created.authorName).toBe("unauthenticated-local-demo");

    // GET observations with filter & pagination
    const filteredRes = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?crossDocFindingId=${cdfA}&limit=10`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(filteredRes.status).toBe(200);
    const filteredJson = await filteredRes.json();
    expect(filteredJson.observations).toHaveLength(1);

    // Malformed JSON on PATCH -> 400
    const badJsonPatch = await patchObservationRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations/${created.id}`,
        { method: "PATCH", body: "not-json" }
      ),
      { params: Promise.resolve({ projectId: projA, observationId: created.id }) }
    );
    expect(badJsonPatch.status).toBe(400);

    // Invalid transition OPEN -> CLOSED -> 409
    const conflictPatch = await patchObservationRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations/${created.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "CLOSED" }),
        }
      ),
      { params: Promise.resolve({ projectId: projA, observationId: created.id }) }
    );
    expect(conflictPatch.status).toBe(409);

    // Cross-project PATCH -> 404
    const idorPatch = await patchObservationRoute(
      new NextRequest(
        `http://localhost/api/projects/${projB}/observations/${created.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "IN_DISCUSSION" }),
        }
      ),
      { params: Promise.resolve({ projectId: projB, observationId: created.id }) }
    );
    expect(idorPatch.status).toBe(404);

    // Valid PATCH OPEN -> IN_DISCUSSION -> 200
    const okPatch = await patchObservationRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations/${created.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            status: "IN_DISCUSSION",
            note: "Discussing with DPR consultant",
          }),
        }
      ),
      { params: Promise.resolve({ projectId: projA, observationId: created.id }) }
    );
    expect(okPatch.status).toBe(200);
    const okPatchJson = await okPatch.json();
    expect(okPatchJson.status).toBe("IN_DISCUSSION");
    expect(okPatchJson.comment).toBe("Cross-doc observation");

    // GET audit-logs with pagination
    const badAuditLimit = await getAuditLogsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/audit-logs?limit=51`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(badAuditLimit.status).toBe(400);

    const auditRes = await getAuditLogsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/audit-logs?limit=10`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(auditRes.status).toBe(200);
    const auditJson = await auditRes.json();
    expect(auditJson.auditLogs).toHaveLength(2);

    // 1. GET review-dashboard: invalid UUID -> 400, limit > 50 -> 400, 0000-0009 -> 200 with both flags true
    const badDashboardUuid = await getReviewDashboardRoute(
      new NextRequest("http://localhost/api/projects/bad-uuid/review-dashboard"),
      { params: Promise.resolve({ projectId: "bad-uuid" }) }
    );
    expect(badDashboardUuid.status).toBe(400);

    const badDashboardLimit = await getReviewDashboardRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/review-dashboard?limit=51`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(badDashboardLimit.status).toBe(400);

    const okDashboard0009 = await getReviewDashboardRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/review-dashboard`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(okDashboard0009.status).toBe(200);
    const okDashJson = await okDashboard0009.json();
    expect(okDashJson.crossDocAvailability.available).toBe(true);
    expect(okDashJson.crossDocObservationLinkAvailability.available).toBe(true);

    // 2. GET observations: limit > 50 -> 400, status / observationType / findingId filters
    const badObsLimit = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?limit=51`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(badObsLimit.status).toBe(400);

    const valObsRes = await postObservationsRoute(
      new NextRequest(`http://localhost/api/projects/${projA}/observations`, {
        method: "POST",
        body: JSON.stringify({
          observationType: "TECHNICAL_QUERY",
          comment: "Validation finding observation",
          findingId: valFindingA,
        }),
      }),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(valObsRes.status).toBe(201);
    const valObs = await valObsRes.json();

    const byStatus = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?status=IN_DISCUSSION`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(byStatus.status).toBe(200);
    expect((await byStatus.json()).observations.map((o: { id: string }) => o.id)).toEqual([
      created.id,
    ]);

    const byType = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?observationType=TECHNICAL_QUERY`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(byType.status).toBe(200);
    expect((await byType.json()).observations.map((o: { id: string }) => o.id)).toEqual([
      valObs.id,
    ]);

    const byFinding = await getObservationsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations?findingId=${valFindingA}`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(byFinding.status).toBe(200);
    expect((await byFinding.json()).observations.map((o: { id: string }) => o.id)).toEqual([
      valObs.id,
    ]);

    // 3. PATCH observation: invalid observationId UUID -> 400, invalid body/status -> 400
    const badPatchUuid = await patchObservationRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations/bad-obs-id`,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "IN_DISCUSSION" }),
        }
      ),
      { params: Promise.resolve({ projectId: projA, observationId: "bad-obs-id" }) }
    );
    expect(badPatchUuid.status).toBe(400);

    const badPatchStatus = await patchObservationRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/observations/${created.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status: "INVALID_STATUS", extra: true }),
        }
      ),
      { params: Promise.resolve({ projectId: projA, observationId: created.id }) }
    );
    expect(badPatchStatus.status).toBe(400);

    // 4. GET audit-logs: invalid UUID -> 400, missing project -> 404, entityType & action filters
    const badAuditUuid = await getAuditLogsRoute(
      new NextRequest("http://localhost/api/projects/bad-uuid/audit-logs"),
      { params: Promise.resolve({ projectId: "bad-uuid" }) }
    );
    expect(badAuditUuid.status).toBe(400);

    const missingAuditProj = await getAuditLogsRoute(
      new NextRequest(
        `http://localhost/api/projects/${missingProj}/audit-logs`
      ),
      { params: Promise.resolve({ projectId: missingProj }) }
    );
    expect(missingAuditProj.status).toBe(404);

    const filteredAuditRes = await getAuditLogsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projA}/audit-logs?entityType=observation&action=OBSERVATION_STATUS_UPDATED`
      ),
      { params: Promise.resolve({ projectId: projA }) }
    );
    expect(filteredAuditRes.status).toBe(200);
    const filteredAuditJson = await filteredAuditRes.json();
    expect(filteredAuditJson.auditLogs).toHaveLength(1);
    expect(filteredAuditJson.auditLogs[0].action).toBe(
      "OBSERVATION_STATUS_UPDATED"
    );
  });
});
