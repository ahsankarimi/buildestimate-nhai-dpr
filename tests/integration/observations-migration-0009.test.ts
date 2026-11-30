import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  crossDocFindings,
  crossDocJobs,
  observations,
  projects,
} from "@/db/schema";

const MIGRATIONS_DIR = path.resolve(process.cwd(), "src/db/migrations");

function createPartialMigrationsDir(maxIdx: number): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), `obs-mig-${maxIdx}-`));
  const metaDir = path.join(dir, "meta");
  mkdirSync(metaDir, { recursive: true });

  const journalRaw = readFileSync(
    path.join(MIGRATIONS_DIR, "meta/_journal.json"),
    "utf8"
  );
  const journal = JSON.parse(journalRaw) as {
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

describe("Module 6 Step 1 — Observations cross_doc_finding_id Schema & Migration 0009", () => {
  const tempDirs: string[] = [];
  const conns: DatabaseConnection[] = [];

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

  async function seedProject(conn: DatabaseConnection, id: string) {
    const now = "2026-11-30T10:00:00.000Z";
    await conn.db.insert(projects).values({
      id,
      projectCode: `CODE-${id}`,
      name: `Project ${id}`,
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 56.23,
      projectType: "HAM",
      dprStage: "DRAFT",
      createdAt: now,
      updatedAt: now,
    });
  }

  it("0000–0007 and 0000–0008 remain valid without cross_doc_finding_id", async () => {
    const dir0007 = createPartialMigrationsDir(7);
    tempDirs.push(dir0007);
    const conn0007 = createDatabaseConnection({ url: "file::memory:" });
    conns.push(conn0007);
    await runMigrations(conn0007, dir0007);

    const cols0007 = await conn0007.client.execute(
      "PRAGMA table_info(observations);"
    );
    expect(cols0007.rows.some((r) => r.name === "cross_doc_finding_id")).toBe(
      false
    );

    const dir0008 = createPartialMigrationsDir(8);
    tempDirs.push(dir0008);
    const conn0008 = createDatabaseConnection({ url: "file::memory:" });
    conns.push(conn0008);
    await runMigrations(conn0008, dir0008);

    const cols0008 = await conn0008.client.execute(
      "PRAGMA table_info(observations);"
    );
    expect(cols0008.rows.some((r) => r.name === "cross_doc_finding_id")).toBe(
      false
    );
    const crossDocTbl = await conn0008.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='cross_doc_findings';"
    );
    expect(crossDocTbl.rows).toHaveLength(1);
  });

  it("applying 0009 after 0008 adds cross_doc_finding_id, index, FK, ON DELETE SET NULL, and preserves existing observations", async () => {
    const dir0008 = createPartialMigrationsDir(8);
    tempDirs.push(dir0008);
    const conn = createDatabaseConnection({ url: "file::memory:" });
    conns.push(conn);
    await runMigrations(conn, dir0008);

    const now = "2026-11-30T10:00:00.000Z";
    await seedProject(conn, "proj-1");

    // Seed an existing observation before migration 0009
    await conn.client.execute({
      sql: `INSERT INTO observations (id, project_id, author_name, author_role, observation_type, status, comment, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "obs-existing",
        "proj-1",
        "unauthenticated-local-demo",
        "engineer",
        "REVIEW_NOTE",
        "OPEN",
        "Existing note before 0009",
        now,
        now,
      ],
    });

    // Now apply full migrations (including 0009)
    await runMigrations(conn, MIGRATIONS_DIR);

    // Repeatable migration execution (idempotent second call)
    await runMigrations(conn, MIGRATIONS_DIR);

    const cols = await conn.client.execute("PRAGMA table_info(observations);");
    expect(cols.rows.some((r) => r.name === "cross_doc_finding_id")).toBe(true);

    const idxs = await conn.client.execute(
      "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_observations_cross_doc_finding';"
    );
    expect(idxs.rows).toHaveLength(1);

    // Existing observation preserved with cross_doc_finding_id = null
    const [existingObs] = await conn.db
      .select()
      .from(observations)
      .where(eq(observations.id, "obs-existing"));
    expect(existingObs.comment).toBe("Existing note before 0009");
    expect(existingObs.crossDocFindingId).toBeNull();

    // FK rejects nonexistent cross_doc_finding_id
    await expect(
      conn.db.insert(observations).values({
        id: "obs-bad-fk",
        projectId: "proj-1",
        crossDocFindingId: "missing-finding-id",
        authorName: "unauthenticated-local-demo",
        authorRole: "engineer",
        observationType: "TECHNICAL_QUERY",
        status: "OPEN",
        comment: "Bad FK",
        createdAt: now,
        updatedAt: now,
      })
    ).rejects.toThrow();

    // Seed cross-doc job & finding, link observation, then delete finding -> ON DELETE SET NULL
    await conn.db.insert(crossDocJobs).values({
      id: "job-1",
      projectId: "proj-1",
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
      id: "cdf-1",
      jobId: "job-1",
      projectId: "proj-1",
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
    await conn.db.insert(observations).values({
      id: "obs-linked",
      projectId: "proj-1",
      crossDocFindingId: "cdf-1",
      authorName: "unauthenticated-local-demo",
      authorRole: "engineer",
      observationType: "NON_CONFORMANCE",
      status: "OPEN",
      comment: "Linked observation",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db
      .delete(crossDocFindings)
      .where(eq(crossDocFindings.id, "cdf-1"));

    const [afterDelete] = await conn.db
      .select()
      .from(observations)
      .where(eq(observations.id, "obs-linked"));
    expect(afterDelete.comment).toBe("Linked observation");
    expect(afterDelete.crossDocFindingId).toBeNull();
  });

  it("executing 0009 SQL without 0008 rejects non-null cross_doc_finding_id inserts (0008 must precede 0009 in official journal)", async () => {
    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8")
    ) as { entries: Array<{ idx: number; tag: string }> };
    const idx0008 = journal.entries.findIndex((e) =>
      e.tag.startsWith("0008_")
    );
    const idx0009 = journal.entries.findIndex((e) =>
      e.tag.startsWith("0009_")
    );
    expect(idx0008).toBeGreaterThan(-1);
    expect(idx0009).toBeGreaterThan(idx0008);

    const dir0007 = createPartialMigrationsDir(7);
    tempDirs.push(dir0007);
    const conn = createDatabaseConnection({ url: "file::memory:" });
    conns.push(conn);
    await runMigrations(conn, dir0007);
    await seedProject(conn, "proj-no-0008");

    const sql0009 = readFileSync(
      path.join(MIGRATIONS_DIR, "0009_sweet_multiple_man.sql"),
      "utf8"
    );
    for (const stmt of sql0009.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (trimmed) {
        await conn.client.execute(trimmed);
      }
    }

    // Inserting a non-null cross_doc_finding_id when 0008 is absent is rejected because cross_doc_findings does not exist
    const now = "2026-11-30T10:00:00.000Z";
    await expect(
      conn.db.insert(observations).values({
        id: "obs-no-0008",
        projectId: "proj-no-0008",
        crossDocFindingId: "cdf-missing",
        authorName: "unauthenticated-local-demo",
        authorRole: "engineer",
        observationType: "DATA_GAP",
        status: "OPEN",
        comment: "Should reject non-null cross_doc_finding_id without 0008",
        createdAt: now,
        updatedAt: now,
      })
    ).rejects.toThrow();
  });
});
