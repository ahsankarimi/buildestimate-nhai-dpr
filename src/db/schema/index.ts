import { relations } from "drizzle-orm";
import { auditLogs } from "./audit";
import { datasetManifestFiles, datasetManifests } from "./datasets";
import { documents, pages } from "./documents";
import { xlsxSheetRows, xlsxWorkbooks, xlsxWorksheets } from "./xlsx";
import {
  pptxExtractedItems,
  pptxMediaReferences,
  pptxPresentations,
  pptxSlides,
  pptxSpeakerNotes,
  pptxTables,
} from "./pptx";
import {
  kmzCoordinateBlocks,
  kmzDocuments,
  kmzGeometries,
  kmzPlacemarks,
} from "./kmz";
import {
  crossDocEvidenceItems,
  crossDocFindingEvidence,
  crossDocFindingReviews,
  crossDocFindings,
  crossDocJobs,
} from "./cross-doc";
import {
  boqItems,
  evidenceReferences,
  extractedBoqItems,
  extractedFacts,
  extractedSchedules,
  extractedStructures,
  extractionJobs,
  extractionResults,
  extractionReviewHistory,
  scheduleActivities,
} from "./extraction";
import { projects } from "./projects";
import {
  observations,
  standardRules,
  validationFindingReviews,
  validationFindings,
  validationJobs,
} from "./validation";

export * from "./projects";
export * from "./workspaces";
export * from "./documents";
export * from "./datasets";
export * from "./xlsx";
export * from "./pptx";
export * from "./kmz";
export * from "./cross-doc";
export * from "./extraction";
export * from "./validation";
export * from "./audit";

export const projectsRelations = relations(projects, ({ many }) => ({
  documents: many(documents),
  datasetManifests: many(datasetManifests),
  extractionJobs: many(extractionJobs),
  extractionResults: many(extractionResults),
  extractedFacts: many(extractedFacts),
  extractedBoqItems: many(extractedBoqItems),
  extractedStructures: many(extractedStructures),
  extractedSchedules: many(extractedSchedules),
  boqItems: many(boqItems),
  scheduleActivities: many(scheduleActivities),
  validationJobs: many(validationJobs),
  validationFindings: many(validationFindings),
  observations: many(observations),
  auditLogs: many(auditLogs),
  pptxPresentations: many(pptxPresentations),
  kmzDocuments: many(kmzDocuments),
  crossDocJobs: many(crossDocJobs),
  crossDocFindings: many(crossDocFindings),
  crossDocEvidenceItems: many(crossDocEvidenceItems),
  crossDocFindingReviews: many(crossDocFindingReviews),
}));

export const documentsRelations = relations(documents, ({ one, many }) => ({
  project: one(projects, {
    fields: [documents.projectId],
    references: [projects.id],
  }),
  pages: many(pages),
  extractionJobs: many(extractionJobs),
  extractionResults: many(extractionResults),
  evidenceReferences: many(evidenceReferences),
  extractedFacts: many(extractedFacts),
  pptxPresentations: many(pptxPresentations),
  kmzDocuments: many(kmzDocuments),
  crossDocJobs: many(crossDocJobs),
  crossDocFindings: many(crossDocFindings),
  crossDocEvidenceItems: many(crossDocEvidenceItems),
  crossDocFindingReviews: many(crossDocFindingReviews),
}));

export const extractionJobsRelations = relations(
  extractionJobs,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [extractionJobs.projectId],
      references: [projects.id],
    }),
    document: one(documents, {
      fields: [extractionJobs.documentId],
      references: [documents.id],
    }),
    results: many(extractionResults),
  })
);

export const extractionResultsRelations = relations(
  extractionResults,
  ({ one, many }) => ({
    job: one(extractionJobs, {
      fields: [extractionResults.jobId],
      references: [extractionJobs.id],
    }),
    project: one(projects, {
      fields: [extractionResults.projectId],
      references: [projects.id],
    }),
    document: one(documents, {
      fields: [extractionResults.documentId],
      references: [documents.id],
    }),
    evidenceReferences: many(evidenceReferences),
    reviewHistory: many(extractionReviewHistory),
  })
);

export const pagesRelations = relations(pages, ({ one }) => ({
  document: one(documents, {
    fields: [pages.documentId],
    references: [documents.id],
  }),
}));

export const datasetManifestsRelations = relations(
  datasetManifests,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [datasetManifests.projectId],
      references: [projects.id],
    }),
    files: many(datasetManifestFiles),
  })
);

export const datasetManifestFilesRelations = relations(
  datasetManifestFiles,
  ({ one, many }) => ({
    manifest: one(datasetManifests, {
      fields: [datasetManifestFiles.manifestId],
      references: [datasetManifests.id],
    }),
    pptxPresentations: many(pptxPresentations),
    kmzDocuments: many(kmzDocuments),
  })
);

