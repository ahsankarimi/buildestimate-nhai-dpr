import { createHash } from "node:crypto";
import type { ExtractionCategory } from "@/db/schema/extraction";
import type { ChunkExtractionResponse } from "./schemas";
import type { CandidateExtractionItem } from "./verifier";

const PROJECT_METADATA_LABELS: Record<string, string> = {
  projectName: "Project Name",
  nationalHighwayNumber: "National Highway Number",
  state: "State / UT",
  startingLocation: "Starting Location",
  endingLocation: "Ending Location",
  projectCorridorLength: "Project Corridor Length",
  designSpeed: "Design Speed",
  numberOfLanes: "Number of Lanes",
  projectType: "Project Type",
  estimatedProjectCost: "Estimated Project Cost",
  packageInformation: "Package Information",
};

const HIGHWAY_ALIGNMENT_LABELS: Record<string, string> = {
  chainageStart: "Chainage Start",
  chainageEnd: "Chainage End",
  existingRoadLength: "Existing Road Length",
  proposedRoadLength: "Proposed Road Length",
  alignmentSections: "Alignment Sections",
  majorJunctions: "Major Junctions",
  rightOfWay: "Right of Way (ROW)",
};

function stableHash(input: string): string {
  return createHash("sha1").update(input).digest("hex").slice(0, 16);
}

