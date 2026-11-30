import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getProjectKmz } from "@/app/api/projects/[projectId]/kmz/route";
import { POST as postIngestKmz } from "@/app/api/projects/[projectId]/kmz/[manifestFileId]/ingest/route";
import { GET as getKmzDocumentRoute } from "@/app/api/projects/[projectId]/kmz/[kmzDocumentId]/route";
import { GET as getKmzPlacemarkBlocksRoute } from "@/app/api/projects/[projectId]/kmz/[kmzDocumentId]/placemarks/[placemarkId]/blocks/route";
import { KmzExplorerClient } from "@/components/kmz/KmzExplorerClient";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  registerProjectDataset,
  rescanProjectDataset,
} from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { handleKmzRouteError } from "@/modules/kmz/route-helpers";
import type {
  KmzDocumentPaginatedOverviewDto,
  KmzPlacemarkBlocksPageDto,
  ProjectKmzOverviewDto,
} from "@/modules/kmz/queries";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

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

function createSampleKmz(options?: {
  placemarkCount?: number;
  lineStringCount?: number;
  includeZeroOriginPoint?: boolean;
  includeInfLookAt?: boolean;
}): Buffer {
  const placemarkCount = options?.placemarkCount ?? 3;
  const lineStringCount = options?.lineStringCount ?? 3;
  const includeZeroOriginPoint = options?.includeZeroOriginPoint ?? true;
  const includeInfLookAt = options?.includeInfLookAt ?? true;

  const placemarksXml: string[] = [];

  if (includeZeroOriginPoint) {
    placemarksXml.push(`
      <Placemark>
        <name>KM 12+500</name>
        <description>Zero origin test point</description>
        <Point>
          <altitudeMode>clampedToGround</altitudeMode>
          <coordinates>75.123456,20.654321,0 0,0,0</coordinates>
        </Point>
      </Placemark>
    `);
  }

  const multiLineStrings = Array.from(
    { length: lineStringCount },
    (_, idx) => `
      <LineString>
        <altitudeMode>clampToGround</altitudeMode>
        <coordinates>75.${100 + idx},20.${100 + idx},0 75.${101 + idx},20.${101 + idx},12.5</coordinates>
      </LineString>
    `,
  ).join("\n");

  placemarksXml.push(`
    <Placemark>
      <name>Proposed Alignment</name>
      <MultiGeometry>
        ${multiLineStrings}
      </MultiGeometry>
    </Placemark>
  `);

  for (let i = placemarksXml.length; i < placemarkCount; i++) {
    placemarksXml.push(`
      <Placemark>
        <name>Chainage ${i + 1}</name>
        <Point>
          <coordinates>75.${200 + i},20.${200 + i},15</coordinates>
        </Point>
      </Placemark>
    `);
  }

  const lookAtXml = includeInfLookAt
    ? `
      <LookAt>
        <longitude>75.5</longitude>
        <latitude>20.5</latitude>
        <altitude>0</altitude>
        <heading>-0.1</heading>
        <tilt>0</tilt>
        <range>inf</range>
        <altitudeMode>relativeToGround</altitudeMode>
      </LookAt>
    `
    : "";

  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>NH-753B Alignment Test</name>
    ${lookAtXml}
    <Folder>
      <name>Alignment Folder</name>
      ${placemarksXml.join("\n")}
    </Folder>
  </Document>
</kml>`;

  return buildZipBuffer([{ name: "doc.kml", content: kml }]);
}

function createEmptyKmlKmz(): Buffer {
  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Empty Alignment</name>
  </Document>
</kml>`;
  return buildZipBuffer([{ name: "doc.kml", content: kml }]);
}

