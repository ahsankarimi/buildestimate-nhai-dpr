import { createHash } from "node:crypto";
import { asc, eq, inArray } from "drizzle-orm";
import type { AppDatabase } from "@/db";
import { datasetManifestFiles, datasetManifests } from "@/db/schema/datasets";
import { documents } from "@/db/schema/documents";
import { projects, type ProjectRecord } from "@/db/schema/projects";
import {
  extractHighwayCodes,
  extractStateNames,
  normalizeHighwayCode,
  normalizeStateName,
} from "../identity-guard";
import type {
  CrossDocEvidenceCandidate,
  CrossDocIdentitySignal,
  CrossDocSourceLocation,
} from "../types";

export interface ManifestAdapterResult {
  project: ProjectRecord | null;
  evidence: CrossDocEvidenceCandidate[];
  identitySignals: CrossDocIdentitySignal[];
  pdfStats: {
    totalPdfManifestEntries: number;
    parsedPdfCount: number;
    missingPdfCount: number;
  };
  parsedPdfFileNames?: string[];
}

function hashProvenance(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function buildManifestEvidence(params: {
  candidateKey: string;
  sourceKind: CrossDocEvidenceCandidate["sourceKind"];
  sourceRecordId: string;
  sourceRevision: string | null;
  sourceLocation: CrossDocSourceLocation;
  domainCategory: CrossDocEvidenceCandidate["domainCategory"];
  scopeKey: string;
  originalValue: string | null;
  normalizedValue: string | null;
  normalizedUnit: string | null;
  extractionStatus: string;
}): CrossDocEvidenceCandidate {
  return {
    ...params,
    provenanceHash: hashProvenance({
      sourceKind: params.sourceKind,
      sourceRecordId: params.sourceRecordId,
      sourceRevision: params.sourceRevision,
      sourceLocation: params.sourceLocation,
      scopeKey: params.scopeKey,
      originalValue: params.originalValue,
    }),
  };
}

/**
 * Collects read-only evidence from `projects`, `dataset_manifests`,
 * `dataset_manifest_files`, and `documents` (per-file PDF matching by
 * `(projectId, sha256Checksum, ingestionStatus = 'PARSED')`).
 */
export async function collectManifestEvidence(
  db: AppDatabase,
  projectId: string
): Promise<ManifestAdapterResult> {
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);

  if (!project) {
    return {
      project: null,
      evidence: [],
      identitySignals: [],
      pdfStats: {
        totalPdfManifestEntries: 0,
        parsedPdfCount: 0,
        missingPdfCount: 0,
      },
    };
  }

  const evidence: CrossDocEvidenceCandidate[] = [];
  const identitySignals: CrossDocIdentitySignal[] = [];

  // 1. Project record evidence
  const projectFields: Array<{
    scopeKey: string;
    domainCategory: CrossDocEvidenceCandidate["domainCategory"];
    originalValue: string | null;
    normalizedValue: string | null;
    normalizedUnit: string | null;
  }> = [
    {
      scopeKey: "project_code",
      domainCategory: "PROJECT_METADATA",
      originalValue: project.projectCode,
      normalizedValue: project.projectCode.trim(),
      normalizedUnit: null,
    },
    {
      scopeKey: "highway_number",
      domainCategory: "PROJECT_METADATA",
      originalValue: project.highwayNumber,
      normalizedValue: normalizeHighwayCode(project.highwayNumber),
      normalizedUnit: null,
    },
    {
      scopeKey: "state",
      domainCategory: "PROJECT_METADATA",
      originalValue: project.state,
      normalizedValue: normalizeStateName(project.state),
      normalizedUnit: null,
    },
    {
      scopeKey: "corridor_length_km",
      domainCategory: "ALIGNMENT_CHAINAGE",
      originalValue: String(project.corridorLengthKm),
      normalizedValue: String(project.corridorLengthKm),
      normalizedUnit: "km",
    },
    {
      scopeKey: "project_type",
      domainCategory: "PROJECT_METADATA",
      originalValue: project.projectType,
      normalizedValue: project.projectType,
      normalizedUnit: null,
    },
  ];

  for (const field of projectFields) {
    evidence.push(
      buildManifestEvidence({
        candidateKey: `project:${project.id}:${field.scopeKey}`,
        sourceKind: "PROJECT_RECORD",
        sourceRecordId: project.id,
        sourceRevision: project.updatedAt,
        sourceLocation: {
          sourceType: "PROJECT_RECORD",
          table: "projects",
          recordId: project.id,
          note: `projects.${field.scopeKey}`,
        },
        domainCategory: field.domainCategory,
        scopeKey: field.scopeKey,
        originalValue: field.originalValue,
        normalizedValue: field.normalizedValue,
        normalizedUnit: field.normalizedUnit,
        extractionStatus: "EXTRACTED",
      })
    );
  }

  // 2. Registered manifests & manifest files
  const manifests = await db
    .select()
    .from(datasetManifests)
    .where(eq(datasetManifests.projectId, projectId))
    .orderBy(asc(datasetManifests.createdAt), asc(datasetManifests.id));

  const manifestIds = manifests.map((m) => m.id);
  const manifestFiles =
    manifestIds.length > 0
      ? await db
          .select()
          .from(datasetManifestFiles)
          .where(inArray(datasetManifestFiles.manifestId, manifestIds))
          .orderBy(
            asc(datasetManifestFiles.relativePath),
            asc(datasetManifestFiles.id)
          )
      : [];

  for (const manifest of manifests) {
    const candidateKey = `manifest:${manifest.id}:dataset_name`;
    evidence.push(
      buildManifestEvidence({
        candidateKey,
        sourceKind: "MANIFEST",
        sourceRecordId: manifest.id,
        sourceRevision: manifest.lastScannedAt,
        sourceLocation: {
          sourceType: "MANIFEST",
          table: "dataset_manifests",
          recordId: manifest.id,
          note: `dataset_manifests.dataset_name (${manifest.registrationStatus})`,
        },
        domainCategory: "PROJECT_METADATA",
        scopeKey: "manifest_dataset_name",
        originalValue: manifest.datasetName,
        normalizedValue: manifest.datasetName.trim(),
        normalizedUnit: null,
        extractionStatus: "EXTRACTED",
      })
    );

    const highwayCodes = extractHighwayCodes(manifest.datasetName);
    const states = extractStateNames(manifest.datasetName);
    if (highwayCodes.length > 0 || states.length > 0) {
      identitySignals.push({
        sourceKind: "MANIFEST",
        sourceLabel: `Dataset Manifest (${manifest.datasetName})`,
        sourceRecordId: manifest.id,
        candidateKey,
        highwayCodes,
        rawHighwayText: manifest.datasetName,
        states,
        rawStateText: manifest.datasetName,
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "Registered dataset manifest metadata",
      });
    }
  }

  // 3. Per-file PDF ingestion check via (projectId, sha256Checksum, ingestionStatus = 'PARSED')
  // Note: `documents` does not have a `manifest_file_id` column.
  const projectDocs = await db
    .select({
      id: documents.id,
      sha256Checksum: documents.sha256Checksum,
      ingestionStatus: documents.ingestionStatus,
      fileName: documents.fileName,
      updatedAt: documents.updatedAt,
    })
    .from(documents)
    .where(eq(documents.projectId, projectId))
    .orderBy(asc(documents.id));

  const parsedChecksums = new Set<string>();
  const docStatusByChecksum = new Map<string, string>();
  const parsedPdfFileNames: string[] = [];
  for (const doc of projectDocs) {
    docStatusByChecksum.set(doc.sha256Checksum, doc.ingestionStatus);
    if (doc.ingestionStatus === "PARSED") {
      parsedChecksums.add(doc.sha256Checksum);
      parsedPdfFileNames.push(doc.fileName);
    }
  }

  let totalPdfManifestEntries = 0;
  let parsedPdfCount = 0;
  let missingPdfCount = 0;

  for (const file of manifestFiles) {
    if (file.registrationStatus === "DUPLICATE_HASH") {
      evidence.push(
        buildManifestEvidence({
          candidateKey: `manifest_file:${file.id}:duplicate_hash`,
          sourceKind: "MANIFEST",
          sourceRecordId: file.id,
          sourceRevision: file.lastVerifiedAt,
          sourceLocation: {
            sourceType: "MANIFEST",
            table: "dataset_manifest_files",
            recordId: file.id,
            manifestFileId: file.id,
            fileName: file.originalFilename,
            relativePath: file.relativePath,
            note: "Manifest file marked DUPLICATE_HASH",
          },
          domainCategory: "SOURCE_QUALITY",
          scopeKey: "manifest_duplicate_hash",
          originalValue: `${file.originalFilename} (sha256=${file.sha256})`,
          normalizedValue: "DUPLICATE_HASH",
          normalizedUnit: null,
          extractionStatus: "EXTRACTED",
        })
      );
    }

    const isPdf =
      file.extension.toLowerCase() === ".pdf" ||
      file.relativePath.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      continue;
    }

    totalPdfManifestEntries += 1;
    const isParsed = parsedChecksums.has(file.sha256);
    if (isParsed) {
      parsedPdfCount += 1;
      continue;
    }

    missingPdfCount += 1;
    const matchedDocStatus = docStatusByChecksum.get(file.sha256) ?? null;
    const exceeds50MbCap = file.fileSizeBytes > 52_428_800;

    evidence.push(
      buildManifestEvidence({
        candidateKey: `pdf_missing:${file.id}`,
        sourceKind: "PDF_MISSING",
        sourceRecordId: file.id,
        sourceRevision: file.lastVerifiedAt,
        sourceLocation: {
          sourceType: "PDF_MISSING",
          table: "dataset_manifest_files",
          recordId: file.id,
          manifestFileId: file.id,
          fileName: file.originalFilename,
          relativePath: file.relativePath,
          note: matchedDocStatus
            ? `Document exists with status=${matchedDocStatus} (not PARSED)`
            : exceeds50MbCap
              ? `Un-ingested PDF (${file.fileSizeBytes} bytes, exceeds 50 MB default upload cap)`
              : "Un-ingested PDF (no PARSED record in documents)",
        },
        domainCategory: "PROJECT_METADATA",
        scopeKey: "pdf_missing",
        originalValue: file.originalFilename,
        normalizedValue: matchedDocStatus
          ? `STATUS_${matchedDocStatus}`
          : exceeds50MbCap
            ? "EXCEEDS_50MB_UPLOAD_CAP"
            : "UNINGESTED_PDF",
        normalizedUnit: "bytes",
        extractionStatus: "MISSING",
      })
    );
  }

  return {
    project,
    evidence,
    identitySignals,
    pdfStats: {
      totalPdfManifestEntries,
      parsedPdfCount,
      missingPdfCount,
    },
    parsedPdfFileNames,
  };
}