export function flattenChunkExtraction(
  parsed: ChunkExtractionResponse,
  requestedCategories: ExtractionCategory[]
): CandidateExtractionItem[] {
  const candidates: CandidateExtractionItem[] = [];
  const requested = new Set(requestedCategories);

  if (requested.has("PROJECT_METADATA") && parsed.PROJECT_METADATA) {
    for (const [fieldKey, field] of Object.entries(parsed.PROJECT_METADATA)) {
      candidates.push({
        category: "PROJECT_METADATA",
        fieldKey,
        itemLabel: PROJECT_METADATA_LABELS[fieldKey] ?? fieldKey,
        extractedValue: field.extractedValue,
        sourceDocumentId: field.sourceDocumentId,
        sourcePageNumber: field.sourcePageNumber,
        evidenceSnippet: field.evidenceSnippet,
        confidence: field.confidence,
        extractionStatus: field.extractionStatus,
        rawModelOutput: field,
        dedupKey: `PROJECT_METADATA:${fieldKey}`,
      });
    }
  }

  if (requested.has("HIGHWAY_ALIGNMENT") && parsed.HIGHWAY_ALIGNMENT) {
    for (const [fieldKey, field] of Object.entries(parsed.HIGHWAY_ALIGNMENT)) {
      candidates.push({
        category: "HIGHWAY_ALIGNMENT",
        fieldKey,
        itemLabel: HIGHWAY_ALIGNMENT_LABELS[fieldKey] ?? fieldKey,
        extractedValue: field.extractedValue,
        sourceDocumentId: field.sourceDocumentId,
        sourcePageNumber: field.sourcePageNumber,
        evidenceSnippet: field.evidenceSnippet,
        confidence: field.confidence,
        extractionStatus: field.extractionStatus,
        rawModelOutput: field,
        dedupKey: `HIGHWAY_ALIGNMENT:${fieldKey}`,
      });
    }
  }

  if (requested.has("BOQ_INFORMATION") && parsed.BOQ_INFORMATION) {
    parsed.BOQ_INFORMATION.items.forEach((item, index) => {
      const val = item.extractedValue;
      const itemTitle = val
        ? `${val.itemNumber ? `[${val.itemNumber}] ` : ""}${val.description}`
        : `BOQ Item #${index + 1}`;
      const sig = val
        ? `${val.itemNumber ?? ""}|${val.description}|${val.unit ?? ""}|${val.quantity ?? ""}|${item.sourcePageNumber ?? ""}`
        : `not-found-${index}`;

      candidates.push({
        category: "BOQ_INFORMATION",
        fieldKey: "boq_item",
        itemLabel: itemTitle.slice(0, 180),
        extractedValue: val,
        sourceDocumentId: item.sourceDocumentId,
        sourcePageNumber: item.sourcePageNumber,
        evidenceSnippet: item.evidenceSnippet,
        confidence: item.confidence,
        extractionStatus: item.extractionStatus,
        rawModelOutput: item,
        dedupKey: `BOQ_INFORMATION:${stableHash(sig)}`,
      });
    });
  }

  if (requested.has("BRIDGES_STRUCTURES") && parsed.BRIDGES_STRUCTURES) {
    parsed.BRIDGES_STRUCTURES.structures.forEach((entry, index) => {
      const val = entry.extractedValue;
      const itemTitle = val
        ? [val.bridgeIdentification, val.structureType, val.chainage]
            .filter(Boolean)
            .join(" · ") || `Structure #${index + 1}`
        : `Structure #${index + 1}`;
      const sig = val
        ? `${val.bridgeIdentification ?? ""}|${val.chainage ?? ""}|${val.structureType ?? ""}|${entry.sourcePageNumber ?? ""}`
        : `not-found-${index}`;

      candidates.push({
        category: "BRIDGES_STRUCTURES",
        fieldKey: "bridge_structure",
        itemLabel: itemTitle.slice(0, 180),
        extractedValue: val,
        sourceDocumentId: entry.sourceDocumentId,
        sourcePageNumber: entry.sourcePageNumber,
        evidenceSnippet: entry.evidenceSnippet,
        confidence: entry.confidence,
        extractionStatus: entry.extractionStatus,
        rawModelOutput: entry,
        dedupKey: `BRIDGES_STRUCTURES:${stableHash(sig)}`,
      });
    });
  }

  if (requested.has("PAVEMENT_DESIGN") && parsed.PAVEMENT_DESIGN) {
    parsed.PAVEMENT_DESIGN.layers.forEach((entry, index) => {
      const val = entry.extractedValue;
      const itemTitle = val
        ? [val.pavementLayer, val.material, val.layerThickness]
            .filter(Boolean)
            .join(" · ") || `Pavement Layer #${index + 1}`
        : `Pavement Layer #${index + 1}`;
      const sig = val
        ? `${val.pavementLayer ?? ""}|${val.material ?? ""}|${val.layerThickness ?? ""}|${entry.sourcePageNumber ?? ""}`
        : `not-found-${index}`;

      candidates.push({
        category: "PAVEMENT_DESIGN",
        fieldKey: "pavement_layer",
        itemLabel: itemTitle.slice(0, 180),
        extractedValue: val,
        sourceDocumentId: entry.sourceDocumentId,
        sourcePageNumber: entry.sourcePageNumber,
        evidenceSnippet: entry.evidenceSnippet,
        confidence: entry.confidence,
        extractionStatus: entry.extractionStatus,
        rawModelOutput: entry,
        dedupKey: `PAVEMENT_DESIGN:${stableHash(sig)}`,
      });
    });
  }

  if (
    requested.has("GEOTECHNICAL_INFORMATION") &&
    parsed.GEOTECHNICAL_INFORMATION
  ) {
    parsed.GEOTECHNICAL_INFORMATION.records.forEach((entry, index) => {
      const val = entry.extractedValue;
      const itemTitle = val
        ? [val.boreholeInformation, val.soilType, val.cbr]
            .filter(Boolean)
            .join(" · ") || `Geotechnical Record #${index + 1}`
        : `Geotechnical Record #${index + 1}`;
      const sig = val
        ? `${val.boreholeInformation ?? ""}|${val.soilType ?? ""}|${val.soilInvestigationResults ?? ""}|${entry.sourcePageNumber ?? ""}`
        : `not-found-${index}`;

      candidates.push({
        category: "GEOTECHNICAL_INFORMATION",
        fieldKey: "geotech_record",
        itemLabel: itemTitle.slice(0, 180),
        extractedValue: val,
        sourceDocumentId: entry.sourceDocumentId,
        sourcePageNumber: entry.sourcePageNumber,
        evidenceSnippet: entry.evidenceSnippet,
        confidence: entry.confidence,
        extractionStatus: entry.extractionStatus,
        rawModelOutput: entry,
        dedupKey: `GEOTECHNICAL_INFORMATION:${stableHash(sig)}`,
      });
    });
  }

  if (requested.has("TECHNICAL_SCHEDULE") && parsed.TECHNICAL_SCHEDULE) {
    parsed.TECHNICAL_SCHEDULE.activities.forEach((entry, index) => {
      const val = entry.extractedValue;
      const itemTitle = val
        ? `${val.activity}${val.duration ? ` (${val.duration})` : ""}`
        : `Schedule Activity #${index + 1}`;
      const sig = val
        ? `${val.activity}|${val.duration ?? ""}|${val.milestones ?? ""}|${entry.sourcePageNumber ?? ""}`
        : `not-found-${index}`;

      candidates.push({
        category: "TECHNICAL_SCHEDULE",
        fieldKey: "schedule_activity",
        itemLabel: itemTitle.slice(0, 180),
        extractedValue: val,
        sourceDocumentId: entry.sourceDocumentId,
        sourcePageNumber: entry.sourcePageNumber,
        evidenceSnippet: entry.evidenceSnippet,
        confidence: entry.confidence,
        extractionStatus: entry.extractionStatus,
        rawModelOutput: entry,
        dedupKey: `TECHNICAL_SCHEDULE:${stableHash(sig)}`,
      });
    });
  }

  return candidates;
}