export const xlsxWorkbooksRelations = relations(
  xlsxWorkbooks,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [xlsxWorkbooks.projectId],
      references: [projects.id],
    }),
    manifestFile: one(datasetManifestFiles, {
      fields: [xlsxWorkbooks.manifestFileId],
      references: [datasetManifestFiles.id],
    }),
    document: one(documents, {
      fields: [xlsxWorkbooks.documentId],
      references: [documents.id],
    }),
    worksheets: many(xlsxWorksheets),
    rows: many(xlsxSheetRows),
  })
);

export const xlsxWorksheetsRelations = relations(
  xlsxWorksheets,
  ({ one, many }) => ({
    workbook: one(xlsxWorkbooks, {
      fields: [xlsxWorksheets.workbookId],
      references: [xlsxWorkbooks.id],
    }),
    project: one(projects, {
      fields: [xlsxWorksheets.projectId],
      references: [projects.id],
    }),
    rows: many(xlsxSheetRows),
  })
);

export const xlsxSheetRowsRelations = relations(xlsxSheetRows, ({ one }) => ({
  worksheet: one(xlsxWorksheets, {
    fields: [xlsxSheetRows.worksheetId],
    references: [xlsxWorksheets.id],
  }),
  workbook: one(xlsxWorkbooks, {
    fields: [xlsxSheetRows.workbookId],
    references: [xlsxWorkbooks.id],
  }),
  project: one(projects, {
    fields: [xlsxSheetRows.projectId],
    references: [projects.id],
  }),
}));

export const validationJobsRelations = relations(
  validationJobs,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [validationJobs.projectId],
      references: [projects.id],
    }),
    findings: many(validationFindings),
  })
);

export const validationFindingsRelations = relations(
  validationFindings,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [validationFindings.projectId],
      references: [projects.id],
    }),
    job: one(validationJobs, {
      fields: [validationFindings.jobId],
      references: [validationJobs.id],
    }),
    rule: one(standardRules, {
      fields: [validationFindings.ruleId],
      references: [standardRules.id],
    }),
    reviews: many(validationFindingReviews),
    observations: many(observations),
  })
);

export const pptxPresentationsRelations = relations(
  pptxPresentations,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [pptxPresentations.projectId],
      references: [projects.id],
    }),
    manifestFile: one(datasetManifestFiles, {
      fields: [pptxPresentations.manifestFileId],
      references: [datasetManifestFiles.id],
    }),
    document: one(documents, {
      fields: [pptxPresentations.documentId],
      references: [documents.id],
    }),
    slides: many(pptxSlides),
    extractedItems: many(pptxExtractedItems),
    tables: many(pptxTables),
    mediaReferences: many(pptxMediaReferences),
    speakerNotes: many(pptxSpeakerNotes),
  })
);

export const pptxSlidesRelations = relations(pptxSlides, ({ one, many }) => ({
  presentation: one(pptxPresentations, {
    fields: [pptxSlides.presentationId],
    references: [pptxPresentations.id],
  }),
  project: one(projects, {
    fields: [pptxSlides.projectId],
    references: [projects.id],
  }),
  extractedItems: many(pptxExtractedItems),
  tables: many(pptxTables),
  mediaReferences: many(pptxMediaReferences),
  speakerNote: one(pptxSpeakerNotes, {
    fields: [pptxSlides.id],
    references: [pptxSpeakerNotes.slideId],
  }),
}));

export const pptxExtractedItemsRelations = relations(
  pptxExtractedItems,
  ({ one }) => ({
    slide: one(pptxSlides, {
      fields: [pptxExtractedItems.slideId],
      references: [pptxSlides.id],
    }),
    presentation: one(pptxPresentations, {
      fields: [pptxExtractedItems.presentationId],
      references: [pptxPresentations.id],
    }),
    project: one(projects, {
      fields: [pptxExtractedItems.projectId],
      references: [projects.id],
    }),
  })
);

export const pptxTablesRelations = relations(pptxTables, ({ one }) => ({
  slide: one(pptxSlides, {
    fields: [pptxTables.slideId],
    references: [pptxSlides.id],
  }),
  presentation: one(pptxPresentations, {
    fields: [pptxTables.presentationId],
    references: [pptxPresentations.id],
  }),
  project: one(projects, {
    fields: [pptxTables.projectId],
    references: [projects.id],
  }),
}));

export const pptxMediaReferencesRelations = relations(
  pptxMediaReferences,
  ({ one }) => ({
    slide: one(pptxSlides, {
      fields: [pptxMediaReferences.slideId],
      references: [pptxSlides.id],
    }),
    presentation: one(pptxPresentations, {
      fields: [pptxMediaReferences.presentationId],
      references: [pptxPresentations.id],
    }),
    project: one(projects, {
      fields: [pptxMediaReferences.projectId],
      references: [projects.id],
    }),
  })
);

export const pptxSpeakerNotesRelations = relations(
  pptxSpeakerNotes,
  ({ one }) => ({
    slide: one(pptxSlides, {
      fields: [pptxSpeakerNotes.slideId],
      references: [pptxSlides.id],
    }),
    presentation: one(pptxPresentations, {
      fields: [pptxSpeakerNotes.presentationId],
      references: [pptxPresentations.id],
    }),
    project: one(projects, {
      fields: [pptxSpeakerNotes.projectId],
      references: [projects.id],
    }),
  })
);

