import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getProjectPptx } from "@/app/api/projects/[projectId]/pptx/route";
import { POST as postIngestPptx } from "@/app/api/projects/[projectId]/pptx/[manifestFileId]/ingest/route";
import { GET as getPresentationDetailRoute } from "@/app/api/projects/[projectId]/pptx/[presentationId]/route";
import { PptxExplorerClient } from "@/components/pptx/PptxExplorerClient";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  registerProjectDataset,
  rescanProjectDataset,
} from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { handlePptxRouteError } from "@/modules/pptx/route-helpers";
import type {
  PptxPresentationPaginatedDetailDto,
  ProjectPptxOverviewDto,
} from "@/modules/pptx/queries";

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

function buildApiFixturePptx(slideCount: number, withMergedTable = true): Buffer {
  const entries: ZipEntryInput[] = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
    },
    {
      name: "ppt/media/photo.jpg",
      content: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    },
  ];

  const sldIds: string[] = [];
  const presRels: string[] = [];

  for (let i = 1; i <= slideCount; i++) {
    const rId = `rId${i}`;
    sldIds.push(`<p:sldId id="${255 + i}" r:id="${rId}"/>`);
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
    );

    const slideRels: string[] = [];
    if (i === 1) {
      slideRels.push(
        `<Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`,
        `<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/photo.jpg"/>`
      );
      entries.push({
        name: "ppt/notesSlides/notesSlide1.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>API fixture speaker note</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
      });
    }

    const tableXml =
      withMergedTable && i === 1
        ? `<p:graphicFrame>
            <p:nvGraphicFramePr><p:cNvPr id="50" name="Cost Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
            <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
              <a:tbl>
                <a:tr h="370840">
                  <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Merged Header</a:t></a:r></a:p></a:txBody></a:tc>
                  <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
                </a:tr>
              </a:tbl>
            </a:graphicData></a:graphic>
          </p:graphicFrame>`
        : "";

    const picXml =
      i === 1
        ? `<p:pic><p:nvPicPr><p:cNvPr id="11" name="Site Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdImg1"/></p:blipFill></p:pic>`
        : "";

    entries.push({
      name: `ppt/slides/slide${i}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title ${i}"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>Slide ${i} Heading</a:t></a:r></a:p></p:txBody>
    </p:sp>
    ${tableXml}
    ${picXml}
  </p:spTree></p:cSld>
</p:sld>`,
    });

    if (slideRels.length > 0) {
      entries.push({
        name: `ppt/slides/_rels/slide${i}.xml.rels`,
        content: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${slideRels.join("\n  ")}
</Relationships>`,
      });
    }
  }

  entries.push({
    name: "ppt/presentation.xml",
    content: `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>${sldIds.join("")}</p:sldIdLst>
</p:presentation>`,
  });
  entries.push({
    name: "ppt/_rels/presentation.xml.rels",
    content: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${presRels.join("\n  ")}
</Relationships>`,
  });

  return buildZipBuffer(entries);
}

