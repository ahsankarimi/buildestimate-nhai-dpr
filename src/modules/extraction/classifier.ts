import type { DocumentType, PageRecord } from "@/db/schema/documents";
import {
  EXTRACTION_CATEGORIES,
  type ExtractionCategory,
} from "@/db/schema/extraction";

export interface DocumentClassification {
  classificationLabel: string;
  recommendedCategories: ExtractionCategory[];
  rationale: string;
}

const DOC_TYPE_DEFAULT_CATEGORIES: Record<
  DocumentType,
  { label: string; categories: ExtractionCategory[] }
> = {
  MAIN_REPORT: {
    label: "Main DPR Technical Report",
    categories: [
      "PROJECT_METADATA",
      "HIGHWAY_ALIGNMENT",
      "BRIDGES_STRUCTURES",
      "PAVEMENT_DESIGN",
      "GEOTECHNICAL_INFORMATION",
      "TECHNICAL_SCHEDULE",
    ],
  },
  BOQ: {
    label: "Bill of Quantities (BOQ)",
    categories: ["PROJECT_METADATA", "BOQ_INFORMATION"],
  },
  COST_ESTIMATE: {
    label: "Cost Estimate & Abstract",
    categories: ["PROJECT_METADATA", "BOQ_INFORMATION"],
  },
  GAD: {
    label: "General Arrangement Drawing (GAD)",
    categories: ["PROJECT_METADATA", "BRIDGES_STRUCTURES", "HIGHWAY_ALIGNMENT"],
  },
  SCHEDULE: {
    label: "Technical & Construction Schedule",
    categories: ["PROJECT_METADATA", "TECHNICAL_SCHEDULE"],
  },
  ALIGNMENT_PLAN: {
    label: "Highway Alignment Plan",
    categories: ["PROJECT_METADATA", "HIGHWAY_ALIGNMENT"],
  },
  STRUCTURES: {
    label: "Bridge & Structure Drawings",
    categories: ["PROJECT_METADATA", "BRIDGES_STRUCTURES"],
  },
  GEOTECH: {
    label: "Geotechnical Investigation Report",
    categories: ["PROJECT_METADATA", "GEOTECHNICAL_INFORMATION"],
  },
  PAVEMENT_DESIGN: {
    label: "Pavement Design Report",
    categories: ["PROJECT_METADATA", "PAVEMENT_DESIGN"],
  },
  TRAFFIC_STUDY: {
    label: "Traffic Study Report",
    categories: ["PROJECT_METADATA", "HIGHWAY_ALIGNMENT", "PAVEMENT_DESIGN"],
  },
  DRAWINGS: {
    label: "Engineering Drawings",
    categories: ["PROJECT_METADATA", "HIGHWAY_ALIGNMENT", "BRIDGES_STRUCTURES"],
  },
  ANNEXURE: {
    label: "Supporting Annexure",
    categories: [...EXTRACTION_CATEGORIES],
  },
  OTHER: {
    label: "Supporting DPR Document",
    categories: [...EXTRACTION_CATEGORIES],
  },
};

export function classifyDocumentForExtraction(
  documentType: DocumentType,
  pages: Pick<PageRecord, "rawText" | "tablesJson">[]
): DocumentClassification {
  const base = DOC_TYPE_DEFAULT_CATEGORIES[documentType];
  const combinedSample = pages
    .slice(0, 12)
    .map((p) => `${p.rawText ?? ""} ${p.tablesJson ?? ""}`)
    .join(" ")
    .toLowerCase();

  const detected = new Set<ExtractionCategory>(base.categories);
  const signals: string[] = [`documentType=${documentType}`];

  if (/\b(boq|bill of quantities|morth|sor|unit rate|amount)\b/i.test(combinedSample)) {
    detected.add("BOQ_INFORMATION");
    signals.push("boq-terms");
  }
  if (/\b(chainage|right of way|row|junction|alignment)\b/i.test(combinedSample)) {
    detected.add("HIGHWAY_ALIGNMENT");
    signals.push("alignment-terms");
  }
  if (/\b(bridge|rob|rub|culvert|span|abutment|pier|pile foundation)\b/i.test(combinedSample)) {
    detected.add("BRIDGES_STRUCTURES");
    signals.push("structure-terms");
  }
  if (/\b(pavement|bituminous|gsb|wmm|dbm|msa|subgrade)\b/i.test(combinedSample)) {
    detected.add("PAVEMENT_DESIGN");
    signals.push("pavement-terms");
  }
  if (/\b(borehole|spt|soil|groundwater|cbr|liquid limit|plasticity)\b/i.test(combinedSample)) {
    detected.add("GEOTECHNICAL_INFORMATION");
    signals.push("geotech-terms");
  }
  if (/\b(milestone|duration|activity|wbs|construction period|schedule)\b/i.test(combinedSample)) {
    detected.add("TECHNICAL_SCHEDULE");
    signals.push("schedule-terms");
  }

  return {
    classificationLabel: base.label,
    recommendedCategories: EXTRACTION_CATEGORIES.filter((cat) =>
      detected.has(cat)
    ),
    rationale: `Classified from ${signals.join(", ")}.`,
  };
}
