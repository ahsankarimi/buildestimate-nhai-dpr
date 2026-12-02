import { describe, expect, it } from "vitest";
import { resolveCrossDocIdentity } from "@/modules/cross-doc/identity-guard";
import {
  AUTHORITATIVE_BOQ_MAPPINGS,
  evaluateCrossDocRules,
} from "@/modules/cross-doc/rules";
import type {
  CrossDocEvidenceCandidate,
  CrossDocSheetCoverage,
} from "@/modules/cross-doc/types";
import type { KmzAdapterResult } from "@/modules/cross-doc/adapters/kmz-adapter";
import type { ManifestAdapterResult } from "@/modules/cross-doc/adapters/manifest-adapter";
import type { PptxAdapterResult } from "@/modules/cross-doc/adapters/pptx-adapter";
import type { XlsxAdapterResult } from "@/modules/cross-doc/adapters/xlsx-adapter";

const VERIFIED_23_AMOUNTS: Array<{
  row: number;
  rs: number;
  pptxCr: string;
}> = [
  { row: 4, rs: 2_356_525_539, pptxCr: "235.65" },
  { row: 5, rs: 672_853_317, pptxCr: "67.29" },
  { row: 6, rs: 316_282_902, pptxCr: "31.63" },
  { row: 7, rs: 299_212_688, pptxCr: "29.92" },
  { row: 8, rs: 112_043_522.7, pptxCr: "11.20" },
  { row: 9, rs: 1_093_303_073.5, pptxCr: "109.33" },
  { row: 10, rs: 667_749_148.1, pptxCr: "66.77" },
  { row: 11, rs: 542_201_717, pptxCr: "54.22" },
  { row: 12, rs: 512_699_582.1, pptxCr: "51.27" },
  { row: 13, rs: 320_262_318.1, pptxCr: "32.03" },
  { row: 14, rs: 110_242_997, pptxCr: "11.02" },
  { row: 15, rs: 12_723_848, pptxCr: "1.27" },
  { row: 16, rs: 628_596_798, pptxCr: "62.86" },
  { row: 17, rs: 27_847_783, pptxCr: "2.78" },
  { row: 18, rs: 69_239_694, pptxCr: "6.92" },
  { row: 19, rs: 150_000_000, pptxCr: "15.00" },
  { row: 20, rs: 9_010_982, pptxCr: "0.90" },
  { row: 21, rs: 7_900_795_909.5, pptxCr: "790.08" },
  { row: 27, rs: 79_007_959.1, pptxCr: "7.90" },
  { row: 28, rs: 423_728_813.6, pptxCr: "42.37" },
  { row: 29, rs: 8_403_532_682.2, pptxCr: "840.35" },
  { row: 31, rs: 9_916_168_565, pptxCr: "991.62" },
  { row: 45, rs: 12_525_810_372.6, pptxCr: "1252.58" },
];

