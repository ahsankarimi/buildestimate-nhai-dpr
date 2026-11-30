import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  datasetManifestFiles,
  datasetManifests,
  pptxExtractedItems,
  pptxMediaReferences,
  pptxPresentations,
  pptxSlides,
  pptxSpeakerNotes,
  pptxTables,
} from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";

describe("Module 5.2B-1 — PPTX Schema & Migration Integrity", () => {
  let conn: DatabaseConnection;
  let projectId: string;
  let manifestFileId: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-52B1-TEST",
        name: "PPTX Schema Test Project",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 42,
        projectType: "HAM",
      }),
      conn.db
    );
    projectId = project.id;

    const now = new Date().toISOString();
    await conn.db.insert(datasetManifests).values({
      id: "manifest-1",
      projectId,
      datasetName: "Test Dataset",
      datasetRoot: "data/test",
      registrationStatus: "VERIFIED",
      totalFiles: 1,
      sourceFileCount: 1,
      inventoryFileCount: 0,
      totalBytes: 1024,
      registeredAt: now,
      lastScannedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    manifestFileId = "mf-pptx-1";
    await conn.db.insert(datasetManifestFiles).values({
      id: manifestFileId,
      manifestId: "manifest-1",
      relativePath: "04-PATSC/test.pptx",
      originalFilename: "test.pptx",
      extension: ".pptx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      fileSizeBytes: 1024,
      sha256: "a".repeat(64),
      sourceCategory: "04-PATSC",
      sourceRole: "SOURCE_DOCUMENT",
      registrationStatus: "VERIFIED",
      lastVerifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  });

  afterEach(() => {
    conn.client.close();
  });

  it("1-3 & 11-13. creates all 6 PPTX tables with expected columns, foreign keys, and clean PRAGMA checks", async () => {
    const tablesRes = await conn.client.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'pptx_%' ORDER BY name"
    );
    expect(tablesRes.rows.map((r) => r.name)).toEqual([
      "pptx_extracted_items",
      "pptx_media_references",
      "pptx_presentations",
      "pptx_slides",
      "pptx_speaker_notes",
      "pptx_tables",
    ]);

    const presCols = await conn.client.execute(
      "PRAGMA table_info('pptx_presentations')"
    );
    expect(presCols.rows.map((r) => r.name)).toEqual(
      expect.arrayContaining([
        "id",
        "project_id",
        "manifest_file_id",
        "document_id",
        "file_name",
        "relative_path",
        "file_size_bytes",
        "sha256",
        "parser_version",
        "extraction_status",
        "slide_count",
        "hidden_slide_count",
        "extracted_item_count",
        "table_count",
        "media_reference_count",
        "notes_count",
        "chart_count",
        "warning_count",
        "error_count",
        "extraction_metadata_json",
      ])
    );

    const fkSlides = await conn.client.execute(
      "PRAGMA foreign_key_list('pptx_slides')"
    );
    expect(fkSlides.rows.map((r) => r.table)).toEqual(
      expect.arrayContaining(["pptx_presentations", "projects"])
    );

    const integrity = await conn.client.execute("PRAGMA integrity_check;");
    expect(integrity.rows[0].integrity_check).toBe("ok");

    const fkCheck = await conn.client.execute("PRAGMA foreign_key_check;");
    expect(fkCheck.rows).toEqual([]);
  });

  it("4-9. enforces uniqueness, allows duplicate media target paths, multiple items/tables per slide, and cascades deletes", async () => {
    const now = new Date().toISOString();

    await conn.db.insert(pptxPresentations).values({
      id: "pres-1",
      projectId,
      manifestFileId,
      documentId: null,
      fileName: "test.pptx",
      relativePath: "04-PATSC/test.pptx",
      fileSizeBytes: 1024,
      sha256: "a".repeat(64),
      parserVersion: "5.2A",
      extractionStatus: "EXTRACTED",
      slideCount: 1,
      createdAt: now,
      updatedAt: now,
    });

    // 6. Duplicate manifestFileId rejected
    await expect(
      conn.db.insert(pptxPresentations).values({
        id: "pres-dup",
        projectId,
        manifestFileId,
        documentId: null,
        fileName: "test.pptx",
        relativePath: "04-PATSC/test.pptx",
        fileSizeBytes: 1024,
        sha256: "a".repeat(64),
        parserVersion: "5.2A",
        extractionStatus: "EXTRACTED",
        slideCount: 1,
        createdAt: now,
        updatedAt: now,
      })
    ).rejects.toThrow();

    await conn.db.insert(pptxSlides).values({
      id: "slide-1",
      presentationId: "pres-1",
      projectId,
      slideNumber: 1,
      slideOrder: 1,
      sourcePartPath: "ppt/slides/slide1.xml",
      isHidden: false,
      extractionStatus: "EXTRACTED",
      title: "Intro",
      createdAt: now,
    });

    // 5. Unique (presentationId, slideNumber) and (presentationId, slideOrder)
    await expect(
      conn.db.insert(pptxSlides).values({
        id: "slide-dup-num",
        presentationId: "pres-1",
        projectId,
        slideNumber: 1,
        slideOrder: 2,
        sourcePartPath: "ppt/slides/slide2.xml",
        createdAt: now,
      })
    ).rejects.toThrow();

    await expect(
      conn.db.insert(pptxSlides).values({
        id: "slide-dup-order",
        presentationId: "pres-1",
        projectId,
        slideNumber: 2,
        slideOrder: 1,
        sourcePartPath: "ppt/slides/slide2.xml",
        createdAt: now,
      })
    ).rejects.toThrow();

    // 8. Multiple extracted items and tables on same slide
    await conn.db.insert(pptxExtractedItems).values([
      {
        id: "item-1",
        slideId: "slide-1",
        presentationId: "pres-1",
        projectId,
        itemIndex: 0,
        slideNumber: 1,
        slideOrder: 1,
        contentType: "SLIDE_TITLE",
        text: "Intro",
        sourcePartPath: "ppt/slides/slide1.xml",
        shapeId: "2",
        shapeName: "Title 1",
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: "item-2",
        slideId: "slide-1",
        presentationId: "pres-1",
        projectId,
        itemIndex: 1,
        slideNumber: 1,
        slideOrder: 1,
        contentType: "SLIDE_TEXT",
        text: "Body text",
        sourcePartPath: "ppt/slides/slide1.xml",
        shapeId: "3",
        shapeName: "Body 1",
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(pptxTables).values([
      {
        id: "tbl-1",
        slideId: "slide-1",
        presentationId: "pres-1",
        projectId,
        tableIndex: 0,
        sourcePartPath: "ppt/slides/slide1.xml",
        rowCount: 2,
        colCount: 2,
        hasMergedCells: false,
        reviewRequired: false,
        extractionStatus: "EXTRACTED",
        rowsJson: "[]",
        createdAt: now,
      },
      {
        id: "tbl-2",
        slideId: "slide-1",
        presentationId: "pres-1",
        projectId,
        tableIndex: 1,
        sourcePartPath: "ppt/slides/slide1.xml",
        rowCount: 3,
        colCount: 3,
        hasMergedCells: true,
        reviewRequired: true,
        extractionStatus: "NEEDS_REVIEW",
        rowsJson: "[]",
        createdAt: now,
      },
    ]);

    // 7. Multiple media references to the same targetPartPath allowed
    await conn.db.insert(pptxMediaReferences).values([
      {
        id: "media-1",
        slideId: "slide-1",
        presentationId: "pres-1",
        projectId,
        relationshipId: "rId1",
        targetPartPath: "ppt/media/image14.jpg",
        sourcePartPath: "ppt/slides/slide1.xml",
        mediaType: "IMAGE",
        extension: ".jpg",
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
      {
        id: "media-2",
        slideId: "slide-1",
        presentationId: "pres-1",
        projectId,
        relationshipId: "rId2",
        targetPartPath: "ppt/media/image14.jpg",
        sourcePartPath: "ppt/slides/slide1.xml",
        mediaType: "IMAGE",
        extension: ".jpg",
        extractionStatus: "EXTRACTED",
        createdAt: now,
      },
    ]);

    await conn.db.insert(pptxSpeakerNotes).values({
      id: "note-1",
      slideId: "slide-1",
      presentationId: "pres-1",
      projectId,
      sourcePartPath: "ppt/notesSlides/notesSlide1.xml",
      notesText: "Speaker notes here",
      extractionStatus: "EXTRACTED",
      createdAt: now,
    });

    // 4. Deleting presentation cascades to all child records
    await conn.db
      .delete(pptxPresentations)
      .where(eq(pptxPresentations.id, "pres-1"));

    expect(await conn.db.select().from(pptxSlides)).toHaveLength(0);
    expect(await conn.db.select().from(pptxExtractedItems)).toHaveLength(0);
    expect(await conn.db.select().from(pptxTables)).toHaveLength(0);
    expect(await conn.db.select().from(pptxMediaReferences)).toHaveLength(0);
    expect(await conn.db.select().from(pptxSpeakerNotes)).toHaveLength(0);
  });
});
