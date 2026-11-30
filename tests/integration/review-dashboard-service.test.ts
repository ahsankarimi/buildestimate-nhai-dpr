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
import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  crossDocFindings,
  crossDocJobs,
  documents,
  pages,
  projects,
  validationFindings,
} from "@/db/schema";
import {
  ReviewDashboardConflictError,
  ReviewDashboardNotFoundError,
  ReviewDashboardServiceUnavailableError,
  ReviewDashboardValidationError,
  createProjectObservation,
  getProjectReviewDashboardOverview,
  listProjectAuditLogs,
  listProjectObservations,
  updateObservationStatus,
} from "@/modules/review-dashboard";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "src/db/migrations");

function createPartialMigrationsDir(maxIdx: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `rev-dash-${maxIdx}-`));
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

describe("review-dashboard service (3 migration states, IDOR, transitions & audit logs)", () => {
  const tempDirs: string[] = [];
  const conns: DatabaseConnection[] = [];
  const now = "2026-11-30T10:00:00.000Z";
  const projA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const projB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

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

  it("0000–0007: returns crossDoc: null, avoids missing-column SQL errors, and returns 503 for crossDocFindingId", async () => {
    const conn = await setupDb(7);

    const overview = await getProjectReviewDashboardOverview(conn.db, projA);
    expect(overview.crossDocAvailability.available).toBe(false);
    expect(overview.crossDocAvailability.reason).toBe(
      "MIGRATION_0008_NOT_APPLIED"
    );
    expect(overview.crossDocObservationLinkAvailability.available).toBe(false);
    expect(overview.crossDoc).toBeNull();

    const obs = await createProjectObservation(conn.db, projA, {
      observationType: "DATA_GAP",
      comment: "PDFs missing in 0000-0007",
      authorName: "spoofed-user",
    });
    expect(obs.authorName).toBe("unauthenticated-local-demo");
    expect(obs.crossDocFindingId).toBeNull();

    const list = await listProjectObservations(conn.db, projA);
    expect(list.observations).toHaveLength(1);
    expect(list.observations[0].crossDocFindingId).toBeNull();

    await expect(
      listProjectObservations(conn.db, projA, {
        crossDocFindingId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      })
    ).rejects.toBeInstanceOf(ReviewDashboardServiceUnavailableError);

    await expect(
      createProjectObservation(conn.db, projA, {
        observationType: "TECHNICAL_QUERY",
        comment: "Should 503",
        crossDocFindingId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      })
    ).rejects.toBeInstanceOf(ReviewDashboardServiceUnavailableError);
  });

  it("0000–0008: crossDoc dashboard is available, observations work without crossDocFindingId, and crossDoc link/filter returns 503", async () => {
    const conn = await setupDb(8);

    const overview = await getProjectReviewDashboardOverview(conn.db, projA);
    expect(overview.crossDocAvailability.available).toBe(true);
    expect(overview.crossDocObservationLinkAvailability.available).toBe(false);
    expect(overview.crossDocObservationLinkAvailability.reason).toBe(
      "MIGRATION_0009_NOT_APPLIED"
    );
    expect(overview.crossDoc).not.toBeNull();
    expect(overview.crossDoc?.findings).toEqual([]);

    await createProjectObservation(conn.db, projA, {
      observationType: "REVIEW_NOTE",
      comment: "Project note in 0000-0008",
    });
    const list = await listProjectObservations(conn.db, projA);
    expect(list.observations).toHaveLength(1);
    expect(list.observations[0].crossDocFindingId).toBeNull();

    await expect(
      listProjectObservations(conn.db, projA, {
        crossDocFindingId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      })
    ).rejects.toBeInstanceOf(ReviewDashboardServiceUnavailableError);

    await expect(
      createProjectObservation(conn.db, projA, {
        observationType: "TECHNICAL_QUERY",
        comment: "Should 503 without 0009",
        crossDocFindingId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      })
    ).rejects.toBeInstanceOf(ReviewDashboardServiceUnavailableError);
  });

  it("0000–0009: supports linked observations, enforces IDOR 404, 409 transitions, preserves comment, and writes audit logs", async () => {
    const conn = await setupDb(9);

    const docA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const docB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const pageA = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const valFindingA = "12121212-1212-4212-8212-121212121212";
    const jobA = "34343434-3434-4434-8434-343434343434";
    const cdfA = "56565656-5656-4656-8656-565656565656";

    await conn.db.insert(documents).values([
      {
        id: docA,
        projectId: projA,
        title: "Doc A",
        documentType: "SCHEDULE",
        fileName: "a.pdf",
        storageKey: "ka",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256Checksum: "a".repeat(64),
        ingestionStatus: "PARSED",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: docB,
        projectId: projB,
        title: "Doc B",
        documentType: "SCHEDULE",
        fileName: "b.pdf",
        storageKey: "kb",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256Checksum: "b".repeat(64),
        ingestionStatus: "PARSED",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(pages).values({
      id: pageA,
      documentId: docA,
      pageNumber: 1,
      textSource: "DIGITAL",
      ocrStatus: "NOT_NEEDED",
      extractionStatus: "EXTRACTED",
      createdAt: now,
      updatedAt: now,
    });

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

    // Cross-project IDOR -> 404
    await expect(
      createProjectObservation(conn.db, projB, {
        observationType: "TECHNICAL_QUERY",
        comment: "IDOR cross-doc",
        crossDocFindingId: cdfA,
      })
    ).rejects.toBeInstanceOf(ReviewDashboardNotFoundError);

    await expect(
      createProjectObservation(conn.db, projB, {
        observationType: "TECHNICAL_QUERY",
        comment: "IDOR page",
        pageId: pageA,
      })
    ).rejects.toBeInstanceOf(ReviewDashboardNotFoundError);

    // Valid linked observation to crossDocFindingId + documentId + pageId
    const obs = await createProjectObservation(conn.db, projA, {
      observationType: "NON_CONFORMANCE",
      comment: "Original comment stays intact",
      crossDocFindingId: cdfA,
      documentId: docA,
      pageId: pageA,
    });
    expect(obs.crossDocFindingId).toBe(cdfA);
    expect(obs.status).toBe("OPEN");

    const filtered = await listProjectObservations(conn.db, projA, {
      crossDocFindingId: cdfA,
    });
    expect(filtered.observations).toHaveLength(1);

    // Invalid transition OPEN -> CLOSED throws 409
    await expect(
      updateObservationStatus(conn.db, projA, obs.id, { status: "CLOSED" })
    ).rejects.toBeInstanceOf(ReviewDashboardConflictError);

    // Valid transition OPEN -> IN_DISCUSSION -> CLOSED -> IN_DISCUSSION
    const step1 = await updateObservationStatus(conn.db, projA, obs.id, {
      status: "IN_DISCUSSION",
      note: "Escalated to consultant",
    });
    expect(step1.status).toBe("IN_DISCUSSION");
    expect(step1.comment).toBe("Original comment stays intact");

    const step2 = await updateObservationStatus(conn.db, projA, obs.id, {
      status: "CLOSED",
      note: "Resolved with addendum",
    });
    expect(step2.status).toBe("CLOSED");

    const step3 = await updateObservationStatus(conn.db, projA, obs.id, {
      status: "IN_DISCUSSION",
      note: "Reopened for re-verification",
    });
    expect(step3.status).toBe("IN_DISCUSSION");
    expect(step3.comment).toBe("Original comment stays intact");

    // Cross-project update -> 404
    await expect(
      updateObservationStatus(conn.db, projB, obs.id, { status: "CLOSED" })
    ).rejects.toBeInstanceOf(ReviewDashboardNotFoundError);

    // Pagination max 50 check
    await expect(
      listProjectAuditLogs(conn.db, projA, { limit: 51 })
    ).rejects.toBeInstanceOf(ReviewDashboardValidationError);

    // Audit logs recorded transactionally
    const logs = await listProjectAuditLogs(conn.db, projA);
    expect(logs.auditLogs).toHaveLength(4); // 1 created + 3 status updates
    expect(logs.auditLogs[0].actor).toBe("engineer");
    expect(logs.auditLogs[0].metadataJson).toContain("Reopened for re-verification");
  });

  it("rolls back observation INSERT and UPDATE atomically when audit_logs insertion fails", async () => {
    const conn = await setupDb(9);

    const existing = await createProjectObservation(conn.db, projA, {
      observationType: "REVIEW_NOTE",
      comment: "Initial state before rollback test",
    });

    await conn.client.execute(`
      CREATE TRIGGER trg_test_fail_audit_insert
      BEFORE INSERT ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Simulated audit_logs failure');
      END;
    `);

    // A. Rollback on createProjectObservation
    await expect(
      createProjectObservation(conn.db, projA, {
        observationType: "TECHNICAL_QUERY",
        comment: "Should roll back",
      })
    ).rejects.toThrow();

    const afterCreateFail = await listProjectObservations(conn.db, projA);
    expect(afterCreateFail.observations).toHaveLength(1);
    expect(afterCreateFail.observations[0].id).toBe(existing.id);

    // B. Rollback on updateObservationStatus
    await expect(
      updateObservationStatus(conn.db, projA, existing.id, {
        status: "IN_DISCUSSION",
        note: "Should roll back",
      })
    ).rejects.toThrow();

    const afterUpdateFail = await listProjectObservations(conn.db, projA);
    expect(afterUpdateFail.observations).toHaveLength(1);
    expect(afterUpdateFail.observations[0].status).toBe("OPEN");
    expect(afterUpdateFail.observations[0].updatedAt).toBe(existing.updatedAt);

    await conn.client.execute("DROP TRIGGER trg_test_fail_audit_insert;");
  });

  it("enforces cross-project findingId/documentId, page-to-document consistency, mutual exclusivity, and observation filtering", async () => {
    const conn = await setupDb(9);

    const docA1 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const docA2 = "abababab-abab-4bab-8bab-abababababab";
    const docB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const pageA1 = "ffffffff-ffff-4fff-8fff-ffffffffffff";
    const valFindingA = "12121212-1212-4212-8212-121212121212";
    const jobA = "34343434-3434-4434-8434-343434343434";
    const cdfA = "56565656-5656-4656-8656-565656565656";

    await conn.db.insert(documents).values([
      {
        id: docA1,
        projectId: projA,
        title: "Doc A1",
        documentType: "SCHEDULE",
        fileName: "a1.pdf",
        storageKey: "ka1",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256Checksum: "a".repeat(64),
        ingestionStatus: "PARSED",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: docA2,
        projectId: projA,
        title: "Doc A2",
        documentType: "MAIN_REPORT",
        fileName: "a2.pdf",
        storageKey: "ka2",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256Checksum: "c".repeat(64),
        ingestionStatus: "PARSED",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: docB,
        projectId: projB,
        title: "Doc B",
        documentType: "SCHEDULE",
        fileName: "b.pdf",
        storageKey: "kb",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256Checksum: "b".repeat(64),
        ingestionStatus: "PARSED",
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await conn.db.insert(pages).values({
      id: pageA1,
      documentId: docA1,
      pageNumber: 1,
      textSource: "DIGITAL",
      ocrStatus: "NOT_NEEDED",
      extractionStatus: "EXTRACTED",
      createdAt: now,
      updatedAt: now,
    });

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

    // Cross-project findingId -> 404
    await expect(
      createProjectObservation(conn.db, projB, {
        observationType: "TECHNICAL_QUERY",
        comment: "Cross-project findingId",
        findingId: valFindingA,
      })
    ).rejects.toBeInstanceOf(ReviewDashboardNotFoundError);

    // Cross-project documentId -> 404
    await expect(
      createProjectObservation(conn.db, projA, {
        observationType: "TECHNICAL_QUERY",
        comment: "Cross-project documentId",
        documentId: docB,
      })
    ).rejects.toBeInstanceOf(ReviewDashboardNotFoundError);

    // pageId belonging to a different document than supplied documentId -> 404
    await expect(
      createProjectObservation(conn.db, projA, {
        observationType: "TECHNICAL_QUERY",
        comment: "Mismatched pageId/documentId",
        documentId: docA2,
        pageId: pageA1,
      })
    ).rejects.toBeInstanceOf(ReviewDashboardNotFoundError);

    // Mutual exclusivity (both findingId and crossDocFindingId) -> 400
    await expect(
      createProjectObservation(conn.db, projA, {
        observationType: "TECHNICAL_QUERY",
        comment: "Both finding IDs",
        findingId: valFindingA,
        crossDocFindingId: cdfA,
      })
    ).rejects.toBeInstanceOf(ReviewDashboardValidationError);

    // Confirm zero observations created after rejected requests
    expect((await listProjectObservations(conn.db, projA)).observations).toHaveLength(0);
    expect((await listProjectObservations(conn.db, projB)).observations).toHaveLength(0);

    // Create two distinct observations for filtering tests
    const obsVal = await createProjectObservation(conn.db, projA, {
      observationType: "TECHNICAL_QUERY",
      comment: "Linked to validation finding",
      findingId: valFindingA,
    });
    const obsNote = await createProjectObservation(conn.db, projA, {
      observationType: "REVIEW_NOTE",
      comment: "General review note",
    });
    await updateObservationStatus(conn.db, projA, obsNote.id, {
      status: "IN_DISCUSSION",
    });

    // Pagination limit > 50 -> 400
    await expect(
      listProjectObservations(conn.db, projA, { limit: 51 })
    ).rejects.toBeInstanceOf(ReviewDashboardValidationError);

    // Filter by status
    const byStatus = await listProjectObservations(conn.db, projA, {
      status: "IN_DISCUSSION",
    });
    expect(byStatus.observations).toHaveLength(1);
    expect(byStatus.observations[0].id).toBe(obsNote.id);

    // Filter by observationType
    const byType = await listProjectObservations(conn.db, projA, {
      observationType: "TECHNICAL_QUERY",
    });
    expect(byType.observations).toHaveLength(1);
    expect(byType.observations[0].id).toBe(obsVal.id);

    // Filter by findingId
    const byFinding = await listProjectObservations(conn.db, projA, {
      findingId: valFindingA,
    });
    expect(byFinding.observations).toHaveLength(1);
    expect(byFinding.observations[0].id).toBe(obsVal.id);
  });
});
