import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  isTransientNetworkError,
  runCuratedTursoImport,
} from "../../src/db/curated-importer";
import { createDatabaseConnection } from "../../src/db/index";
import { runMigrations } from "../../src/db/migrate";
import { listProjectDocuments } from "../../src/modules/documents/service";
import { listProjects } from "../../src/modules/projects/service";
import { buildDprReviewReport } from "../../src/modules/reports/dpr-report-builder";
import { getProjectReviewDashboardOverview } from "../../src/modules/review-dashboard/service";

const CURATED_DB_PATH = path.resolve("data/demo/nhai-dpr-demo-curated.db");
const tempDirs: string[] = [];

function makeTempDbPath(name: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "curated-turso-test-"));
  tempDirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    } catch {
      // Best-effort temp cleanup on Windows
    }
  }
});

async function createMigratedDb(dbPath: string) {
  const conn = createDatabaseConnection({ url: `file:${dbPath}` });
  await runMigrations(conn);
  return conn;
}

async function seedSyntheticCuratedSource(dbPath: string) {
  const conn = await createMigratedDb(dbPath);
  const client = conn.client;
  const now = "2026-04-01T00:00:00.000Z";

  try {
    await client.execute({
      sql: `INSERT INTO projects (
        id, project_code, name, highway_number, state, corridor_length_km,
        project_type, dpr_stage, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "proj-1",
        "NHAI-TEST-01",
        "Test Corridor",
        "NH-753B",
        "Maharashtra",
        50,
        "FOUR_LANE",
        "FINAL_DPR",
        "ACTIVE",
        now,
        now,
      ],
    });

    await client.execute({
      sql: `INSERT INTO dataset_manifests (
        id, project_id, dataset_name, dataset_root, registration_status,
        registered_at, last_scanned_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: ["dm-1", "proj-1", "Test Dataset", "/tmp/dataset", "VERIFIED", now, now, now, now],
    });

    await client.execute({
      sql: `INSERT INTO dataset_manifest_files (
        id, manifest_id, relative_path, original_filename, extension,
        mime_type, file_size_bytes, sha256, source_category, source_role,
        registration_status, last_verified_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "dmf-1",
        "dm-1",
        "alignment.kmz",
        "alignment.kmz",
        ".kmz",
        "application/vnd.google-earth.kmz",
        1024,
        "abc123",
        "KMZ",
        "SOURCE_DOCUMENT",
        "VERIFIED",
        now,
        now,
        now,
      ],
    });

    await client.execute({
      sql: `INSERT INTO documents (
        id, project_id, title, document_type, file_name, storage_key,
        mime_type, file_size_bytes, sha256_checksum, ingestion_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "doc-1",
        "proj-1",
        "Alignment KMZ",
        "ALIGNMENT_PLAN",
        "alignment.kmz",
        "projects/proj-1/alignment.kmz",
        "application/vnd.google-earth.kmz",
        1024,
        "abc123",
        "PARSED",
        now,
        now,
      ],
    });

    await client.execute({
      sql: `INSERT INTO kmz_documents (
        id, project_id, manifest_file_id, document_id, file_name, relative_path,
        file_size_bytes, sha256, source_format, extraction_status,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "kmzd-1",
        "proj-1",
        "dmf-1",
        "doc-1",
        "alignment.kmz",
        "alignment.kmz",
        1024,
        "abc123",
        "KMZ",
        "EXTRACTED",
        now,
        now,
      ],
    });

    await client.execute({
      sql: `INSERT INTO kmz_placemarks (
        id, kmz_document_id, project_id, placemark_index, source_entry_path,
        name, folder_path_json, extraction_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "pm-1",
        "kmzd-1",
        "proj-1",
        0,
        "doc.kml",
        "Placemark 1",
        "[]",
        "EXTRACTED",
        now,
      ],
    });

    // Insert child BEFORE parent with foreign_keys OFF in source so rowid order is child-first,
    // testing that the importer topologically sorts kmz_geometries before inserting into target.
    await client.execute("PRAGMA foreign_keys = OFF;");
    await client.execute({
      sql: `INSERT INTO kmz_geometries (
        id, placemark_id, kmz_document_id, project_id, parent_geometry_id,
        geometry_index, geometry_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: ["geom-grandchild", "pm-1", "kmzd-1", "proj-1", "geom-child", 2, "Point", now],
    });
    await client.execute({
      sql: `INSERT INTO kmz_geometries (
        id, placemark_id, kmz_document_id, project_id, parent_geometry_id,
        geometry_index, geometry_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: ["geom-child", "pm-1", "kmzd-1", "proj-1", "geom-root", 1, "LineString", now],
    });
    await client.execute({
      sql: `INSERT INTO kmz_geometries (
        id, placemark_id, kmz_document_id, project_id, parent_geometry_id,
        geometry_index, geometry_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: ["geom-root", "pm-1", "kmzd-1", "proj-1", null, 0, "MultiGeometry", now],
    });
    await client.execute("PRAGMA foreign_keys = ON;");

    await client.execute({
      sql: `INSERT INTO cross_doc_jobs (
        id, project_id, status, identity_status, input_snapshot_hash,
        rule_set_version, lease_owner_id, heartbeat_at, lease_expires_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "cdj-1",
        "proj-1",
        "COMPLETED",
        "MATCHED",
        "snap-1",
        "v1",
        "test-worker",
        now,
        now,
        now,
        now,
      ],
    });

    await client.execute({
      sql: `INSERT INTO cross_doc_findings (
        id, job_id, project_id, rule_code, rule_version, domain_category,
        severity_domain, classification, severity, verification_status,
        title, explanation, dedup_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "cdf-1",
        "cdj-1",
        "proj-1",
        "RULE-1",
        "1.0",
        "ALIGNMENT_CHAINAGE",
        "ENGINEERING_COMPARISON",
        "POTENTIAL_DISCREPANCY",
        "MEDIUM",
        "NEEDS_REVIEW",
        "Test finding",
        "Explanation",
        "dedup-1",
        now,
        now,
      ],
    });

    // Append-only trigger table
    await client.execute({
      sql: `INSERT INTO cross_doc_finding_reviews (
        id, finding_id, project_id, previous_action, new_action,
        reviewer_identity, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      args: ["cdfr-1", "cdf-1", "proj-1", "PENDING_REVIEW", "ACKNOWLEDGED", "Reviewer", now],
    });
  } finally {
    client.close();
  }
}

describe("curated Turso importer", () => {
  it("rejects unmigrated target database and conflicting projects", async () => {
    const sourcePath = makeTempDbPath("source.db");
    await seedSyntheticCuratedSource(sourcePath);

    // 1. Unmigrated target
    const unmigratedPath = makeTempDbPath("unmigrated.db");
    const emptyClient = createClient({ url: `file:${unmigratedPath}` });
    try {
      await emptyClient.execute("CREATE TABLE dummy (id TEXT PRIMARY KEY);");
    } finally {
      emptyClient.close();
    }

    await expect(
      runCuratedTursoImport({
        sourceDbPath: sourcePath,
        targetUrl: `file:${unmigratedPath}`,
      })
    ).rejects.toThrow(/__drizzle_migrations/i);

    // 2. Conflicting project on migrated target
    const conflictPath = makeTempDbPath("conflict.db");
    const conflictConn = await createMigratedDb(conflictPath);
    const now = "2026-04-01T00:00:00.000Z";
    try {
      await conflictConn.client.execute({
        sql: `INSERT INTO projects (
          id, project_code, name, highway_number, state, corridor_length_km,
          project_type, dpr_stage, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          "other-proj",
          "OTHER-01",
          "Other Project",
          "NH-1",
          "Delhi",
          10,
          "TWO_LANE",
          "DRAFT_DPR",
          "ACTIVE",
          now,
          now,
        ],
      });
    } finally {
      conflictConn.client.close();
    }

    await expect(
      runCuratedTursoImport({
        sourceDbPath: sourcePath,
        targetUrl: `file:${conflictPath}`,
      })
    ).rejects.toThrow(/unrelated project/i);
  });

  it("supports dry-run, topological kmz_geometries ordering, and idempotent resume", async () => {
    const sourcePath = makeTempDbPath("source-synth.db");
    const targetPath = makeTempDbPath("target-synth.db");
    await seedSyntheticCuratedSource(sourcePath);
    const targetConn = await createMigratedDb(targetPath);
    targetConn.client.close();

    // 12 rows seeded in synthetic source:
    // 1 project + 1 manifest + 1 manifest_file + 1 document + 1 kmz_doc + 1 kmz_placemark
    // + 3 kmz_geometries + 1 cross_doc_job + 1 cross_doc_finding + 1 cross_doc_finding_review = 12
    const dryReport = await runCuratedTursoImport({
      sourceDbPath: sourcePath,
      targetUrl: `file:${targetPath}`,
      dryRun: true,
    });
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.totalSourceRows).toBe(12);
    expect(dryReport.totalRowsInserted).toBe(0);
    expect(dryReport.totalEstimatedPayloadBytes).toBeGreaterThan(0);

    // First import succeeds including child-before-parent kmz_geometries and append-only reviews
    const firstReport = await runCuratedTursoImport({
      sourceDbPath: sourcePath,
      targetUrl: `file:${targetPath}`,
      batchSize: 2,
    });
    expect(firstReport.dryRun).toBe(false);
    expect(firstReport.totalSourceRows).toBe(12);
    expect(firstReport.totalRowsInserted).toBe(12);
    expect(firstReport.foreignKeyViolations).toBe(0);
    expect(firstReport.targetMigrationCount).toBe(10);

    // Simulate interrupted run by deleting grandchild geometry, then resume
    const resumeClient = createClient({ url: `file:${targetPath}` });
    try {
      await resumeClient.execute("PRAGMA foreign_keys = ON;");
      await resumeClient.execute(`DELETE FROM "kmz_geometries" WHERE id = 'geom-grandchild'`);
    } finally {
      resumeClient.close();
    }

    const resumedReport = await runCuratedTursoImport({
      sourceDbPath: sourcePath,
      targetUrl: `file:${targetPath}`,
      batchSize: 2,
      skipMatchingTables: true,
    });
    expect(resumedReport.totalRowsInserted).toBe(1);
    expect(resumedReport.foreignKeyViolations).toBe(0);
    // Only kmz_geometries had missing rows, so other matching tables sent 0 batches
    const nonKmzBatches = resumedReport.tables
      .filter((t) => t.table !== "kmz_geometries")
      .reduce((sum, t) => sum + t.batches, 0);
    expect(nonKmzBatches).toBe(0);

    // Full second run is completely idempotent (0 rows inserted, triggers intact)
    const secondReport = await runCuratedTursoImport({
      sourceDbPath: sourcePath,
      targetUrl: `file:${targetPath}`,
      batchSize: 2,
    });
    expect(secondReport.totalRowsInserted).toBe(0);
    expect(secondReport.foreignKeyViolations).toBe(0);
  });

  it("classifies transient network errors and enforces expectedTargetUrl", async () => {
    expect(
      isTransientNetworkError(
        new TypeError("fetch failed", { cause: new Error("ECONNRESET") })
      )
    ).toBe(true);
    expect(isTransientNetworkError(new Error("HTTP status 503"))).toBe(true);
    expect(isTransientNetworkError(new Error("SQLITE_CONSTRAINT: UNIQUE"))).toBe(
      false
    );
    expect(isTransientNetworkError(new Error("401 Unauthorized"))).toBe(false);

    const sourcePath = makeTempDbPath("source-url-guard.db");
    const targetPath = makeTempDbPath("target-url-guard.db");
    await seedSyntheticCuratedSource(sourcePath);

    await expect(
      runCuratedTursoImport({
        sourceDbPath: sourcePath,
        targetUrl: `file:${targetPath}`,
        expectedTargetUrl:
          "libsql://nhai-dpr-preview-ahsankarimi.aws-ap-south-1.turso.io",
      })
    ).rejects.toThrow(/Target URL mismatch/i);
  });

  it.skipIf(!fs.existsSync(CURATED_DB_PATH))(
    "imports the full curated demo database into a fresh migrated target and loads via app services",
    async () => {
      const targetPath = makeTempDbPath("target-curated-full.db");
      const targetConn = await createMigratedDb(targetPath);
      targetConn.client.close();

      const report = await runCuratedTursoImport({
        sourceDbPath: CURATED_DB_PATH,
        targetUrl: `file:${targetPath}`,
        batchSize: 200,
        maxBatchBytes: 512 * 1024,
      });

      expect(report.totalSourceRows).toBe(44286);
      expect(report.totalRowsInserted).toBe(report.totalSourceRows);
      expect(report.foreignKeyViolations).toBe(0);
      expect(report.targetMigrationCount).toBe(10);

      // Re-run to verify idempotent resume on full curated dataset
      const rerun = await runCuratedTursoImport({
        sourceDbPath: CURATED_DB_PATH,
        targetUrl: `file:${targetPath}`,
        batchSize: 200,
        verifySourceIntegrity: false,
      });
      expect(rerun.totalRowsInserted).toBe(0);
      expect(rerun.foreignKeyViolations).toBe(0);

      // Verify app-service loading on the imported database
      const appConn = createDatabaseConnection({ url: `file:${targetPath}` });
      try {
        const projectsRes = await listProjects({}, appConn.db);
        expect(projectsRes.total).toBe(1);
        expect(projectsRes.projects[0]?.id).toBe("81cac681-a30f-440d-8330-443059aa49e8");

        const docsRes = await listProjectDocuments(
          "81cac681-a30f-440d-8330-443059aa49e8",
          { db: appConn.db }
        );
        expect(docsRes.total).toBe(11);

        const overview = await getProjectReviewDashboardOverview(
          appConn.db,
          "81cac681-a30f-440d-8330-443059aa49e8"
        );
        expect(overview.crossDoc).not.toBeNull();
        expect(overview.crossDoc!.findings.length).toBeGreaterThan(0);

        const dprReport = await buildDprReviewReport(
          appConn.db,
          "81cac681-a30f-440d-8330-443059aa49e8"
        );
        expect(dprReport.project.id).toBe("81cac681-a30f-440d-8330-443059aa49e8");
      } finally {
        appConn.client.close();
      }
    },
    120_000
  );
});