describe("KMZ API routes & explorer UI", () => {
  let conn: DatabaseConnection;
  let tempWorkspace: string;
  let datasetRoot: string;
  let originalCwd: string;
  let originalDbUrl: string | undefined;

  beforeEach(async () => {
    originalCwd = process.cwd();
    originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "file::memory:";

    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);
    (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb = conn;

    tempWorkspace = mkdtempSync(path.join(os.tmpdir(), "nhai-kmz-api-ui-"));
    datasetRoot = path.join(tempWorkspace, "data", "nhai-test");
    mkdirSync(datasetRoot, { recursive: true });
    process.chdir(tempWorkspace);
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    delete (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb;
    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    conn.client.close();
    rmSync(tempWorkspace, { recursive: true, force: true });
  });

  async function setupProjectWithKmz(
    kmzBytes: Buffer,
    fileName = "alignment.kmz",
    projectCode = "NH-753B-API",
  ) {
    const project = await createProject(
      createProjectSchema.parse({
        projectCode,
        name: `Test Project ${projectCode}`,
        highwayNumber: "NH-753B",
        state: "Maharashtra",
        corridorLengthKm: 42.5,
        projectType: "HAM",
      }),
    );

    const projectDir = path.join(datasetRoot, projectCode);
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path.join(projectDir, fileName), kmzBytes);

    const relativeDatasetDir = path
      .relative(tempWorkspace, projectDir)
      .replaceAll("\\", "/");
    const reg = await registerProjectDataset(
      project.id,
      {
        datasetName: `KMZ Dataset ${projectCode}`,
        datasetRoot: relativeDatasetDir,
      },
      { db: conn.db, workspaceRoot: tempWorkspace },
    );

    const kmzManifestFile = reg.detail.files.find(
      (f) => f.relativePath.toLowerCase().endsWith(fileName.toLowerCase()),
    );
    if (!kmzManifestFile) {
      throw new Error(`Expected ${fileName} to be registered in manifest`);
    }

    return { project, projectDir, manifestId: reg.detail.manifest.id, kmzManifestFile };
  }

  it("lists registered KMZ files in PENDING state before ingestion and enforces UUID + project lookup validation", async () => {
    const { project, kmzManifestFile } = await setupProjectWithKmz(
      createSampleKmz(),
    );

    const invalidResp = await getProjectKmz(
      new NextRequest("http://localhost/api/projects/not-a-uuid/kmz"),
      { params: Promise.resolve({ projectId: "not-a-uuid" }) },
    );
    expect(invalidResp.status).toBe(400);

    const missingResp = await getProjectKmz(
      new NextRequest(
        "http://localhost/api/projects/00000000-0000-4000-8000-000000000001/kmz",
      ),
      {
        params: Promise.resolve({
          projectId: "00000000-0000-4000-8000-000000000001",
        }),
      },
    );
    expect(missingResp.status).toBe(404);

    const okResp = await getProjectKmz(
      new NextRequest(`http://localhost/api/projects/${project.id}/kmz`),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    expect(okResp.status).toBe(200);
    const body = (await okResp.json()) as ProjectKmzOverviewDto;
    expect(body.documents).toHaveLength(0);
    expect(body.registeredKmzFiles).toHaveLength(1);
    expect(body.registeredKmzFiles[0].manifestFileId).toBe(kmzManifestFile.id);
    expect(body.registeredKmzFiles[0].ingestedKmzDocumentId).toBeNull();
    expect(body.registeredKmzFiles[0].extractionStatus).toBeNull();
  });

  it("ingests KMZ via POST, returns cached on repeat, enforces strict body + IDOR + changed-hash 409 / force reprocessing", async () => {
    const { project, projectDir, manifestId, kmzManifestFile } = await setupProjectWithKmz(
      createSampleKmz(),
      "alignment.kmz",
      "NH-753B-A",
    );
    const other = await setupProjectWithKmz(
      createSampleKmz(),
      "other.kmz",
      "NH-753B-B",
    );

    // Invalid UUIDs
    const badProjectResp = await postIngestKmz(
      new NextRequest("http://localhost/api/projects/bad/kmz/bad/ingest", {
        method: "POST",
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ projectId: "bad", manifestFileId: kmzManifestFile.id }) },
    );
    expect(badProjectResp.status).toBe(400);

    const badFileResp = await postIngestKmz(
      new NextRequest(`http://localhost/api/projects/${project.id}/kmz/bad/ingest`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ projectId: project.id, manifestFileId: "bad" }) },
    );
    expect(badFileResp.status).toBe(400);

    // Malformed JSON and strict unknown property
    const badJsonResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-json",
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(badJsonResp.status).toBe(400);

    const unknownFieldResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ projectId: other.project.id }),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(unknownFieldResp.status).toBe(400);

    // Cross-project IDOR rejection
    const crossProjectResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${other.project.id}/kmz/${kmzManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      ),
      {
        params: Promise.resolve({
          projectId: other.project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(crossProjectResp.status).toBe(404);

    // First ingestion succeeds
    const ingestResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(ingestResp.status).toBe(200);
    const ingestJson = (await ingestResp.json()) as {
      kmzDocumentId: string;
      extractionStatus: string;
      cached: boolean;
      reprocessed: boolean;
      summary: { placemarkCount: number; lineStringCount: number };
    };
    expect(ingestJson.cached).toBe(false);
    expect(ingestJson.reprocessed).toBe(false);
    expect(ingestJson.extractionStatus).toBe("NEEDS_REVIEW");
    expect(ingestJson.summary.placemarkCount).toBe(3);
    expect(ingestJson.summary.lineStringCount).toBe(3);

    // Repeated call returns cached: true
    const cachedResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(cachedResp.status).toBe(200);
    const cachedJson = (await cachedResp.json()) as {
      kmzDocumentId: string;
      cached: boolean;
    };
    expect(cachedJson.cached).toBe(true);
    expect(cachedJson.kmzDocumentId).toBe(ingestJson.kmzDocumentId);

    // Modify file on disk and rescan manifest -> changed hash returns 409 without force
    writeFileSync(
      path.join(projectDir, "alignment.kmz"),
      createSampleKmz({
        placemarkCount: 2,
        lineStringCount: 2,
        includeZeroOriginPoint: false,
        includeInfLookAt: false,
      }),
    );
    const rescan = await rescanProjectDataset(project.id, manifestId, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });
    const updatedManifestFile = rescan.files.find(
      (f) => f.relativePath.endsWith("alignment.kmz"),
    )!;

    const conflictResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${updatedManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: updatedManifestFile.id,
        }),
      },
    );
    expect(conflictResp.status).toBe(409);

    // Force reprocess succeeds
    const forceResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${updatedManifestFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ force: true }),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: updatedManifestFile.id,
        }),
      },
    );
    expect(forceResp.status).toBe(200);
    const forceJson = (await forceResp.json()) as {
      reprocessed: boolean;
      extractionStatus: string;
      summary: { placemarkCount: number };
    };
    expect(forceJson.reprocessed).toBe(true);
    expect(forceJson.extractionStatus).toBe("EXTRACTED");
    expect(forceJson.summary.placemarkCount).toBe(2);
  });

  it("paginates placemarks and coordinate blocks separately and blocks cross-project IDOR", async () => {
    const { project, kmzManifestFile } = await setupProjectWithKmz(
      createSampleKmz({ placemarkCount: 5, lineStringCount: 4 }),
      "paginated.kmz",
      "NH-753B-PAG",
    );
    const other = await setupProjectWithKmz(
      createSampleKmz(),
      "other.kmz",
      "NH-753B-OTHER",
    );

    const ingestResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        { method: "POST" },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    const { kmzDocumentId } = (await ingestResp.json()) as {
      kmzDocumentId: string;
    };

    // Invalid pagination query rejected
    const badLimitResp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}?placemarkLimit=999`,
      ),
      { params: Promise.resolve({ projectId: project.id, kmzDocumentId }) },
    );
    expect(badLimitResp.status).toBe(400);

    // Cross-project access to document returns 404
    const idorDocResp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${other.project.id}/kmz/${kmzDocumentId}`,
      ),
      {
        params: Promise.resolve({
          projectId: other.project.id,
          kmzDocumentId,
        }),
      },
    );
    expect(idorDocResp.status).toBe(404);

    // Page 1 (limit 2)
    const page1Resp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}?placemarkOffset=0&placemarkLimit=2`,
      ),
      { params: Promise.resolve({ projectId: project.id, kmzDocumentId }) },
    );
    expect(page1Resp.status).toBe(200);
    const page1 = (await page1Resp.json()) as KmzDocumentPaginatedOverviewDto;
    expect(page1.totalPlacemarks).toBe(5);
    expect(page1.placemarks).toHaveLength(2);
    expect(page1.hasMorePlacemarks).toBe(true);
    expect(page1.document.kmlDocuments[0]).toMatchObject({
      lookAt: { rawRange: "inf" },
    });

    const multiPlacemark = page1.placemarks.find(
      (pm) => pm.name === "Proposed Alignment",
    )!;
    expect(multiPlacemark).toBeDefined();

    // Cross-project access to blocks returns 404
    const idorBlockResp = await getKmzPlacemarkBlocksRoute(
      new NextRequest(
        `http://localhost/api/projects/${other.project.id}/kmz/${kmzDocumentId}/placemarks/${multiPlacemark.id}/blocks`,
      ),
      {
        params: Promise.resolve({
          projectId: other.project.id,
          kmzDocumentId,
          placemarkId: multiPlacemark.id,
        }),
      },
    );
    expect(idorBlockResp.status).toBe(404);

    // Paginated coordinate blocks (limit 2 out of 4 LineStrings)
    const blocksPage1Resp = await getKmzPlacemarkBlocksRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}/placemarks/${multiPlacemark.id}/blocks?blockOffset=0&blockLimit=2`,
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          kmzDocumentId,
          placemarkId: multiPlacemark.id,
        }),
      },
    );
    expect(blocksPage1Resp.status).toBe(200);
    const blocksPage1 =
      (await blocksPage1Resp.json()) as KmzPlacemarkBlocksPageDto;
    expect(blocksPage1.totalBlocks).toBe(4);
    expect(blocksPage1.blocks).toHaveLength(2);
    expect(blocksPage1.hasMoreBlocks).toBe(true);
    expect(blocksPage1.unsupportedOrContainerGeometries.some(
      (g) => g.geometryType === "MultiGeometry",
    )).toBe(true);

    const blocksPage2Resp = await getKmzPlacemarkBlocksRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}/placemarks/${multiPlacemark.id}/blocks?blockOffset=2&blockLimit=2`,
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          kmzDocumentId,
          placemarkId: multiPlacemark.id,
        }),
      },
    );
    expect(blocksPage2Resp.status).toBe(200);
    const blocksPage2 =
      (await blocksPage2Resp.json()) as KmzPlacemarkBlocksPageDto;
    expect(blocksPage2.blocks).toHaveLength(2);
    expect(blocksPage2.hasMoreBlocks).toBe(false);
    expect(blocksPage2.blocks[0].geometry?.altitudeMode).toBe("clampToGround");
  });

  it("handles EMPTY extractions and sanitizes database unique constraint errors without leaking paths", async () => {
    const { project, kmzManifestFile } = await setupProjectWithKmz(
      createEmptyKmlKmz(),
      "empty.kmz",
      "NH-753B-EMP",
    );

    const ingestResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        { method: "POST" },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(ingestResp.status).toBe(200);
    const ingestJson = (await ingestResp.json()) as {
      extractionStatus: string;
      summary: { placemarkCount: number };
    };
    expect(ingestJson.extractionStatus).toBe("EMPTY");
    expect(ingestJson.summary.placemarkCount).toBe(0);

    const sanitizedResp = handleKmzRouteError(
      new Error(
        "SQLITE_CONSTRAINT: UNIQUE constraint failed: kmz_documents.project_id at C:\\Users\\secret\\file.ts",
      ),
      "ingest KMZ manifest file",
    );
    expect(sanitizedResp.status).toBe(409);
    const sanitizedText = await sanitizedResp.text();
    expect(sanitizedText).not.toContain("C:\\Users\\secret");
  });

  it("renders KmzExplorerClient SSR states cleanly: empty, pending, failed, error, and populated NEEDS_REVIEW", async () => {
    const { project, kmzManifestFile } = await setupProjectWithKmz(
      createSampleKmz(),
      "ui-test.kmz",
      "NH-753B-UI",
    );

    // 1. Empty registered list
    const emptyHtml = renderToStaticMarkup(
      createElement(KmzExplorerClient, {
        projectId: project.id,
        initialOverview: { documents: [], registeredKmzFiles: [] },
      }),
    );
    expect(emptyHtml).toContain("Engineering Review Required");
    expect(emptyHtml).toContain("No registered");

    // 2. Error state
    const errorHtml = renderToStaticMarkup(
      createElement(KmzExplorerClient, {
        projectId: project.id,
        initialOverview: { documents: [], registeredKmzFiles: [] },
        initialError: "KMZ inspection failed",
      }),
    );
    expect(errorHtml).toContain("KMZ Processing / Inspection Error");
    expect(errorHtml).toContain("KMZ inspection failed");

    // 3. PENDING state before ingestion
    const pendingOverviewResp = await getProjectKmz(
      new NextRequest(`http://localhost/api/projects/${project.id}/kmz`),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    const pendingOverview =
      (await pendingOverviewResp.json()) as ProjectKmzOverviewDto;

    const pendingHtml = renderToStaticMarkup(
      createElement(KmzExplorerClient, {
        projectId: project.id,
        initialOverview: pendingOverview,
      }),
    );
    expect(pendingHtml).toContain("PENDING");
    expect(pendingHtml).toContain("PENDING indicates registered in manifest but not yet ingested.");
    expect(pendingHtml).toContain("Ingest KMZ");

    // 4. Populated NEEDS_REVIEW state after ingestion
    const ingestResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        { method: "POST" },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    const { kmzDocumentId } = (await ingestResp.json()) as {
      kmzDocumentId: string;
    };

    const overviewAfterResp = await getProjectKmz(
      new NextRequest(`http://localhost/api/projects/${project.id}/kmz`),
      { params: Promise.resolve({ projectId: project.id }) },
    );
    const overviewAfter =
      (await overviewAfterResp.json()) as ProjectKmzOverviewDto;

    const docDetailResp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}`,
      ),
      { params: Promise.resolve({ projectId: project.id, kmzDocumentId }) },
    );
    const docDetail =
      (await docDetailResp.json()) as KmzDocumentPaginatedOverviewDto;

    const blocksResp = await getKmzPlacemarkBlocksRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}/placemarks/${docDetail.placemarks[0].id}/blocks`,
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          kmzDocumentId,
          placemarkId: docDetail.placemarks[0].id,
        }),
      },
    );
    const blocksPage = (await blocksResp.json()) as KmzPlacemarkBlocksPageDto;

    const populatedHtml = renderToStaticMarkup(
      createElement(KmzExplorerClient, {
        projectId: project.id,
        initialOverview: overviewAfter,
        initialDocumentDetail: docDetail,
        initialBlocksPage: blocksPage,
      }),
    );
    expect(populatedHtml).toContain("NEEDS_REVIEW");
    expect(populatedHtml).toContain("Reprocess");
    expect(populatedHtml).toContain("rawRange: inf");
    expect(populatedHtml).toContain("clampedToGround");
    expect(populatedHtml).toContain("75.123456,20.654321,0 0,0,0");

    // 5. FAILED state rendering
    const failedHtml = renderToStaticMarkup(
      createElement(KmzExplorerClient, {
        projectId: project.id,
        initialOverview: {
          ...overviewAfter,
          documents: overviewAfter.documents.map((doc) => ({
            ...doc,
            extractionStatus: "FAILED" as const,
          })),
        },
        initialDocumentDetail: {
          ...docDetail,
          document: {
            ...docDetail.document,
            extractionStatus: "FAILED" as const,
          },
          totalPlacemarks: 0,
          placemarks: [],
        },
        initialBlocksPage: null,
      }),
    );
    expect(failedHtml).toContain("FAILED");
    expect(failedHtml).toContain(
      "KMZ processing failed before placemarks could be extracted.",
    );
  });

  it("enforces UUID validation, missing-resource 404s, block pagination max limits, explicit force:true, and rejects client-supplied filesystem paths across all KMZ route handlers", async () => {
    const { project, projectDir, manifestId, kmzManifestFile } =
      await setupProjectWithKmz(
        createSampleKmz({ placemarkCount: 2, lineStringCount: 2 }),
        "sec-test.kmz",
        "NH-753B-SEC",
      );

    // 1. Reject arbitrary client-supplied filesystem paths via strict POST body schema
    for (const badBody of [
      { filePath: "C:\\Windows\\System32\\drivers\\etc\\hosts" },
      { datasetRoot: "../../etc" },
      { sourcePath: "/etc/passwd" },
    ]) {
      const pathRejectResp = await postIngestKmz(
        new NextRequest(
          `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(badBody),
          },
        ),
        {
          params: Promise.resolve({
            projectId: project.id,
            manifestFileId: kmzManifestFile.id,
          }),
        },
      );
      expect(pathRejectResp.status).toBe(400);
    }

    // 2. Missing manifestFileId (valid UUID) -> 404
    const missingManifestId = "00000000-0000-4000-8000-000000000099";
    const missingManifestResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${missingManifestId}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: missingManifestId,
        }),
      },
    );
    expect(missingManifestResp.status).toBe(404);

    // Ingest valid file
    const ingestResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzManifestFile.id}/ingest`,
        { method: "POST" },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: kmzManifestFile.id,
        }),
      },
    );
    expect(ingestResp.status).toBe(200);
    const { kmzDocumentId } = (await ingestResp.json()) as {
      kmzDocumentId: string;
    };

    const docDetailResp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}`,
      ),
      { params: Promise.resolve({ projectId: project.id, kmzDocumentId }) },
    );
    const docDetail =
      (await docDetailResp.json()) as KmzDocumentPaginatedOverviewDto;
    const validPlacemarkId = docDetail.placemarks[0].id;

    // 3. Explicit { force: false } on changed hash still returns 409
    writeFileSync(
      path.join(projectDir, "sec-test.kmz"),
      createSampleKmz({ placemarkCount: 3, lineStringCount: 2 }),
    );
    const rescan = await rescanProjectDataset(project.id, manifestId, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });
    const updatedFile = rescan.files.find((f) =>
      f.relativePath.endsWith("sec-test.kmz"),
    )!;
    const explicitForceFalseResp = await postIngestKmz(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${updatedFile.id}/ingest`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ force: false }),
        },
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          manifestFileId: updatedFile.id,
        }),
      },
    );
    expect(explicitForceFalseResp.status).toBe(409);

    // 4. Invalid UUIDs on GET /kmz/[kmzDocumentId] and GET .../blocks
    const badDocUuidResp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/not-a-uuid`,
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          kmzDocumentId: "not-a-uuid",
        }),
      },
    );
    expect(badDocUuidResp.status).toBe(400);

    for (const badParams of [
      { projectId: "bad", kmzDocumentId, placemarkId: validPlacemarkId },
      { projectId: project.id, kmzDocumentId: "bad", placemarkId: validPlacemarkId },
      { projectId: project.id, kmzDocumentId, placemarkId: "bad" },
    ]) {
      const badBlocksUuidResp = await getKmzPlacemarkBlocksRoute(
        new NextRequest(
          `http://localhost/api/projects/${badParams.projectId}/kmz/${badParams.kmzDocumentId}/placemarks/${badParams.placemarkId}/blocks`,
        ),
        { params: Promise.resolve(badParams) },
      );
      expect(badBlocksUuidResp.status).toBe(400);
    }

    // 5. Missing kmzDocumentId and missing placemarkId (valid UUIDs) -> 404
    const missingDocId = "00000000-0000-4000-8000-000000000098";
    const missingDocResp = await getKmzDocumentRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${missingDocId}`,
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          kmzDocumentId: missingDocId,
        }),
      },
    );
    expect(missingDocResp.status).toBe(404);

    const missingPlacemarkId = "00000000-0000-4000-8000-000000000097";
    const missingPlacemarkResp = await getKmzPlacemarkBlocksRoute(
      new NextRequest(
        `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}/placemarks/${missingPlacemarkId}/blocks`,
      ),
      {
        params: Promise.resolve({
          projectId: project.id,
          kmzDocumentId,
          placemarkId: missingPlacemarkId,
        }),
      },
    );
    expect(missingPlacemarkResp.status).toBe(404);

    // 6. Coordinate-block pagination enforces maximum (100) and bounds
    for (const query of [
      "blockLimit=101",
      "blockLimit=0",
      "blockOffset=-1",
    ]) {
      const badBlockPageResp = await getKmzPlacemarkBlocksRoute(
        new NextRequest(
          `http://localhost/api/projects/${project.id}/kmz/${kmzDocumentId}/placemarks/${validPlacemarkId}/blocks?${query}`,
        ),
        {
          params: Promise.resolve({
            projectId: project.id,
            kmzDocumentId,
            placemarkId: validPlacemarkId,
          }),
        },
      );
      expect(badBlockPageResp.status).toBe(400);
    }
  });
});
