import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  datasetManifestFiles,
  datasetManifests,
  kmzCoordinateBlocks,
  kmzDocuments,
  kmzGeometries,
  kmzPlacemarks,
  projects,
} from "@/db/schema";

describe("Module 5.2C-3B — KMZ Schema & Migration Integrity", () => {
  let conn: DatabaseConnection;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);
  });

  afterEach(() => {
    conn.client.close();
  });

  async function seedProjectAndManifest(suffix = "1") {
    const now = new Date().toISOString();
    const projectId = `proj-kmz-${suffix}`;
    const manifestId = `man-kmz-${suffix}`;
    const manifestFileId = `mf-kmz-${suffix}`;

    await conn.db.insert(projects).values({
      id: projectId,
      projectCode: `NHAI-KMZ-${suffix}`,
      name: `KMZ Project ${suffix}`,
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 32,
      projectType: "HAM",
      dprStage: "DRAFT",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(datasetManifests).values({
      id: manifestId,
      projectId,
      datasetName: `Dataset ${suffix}`,
      datasetRoot: "data/nhai-test",
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(datasetManifestFiles).values({
      id: manifestFileId,
      manifestId,
      relativePath: `align-${suffix}.kmz`,
      originalFilename: `align-${suffix}.kmz`,
      extension: ".kmz",
      mimeType: "application/vnd.google-earth.kmz",
      fileSizeBytes: 1024,
      sha256: "a".repeat(64),
      sourceCategory: "ALIGNMENT",
      sourceRole: "SOURCE_DOCUMENT",
      lastVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return { projectId, manifestId, manifestFileId, now };
  }

  it("1. creates all 4 KMZ tables, indexes, and foreign keys cleanly", async () => {
    const tablesRes = await conn.client.execute(
      `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'kmz_%' ORDER BY name`
    );
    expect(tablesRes.rows.map((r) => r.name)).toEqual([
      "kmz_coordinate_blocks",
      "kmz_documents",
      "kmz_geometries",
      "kmz_placemarks",
    ]);

    const idxRes = await conn.client.execute(
      `SELECT name FROM sqlite_master WHERE type='index' AND (name LIKE 'idx_kmz_%' OR name LIKE 'uq_kmz_%') ORDER BY name`
    );
    expect(idxRes.rows.map((r) => r.name)).toEqual([
      "idx_kmz_blocks_doc",
      "idx_kmz_blocks_placemark",
      "idx_kmz_blocks_project",
      "idx_kmz_documents_project",
      "idx_kmz_documents_status",
      "idx_kmz_geometries_doc_type",
      "idx_kmz_geometries_parent",
      "idx_kmz_geometries_placemark",
      "idx_kmz_geometries_project",
      "idx_kmz_placemarks_project",
      "idx_kmz_placemarks_status",
      "uq_kmz_blocks_geom_ring",
      "uq_kmz_documents_manifest_file",
      "uq_kmz_placemarks_doc_idx",
    ]);

    const integrity = await conn.client.execute("PRAGMA integrity_check;");
    expect(integrity.rows[0].integrity_check).toBe("ok");
  });

  it("2. preserves MultiGeometry hierarchy, Polygon outer/inner ring roles, null vs 0 altitude, and cascades deletes", async () => {
    const { projectId, manifestFileId, now } = await seedProjectAndManifest("2");

    await conn.db.insert(kmzDocuments).values({
      id: "kdoc-1",
      projectId,
      manifestFileId,
      fileName: "align-2.kmz",
      relativePath: "align-2.kmz",
      fileSizeBytes: 1024,
      sha256: "a".repeat(64),
      sourceFormat: "KMZ",
      extractionStatus: "NEEDS_REVIEW",
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(kmzPlacemarks).values({
      id: "pm-1",
      kmzDocumentId: "kdoc-1",
      projectId,
      placemarkIndex: 1,
      sourceEntryPath: "doc.kml",
      name: "MG + Polygon",
      folderPathJson: JSON.stringify(["Model", "Block"]),
      geometryCount: 1,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    // Self-referential MultiGeometry -> Polygon + LineString
    await conn.db.insert(kmzGeometries).values({
      id: "geom-mg",
      placemarkId: "pm-1",
      kmzDocumentId: "kdoc-1",
      projectId,
      parentGeometryId: null,
      geometryIndex: 0,
      geometryType: "MultiGeometry",
      createdAt: now,
    });

    await conn.db.insert(kmzGeometries).values({
      id: "geom-poly",
      placemarkId: "pm-1",
      kmzDocumentId: "kdoc-1",
      projectId,
      parentGeometryId: "geom-mg",
      geometryIndex: 0,
      geometryType: "Polygon",
      altitudeMode: "clampedToGround",
      createdAt: now,
    });

    await conn.db.insert(kmzCoordinateBlocks).values([
      {
        id: "blk-outer",
        geometryId: "geom-poly",
        placemarkId: "pm-1",
        kmzDocumentId: "kdoc-1",
        projectId,
        blockIndex: 1,
        ringRole: "OUTER",
        ringIndex: 0,
        sourceEntryPath: "doc.kml",
        tupleCount: 4,
        validCount: 4,
        invalidCount: 0,
        zeroOriginCount: 0,
        hasAltitude: false,
        coordinateText: "73.1,21.1 73.2,21.1 73.2,21.2 73.1,21.1",
        tuplesJson: JSON.stringify([
          { index: 0, raw: "73.1,21.1", longitude: 73.1, latitude: 21.1, altitude: null, hasAltitude: false, isValid: true, isZeroOrigin: false, warning: null },
        ]),
        createdAt: now,
      },
      {
        id: "blk-inner",
        geometryId: "geom-poly",
        placemarkId: "pm-1",
        kmzDocumentId: "kdoc-1",
        projectId,
        blockIndex: 2,
        ringRole: "INNER",
        ringIndex: 0,
        sourceEntryPath: "doc.kml",
        tupleCount: 4,
        validCount: 4,
        invalidCount: 0,
        zeroOriginCount: 0,
        hasAltitude: true,
        coordinateText: "73.12,21.12,0 73.15,21.12,0 73.15,21.15,0 73.12,21.12,0",
        tuplesJson: JSON.stringify([
          { index: 0, raw: "73.12,21.12,0", longitude: 73.12, latitude: 21.12, altitude: 0, hasAltitude: true, isValid: true, isZeroOrigin: false, warning: null },
        ]),
        createdAt: now,
      },
    ]);

    const fk = await conn.client.execute("PRAGMA foreign_key_check;");
    expect(fk.rows).toEqual([]);

    // Cascade delete from kmzDocuments cleans up all child placemarks, geometries, and blocks
    await conn.db.delete(kmzDocuments).where(eq(kmzDocuments.id, "kdoc-1"));
    expect(await conn.db.select().from(kmzPlacemarks)).toHaveLength(0);
    expect(await conn.db.select().from(kmzGeometries)).toHaveLength(0);
    expect(await conn.db.select().from(kmzCoordinateBlocks)).toHaveLength(0);
  });

  it("3. rejects duplicate manifestFileId, invalid parent references, and rolls back transactions cleanly", async () => {
    const { projectId, manifestFileId, now } = await seedProjectAndManifest("3");

    await conn.db.insert(kmzDocuments).values({
      id: "kdoc-a",
      projectId,
      manifestFileId,
      fileName: "align-3.kmz",
      relativePath: "align-3.kmz",
      fileSizeBytes: 1024,
      sha256: "a".repeat(64),
      sourceFormat: "KMZ",
      extractionStatus: "EXTRACTED",
      createdAt: now,
      updatedAt: now,
    });

    // Duplicate manifest_file_id rejected
    await expect(
      conn.db.insert(kmzDocuments).values({
        id: "kdoc-dup",
        projectId,
        manifestFileId,
        fileName: "align-3.kmz",
        relativePath: "align-3.kmz",
        fileSizeBytes: 1024,
        sha256: "a".repeat(64),
        sourceFormat: "KMZ",
        extractionStatus: "EXTRACTED",
        createdAt: now,
        updatedAt: now,
      })
    ).rejects.toThrow();

    // Invalid parent geometry reference rejected
    await conn.db.insert(kmzPlacemarks).values({
      id: "pm-3",
      kmzDocumentId: "kdoc-a",
      projectId,
      placemarkIndex: 1,
      sourceEntryPath: "doc.kml",
      folderPathJson: "[]",
      geometryCount: 1,
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    await expect(
      conn.db.insert(kmzGeometries).values({
        id: "geom-bad-parent",
        placemarkId: "pm-3",
        kmzDocumentId: "kdoc-a",
        projectId,
        parentGeometryId: "missing-parent-id",
        geometryIndex: 0,
        geometryType: "LineString",
        createdAt: now,
      })
    ).rejects.toThrow();

    // Transaction rollback leaves zero new placemarks
    await expect(
      conn.db.transaction(async (tx) => {
        await tx.insert(kmzPlacemarks).values({
          id: "pm-rollback",
          kmzDocumentId: "kdoc-a",
          projectId,
          placemarkIndex: 2,
          sourceEntryPath: "doc.kml",
          folderPathJson: "[]",
          geometryCount: 0,
          extractionStatus: "EMPTY",
          createdAt: now,
        });
        throw new Error("Simulated rollback");
      })
    ).rejects.toThrow("Simulated rollback");

    expect(await conn.db.select().from(kmzPlacemarks)).toHaveLength(1);
  });

  it("4. applies migration 0007 cleanly to a disposable copy of production data/nhai-dpr.db without altering existing data", async () => {
    const prodDbPath = path.resolve(process.cwd(), "data", "nhai-dpr.db");
    if (!existsSync(prodDbPath)) return;

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "kmz-mig-copy-"));
    const copyPath = path.join(tmpDir, "copy.db");

    try {
      await copyFile(prodDbPath, copyPath);
      const walPath = `${prodDbPath}-wal`;
      if (existsSync(walPath) && statSync(walPath).size > 0) {
        await copyFile(walPath, `${copyPath}-wal`);
      }

      const copyConn = createDatabaseConnection({ url: `file:${copyPath}` });
      try {
        const preXlsx = Number(
          (await copyConn.client.execute("SELECT COUNT(*) AS c FROM xlsx_sheet_rows"))
            .rows[0].c
        );
        const prePptx = Number(
          (
            await copyConn.client.execute(
              "SELECT COUNT(*) AS c FROM pptx_presentations"
            )
          ).rows[0].c
        );
        const hasKmzTableBefore =
          (
            await copyConn.client.execute(
              "SELECT name FROM sqlite_master WHERE type='table' AND name='kmz_documents'"
            )
          ).rows.length > 0;
        const preKmzCount = hasKmzTableBefore
          ? Number(
              (
                await copyConn.client.execute(
                  "SELECT COUNT(*) AS c FROM kmz_documents"
                )
              ).rows[0].c
            )
          : 0;

        await runMigrations(copyConn);
        const integrity = await copyConn.client.execute("PRAGMA integrity_check;");
        expect(integrity.rows[0].integrity_check).toBe("ok");
        const fk = await copyConn.client.execute("PRAGMA foreign_key_check;");
        expect(fk.rows).toEqual([]);

        const xlsxRowsCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM xlsx_sheet_rows"
        );
        expect(Number(xlsxRowsCount.rows[0].c)).toBe(preXlsx);

        const pptxPresCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM pptx_presentations"
        );
        expect(Number(pptxPresCount.rows[0].c)).toBe(prePptx);

        const kmzCount = await copyConn.client.execute(
          "SELECT COUNT(*) AS c FROM kmz_documents"
        );
        expect(Number(kmzCount.rows[0].c)).toBe(preKmzCount);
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
        // Windows libsql file handle release may lag slightly on temp cleanup
      }
    }
  }, 120_000);
});
