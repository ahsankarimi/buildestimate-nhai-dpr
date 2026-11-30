import {
  createTableRelationsHelpers,
  getTableName,
  relations,
} from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  auditLogs,
  boqItems,
  datasetManifestFiles,
  datasetManifestFilesRelations,
  datasetManifests,
  documents,
  documentsRelations,
  extractedFacts,
  observations,
  pages,
  pptxExtractedItems,
  pptxMediaReferences,
  pptxPresentations,
  pptxPresentationsRelations,
  pptxSlides,
  pptxSpeakerNotes,
  pptxTables,
  kmzDocuments,
  kmzPlacemarks,
  kmzGeometries,
  kmzCoordinateBlocks,
  projects,
  projectsRelations,
  scheduleActivities,
  standardRules,
  validationFindings,
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
} from "@/db/schema";

describe("Database Schema Exports", () => {
  it("exposes all 10 domain tables with expected SQL table names", () => {
    const tableNames = [
      getTableName(projects),
      getTableName(documents),
      getTableName(pages),
      getTableName(extractedFacts),
      getTableName(boqItems),
      getTableName(scheduleActivities),
      getTableName(standardRules),
      getTableName(validationFindings),
      getTableName(observations),
      getTableName(auditLogs),
    ];

    expect(tableNames).toEqual([
      "projects",
      "documents",
      "pages",
      "extracted_facts",
      "boq_items",
      "schedule_activities",
      "standard_rules",
      "validation_findings",
      "observations",
      "audit_logs",
    ]);
  });

  it("exposes Module 5.1A dataset manifest and Module 5.1B XLSX schema tables", () => {
    expect([
      getTableName(datasetManifests),
      getTableName(datasetManifestFiles),
      getTableName(xlsxWorkbooks),
      getTableName(xlsxWorksheets),
      getTableName(xlsxSheetRows),
    ]).toEqual([
      "dataset_manifests",
      "dataset_manifest_files",
      "xlsx_workbooks",
      "xlsx_worksheets",
      "xlsx_sheet_rows",
    ]);
  });

  it("exposes Module 5.2B-1 PPTX schema tables", () => {
    expect([
      getTableName(pptxPresentations),
      getTableName(pptxSlides),
      getTableName(pptxExtractedItems),
      getTableName(pptxTables),
      getTableName(pptxMediaReferences),
      getTableName(pptxSpeakerNotes),
    ]).toEqual([
      "pptx_presentations",
      "pptx_slides",
      "pptx_extracted_items",
      "pptx_tables",
      "pptx_media_references",
      "pptx_speaker_notes",
    ]);
  });

  it("exposes reverse Drizzle relations for pptxPresentations on projects, documents, and datasetManifestFiles", () => {
    expect(projectsRelations.table).toBe(projects);
    expect(documentsRelations.table).toBe(documents);
    expect(datasetManifestFilesRelations.table).toBe(datasetManifestFiles);
    expect(pptxPresentationsRelations.table).toBe(pptxPresentations);

    const resolveConfig = (
      rel: ReturnType<typeof relations>,
      table: Parameters<typeof createTableRelationsHelpers>[0]
    ) => rel.config(createTableRelationsHelpers(table));

    expect(resolveConfig(projectsRelations, projects)).toHaveProperty(
      "pptxPresentations"
    );
    expect(resolveConfig(documentsRelations, documents)).toHaveProperty(
      "pptxPresentations"
    );
    expect(
      resolveConfig(datasetManifestFilesRelations, datasetManifestFiles)
    ).toHaveProperty("pptxPresentations");
  });

  it("exposes Module 5.2C-3B KMZ schema tables and reverse Drizzle relations", () => {
    expect([
      getTableName(kmzDocuments),
      getTableName(kmzPlacemarks),
      getTableName(kmzGeometries),
      getTableName(kmzCoordinateBlocks),
    ]).toEqual([
      "kmz_documents",
      "kmz_placemarks",
      "kmz_geometries",
      "kmz_coordinate_blocks",
    ]);

    const resolveConfig = (
      rel: ReturnType<typeof relations>,
      table: Parameters<typeof createTableRelationsHelpers>[0]
    ) => rel.config(createTableRelationsHelpers(table));

    expect(resolveConfig(projectsRelations, projects)).toHaveProperty(
      "kmzDocuments"
    );
    expect(resolveConfig(documentsRelations, documents)).toHaveProperty(
      "kmzDocuments"
    );
    expect(
      resolveConfig(datasetManifestFilesRelations, datasetManifestFiles)
    ).toHaveProperty("kmzDocuments");
  });
});