describe("cross-doc deterministic rules", () => {
  it("contains exactly 23 authoritative BOQ mappings (17 sub-estimates + 6 totals/subtotals)", () => {
    expect(AUTHORITATIVE_BOQ_MAPPINGS).toHaveLength(23);
    expect(
      AUTHORITATIVE_BOQ_MAPPINGS.filter((m) => m.kind === "SUB_ESTIMATE")
    ).toHaveLength(17);
    expect(
      AUTHORITATIVE_BOQ_MAPPINGS.filter((m) => m.kind === "SUBTOTAL_OR_TOTAL")
    ).toHaveLength(6);
  });

  it("evaluates all 6 rules, all 23 BOQ mappings, identity blocking, PARTIAL coverage, and never issues engineering PASS", () => {
    const now = "2026-11-30T10:00:00.000Z";
    const project = {
      id: "proj-1",
      projectCode: "NHAI-NH44-2026-V01",
      name: "NH-44",
      highwayNumber: "NH-44",
      state: "Haryana",
      corridorLengthKm: 42.5,
      projectType: "HAM" as const,
      dprStage: "IN_REVIEW" as const,
      consultantName: null,
      estimatedCostCr: null,
      status: "ACTIVE" as const,
      createdAt: now,
      updatedAt: now,
    };

    const manifest: ManifestAdapterResult = {
      project,
      evidence: [
        {
          candidateKey: "project:proj-1:highway_number",
          sourceKind: "PROJECT_RECORD",
          sourceRecordId: "proj-1",
          sourceRevision: now,
          sourceLocation: {
            sourceType: "PROJECT_RECORD",
            table: "projects",
            recordId: "proj-1",
          },
          domainCategory: "PROJECT_METADATA",
          scopeKey: "highway_number",
          originalValue: "NH-44",
          normalizedValue: "NH-44",
          normalizedUnit: null,
          extractionStatus: "EXTRACTED",
          provenanceHash: "h1",
        },
        {
          candidateKey: "pdf_missing:mf-plan",
          sourceKind: "PDF_MISSING",
          sourceRecordId: "mf-plan",
          sourceRevision: now,
          sourceLocation: {
            sourceType: "PDF_MISSING",
            table: "dataset_manifest_files",
            recordId: "mf-plan",
            fileName: "NH 753B - Plan & Profile.pdf",
            note: "exceeds 50 MB default upload cap",
          },
          domainCategory: "PROJECT_METADATA",
          scopeKey: "pdf_missing",
          originalValue: "NH 753B - Plan & Profile.pdf",
          normalizedValue: "EXCEEDS_50MB_UPLOAD_CAP",
          normalizedUnit: "bytes",
          extractionStatus: "MISSING",
          provenanceHash: "h2",
        },
      ],
      identitySignals: [
        {
          sourceKind: "MANIFEST",
          sourceLabel: "Dataset Manifest",
          sourceRecordId: "man-1",
          candidateKey: "manifest:1",
          highwayCodes: ["NH-753B"],
          rawHighwayText: "NH-753B",
          states: ["Gujarat"],
          rawStateText: "Gujarat",
          isCorroboratingGeographyOnly: false,
          isTemplateArtifactSuspect: false,
          lineageNote: "Manifest",
        },
      ],
      pdfStats: {
        totalPdfManifestEntries: 11,
        parsedPdfCount: 0,
        missingPdfCount: 11,
      },
    };

    const xlsx: XlsxAdapterResult = {
      evidence: [],
      identitySignals: [],
      sheetCoverages: [
        {
          worksheetId: "ws-hcr",
          workbookId: "wb-1",
          fileName: "Curve Reports NH-753B.xlsx",
          sheetName: "HCR ",
          totalRows: 1_047_800,
          scannedRows: 2000,
          omittedRows: 1_045_800,
          coverageStatus: "PARTIAL",
        },
      ],
      totalFormulaErrorCells: 1373,
      hiddenSheetCount: 50,
      recapHamRows: VERIFIED_23_AMOUNTS.map((item) => ({
        rowNumber: item.row,
        description: `Row ${item.row}`,
        amountRs: item.rs,
        amountCr: item.rs / 10_000_000,
        candidateKey: `xlsx:recap_ham:row:${item.row}`,
      })),
      hcrChainage: {
        startStationRaw: "116+670.00m",
        startStationMeters: 116_670,
        endStationObservedRaw: "172+898.01m",
        endStationObservedMeters: 172_898.01,
        observedLastGeometryRow: 347,
        coverageStatus: "PARTIAL",
        laneCount: 4,
      },
    };

    const pptx: PptxAdapterResult = {
      evidence: [],
      identitySignals: [
        {
          sourceKind: "PPTX",
          sourceLabel: "PATSC PPT Slide 1 (Rectangle 3)",
          sourceRecordId: "rect-3",
          candidateKey: "pptx:rect3",
          highwayCodes: ["NH-20", "NH-154"],
          rawHighwayText: "NH-20 / NH-154",
          states: [],
          rawStateText: null,
          isCorroboratingGeographyOnly: false,
          isTemplateArtifactSuspect: true,
          lineageNote: "Template suspect",
        },
      ],
      corridorLengthsKm: [
        {
          slideNumber: 3,
          tableIndex: 0,
          rowIndex: 1,
          label: "GJ/MH Border to Netrang",
          lengthKm: 56.23,
          candidateKey: "pptx:s3:r1",
        },
      ],
      slideChainageRange: {
        rawText: "Ch. 116+670 to 172+900",
        startMeters: 116_670,
        endMeters: 172_900,
        candidateKey: "pptx:s1:ch",
      },
      boqTableRows: AUTHORITATIVE_BOQ_MAPPINGS.map((m, idx) => ({
        slideNumber: m.pptxSlideNumber,
        tableIndex: m.pptxTableIndex,
        rowIndex: m.pptxRowIndex,
        cells: [m.pptxLabel, VERIFIED_23_AMOUNTS[idx].pptxCr],
        candidateKey: `pptx:boq:${m.mappingId}`,
      })),
      structureRowCount: 12,
    };

    const kmz: KmzAdapterResult = {
      evidence: [],
      identitySignals: [],
      totalZeroOriginTuples: 564,
      hasRawRangeInf: true,
      boundingBox: {
        minLon: 73.1,
        maxLon: 73.7,
        minLat: 21.4,
        maxLat: 21.8,
      },
    };

    const identityResolution = resolveCrossDocIdentity(
      project,
      [...manifest.identitySignals, ...pptx.identitySignals]
    );
    expect(identityResolution.identityStatus).toBe("MISMATCH_BLOCKED");

    const findings = evaluateCrossDocRules({
      identityResolution,
      manifest,
      xlsx,
      pptx,
      kmz,
    });

    const boqFindings = findings.filter((f) => f.ruleCode === "XDOC-BOQ-001");
    expect(boqFindings).toHaveLength(23);
    // All 23 verified HAM rows align within 0.5% tolerance, yet remain NEEDS_REVIEW (never PASS)
    for (const bf of boqFindings) {
      expect(bf.classification).toBe("UNVERIFIED_ENGINEERING_RULE");
      expect(bf.verificationStatus).toBe("NEEDS_REVIEW");
      expect(bf.toleranceApplied).toContain("NOT an engineering standard");
    }

    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-META-001" &&
          f.classification === "CONFIRMED_DISCREPANCY" &&
          f.severity === "CRITICAL"
      )
    ).toBe(true);
    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-META-001" &&
          f.classification === "POTENTIAL_DISCREPANCY"
      )
    ).toBe(true);
    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-META-002" &&
          f.classification === "MISSING_EVIDENCE"
      )
    ).toBe(true);
    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-QUAL-001" &&
          f.verificationStatus === "NEEDS_REVIEW"
      )
    ).toBe(true);
    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-CH-001" &&
          f.dedupKey === "XDOC-CH-001:identity_blocked"
      )
    ).toBe(true);
    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-CH-001" &&
          f.dedupKey === "XDOC-CH-001:dpr_span_partial" &&
          f.verificationStatus === "NEEDS_REVIEW"
      )
    ).toBe(true);
    expect(
      findings.some(
        (f) =>
          f.ruleCode === "XDOC-STR-001" &&
          f.classification === "MISSING_EVIDENCE"
      )
    ).toBe(true);
    // No finding ever gets VERIFIED engineering PASS
    expect(
      findings.some(
        (f) =>
          f.severityDomain === "ENGINEERING_COMPARISON" &&
          f.verificationStatus === "VERIFIED"
      )
    ).toBe(false);
  });

  it("flags CONFIRMED_DISCREPANCY when a mapped BOQ row exceeds 0.5% tolerance", () => {
    const now = "2026-11-30T10:00:00.000Z";
    const project = {
      id: "proj-2",
      projectCode: "P2",
      name: "NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 56.23,
      projectType: "HAM" as const,
      dprStage: "IN_REVIEW" as const,
      consultantName: null,
      estimatedCostCr: null,
      status: "ACTIVE" as const,
      createdAt: now,
      updatedAt: now,
    };
    const identityResolution = resolveCrossDocIdentity(project, [
      {
        sourceKind: "PPTX",
        sourceLabel: "PPTX",
        sourceRecordId: "s1",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "PPTX",
      },
    ]);

    const findings = evaluateCrossDocRules({
      identityResolution,
      manifest: {
        project,
        evidence: [],
        identitySignals: [],
        pdfStats: {
          totalPdfManifestEntries: 0,
          parsedPdfCount: 0,
          missingPdfCount: 0,
        },
      },
      xlsx: {
        evidence: [],
        identitySignals: [],
        sheetCoverages: [],
        totalFormulaErrorCells: 0,
        hiddenSheetCount: 0,
        recapHamRows: [
          {
            rowNumber: 4,
            description: "Sub Estimate 1",
            amountRs: 2_356_525_539,
            amountCr: 235.6525539,
            candidateKey: "xlsx:4",
          },
        ],
        hcrChainage: {
          startStationRaw: null,
          startStationMeters: null,
          endStationObservedRaw: null,
          endStationObservedMeters: null,
          observedLastGeometryRow: null,
          coverageStatus: null,
          laneCount: null,
        },
      },
      pptx: {
        evidence: [],
        identitySignals: [],
        corridorLengthsKm: [],
        slideChainageRange: {
          rawText: null,
          startMeters: null,
          endMeters: null,
          candidateKey: null,
        },
        boqTableRows: [
          {
            slideNumber: 25,
            tableIndex: 0,
            rowIndex: 1,
            cells: ["Road Work", "250.00"],
            candidateKey: "pptx:4",
          },
        ],
        structureRowCount: 0,
      },
      kmz: {
        evidence: [],
        identitySignals: [],
        totalZeroOriginTuples: 0,
        hasRawRangeInf: false,
        boundingBox: {
          minLon: null,
          maxLon: null,
          minLat: null,
          maxLat: null,
        },
      },
    });

    const sub1 = findings.find((f) => f.dedupKey === "XDOC-BOQ-001:boq-sub-1");
    expect(sub1?.classification).toBe("CONFIRMED_DISCREPANCY");
    expect(sub1?.severity).toBe("HIGH");
  });

  it("does not emit false XDOC-STR-001 when Schedule B/C/D are parsed, detects genuinely missing schedules, and links partial-scan/HCR evidence", () => {
    const project = {
      id: "p1",
      projectCode: "NHAI-753B",
      name: "NH-753B",
      highwayNumber: "NH-753B",
      state: "Gujarat",
      corridorLengthKm: 56.23,
      projectType: "HAM" as const,
      dprStage: "IN_REVIEW" as const,
      consultantName: null,
      estimatedCostCr: null,
      status: "ACTIVE" as const,
      createdAt: "2026-11-30T00:00:00Z",
      updatedAt: "2026-11-30T00:00:00Z",
    };
    const identityResolution = resolveCrossDocIdentity(project, [
      {
        sourceKind: "PPTX",
        sourceLabel: "PPTX",
        sourceRecordId: "s1",
        highwayCodes: ["NH-753B"],
        rawHighwayText: "NH-753B",
        states: ["Gujarat"],
        rawStateText: "Gujarat",
        isCorroboratingGeographyOnly: false,
        isTemplateArtifactSuspect: false,
        lineageNote: "PPTX",
      },
    ]);
    const baseInput = {
      identityResolution,
      manifest: {
        project,
        evidence: [] as CrossDocEvidenceCandidate[],
        identitySignals: [],
        pdfStats: {
          totalPdfManifestEntries: 4,
          parsedPdfCount: 3,
          missingPdfCount: 1,
        },
        parsedPdfFileNames: [
          "Schedule B (NH-753B).pdf",
          "Schedule C (NH-753B).pdf",
          "Schedule D (NH-753B).pdf",
        ],
      },
      xlsx: {
        evidence: [] as CrossDocEvidenceCandidate[],
        identitySignals: [],
        sheetCoverages: [] as CrossDocSheetCoverage[],
        totalFormulaErrorCells: 0,
        hiddenSheetCount: 0,
        recapHamRows: [],
        hcrChainage: {
          startStationRaw: null as string | null,
          startStationMeters: null as number | null,
          endStationObservedRaw: null as string | null,
          endStationObservedMeters: null as number | null,
          observedLastGeometryRow: null as number | null,
          coverageStatus: null as "PARTIAL" | "COMPLETE" | null,
          laneCount: null as number | null,
        },
      },
      pptx: {
        evidence: [],
        identitySignals: [],
        corridorLengthsKm: [],
        slideChainageRange: {
          rawText: null,
          startMeters: null,
          endMeters: null,
          candidateKey: null,
        },
        boqTableRows: [],
        structureRowCount: 5,
      },
      kmz: {
        evidence: [],
        identitySignals: [],
        totalZeroOriginTuples: 0,
        hasRawRangeInf: false,
        boundingBox: {
          minLon: null,
          maxLon: null,
          minLat: null,
          maxLat: null,
        },
      },
    };
    baseInput.manifest.evidence.push({
      candidateKey: "pdf_missing:drawing-1",
      sourceKind: "PDF_MISSING",
      sourceRecordId: "mf-draw-1",
      sourceRevision: "2026-11-30T00:00:00Z",
      sourceLocation: {
        sourceType: "PDF_MISSING",
        table: "dataset_manifest_files",
        recordId: "mf-draw-1",
        fileName: "NH 753B - Plan & Profile.pdf",
      },
      domainCategory: "PROJECT_METADATA",
      scopeKey: "pdf_missing",
      originalValue: "NH 753B - Plan & Profile.pdf",
      normalizedValue: "EXCEEDS_50MB_UPLOAD_CAP",
      normalizedUnit: "bytes",
      extractionStatus: "MISSING",
      provenanceHash: "h-draw-1",
    });
    baseInput.pptx.structureRowCount = 5;
    baseInput.xlsx.sheetCoverages.push({
      worksheetId: "ws-hcr",
      workbookId: "wb-1",
      fileName: "Curve.xlsx",
      sheetName: "HCR ",
      totalRows: 5000,
      scannedRows: 2000,
      omittedRows: 3000,
      coverageStatus: "PARTIAL",
    });
    baseInput.xlsx.evidence.push(
      {
        candidateKey: "xlsx:ws-hcr:partial_coverage",
        sourceKind: "XLSX",
        sourceRecordId: "ws-hcr",
        sourceRevision: "2026-11-30T00:00:00Z",
        sourceLocation: {
          sourceType: "XLSX",
          table: "xlsx_worksheets",
          recordId: "ws-hcr",
          sheetName: "HCR ",
        },
        domainCategory: "SOURCE_QUALITY",
        scopeKey: "xlsx_sheet_partial_coverage",
        originalValue: "HCR : 2000/5000 rows",
        normalizedValue: "2000",
        normalizedUnit: "rows",
        extractionStatus: "PARTIAL",
        provenanceHash: "h-cov-1",
      },
      {
        candidateKey: "xlsx:ws-hcr:observed_end_station",
        sourceKind: "XLSX",
        sourceRecordId: "ws-hcr",
        sourceRevision: "2026-11-30T00:00:00Z",
        sourceLocation: {
          sourceType: "XLSX",
          table: "xlsx_sheet_rows",
          recordId: "ws-hcr",
          sheetName: "HCR ",
          rowNumber: 2000,
        },
        domainCategory: "ALIGNMENT_CHAINAGE",
        scopeKey: "xlsx_hcr_observed_end_station",
        originalValue: "172+898.01",
        normalizedValue: "172898.01",
        normalizedUnit: "m",
        extractionStatus: "PARTIAL",
        provenanceHash: "h-end-1",
      }
    );
    baseInput.xlsx.hcrChainage = {
      startStationRaw: "116+670.00",
      startStationMeters: 116670,
      endStationObservedRaw: "172+898.01",
      endStationObservedMeters: 172898.01,
      observedLastGeometryRow: 2000,
      coverageStatus: "PARTIAL",
      laneCount: 4,
    };

    const findingsAllSchedules = evaluateCrossDocRules(baseInput);
    expect(findingsAllSchedules.some((f) => f.ruleCode === "XDOC-STR-001")).toBe(false);
    expect(findingsAllSchedules.some((f) => f.ruleCode === "XDOC-META-002")).toBe(true);

    const partialQual = findingsAllSchedules.find(
      (f) => f.dedupKey === "XDOC-QUAL-001:partial:ws-hcr"
    );
    expect(partialQual?.evidenceLinks).toEqual([
      { candidateKey: "xlsx:ws-hcr:partial_coverage", role: "PRIMARY" },
    ]);

    const chFinding = findingsAllSchedules.find(
      (f) => f.dedupKey === "XDOC-CH-001:dpr_span_partial"
    );
    expect(chFinding?.evidenceLinks).toContainEqual({
      candidateKey: "xlsx:ws-hcr:observed_end_station",
      role: "COUNTERPART",
    });

    baseInput.manifest.parsedPdfFileNames = [
      "Schedule B (NH-753B).pdf",
      "Schedule D (NH-753B).pdf",
    ];
    const findingsMissingC = evaluateCrossDocRules(baseInput);
    const strFinding = findingsMissingC.find((f) => f.ruleCode === "XDOC-STR-001");
    expect(strFinding).toBeDefined();
    expect(strFinding?.title).toContain("Schedule C");
    expect(strFinding?.title).not.toContain("Schedule B");
  });
});