export const kmzDocumentsRelations = relations(
  kmzDocuments,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [kmzDocuments.projectId],
      references: [projects.id],
    }),
    manifestFile: one(datasetManifestFiles, {
      fields: [kmzDocuments.manifestFileId],
      references: [datasetManifestFiles.id],
    }),
    document: one(documents, {
      fields: [kmzDocuments.documentId],
      references: [documents.id],
    }),
    placemarks: many(kmzPlacemarks),
    geometries: many(kmzGeometries),
    coordinateBlocks: many(kmzCoordinateBlocks),
  })
);

export const kmzPlacemarksRelations = relations(
  kmzPlacemarks,
  ({ one, many }) => ({
    kmzDocument: one(kmzDocuments, {
      fields: [kmzPlacemarks.kmzDocumentId],
      references: [kmzDocuments.id],
    }),
    project: one(projects, {
      fields: [kmzPlacemarks.projectId],
      references: [projects.id],
    }),
    geometries: many(kmzGeometries),
    coordinateBlocks: many(kmzCoordinateBlocks),
  })
);

export const kmzGeometriesRelations = relations(
  kmzGeometries,
  ({ one, many }) => ({
    placemark: one(kmzPlacemarks, {
      fields: [kmzGeometries.placemarkId],
      references: [kmzPlacemarks.id],
    }),
    kmzDocument: one(kmzDocuments, {
      fields: [kmzGeometries.kmzDocumentId],
      references: [kmzDocuments.id],
    }),
    project: one(projects, {
      fields: [kmzGeometries.projectId],
      references: [projects.id],
    }),
    parentGeometry: one(kmzGeometries, {
      fields: [kmzGeometries.parentGeometryId],
      references: [kmzGeometries.id],
      relationName: "kmzGeometryHierarchy",
    }),
    childGeometries: many(kmzGeometries, {
      relationName: "kmzGeometryHierarchy",
    }),
    coordinateBlocks: many(kmzCoordinateBlocks),
  })
);

export const kmzCoordinateBlocksRelations = relations(
  kmzCoordinateBlocks,
  ({ one }) => ({
    geometry: one(kmzGeometries, {
      fields: [kmzCoordinateBlocks.geometryId],
      references: [kmzGeometries.id],
    }),
    placemark: one(kmzPlacemarks, {
      fields: [kmzCoordinateBlocks.placemarkId],
      references: [kmzPlacemarks.id],
    }),
    kmzDocument: one(kmzDocuments, {
      fields: [kmzCoordinateBlocks.kmzDocumentId],
      references: [kmzDocuments.id],
    }),
    project: one(projects, {
      fields: [kmzCoordinateBlocks.projectId],
      references: [projects.id],
    }),
  })
);

export const crossDocJobsRelations = relations(
  crossDocJobs,
  ({ one, many }) => ({
    project: one(projects, {
      fields: [crossDocJobs.projectId],
      references: [projects.id],
    }),
    evidenceItems: many(crossDocEvidenceItems),
    findings: many(crossDocFindings),
  })
);

export const crossDocEvidenceItemsRelations = relations(
  crossDocEvidenceItems,
  ({ one, many }) => ({
    job: one(crossDocJobs, {
      fields: [crossDocEvidenceItems.jobId],
      references: [crossDocJobs.id],
    }),
    project: one(projects, {
      fields: [crossDocEvidenceItems.projectId],
      references: [projects.id],
    }),
    findingLinks: many(crossDocFindingEvidence),
  })
);

export const crossDocFindingsRelations = relations(
  crossDocFindings,
  ({ one, many }) => ({
    job: one(crossDocJobs, {
      fields: [crossDocFindings.jobId],
      references: [crossDocJobs.id],
    }),
    project: one(projects, {
      fields: [crossDocFindings.projectId],
      references: [projects.id],
    }),
    evidenceLinks: many(crossDocFindingEvidence),
    reviews: many(crossDocFindingReviews),
  })
);

export const crossDocFindingEvidenceRelations = relations(
  crossDocFindingEvidence,
  ({ one }) => ({
    finding: one(crossDocFindings, {
      fields: [crossDocFindingEvidence.findingId],
      references: [crossDocFindings.id],
    }),
    evidence: one(crossDocEvidenceItems, {
      fields: [crossDocFindingEvidence.evidenceId],
      references: [crossDocEvidenceItems.id],
    }),
  })
);

export const crossDocFindingReviewsRelations = relations(
  crossDocFindingReviews,
  ({ one }) => ({
    finding: one(crossDocFindings, {
      fields: [crossDocFindingReviews.findingId],
      references: [crossDocFindings.id],
    }),
    project: one(projects, {
      fields: [crossDocFindingReviews.projectId],
      references: [projects.id],
    }),
  })
);
