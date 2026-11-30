import { describe, expect, it } from "vitest";
import {
  extractHighwayCodes,
  extractStateNames,
  normalizeHighwayCode,
  normalizeStateName,
  resolveCrossDocIdentity,
  type ProjectIdentityInput,
} from "@/modules/cross-doc/identity-guard";
import type { CrossDocIdentitySignal } from "@/modules/cross-doc/types";

describe("cross-doc identity-guard", () => {
  it("normalizes highway codes and state names deterministically", () => {
    expect(normalizeHighwayCode("NH 753B")).toBe("NH-753B");
    expect(normalizeHighwayCode("nh-753 b")).toBe("NH-753B");
    expect(normalizeHighwayCode("NH44")).toBe("NH-44");
    expect(normalizeHighwayCode("unassigned")).toBeNull();

    expect(extractHighwayCodes("Stray template NH-20 / NH 154")).toEqual([
      "NH-20",
      "NH-154",
    ]);
    expect(normalizeStateName("  gujarat ")).toBe("Gujarat");
    expect(normalizeStateName("HARYANA")).toBe("Haryana");
    expect(extractStateNames("GJ/MH Border in Gujarat (not Haryana)")).toEqual([
      "Gujarat",
      "Haryana",
    ]);
  });

  it("blocks engineering comparisons on NH-44/Haryana vs NH-753B/Gujarat mismatch and isolates template & KMZ signals", () => {
    const project: ProjectIdentityInput = Object.freeze({
      id: "proj-1",
      projectCode: "NHAI-NH44-2026-V01",
      name: "Four Laning of NH-44",
      highwayNumber: "NH-44",
      state: "Haryana",
    });

    const signals: CrossDocIdentitySignal[] = [
      {
        sourceKind: "MANIFEST",
        sourceLabel: "Dataset Manifest",
        sourceRecordId: "manifest-1",
        candidateKey: "manifest:name",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B DPR Dataset",
        states: [],
        rawStateText: null,
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "Registered manifest metadata",
      },
      {
        sourceKind: "PPTX",
        sourceLabel: "PATSC PPT Slide 1 (Title 6)",
        sourceRecordId: "slide-1-title-6",
        candidateKey: "pptx:s1:title6",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "Consultant DPR presentation",
      },
      {
        sourceKind: "PPTX",
        sourceLabel: "PATSC PPT Slide 1 (Rectangle 3)",
        sourceRecordId: "slide-1-rect-3",
        candidateKey: "pptx:s1:rect3",
        highwayCodes: ["NH-20", "NH-154"],
        rawHighwayText: "NH-20 / NH-154",
        states: [],
        rawStateText: null,
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: true,
        lineageNote: "Suspected stray slide template artifact",
      },
      {
        sourceKind: "XLSX",
        sourceLabel: "Curve Reports HCR!B1",
        sourceRecordId: "xlsx-hcr-b1",
        candidateKey: "xlsx:hcr:b1",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "Four Laning of NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "Consultant DPR workbook",
      },
      {
        sourceKind: "KMZ",
        sourceLabel: "NH-753B Alignment R11.kmz",
        sourceRecordId: "kmz-1",
        candidateKey: "kmz:lookat",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B Alignment R11.kmz",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: true,
        isTemplateArtifactSuspect: false,
        lineageNote: "Corroborating spatial context only",
      },
    ];

    const resolution = resolveCrossDocIdentity(project, signals);

    expect(resolution.identityStatus).toBe("MISMATCH_BLOCKED");
    expect(resolution.engineeringComparisonBlocked).toBe(true);
    expect(resolution.resolvedHighwayCode).toBeNull();
    expect(resolution.artifactConsensusHighwayCode).toBe("NH-753B");
    expect(resolution.artifactConsensusState).toBe("Gujarat");
    expect(resolution.lineageClassification).toBe(
      "UNVERIFIED_CORROBORATION_UNKNOWN_LINEAGE"
    );
    expect(resolution.confirmedDbArtifactMismatches).toEqual([
      {
        field: "highway_number",
        projectValue: "NH-44",
        artifactValue: "NH-753B",
        sourceLabels: [
          "Dataset Manifest",
          "PATSC PPT Slide 1 (Title 6)",
          "Curve Reports HCR!B1",
        ],
        candidateKeys: ["manifest:name", "pptx:s1:title6", "xlsx:hcr:b1"],
      },
      {
        field: "state",
        projectValue: "Haryana",
        artifactValue: "Gujarat",
        sourceLabels: [
          "PATSC PPT Slide 1 (Title 6)",
          "Curve Reports HCR!B1",
        ],
        candidateKeys: ["pptx:s1:title6", "xlsx:hcr:b1"],
      },
    ]);
    expect(resolution.potentialTemplateArtifacts).toEqual([
      {
        detectedCode: "NH-20",
        rawText: "NH-20 / NH-154",
        sourceLabel: "PATSC PPT Slide 1 (Rectangle 3)",
        sourceRecordId: "slide-1-rect-3",
        candidateKey: "pptx:s1:rect3",
      },
      {
        detectedCode: "NH-154",
        rawText: "NH-20 / NH-154",
        sourceLabel: "PATSC PPT Slide 1 (Rectangle 3)",
        sourceRecordId: "slide-1-rect-3",
        candidateKey: "pptx:s1:rect3",
      },
    ]);
    expect(resolution.corroboratingGeographySignals).toHaveLength(1);
    // Project input remains untouched
    expect(project.highwayNumber).toBe("NH-44");
    expect(project.state).toBe("Haryana");
  });

  it("never lets KMZ geographic metadata independently prove highway identity", () => {
    const project: ProjectIdentityInput = {
      id: "proj-2",
      projectCode: "NHAI-NH753B-2026-V01",
      name: "NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
    };

    const kmzOnlySignals: CrossDocIdentitySignal[] = [
      {
        sourceKind: "KMZ",
        sourceLabel: "Alignment.kmz",
        sourceRecordId: "kmz-1",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: true,
        isTemplateArtifactSuspect: false,
        lineageNote: "Spatial context only",
      },
    ];

    const resolution = resolveCrossDocIdentity(project, kmzOnlySignals);

    expect(resolution.identityStatus).toBe("UNRESOLVED");
    expect(resolution.engineeringComparisonBlocked).toBe(true);
    expect(resolution.resolvedHighwayCode).toBeNull();
    expect(resolution.corroboratingGeographySignals).toHaveLength(1);
  });

  it("marks UNRESOLVED when non-template primary artifacts disagree on highway code", () => {
    const project: ProjectIdentityInput = {
      id: "proj-3",
      projectCode: "P3",
      name: "NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
    };

    const conflictingSignals: CrossDocIdentitySignal[] = [
      {
        sourceKind: "PPTX",
        sourceLabel: "PPTX Slide 1",
        sourceRecordId: "s1",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "PPTX",
      },
      {
        sourceKind: "XLSX",
        sourceLabel: "XLSX HCR",
        sourceRecordId: "x1",
        highwayCodes: ["NH-58"],
        rawHighwayText: "NH-58",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "XLSX",
      },
    ];

    const resolution = resolveCrossDocIdentity(project, conflictingSignals);
    expect(resolution.identityStatus).toBe("UNRESOLVED");
    expect(resolution.engineeringComparisonBlocked).toBe(true);
    expect(resolution.resolvedHighwayCode).toBeNull();
  });

  it("returns MATCHED when project and primary artifacts agree, while preserving unknown-lineage classification", () => {
    const project: ProjectIdentityInput = {
      id: "proj-4",
      projectCode: "NHAI-NH753B-2026-V01",
      name: "NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
    };

    const matchingSignals: CrossDocIdentitySignal[] = [
      {
        sourceKind: "PPTX",
        sourceLabel: "PPTX Slide 1",
        sourceRecordId: "s1",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "Consultant DPR package",
      },
    ];

    const resolution = resolveCrossDocIdentity(project, matchingSignals);
    expect(resolution.identityStatus).toBe("MATCHED");
    expect(resolution.engineeringComparisonBlocked).toBe(false);
    expect(resolution.resolvedHighwayCode).toBe("NH-753B");
    expect(resolution.lineageClassification).toBe(
      "UNVERIFIED_CORROBORATION_UNKNOWN_LINEAGE"
    );
    expect(resolution.confirmedDbArtifactMismatches).toEqual([]);
  });
});

