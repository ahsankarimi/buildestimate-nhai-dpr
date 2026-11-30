import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  crossDocEvidenceItems,
  crossDocFindingEvidence,
  crossDocFindingReviews,
  crossDocFindings,
  crossDocJobs,
  projects,
} from "@/db/schema";

describe("Module 5.2D Phase 2A — Cross-Doc Schema & Migration Integrity", () => {
  let conn: DatabaseConnection;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);
  });

  afterEach(() => {
    conn.client.close();
  });

  async function seedProject(id: string, code: string) {
    const now = new Date().toISOString();
    await conn.db.insert(projects).values({
      id,
      projectCode: code,
      name: `Cross-Doc Project ${code}`,
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 56.23,
      projectType: "HAM",
      dprStage: "DRAFT",
      createdAt: now,
      updatedAt: now,
    });
  }

  async function seedJob(
    id: string,
    projectId: string,
    status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" = "COMPLETED",
  ) {
    const now = new Date().toISOString();
    await conn.db.insert(crossDocJobs).values({
      id,
      projectId,
      status,
      identityStatus: "MISMATCH_BLOCKED",
      resolvedHighwayCode: "NH-753B",
      inputSnapshotHash: `hash-${id}`,
      ruleSetVersion: "1.0.0",
      leaseOwnerId: `worker-${id}`,
      heartbeatAt: now,
      leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
      createdAt: now,
      updatedAt: now,
    });
  }

  async function seedEvidence(id: string, jobId: string, projectId: string) {
    const now = new Date().toISOString();
    await conn.db.insert(crossDocEvidenceItems).values({
      id,
      jobId,
      projectId,
      sourceKind: "PPTX",
      sourceRecordId: "pres-1",
      sourceLocationJson: JSON.stringify({ slideNumber: 3 }),
      domainCategory: "ALIGNMENT_CHAINAGE",
      scopeKey: "PKG_NETRANG_GJ_MH",
      originalValue: "56.23",
      normalizedValue: "56.23",
      normalizedUnit: "km",
      extractionStatus: "EXTRACTED",
      provenanceHash: `prov-${id}`,
      createdAt: now,
    });
  }

  async function seedFinding(
    id: string,
    jobId: string,
    projectId: string,
    dedupKey = `dedup-${id}`,
  ) {
    const now = new Date().toISOString();
    await conn.db.insert(crossDocFindings).values({
      id,
      jobId,
      projectId,
      ruleCode: "XDOC-META-001",
      ruleVersion: "1.0.0",
      domainCategory: "PROJECT_METADATA",
      severityDomain: "DATA_INTEGRITY",
      classification: "CONFIRMED_DISCREPANCY",
      severity: "CRITICAL",
      verificationStatus: "VERIFIED",
      title: "Project metadata mismatch",
      explanation: "Projects row vs dataset mismatch",
      dedupKey,
      createdAt: now,
      updatedAt: now,
    });
  }

  it("1. creates all 5 cross_doc_* tables, indexes, triggers, and enforces PRAGMA foreign_keys = ON", async () => {
    const fkPragma = await conn.client.execute("PRAGMA foreign_keys;");
    expect(Number(fkPragma.rows[0].foreign_keys)).toBe(1);

    const tablesRes = await conn.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'cross_doc_%' ORDER BY name",
    );
    expect(tablesRes.rows.map((r) => r.name)).toEqual([
      "cross_doc_evidence_items",
      "cross_doc_finding_evidence",
      "cross_doc_finding_reviews",
      "cross_doc_findings",
      "cross_doc_jobs",
    ]);

    const triggersRes = await conn.client.execute(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='cross_doc_finding_reviews' ORDER BY name",
    );
    expect(triggersRes.rows.map((r) => r.name)).toEqual([
      "trg_cross_doc_finding_reviews_no_delete",
      "trg_cross_doc_finding_reviews_no_update",
    ]);

    const integrity = await conn.client.execute("PRAGMA integrity_check;");
    expect(integrity.rows[0].integrity_check).toBe("ok");
    const fkCheck = await conn.client.execute("PRAGMA foreign_key_check;");
    expect(fkCheck.rows).toEqual([]);
  });

  it("2. enforces composite FK integrity on cross_doc_finding_evidence (rejects cross-job and cross-project links)", async () => {
    await seedProject("proj-a", "NH-753B-A");
    await seedProject("proj-b", "NH-753B-B");
    await seedJob("job-a1", "proj-a", "COMPLETED");
    await seedJob("job-a2", "proj-a", "COMPLETED");
    await seedJob("job-b1", "proj-b", "COMPLETED");

    await seedFinding("find-a1", "job-a1", "proj-a");
    await seedEvidence("ev-a1", "job-a1", "proj-a");
    await seedEvidence("ev-a2", "job-a2", "proj-a");
    await seedEvidence("ev-b1", "job-b1", "proj-b");

    const now = new Date().toISOString();

    // Valid same-job & same-project link succeeds
    await conn.db.insert(crossDocFindingEvidence).values({
      id: "link-ok",
      findingId: "find-a1",
      evidenceId: "ev-a1",
      jobId: "job-a1",
      projectId: "proj-a",
      role: "PRIMARY",
      createdAt: now,
    });

    // Cross-job link rejected
    await expect(
      conn.db.insert(crossDocFindingEvidence).values({
        id: "link-cross-job",
        findingId: "find-a1",
        evidenceId: "ev-a2",
        jobId: "job-a1",
        projectId: "proj-a",
        role: "COUNTERPART",
        createdAt: now,
      }),
    ).rejects.toThrow();

    // Cross-project link rejected
    await expect(
      conn.db.insert(crossDocFindingEvidence).values({
        id: "link-cross-proj",
        findingId: "find-a1",
        evidenceId: "ev-b1",
        jobId: "job-a1",
        projectId: "proj-a",
        role: "COUNTERPART",
        createdAt: now,
      }),
    ).rejects.toThrow();
  });

  it("3. enforces partial unique active-project index and allows historical COMPLETED/FAILED jobs", async () => {
    await seedProject("proj-conc", "NH-753B-C");
    await seedJob("job-done", "proj-conc", "COMPLETED");
    await seedJob("job-fail", "proj-conc", "FAILED");
    await seedJob("job-run-1", "proj-conc", "RUNNING");

    // Second active job (QUEUED or RUNNING) for same project rejected
    await expect(
      seedJob("job-run-2", "proj-conc", "RUNNING"),
    ).rejects.toThrow();
    await expect(
      seedJob("job-queue-2", "proj-conc", "QUEUED"),
    ).rejects.toThrow();
  });

  it("4. enforces append-only immutability on cross_doc_finding_reviews, blocks parent deletion via RESTRICT, and preserves history on soft archival", async () => {
    await seedProject("proj-rev", "NH-753B-REV");
    await seedJob("job-rev", "proj-rev", "COMPLETED");
    await seedFinding("find-rev", "job-rev", "proj-rev");

    const now = new Date().toISOString();
    await conn.db.insert(crossDocFindingReviews).values({
      id: "rev-1",
      findingId: "find-rev",
      projectId: "proj-rev",
      previousAction: "PENDING_REVIEW",
      newAction: "ACKNOWLEDGED",
      reviewerIdentity: null,
      comment: "Confirmed NH-44 seed mismatch",
      createdAt: now,
    });

    // Direct UPDATE aborted by trigger
    await expect(
      conn.client.execute({
        sql: "UPDATE cross_doc_finding_reviews SET comment = ? WHERE id = ?",
        args: ["Tampered", "rev-1"],
      }),
    ).rejects.toThrow(/append-only: UPDATE prohibited/i);

    // Direct DELETE aborted by trigger
    await expect(
      conn.client.execute({
        sql: "DELETE FROM cross_doc_finding_reviews WHERE id = ?",
        args: ["rev-1"],
      }),
    ).rejects.toThrow(/append-only: DELETE prohibited/i);

    // Parent finding, job, and project deletions rejected (ON DELETE RESTRICT)
    await expect(
      conn.db.delete(crossDocFindings).where(eq(crossDocFindings.id, "find-rev")),
    ).rejects.toThrow();
    await expect(
      conn.db.delete(crossDocJobs).where(eq(crossDocJobs.id, "job-rev")),
    ).rejects.toThrow();
    await expect(
      conn.db.delete(projects).where(eq(projects.id, "proj-rev")),
    ).rejects.toThrow();

    // Soft archival preserves review history
    await conn.db
      .update(crossDocJobs)
      .set({ archivedAt: now, updatedAt: now })
      .where(eq(crossDocJobs.id, "job-rev"));

    const reviewsAfterArchive = await conn.db
      .select()
      .from(crossDocFindingReviews)
      .where(eq(crossDocFindingReviews.findingId, "find-rev"));
    expect(reviewsAfterArchive).toHaveLength(1);
    expect(reviewsAfterArchive[0].newAction).toBe("ACKNOWLEDGED");
  });

  it("5. applies migration 0008 cleanly to a disposable copy of production data/nhai-dpr.db without altering existing data", async () => {
    const prodDbPath = path.resolve(process.cwd(), "data", "nhai-dpr.db");
    if (!existsSync(prodDbPath)) return;

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "cross-doc-mig-copy-"));
    const copyPath = path.join(tmpDir, "copy.db");

    try {
      await copyFile(prodDbPath, copyPath);
      const walPath = `${prodDbPath}-wal`;
      if (existsSync(walPath) && statSync(walPath).size > 0) {
        await copyFile(walPath, `${copyPath}-wal`);
      }

      const copyConn = createDatabaseConnection({ url: `file:${copyPath}` });
      try {
        await runMigrations(copyConn);

        const integrity = await copyConn.client.execute("PRAGMA integrity_check;");
        expect(integrity.rows[0].integrity_check).toBe("ok");
        const fkCheck = await copyConn.client.execute("PRAGMA foreign_key_check;");
        expect(fkCheck.rows).toEqual([]);

        const xlsxRowsCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM xlsx_sheet_rows",
        );
        expect(Number(xlsxRowsCount.rows[0].c)).toBe(1068639);

        const pptxCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM pptx_presentations",
        );
        expect(Number(pptxCount.rows[0].c)).toBe(1);

        const kmzCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM kmz_documents",
        );
        expect(Number(kmzCount.rows[0].c)).toBe(1);

        const crossDocJobsCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM cross_doc_jobs",
        );
        expect(Number(crossDocJobsCount.rows[0].c)).toBe(0);
      } finally {
        copyConn.client.close();
      }
    } finally {
      try {
        rmSync(tmpDir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      } catch {
        // Windows libsql file handle release may lag slightly
      }
    }
  }, 120_000);
});
