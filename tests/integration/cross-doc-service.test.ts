import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  crossDocEvidenceItems,
  crossDocFindingReviews,
  crossDocFindings,
  crossDocJobs,
  datasetManifestFiles,
  datasetManifests,
  documents,
  projects,
} from "@/db/schema";
import {
  CrossDocConflictError,
  CrossDocLeaseLostError,
  computeCrossDocSnapshotHash,
  getCrossDocFindingDetail,
  listProjectCrossDocOverview,
  markCrossDocJobFailed,
  recoverExpiredCrossDocJob,
  renewCrossDocJobLease,
  reviewCrossDocFinding,
  runCrossDocumentAudit,
} from "@/modules/cross-doc/service";

describe("cross-doc service lifecycle, snapshot hash, PDF matching & concurrency", () => {
  let conn: DatabaseConnection;
  const nowStr = "2026-11-30T10:00:00.000Z";
  const projectId = "11111111-1111-4111-8111-111111111111";
  const manifestId = "22222222-2222-4222-8222-222222222222";

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    await conn.db.insert(projects).values({
      id: projectId,
      projectCode: "NHAI-NH44-2026-V01",
      name: "Four Laning of NH-44",
      highwayNumber: "NH-44",
      state: "Haryana",
      corridorLengthKm: 42.5,
      projectType: "HAM",
      dprStage: "IN_REVIEW",
      status: "ACTIVE",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await conn.db.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: "NH-753B DPR Dataset",
      datasetRoot: "data/nhai-nh753b",
      registrationStatus: "VERIFIED",
      totalFiles: 2,
      sourceFileCount: 2,
      inventoryFileCount: 0,
      totalBytes: 2048,
      registeredAt: nowStr,
      lastScannedAt: nowStr,
      createdAt: nowStr,
      updatedAt: nowStr,
    });
  });

  afterEach(() => {
    conn.client.close();
  });

  it("computes stable snapshot hash, caches COMPLETED runs, invalidates on source change, and enforces active lock on force=true", async () => {
    const hash1 = await computeCrossDocSnapshotHash(conn.db, projectId);
    const hash2 = await computeCrossDocSnapshotHash(conn.db, projectId);
    expect(hash1).toBe(hash2);

    const run1 = await runCrossDocumentAudit(conn.db, projectId);
    expect(run1.cached).toBe(false);
    expect(run1.status).toBe("COMPLETED");
    expect(run1.identityStatus).toBe("MISMATCH_BLOCKED");
    expect(run1.txDurationMs).toBeTypeOf("number");

    const run2 = await runCrossDocumentAudit(conn.db, projectId);
    expect(run2.cached).toBe(true);
    expect(run2.jobId).toBe(run1.jobId);

    // Mutate project source -> invalidates cache
    await conn.db
      .update(projects)
      .set({ updatedAt: "2026-11-30T11:00:00.000Z" })
      .where(eq(projects.id, projectId));
    const hash3 = await computeCrossDocSnapshotHash(conn.db, projectId);
    expect(hash3).not.toBe(hash1);

    const run3 = await runCrossDocumentAudit(conn.db, projectId);
    expect(run3.cached).toBe(false);
    expect(run3.jobId).not.toBe(run1.jobId);

    // Active live job blocks even force=true with 409 Conflict
    await conn.db.insert(crossDocJobs).values({
      id: "33333333-3333-4333-8333-333333333333",
      projectId,
      status: "RUNNING",
      identityStatus: "UNRESOLVED",
      inputSnapshotHash: hash3,
      ruleSetVersion: "1.0.0",
      leaseOwnerId: "live-owner",
      heartbeatAt: "2099-01-01T00:00:00.000Z",
      leaseExpiresAt: "2099-01-01T00:01:00.000Z",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await expect(
      runCrossDocumentAudit(conn.db, projectId, { force: true })
    ).rejects.toBeInstanceOf(CrossDocConflictError);
  });

  it("Test A (Valid Lease): finalization commits COMPLETED and concurrent recovery does not alter it", async () => {
    let clock = new Date("2026-11-30T10:00:00.000Z");
    const result = await runCrossDocumentAudit(
      conn.db,
      projectId,
      {},
      {
        now: () => clock,
        leaseDurationMs: 60_000,
        leaseOwnerId: "owner-a",
      }
    );
    expect(result.status).toBe("COMPLETED");

    // Even if recovery runs later, COMPLETED job is untouched
    clock = new Date("2026-11-30T10:05:00.000Z");
    const recovered = await recoverExpiredCrossDocJob(conn.db, projectId, clock);
    expect(recovered).toBe(false);

    const [job] = await conn.db
      .select()
      .from(crossDocJobs)
      .where(eq(crossDocJobs.id, result.jobId));
    expect(job.status).toBe("COMPLETED");
  });

  it("Test B (Expired Lease): recovery marks FAILED, finalization fails guarded update and rolls back with 0 partial rows", async () => {
    let clock = new Date("2026-11-30T10:00:00.000Z");

    await expect(
      runCrossDocumentAudit(
        conn.db,
        projectId,
        {},
        {
          now: () => clock,
          leaseDurationMs: 1000,
          leaseOwnerId: "owner-b",
          onBeforeFinalizationUpdate: async () => {
            // Advance past lease expiry and run recovery before finalization acquires write lock
            clock = new Date("2026-11-30T10:01:00.000Z");
            const recovered = await recoverExpiredCrossDocJob(
              conn.db,
              projectId,
              clock
            );
            expect(recovered).toBe(true);
          },
        }
      )
    ).rejects.toBeInstanceOf(CrossDocLeaseLostError);

    const jobs = await conn.db
      .select()
      .from(crossDocJobs)
      .where(eq(crossDocJobs.projectId, projectId));
    expect(jobs).toHaveLength(1);
    expect(jobs[0].status).toBe("FAILED");
    expect(jobs[0].errorMessage).toBe("Recovered expired worker lease");

    const evRows = await conn.db
      .select()
      .from(crossDocEvidenceItems)
      .where(eq(crossDocEvidenceItems.projectId, projectId));
    const fRows = await conn.db
      .select()
      .from(crossDocFindings)
      .where(eq(crossDocFindings.projectId, projectId));
    expect(evRows).toHaveLength(0);
    expect(fRows).toHaveLength(0);

    // Failed job is retriable without force=true
    const retry = await runCrossDocumentAudit(conn.db, projectId);
    expect(retry.status).toBe("COMPLETED");
    expect(retry.cached).toBe(false);
  });

  it("Test C (Stale-Owner Rejection): stale lease_owner_id cannot modify a recovered or COMPLETED job", async () => {
    const res = await runCrossDocumentAudit(
      conn.db,
      projectId,
      {},
      { leaseOwnerId: "owner-c" }
    );
    const modified = await markCrossDocJobFailed(conn.db, {
      jobId: res.jobId,
      leaseOwnerId: "stale-owner",
      errorMessage: "should not overwrite",
      now: new Date(),
    });
    expect(modified).toBe(false);

    const [job] = await conn.db
      .select()
      .from(crossDocJobs)
      .where(eq(crossDocJobs.id, res.jobId));
    expect(job.status).toBe("COMPLETED");
  });

  it("Test D (Expired-Owner Heartbeat Rejection): expired owner cannot renew lease and does not revive it", async () => {
    const expiredJobId = "44444444-4444-4444-8444-444444444444";
    await conn.db.insert(crossDocJobs).values({
      id: expiredJobId,
      projectId,
      status: "RUNNING",
      identityStatus: "UNRESOLVED",
      inputSnapshotHash: "abc",
      ruleSetVersion: "1.0.0",
      leaseOwnerId: "owner-d",
      heartbeatAt: "2026-11-30T10:00:00.000Z",
      leaseExpiresAt: "2026-11-30T10:01:00.000Z",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    await expect(
      renewCrossDocJobLease(conn.db, {
        jobId: expiredJobId,
        leaseOwnerId: "owner-d",
        now: new Date("2026-11-30T10:02:00.000Z"),
        leaseDurationMs: 60_000,
      })
    ).rejects.toBeInstanceOf(CrossDocLeaseLostError);

    const [job] = await conn.db
      .select()
      .from(crossDocJobs)
      .where(eq(crossDocJobs.id, expiredJobId));
    expect(job.leaseExpiresAt).toBe("2026-11-30T10:01:00.000Z");
  });

  it("rolls back atomically when finalization batch insert throws", async () => {
    await expect(
      runCrossDocumentAudit(
        conn.db,
        projectId,
        {},
        {
          onBeforeBatchInsert: () => {
            throw new Error("Simulated batch insert failure");
          },
        }
      )
    ).rejects.toThrow("Simulated batch insert failure");

    const [job] = await conn.db
      .select()
      .from(crossDocJobs)
      .where(eq(crossDocJobs.projectId, projectId));
    expect(job.status).toBe("FAILED");

    const evRows = await conn.db
      .select()
      .from(crossDocEvidenceItems)
      .where(eq(crossDocEvidenceItems.projectId, projectId));
    expect(evRows).toHaveLength(0);
  });

  it("handles PDF partial ingestion, duplicate-checksum entries, and append-only review history", async () => {
    const sharedSha = "a".repeat(64);
    const missingSha = "b".repeat(64);

    await conn.db.insert(datasetManifestFiles).values([
      {
        id: "mf-1",
        manifestId,
        relativePath: "a.pdf",
        originalFilename: "a.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256: sharedSha,
        sourceCategory: "SCHEDULE",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: nowStr,
        createdAt: nowStr,
        updatedAt: nowStr,
      },
      {
        id: "mf-2",
        manifestId,
        relativePath: "a-copy.pdf",
        originalFilename: "a-copy.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256: sharedSha,
        sourceCategory: "SCHEDULE",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "DUPLICATE_HASH",
        lastVerifiedAt: nowStr,
        createdAt: nowStr,
        updatedAt: nowStr,
      },
      {
        id: "mf-3",
        manifestId,
        relativePath: "missing.pdf",
        originalFilename: "missing.pdf",
        extension: ".pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 100,
        sha256: missingSha,
        sourceCategory: "MAIN_REPORT",
        sourceRole: "SOURCE_DOCUMENT",
        registrationStatus: "VERIFIED",
        lastVerifiedAt: nowStr,
        createdAt: nowStr,
        updatedAt: nowStr,
      },
    ]);

    await conn.db.insert(documents).values({
      id: "doc-shared",
      projectId,
      title: "Shared",
      documentType: "SCHEDULE",
      fileName: "a.pdf",
      storageKey: "k1",
      mimeType: "application/pdf",
      fileSizeBytes: 100,
      sha256Checksum: sharedSha,
      ingestionStatus: "PARSED",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    const audit = await runCrossDocumentAudit(conn.db, projectId);
    expect(audit.coverageSummary.pdfTotalCount).toBe(3);
    expect(audit.coverageSummary.pdfParsedCount).toBe(2);
    expect(audit.coverageSummary.pdfMissingCount).toBe(1);

    const overview = await listProjectCrossDocOverview(conn.db, projectId, {
      limit: 50,
    });
    const pdfMissingFindings = overview.findings.filter(
      (f) => f.ruleCode === "XDOC-META-002" && f.classification === "MISSING_EVIDENCE"
    );
    expect(pdfMissingFindings).toHaveLength(1);
    expect(pdfMissingFindings[0].title).toContain("missing.pdf");

    // Review finding & verify append-only trigger + unauthenticated-local-demo identity
    const targetFinding = overview.findings[0];
    await reviewCrossDocFinding(conn.db, projectId, targetFinding.id, {
      action: "ACKNOWLEDGED",
      comment: "Confirmed mismatch",
      reviewerIdentity: "spoofed-admin",
    });

    const detail = await getCrossDocFindingDetail(
      conn.db,
      projectId,
      targetFinding.id
    );
    expect(detail.reviews).toHaveLength(1);
    expect(detail.reviews[0].reviewerIdentity).toBe("unauthenticated-local-demo");

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, targetFinding.id));
    expect(logs[0]?.actor).toBe("engineer");

    let updateErr: unknown;
    try {
      await conn.db
        .update(crossDocFindingReviews)
        .set({ comment: "tampered" })
        .where(eq(crossDocFindingReviews.id, detail.reviews[0].id));
    } catch (err) {
      updateErr = err;
    }
    expect(updateErr).toBeInstanceOf(Error);
    expect(String((updateErr as { cause?: unknown }).cause ?? updateErr)).toMatch(
      /append-only/i
    );
  });
});