describe("Module 5.2B-3 — PPTX API Routes & UI", () => {
  let conn: DatabaseConnection;
  let originalDbUrl: string | undefined;
  let originalCwd: string;
  let tempWorkspace: string;
  let datasetDir: string;
  let projectAId: string;
  let projectBId: string;
  let manifestIdA: string;
  let pptxManifestFileId: string;
  let pptxPath: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = "file::memory:";
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);
    (globalThis as unknown as GlobalWithTestDb).__nhaiDprDb = conn;

    originalCwd = process.cwd();
    tempWorkspace = mkdtempSync(path.join(os.tmpdir(), "pptx-api-ui-test-"));
    datasetDir = path.join(tempWorkspace, "data", "nhai-test");
    mkdirSync(datasetDir, { recursive: true });
    process.chdir(tempWorkspace);

    const projectA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-52B3-A",
        name: "PPTX API Project A",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 32,
        projectType: "HAM",
      }),
      conn.db
    );
    projectAId = projectA.id;

    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-52B3-B",
        name: "PPTX API Project B",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 18,
        projectType: "EPC",
      }),
      conn.db
    );
    projectBId = projectB.id;

    pptxPath = path.join(datasetDir, "patsc-api.pptx");
    writeFileSync(pptxPath, buildApiFixturePptx(4, true));

    const reg = await registerProjectDataset(
      projectAId,
      { datasetName: "NH Test", datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    manifestIdA = reg.detail.manifest.id;
    pptxManifestFileId = reg.detail.files.find((f) =>
      f.relativePath.endsWith("patsc-api.pptx")
    )!.id;
  });

  afterEach(() => {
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

  it("handles API ingestion, cached repeat, changed-hash/force, pagination, cross-project IDOR, invalid input, missing manifest, and unique-conflict errors", async () => {
    // Invalid UUIDs
    const badProjRes = await getProjectPptx(
      new NextRequest("http://localhost/api/projects/bad/pptx"),
      { params: Promise.resolve({ projectId: "not-a-uuid" }) }
    );
    expect(badProjRes.status).toBe(400);

    // Invalid JSON body & unexpected body field
    const badJsonRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST", body: "{not-json" }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(badJsonRes.status).toBe(400);

    const extraFieldRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        {
          method: "POST",
          body: JSON.stringify({ force: false, projectId: projectBId }),
        }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(extraFieldRes.status).toBe(400);

    // Missing manifest file
    const missingManifestRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/00000000-0000-4000-8000-000000000099/ingest`,
        { method: "POST" }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: "00000000-0000-4000-8000-000000000099",
        }),
      }
    );
    expect(missingManifestRes.status).toBe(404);

    // Cross-project ingestion rejection
    const crossIngestRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectBId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST" }
      ),
      {
        params: Promise.resolve({
          projectId: projectBId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(crossIngestRes.status).toBe(404);

    // Valid ingestion
    const ingestRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST", body: JSON.stringify({ force: false }) }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(ingestRes.status).toBe(200);
    const ingestJson = await ingestRes.json();
    expect(ingestJson.cached).toBe(false);
    expect(ingestJson.extractionStatus).toBe("NEEDS_REVIEW");
    expect(ingestJson.summary.slideCount).toBe(4);
    expect(ingestJson.summary.tableCount).toBe(1);
    expect(ingestJson.summary.mediaReferenceCount).toBe(1);
    expect(ingestJson.summary.notesCount).toBe(1);

    const presentationId = ingestJson.presentationId as string;

    // Repeated ingestion returns cached=true
    const cachedRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST" }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(cachedRes.status).toBe(200);
    const cachedJson = await cachedRes.json();
    expect(cachedJson.cached).toBe(true);

    // Unauthorized cross-project presentation detail access -> 404
    const crossDetailRes = await getPresentationDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectBId}/pptx/${presentationId}`
      ),
      {
        params: Promise.resolve({
          projectId: projectBId,
          presentationId,
        }),
      }
    );
    expect(crossDetailRes.status).toBe(404);

    // Invalid pagination params -> 400
    const badPageRes = await getPresentationDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${presentationId}?slideLimit=999`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          presentationId,
        }),
      }
    );
    expect(badPageRes.status).toBe(400);

    // Bounded slide pagination (page 1 & page 2)
    const page1Res = await getPresentationDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${presentationId}?slideOffset=0&slideLimit=2`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          presentationId,
        }),
      }
    );
    expect(page1Res.status).toBe(200);
    const page1Json = await page1Res.json();
    expect(page1Json.totalSlides).toBe(4);
    expect(page1Json.slides).toHaveLength(2);
    expect(page1Json.hasMoreSlides).toBe(true);
    expect(page1Json.slides[0].tables).toHaveLength(1);
    expect(page1Json.slides[0].mediaReferences).toHaveLength(1);
    expect(page1Json.slides[0].speakerNote.notesText).toContain(
      "API fixture speaker note"
    );

    const page2Res = await getPresentationDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${presentationId}?slideOffset=2&slideLimit=2`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          presentationId,
        }),
      }
    );
    expect(page2Res.status).toBe(200);
    const page2Json = await page2Res.json();
    expect(page2Json.slides).toHaveLength(2);
    expect(page2Json.hasMoreSlides).toBe(false);

    // Changed hash after rescan -> 409 without force, 200 with force=true
    writeFileSync(pptxPath, buildApiFixturePptx(5, false));
    await rescanProjectDataset(projectAId, manifestIdA, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });

    const hashConflictRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST" }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(hashConflictRes.status).toBe(409);

    const forceRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST", body: JSON.stringify({ force: true }) }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    expect(forceRes.status).toBe(200);
    const forceJson = await forceRes.json();
    expect(forceJson.reprocessed).toBe(true);
    expect(forceJson.summary.slideCount).toBe(5);
    expect(forceJson.extractionStatus).toBe("EXTRACTED");

    // Unique constraint conflict handling never leaks raw SQLite details
    const conflictResp = handlePptxRouteError(
      new Error("SQLITE_CONSTRAINT: UNIQUE constraint failed: pptx_presentations.manifest_file_id"),
      "ingest PPTX manifest file"
    );
    expect(conflictResp.status).toBe(409);
    const conflictBody = await conflictResp.json();
    expect(conflictBody.error.message).not.toContain("SQLITE_CONSTRAINT");
  });

  it("renders UI empty, error/retry, and NEEDS_REVIEW slide-wise inspection states without leaking host paths", async () => {
    const emptyOverview: ProjectPptxOverviewDto = {
      presentations: [],
      registeredPptxFiles: [],
    };

    const emptyHtml = renderToStaticMarkup(
      createElement(PptxExplorerClient, {
        projectId: projectAId,
        initialOverview: emptyOverview,
      })
    );
    expect(emptyHtml).toContain("No registered `.pptx` files found");

    const errorHtml = renderToStaticMarkup(
      createElement(PptxExplorerClient, {
        projectId: projectAId,
        initialOverview: emptyOverview,
        initialError: "Presentation ingestion failed safely.",
      })
    );
    expect(errorHtml).toContain("PPTX Processing / Inspection Error");
    expect(errorHtml).toContain("Presentation ingestion failed safely.");

    // Ingest fixture and render populated NEEDS_REVIEW state
    const ingestRes = await postIngestPptx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${pptxManifestFileId}/ingest`,
        { method: "POST" }
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          manifestFileId: pptxManifestFileId,
        }),
      }
    );
    const ingestJson = await ingestRes.json();
    const presentationId = ingestJson.presentationId as string;

    const listRes = await getProjectPptx(
      new NextRequest(`http://localhost/api/projects/${projectAId}/pptx`),
      { params: Promise.resolve({ projectId: projectAId }) }
    );
    const listJson = await listRes.json();

    const detailRes = await getPresentationDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/pptx/${presentationId}?slideOffset=0&slideLimit=25`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          presentationId,
        }),
      }
    );
    const detailJson = await detailRes.json();

    const populatedHtml = renderToStaticMarkup(
      createElement(PptxExplorerClient, {
        projectId: projectAId,
        initialOverview: listJson as ProjectPptxOverviewDto,
        initialDetail: detailJson as PptxPresentationPaginatedDetailDto,
      })
    );

    expect(populatedHtml).toContain("NEEDS_REVIEW");
    expect(populatedHtml).toContain("Review Required");
    expect(populatedHtml).toContain("Merged Cells");
    expect(populatedHtml).toContain("ppt/slides/slide1.xml");
    expect(populatedHtml).toContain("ppt/media/photo.jpg");
    expect(populatedHtml).toContain("API fixture speaker note");
    expect(populatedHtml).not.toContain(tempWorkspace);
  });
});
