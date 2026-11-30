import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  documents,
  kmzCoordinateBlocks,
  kmzDocuments,
  kmzGeometries,
  kmzPlacemarks,
} from "@/db/schema";
import {
  registerProjectDataset,
  rescanProjectDataset,
} from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  ingestManifestKmzFile,
  KmzServiceError,
  parseKmzOrKmlStreaming,
} from "@/modules/kmz";

interface ZipEntryInput {
  name: string;
  content: Buffer | string;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildSyntheticKmz(placemarkCount = 2): Buffer {
  const pms: string[] = [];
  for (let i = 1; i <= placemarkCount; i++) {
    pms.push(`<Placemark><name>PM ${i}</name><Point><coordinates>73.${i},21.${i},0</coordinates></Point></Placemark>`);
  }
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://earth.google.com/kml/2.0">
  <Document><name>Synthetic</name>
    <LookAt><longitude>73.1</longitude><latitude>21.1</latitude><range>inf</range></LookAt>
    ${pms.join("\n")}
  </Document>
</kml>`;
  return buildZipBuffer([{ name: "doc.kml", content: kml }]);
}

describe("Module 5.2C-3C — KMZ Ingestion Service & Transactional Persistence", () => {
  let conn: DatabaseConnection;
  let tempRoot: string;
  let dataDir: string;
  let datasetDir: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    tempRoot = mkdtempSync(path.join(os.tmpdir(), "kmz-ingest-test-"));
    dataDir = path.join(tempRoot, "data");
    datasetDir = path.join(dataDir, "nhai-test");
    mkdirSync(datasetDir, { recursive: true });
  });

  afterEach(() => {
    conn.client.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  async function seedProjectWithKmz(
    fileName: string,
    kmzBuffer: Buffer,
    code = "NHAI-52C3C-001"
  ) {
    const project = await createProject(
      createProjectSchema.parse({
        projectCode: code,
        name: `Project ${code}`,
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 32,
        projectType: "HAM",
      }),
      conn.db
    );

    const filePath = path.join(datasetDir, fileName);
    writeFileSync(filePath, kmzBuffer);

    const reg = await registerProjectDataset(
      project.id,
      { datasetName: `Dataset-${code}`, datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempRoot, approvedDataDir: dataDir }
    );

    const manifestFile = reg.detail.files.find(
      (f) => f.originalFilename === fileName
    )!;
    return { project, manifestFile, filePath };
  }

  it("1-8. ingests real NH-753B Alignment R11.kmz into isolated DB with exact counts, hierarchy, zero-origin, raw coordinate text, KML 2.0, clampedToGround, and LookAt inf", async () => {
    const workspaceRoot = process.cwd();
    const realRel =
      "05-Plan-Profile-Alignment/Plan & Profile & Alignment Data/NH-753B Alignment R11.kmz";
    const realAbs = path.join(workspaceRoot, "data", "nhai-nh753b", realRel);
    if (!existsSync(realAbs)) return;

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-52C3C-REAL",
        name: "Isolated KMZ Real Validation",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 32,
        projectType: "HAM",
      }),
      conn.db
    );

    const reg = await registerProjectDataset(
      project.id,
      { datasetName: "NH-753B-KMZ-ISOLATED", datasetRoot: "data/nhai-nh753b" },
      {
        db: conn.db,
        workspaceRoot,
        approvedDataDir: path.join(workspaceRoot, "data"),
      }
    );

    const kmzFile = reg.detail.files.find((f) => f.relativePath === realRel)!;
    const result = await ingestManifestKmzFile(
      project.id,
      kmzFile.id,
      undefined,
      {
        db: conn.db,
        workspaceRoot,
        approvedDataDir: path.join(workspaceRoot, "data"),
      }
    );

    expect(result.cached).toBe(false);
    expect(result.reprocessed).toBe(false);

    const { document, placemarks, geometries, coordinateBlocks } =
      result.detail;

    expect(document.extractionStatus).toBe("NEEDS_REVIEW");
    expect(document.placemarkCount).toBe(569);
    expect(placemarks).toHaveLength(569);
    // 564 Points + 5 MultiGeometry containers + 10,953 LineStrings = 11,522 geometry rows
    expect(document.geometryCount).toBe(11_522);
    expect(geometries).toHaveLength(11_522);
    expect(document.pointCount).toBe(564);
    expect(document.multiGeometryCount).toBe(5);
    expect(document.lineStringCount).toBe(10_953);
    expect(document.coordinateBlockCount).toBe(11_517);
    expect(coordinateBlocks).toHaveLength(11_517);
    expect(document.coordinateTupleCount).toBe(28_122);
    expect(document.zeroOriginTupleCount).toBe(564);

    // KML 2.0 namespace and LookAt rawRange="inf" preserved
    const meta = JSON.parse(document.documentsMetadataJson!);
    expect(meta.documents[0].kmlNamespace).toBe("http://earth.google.com/kml/2.0");
    expect(meta.documents[0].lookAt.rawRange).toBe("inf");
    expect(meta.documents[0].lookAt.range).toBeNull();

    // clampedToGround preserved verbatim on LineStrings
    const lineStrings = geometries.filter((g) => g.geometryType === "LineString");
    expect(lineStrings).toHaveLength(10_953);
    expect(lineStrings.every((g) => g.altitudeMode === "clampedToGround")).toBe(
      true
    );

    // All 5 MultiGeometry parent-child hierarchies preserved
    const multiGeoms = geometries.filter(
      (g) => g.geometryType === "MultiGeometry"
    );
    expect(multiGeoms).toHaveLength(5);
    const mgIds = new Set(multiGeoms.map((g) => g.id));
    expect(
      lineStrings.every((ls) => ls.parentGeometryId && mgIds.has(ls.parentGeometryId))
    ).toBe(true);

    // Zero-origin tuples & raw coordinateText preserved verbatim
    const pointBlocks = coordinateBlocks.filter((b) => b.zeroOriginCount > 0);
    expect(pointBlocks).toHaveLength(564);
    expect(pointBlocks[0].coordinateText).toContain("0.0000000000000,0.0000000000000,0.000");

    // 1. Explicitly assert POINT_MULTIPLE_TUPLES and ZERO_ORIGIN_TUPLE_PRESENT in persisted warnings_json
    const pointPlacemarks = placemarks.slice(0, 564);
    expect(pointPlacemarks).toHaveLength(564);
    for (const pm of pointPlacemarks) {
      const codes = (JSON.parse(pm.warningsJson ?? "[]") as Array<{ code: string }>).map(
        (w) => w.code
      );
      expect(codes).toContain("POINT_MULTIPLE_TUPLES");
      expect(codes).toContain("ZERO_ORIGIN_TUPLE_PRESENT");
    }

    // 2. Compare persisted tuplesJson against parser output for representative Point and LineString blocks
    const parsedDirect = await parseKmzOrKmlStreaming(realAbs);
    const parserPointGeom = parsedDirect.placemarks[0].geometries[0];
    expect(parserPointGeom.kind).toBe("Point");
    if (parserPointGeom.kind === "Point" && parserPointGeom.coordinateBlock) {
      const persistedPointTuples = JSON.parse(pointBlocks[0].tuplesJson);
      expect(persistedPointTuples).toHaveLength(
        parserPointGeom.coordinateBlock.tuples.length
      );
      expect(persistedPointTuples).toEqual(
        parserPointGeom.coordinateBlock.tuples
      );
    }

    const parserMgGeom = parsedDirect.placemarks[564].geometries[0];
    expect(parserMgGeom.kind).toBe("MultiGeometry");
    if (parserMgGeom.kind === "MultiGeometry") {
      const parserLs = parserMgGeom.geometries[0];
      expect(parserLs.kind).toBe("LineString");
      if (parserLs.kind === "LineString" && parserLs.coordinateBlock) {
        const persistedMgPlacemark = placemarks[564];
        const persistedLs0 = lineStrings.find(
          (g) =>
            g.placemarkId === persistedMgPlacemark.id && g.geometryIndex === 0
        )!;
        const persistedLsBlock = coordinateBlocks.find(
          (b) => b.geometryId === persistedLs0.id
        )!;
        const persistedLsTuples = JSON.parse(persistedLsBlock.tuplesJson);
        expect(persistedLsTuples).toHaveLength(
          parserLs.coordinateBlock.tuples.length
        );
        expect(persistedLsTuples).toEqual(parserLs.coordinateBlock.tuples);
      }
    }

    // SQLite PRAGMA checks
    const integrity = await conn.client.execute("PRAGMA integrity_check;");
    expect(integrity.rows[0].integrity_check).toBe("ok");
    const fk = await conn.client.execute("PRAGMA foreign_key_check;");
    expect(fk.rows).toEqual([]);
  }, 45_000);

  it("9-18. enforces cross-project/document/manifest ownership, idempotency, changed-hash/force, rollback, and audit logging", async () => {
    const { project: pA, manifestFile: fA, filePath } = await seedProjectWithKmz(
      "test.kmz",
      buildSyntheticKmz(3),
      "NHAI-52C3C-A"
    );

    const pB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-52C3C-B",
        name: "Project B",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 10,
        projectType: "EPC",
      }),
      conn.db
    );

    // 9-10. Cross-project & wrong manifest rejection
    await expect(
      ingestManifestKmzFile(pB.id, fA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toMatchObject({ code: "MANIFEST_FILE_NOT_FOUND" });

    // 11. Wrong document rejection
    await conn.db.insert(documents).values({
      id: "doc-in-b",
      projectId: pB.id,
      title: "Doc B",
      documentType: "MAIN_REPORT",
      fileName: "b.pdf",
      storageKey: "b.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 100,
      sha256Checksum: "b".repeat(64),
      ingestionStatus: "PENDING",
      pageCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(
      ingestManifestKmzFile(pA.id, fA.id, { documentId: "doc-in-b" }, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toMatchObject({ code: "OWNERSHIP_MISMATCH" });

    // 17. Ownership consistency audit rejects tampered child row
    await expect(
      ingestManifestKmzFile(pA.id, fA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeValidateBundle: (bundle) => {
          bundle.geometries[0].projectId = pB.id;
        },
      })
    ).rejects.toMatchObject({ code: "OWNERSHIP_MISMATCH" });
    expect(await conn.db.select().from(kmzDocuments)).toHaveLength(0);

    // 16. Mid-batch failure rollback leaves zero partial rows
    await expect(
      ingestManifestKmzFile(pA.id, fA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeBatchInsert: ({ table }) => {
          if (table === "kmz_coordinate_blocks") {
            throw new Error("Simulated mid-batch failure");
          }
        },
      })
    ).rejects.toThrow("Simulated mid-batch failure");
    expect(await conn.db.select().from(kmzDocuments)).toHaveLength(0);
    expect(await conn.db.select().from(kmzPlacemarks)).toHaveLength(0);
    expect(await conn.db.select().from(kmzGeometries)).toHaveLength(0);
    expect(await conn.db.select().from(kmzCoordinateBlocks)).toHaveLength(0);
    const midBatchFailLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.projectId, pA.id), eq(auditLogs.action, "KMZ_INGESTION_FAILED")));
    expect(midBatchFailLogs.length).toBeGreaterThanOrEqual(1);

    // 12. Valid ingestion + duplicate ingestion returns cached result
    const first = await ingestManifestKmzFile(pA.id, fA.id, undefined, {
      db: conn.db,
      workspaceRoot: tempRoot,
      approvedDataDir: dataDir,
    });
    expect(first.cached).toBe(false);

    const second = await ingestManifestKmzFile(pA.id, fA.id, undefined, {
      db: conn.db,
      workspaceRoot: tempRoot,
      approvedDataDir: dataDir,
    });
    expect(second.cached).toBe(true);
    expect(second.detail.document.id).toBe(first.detail.document.id);

    // 13-15. Changed SHA without force rejected; failed reprocess preserves prior data; force succeeds
    writeFileSync(filePath, buildSyntheticKmz(5));
    await rescanProjectDataset(pA.id, fA.manifestId, {
      db: conn.db,
      workspaceRoot: tempRoot,
      approvedDataDir: dataDir,
    });

    await expect(
      ingestManifestKmzFile(pA.id, fA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toBeInstanceOf(KmzServiceError);

    await expect(
      ingestManifestKmzFile(pA.id, fA.id, { force: true }, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeBatchInsert: ({ table }) => {
          if (table === "kmz_geometries") {
            throw new Error("Simulated reprocess failure");
          }
        },
      })
    ).rejects.toThrow("Simulated reprocess failure");

    // Prior 3-placemark extraction (document, placemarks, geometries, coordinateBlocks) preserved intact
    const preservedDocs = await conn.db.select().from(kmzDocuments);
    expect(preservedDocs).toHaveLength(1);
    expect(preservedDocs[0].id).toBe(first.detail.document.id);
    expect(await conn.db.select().from(kmzPlacemarks)).toHaveLength(3);
    expect(await conn.db.select().from(kmzGeometries)).toHaveLength(3);
    expect(await conn.db.select().from(kmzCoordinateBlocks)).toHaveLength(3);
    const reprocessFailLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.projectId, pA.id), eq(auditLogs.action, "KMZ_INGESTION_FAILED")));
    expect(reprocessFailLogs.length).toBeGreaterThanOrEqual(2);

    // Controlled force reprocessing succeeds
    const reprocessed = await ingestManifestKmzFile(
      pA.id,
      fA.id,
      { force: true },
      {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      }
    );
    expect(reprocessed.reprocessed).toBe(true);
    expect(reprocessed.detail.placemarks).toHaveLength(5);

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(and(eq(auditLogs.projectId, pA.id), eq(auditLogs.action, "KMZ_INGESTED")));
    expect(logs).toHaveLength(2);
  });
});
