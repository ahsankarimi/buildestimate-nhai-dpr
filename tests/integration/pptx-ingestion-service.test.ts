import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  unlinkSync,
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
  pptxExtractedItems,
  pptxPresentations,
  pptxSlides,
} from "@/db/schema";
import {
  registerProjectDataset,
  rescanProjectDataset,
} from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  ingestManifestPptxFile,
  parsePptxPresentationStreaming,
  PPTX_INSERT_BATCH_SIZE,
  PptxParseError,
  PptxServiceError,
} from "@/modules/pptx";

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

function buildMinimalPptx(options?: {
  slideCount?: number;
  withNotes?: boolean;
  withMergedTable?: boolean;
  withDuplicateMedia?: boolean;
  withExternalRel?: boolean;
}): Buffer {
  const slideCount = options?.slideCount ?? 1;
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
      name: "docProps/core.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>Fixture PATSC Deck</dc:title>
  <dc:creator>NHAI Test</dc:creator>
</cp:coreProperties>`,
    },
  ];

  const sldIds: string[] = [];
  const presRels: string[] = [];

  if (options?.withDuplicateMedia) {
    entries.push({
      name: "ppt/media/image1.jpg",
      content: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    });
  }

  for (let i = 1; i <= slideCount; i++) {
    const rId = `rId${i}`;
    sldIds.push(`<p:sldId id="${255 + i}" r:id="${rId}"/>`);
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
    );

    const slideRels: string[] = [];
    if (options?.withNotes && i === 1) {
      slideRels.push(
        `<Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>`
      );
      entries.push({
        name: "ppt/notesSlides/notesSlide1.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Reviewer note for slide 1</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
      });
    }

    let extraShapes = "";
    if (options?.withDuplicateMedia && i <= 2) {
      slideRels.push(
        `<Relationship Id="rIdImg${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpg"/>`
      );
      if (i === 1) {
        slideRels.push(
          `<Relationship Id="rIdImgDup" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.jpg"/>`
        );
      }
      extraShapes += `
      <p:pic>
        <p:nvPicPr><p:cNvPr id="${10 + i}" name="Picture ${i}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg${i}"/></p:blipFill>
      </p:pic>`;
      if (i === 1) {
        extraShapes += `
        <p:pic>
          <p:nvPicPr><p:cNvPr id="99" name="Picture Dup"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
          <p:blipFill><a:blip r:embed="rIdImgDup"/></p:blipFill>
        </p:pic>`;
      }
    }

    if (options?.withExternalRel && i === 1) {
      slideRels.push(
        `<Relationship Id="rIdExt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://evil.example.com/payload" TargetMode="External"/>`
      );
    }

    let tableXml = "";
    if (options?.withMergedTable && i === 1) {
      tableXml = `
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="50" name="Summary Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
          <a:tbl>
            <a:tr h="370840">
              <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Merged Header</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
            </a:tr>
            <a:tr h="370840">
              <a:tc><a:txBody><a:p><a:r><a:t>Chainage</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p><a:r><a:t>0+000 to 5+000</a:t></a:r></a:p></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>`;
    }

    entries.push({
      name: `ppt/slides/slide${i}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title ${i}"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>Slide ${i} Title</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Body ${i}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>NH-753B corridor detail ${i}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      ${tableXml}
      ${extraShapes}
    </p:spTree>
  </p:cSld>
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
  <p:sldSz cx="12192000" cy="6858000"/>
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

describe("Module 5.2B-2 — PPTX Ingestion Service & Transactional Persistence", () => {
  let conn: DatabaseConnection;
  let tempRoot: string;
  let dataDir: string;
  let datasetDir: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(conn);

    tempRoot = mkdtempSync(path.join(os.tmpdir(), "pptx-ingest-test-"));
    dataDir = path.join(tempRoot, "data");
    datasetDir = path.join(dataDir, "nhai-test");
    mkdirSync(datasetDir, { recursive: true });
  });

  afterEach(() => {
    conn.client.close();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  async function seedProjectWithPptx(
    fileName: string,
    pptxBuffer: Buffer,
    code = "NHAI-52B2-001"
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
    writeFileSync(filePath, pptxBuffer);

    const reg = await registerProjectDataset(
      project.id,
      {
        datasetName: `Dataset-${code}`,
        datasetRoot: "data/nhai-test",
      },
      {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      }
    );

    const pptxManifestFile = reg.detail.files.find(
      (f) => f.originalFilename === fileName
    )!;
    return { project, manifestFile: pptxManifestFile, filePath };
  }

  it("1-5 & 17. ingests valid multi-slide PPTX preserving slide order, text, merged-cell tables, duplicate media refs, speaker notes, counts, and status", async () => {
    const { project, manifestFile } = await seedProjectWithPptx(
      "patsc-sample.pptx",
      buildMinimalPptx({
        slideCount: 3,
        withNotes: true,
        withMergedTable: true,
        withDuplicateMedia: true,
      })
    );

    const result = await ingestManifestPptxFile(
      project.id,
      manifestFile.id,
      undefined,
      {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      }
    );

    expect(result.cached).toBe(false);
    expect(result.reprocessed).toBe(false);

    const { presentation, slides, items, tables, mediaReferences, speakerNotes } =
      result.detail;

    // Merged-cell table sets reviewRequired & presentation NEEDS_REVIEW
    expect(presentation.extractionStatus).toBe("NEEDS_REVIEW");
    expect(presentation.slideCount).toBe(3);
    expect(presentation.tableCount).toBe(1);
    expect(presentation.mediaReferenceCount).toBe(3); // 2 on slide 1 + 1 on slide 2 referencing same image1.jpg
    expect(presentation.notesCount).toBe(1);
    expect(presentation.extractedItemCount).toBe(items.length);

    expect(slides.map((s) => s.slideOrder)).toEqual([1, 2, 3]);
    expect(slides.map((s) => s.slideNumber)).toEqual([1, 2, 3]);
    expect(slides[0].notesPresent).toBe(true);
    expect(slides[1].notesPresent).toBe(false);

    expect(tables).toHaveLength(1);
    expect(tables[0].hasMergedCells).toBe(true);
    expect(tables[0].reviewRequired).toBe(true);
    const parsedRows = JSON.parse(tables[0].rowsJson);
    expect(parsedRows[0].cells[0].gridSpan).toBe(2);
    expect(parsedRows[0].cells[1].hMerge).toBe(true);

    // Duplicate targetPartPath preserved with distinct relationshipId and shapeId
    expect(mediaReferences).toHaveLength(3);
    expect(
      mediaReferences.every((m) => m.targetPartPath === "ppt/media/image1.jpg")
    ).toBe(true);
    expect(new Set(mediaReferences.map((m) => m.relationshipId)).size).toBe(3);

    expect(speakerNotes).toHaveLength(1);
    expect(speakerNotes[0].notesText).toContain("Reviewer note for slide 1");

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, project.id),
          eq(auditLogs.action, "PPTX_INGESTED")
        )
      );
    expect(logs).toHaveLength(1);
  });

  it("6-9. enforces strict cross-project ownership for manifest files, documents, slides, and child records", async () => {
    const { project: projectA, manifestFile: fileA } = await seedProjectWithPptx(
      "deck-a.pptx",
      buildMinimalPptx({ slideCount: 1, withNotes: true }),
      "NHAI-52B2-A"
    );

    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-52B2-B",
        name: "Project B",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 18,
        projectType: "EPC",
      }),
      conn.db
    );

    // 6. Manifest file belonging to another project
    await expect(
      ingestManifestPptxFile(projectB.id, fileA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toMatchObject({ code: "MANIFEST_FILE_NOT_FOUND" });

    // 7. Document belonging to another project
    await conn.db.insert(documents).values({
      id: "doc-in-b",
      projectId: projectB.id,
      title: "Other Doc",
      documentType: "MAIN_REPORT",
      fileName: "other.pdf",
      storageKey: "other.pdf",
      mimeType: "application/pdf",
      fileSizeBytes: 100,
      sha256Checksum: "a".repeat(64),
      ingestionStatus: "PENDING",
      pageCount: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(
      ingestManifestPptxFile(
        projectA.id,
        fileA.id,
        { documentId: "doc-in-b" },
        {
          db: conn.db,
          workspaceRoot: tempRoot,
          approvedDataDir: dataDir,
        }
      )
    ).rejects.toMatchObject({ code: "OWNERSHIP_MISMATCH" });

    // 8. Slide/presentation/project ownership mismatch through actual service
    await expect(
      ingestManifestPptxFile(projectA.id, fileA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeValidateBundle: (bundle) => {
          bundle.slides[0].projectId = projectB.id;
        },
      })
    ).rejects.toMatchObject({ code: "OWNERSHIP_MISMATCH" });

    // 9. Child/slide/presentation/project ownership mismatch through actual service
    await expect(
      ingestManifestPptxFile(projectA.id, fileA.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeValidateBundle: (bundle) => {
          bundle.items[0].presentationId = "tampered-pres-id";
        },
      })
    ).rejects.toMatchObject({ code: "OWNERSHIP_MISMATCH" });

    const presRows = await conn.db.select().from(pptxPresentations);
    expect(presRows).toHaveLength(0);
  });

  it("10-12. rejects missing source file, SHA-256 mismatch, and parser/preflight failures without leaving partial rows", async () => {
    const { project, manifestFile, filePath } = await seedProjectWithPptx(
      "verify-errors.pptx",
      buildMinimalPptx({ slideCount: 1 }),
      "NHAI-52B2-ERR"
    );

    // 11. Changed file on disk without rescan -> SHA256_MISMATCH
    writeFileSync(filePath, buildMinimalPptx({ slideCount: 2 }));
    await expect(
      ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toMatchObject({ code: "SHA256_MISMATCH" });

    // 10. Missing source file -> SOURCE_FILE_MISSING
    unlinkSync(filePath);
    await expect(
      ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toMatchObject({ code: "SOURCE_FILE_MISSING" });

    // 12. Parser/preflight failure (external relationship rejected)
    const { project: p2, manifestFile: f2 } = await seedProjectWithPptx(
      "external-rel.pptx",
      buildMinimalPptx({ slideCount: 1, withExternalRel: true }),
      "NHAI-52B2-EXT"
    );

    await expect(
      ingestManifestPptxFile(p2.id, f2.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toBeInstanceOf(PptxParseError);

    const failLogs = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, p2.id),
          eq(auditLogs.action, "PPTX_INGESTION_FAILED")
        )
      );
    expect(failLogs).toHaveLength(1);
    expect(await conn.db.select().from(pptxPresentations)).toHaveLength(0);
  });

  it("13-15. rolls back atomically on mid-persistence failure, enforces idempotency/force-on-hash-change, and serializes concurrent ingestion", async () => {
    const { project, manifestFile, filePath } = await seedProjectWithPptx(
      "atomic.pptx",
      buildMinimalPptx({ slideCount: 2, withNotes: true }),
      "NHAI-52B2-ATOM"
    );

    // 13. Injected failure mid-persistence rolls back completely
    await expect(
      ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeBatchInsert: ({ table }) => {
          if (table === "pptx_extracted_items") {
            throw new Error("Simulated SQLite failure during item batch");
          }
        },
      })
    ).rejects.toThrow("Simulated SQLite failure");

    expect(await conn.db.select().from(pptxPresentations)).toHaveLength(0);
    expect(await conn.db.select().from(pptxSlides)).toHaveLength(0);
    expect(await conn.db.select().from(pptxExtractedItems)).toHaveLength(0);

    // 15. Concurrent duplicate ingestion attempts produce exactly 1 presentation
    const [r1, r2] = await Promise.all([
      ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      }),
      ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      }),
    ]);

    expect([r1.cached, r2.cached].sort()).toEqual([false, true]);
    expect(r1.detail.presentation.id).toBe(r2.detail.presentation.id);
    expect(r1.detail.presentation.extractionStatus).toBe("EXTRACTED");
    expect(await conn.db.select().from(pptxPresentations)).toHaveLength(1);

    // 14. Repeated ingestion returns cached=true
    const r3 = await ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
      db: conn.db,
      workspaceRoot: tempRoot,
      approvedDataDir: dataDir,
    });
    expect(r3.cached).toBe(true);

    // Changed file hash after rescan does NOT silently overwrite without force=true
    writeFileSync(
      filePath,
      buildMinimalPptx({ slideCount: 3, withNotes: true })
    );
    await rescanProjectDataset(project.id, manifestFile.manifestId, {
      db: conn.db,
      workspaceRoot: tempRoot,
      approvedDataDir: dataDir,
    });

    await expect(
      ingestManifestPptxFile(project.id, manifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      })
    ).rejects.toBeInstanceOf(PptxServiceError);

    // With force=true, reprocesses cleanly
    const r4 = await ingestManifestPptxFile(
      project.id,
      manifestFile.id,
      { force: true },
      {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
      }
    );
    expect(r4.reprocessed).toBe(true);
    expect(r4.detail.presentation.slideCount).toBe(3);
    expect(await conn.db.select().from(pptxPresentations)).toHaveLength(1);
  });

  it("16. persists large presentation (>100 slides) cleanly across bounded batches", async () => {
    const slideCount = PPTX_INSERT_BATCH_SIZE + 20; // 120 slides => 2 slide batches & 3 item batches
    const { project, manifestFile } = await seedProjectWithPptx(
      "large-deck.pptx",
      buildMinimalPptx({ slideCount }),
      "NHAI-52B2-BIG"
    );

    const observedSlideBatches: number[] = [];
    const result = await ingestManifestPptxFile(
      project.id,
      manifestFile.id,
      undefined,
      {
        db: conn.db,
        workspaceRoot: tempRoot,
        approvedDataDir: dataDir,
        onBeforeBatchInsert: ({ table, rowCountInBatch }) => {
          if (table === "pptx_slides") {
            observedSlideBatches.push(rowCountInBatch);
          }
        },
      }
    );

    expect(observedSlideBatches).toEqual([PPTX_INSERT_BATCH_SIZE, 20]);
    expect(result.detail.presentation.slideCount).toBe(slideCount);
    expect(result.detail.slides).toHaveLength(slideCount);
    expect(result.detail.items).toHaveLength(slideCount * 2);
  });

  it("Phase 6. controlled read-only validation of the real PATSC PPTX in an isolated DB", async () => {
    const workspaceRoot = process.cwd();
    const realPatscRel =
      "04-PATSC/PATSC Documents/PATSC PPT (NH-753B) Netrang-Sagbara (R02).pptx";
    const realPatscAbs = path.join(workspaceRoot, "data", "nhai-nh753b", realPatscRel);
    if (!existsSync(realPatscAbs)) {
      return;
    }

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-PATSC-ISOLATED",
        name: "Isolated PATSC Validation",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 32,
        projectType: "HAM",
      }),
      conn.db
    );

    const reg = await registerProjectDataset(
      project.id,
      {
        datasetName: "NH-753B-PATSC-ISOLATED",
        datasetRoot: "data/nhai-nh753b",
      },
      {
        db: conn.db,
        workspaceRoot,
        approvedDataDir: path.join(workspaceRoot, "data"),
      }
    );

    const patscManifestFile = reg.detail.files.find(
      (f) => f.relativePath === realPatscRel
    );
    expect(patscManifestFile).toBeDefined();

    const parsedDirect = await parsePptxPresentationStreaming(realPatscAbs, {
      collectSlidesInMemory: true,
    });

    const ingested = await ingestManifestPptxFile(
      project.id,
      patscManifestFile!.id,
      undefined,
      {
        db: conn.db,
        workspaceRoot,
        approvedDataDir: path.join(workspaceRoot, "data"),
      }
    );

    const { presentation, slides, items, tables, mediaReferences, speakerNotes } =
      ingested.detail;

    const expectedNotesCount = parsedDirect.slides.filter(
      (s) => (s.notesText?.trim().length ?? 0) > 0
    ).length;
    const expectedMediaCount = parsedDirect.slides.reduce(
      (sum, s) => sum + s.mediaReferences.length,
      0
    );

    expect(presentation.slideCount).toBe(parsedDirect.totalSlides);
    expect(slides).toHaveLength(parsedDirect.totalSlides);
    expect(slides.map((s) => s.slideOrder)).toEqual(
      parsedDirect.slides.map((s) => s.slideOrder)
    );
    expect(presentation.extractedItemCount).toBe(parsedDirect.totalExtractedItems);
    expect(items).toHaveLength(parsedDirect.totalExtractedItems);
    expect(presentation.tableCount).toBe(parsedDirect.totalTables);
    expect(tables).toHaveLength(parsedDirect.totalTables);
    expect(presentation.mediaReferenceCount).toBe(expectedMediaCount);
    expect(mediaReferences).toHaveLength(expectedMediaCount);
    expect(presentation.notesCount).toBe(expectedNotesCount);
    expect(speakerNotes).toHaveLength(expectedNotesCount);
    expect(presentation.warningCount).toBe(parsedDirect.warnings.length);

    // Duplicate media target path preservation (image14.jpg referenced twice in PATSC)
    const image14Refs = mediaReferences.filter((m) =>
      m.targetPartPath.endsWith("image14.jpg")
    );
    expect(image14Refs.length).toBeGreaterThanOrEqual(2);
    expect(new Set(image14Refs.map((m) => m.relationshipId)).size).toBe(
      image14Refs.length
    );

    // Table merged-cell metadata & provenance
    expect(tables.filter((t) => t.hasMergedCells).length).toBe(
      parsedDirect.slides
        .flatMap((s) => s.tables)
        .filter((t) => t.hasMergedCells).length
    );
    expect(slides.every((s) => s.sourcePartPath.startsWith("ppt/slides/"))).toBe(
      true
    );
  }, 30_000);
});
