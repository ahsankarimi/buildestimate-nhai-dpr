import { describe, expect, it } from "vitest";
import {
  buildExtractionUserPrompt,
  GeminiMalformedResponseError,
  parseGeminiJsonResponse,
} from "@/modules/extraction/gemini-client";
import { chunkExtractionResponseSchema } from "@/modules/extraction/schemas";

const BASE_META = {
  sourceDocumentId: "doc-1",
  sourcePageNumber: 1,
  evidenceSnippet: "NH-753B Sagbara - Netrang",
  confidence: 0.95,
  extractionStatus: "EXTRACTED" as const,
};

function makeScalar(extractedValue: string | number | null, overrides?: Record<string, unknown>) {
  return {
    extractedValue,
    ...BASE_META,
    ...(overrides ?? {}),
  };
}

describe("Module 3 Extraction Prompt & Schema Remediation", () => {
  it("aligns HIGHWAY_ALIGNMENT prompt instructions with stringListFieldSchema wrapper objects", () => {
    const prompt = buildExtractionUserPrompt({
      documentId: "doc-1",
      fileName: "main-report.pdf",
      documentClassification: "Main DPR Technical Report",
      categories: ["HIGHWAY_ALIGNMENT"],
      chunk: {
        chunkIndex: 0,
        pageStart: 1,
        pageEnd: 2,
        charCount: 100,
        segments: [{ pageNumber: 1, pageId: "p-1", text: "Test page" }],
        formattedPromptText: "--- PAGE 1 ---\nTest page",
      },
    });

    expect(prompt).toContain("alignmentSections: { extractedValue: string[] | null");
    expect(prompt).toContain("majorJunctions: { extractedValue: string[] | null");
    expect(prompt).toContain("never a raw array");

    const valid = chunkExtractionResponseSchema.safeParse({
      HIGHWAY_ALIGNMENT: {
        chainageStart: makeScalar("116+670"),
        chainageEnd: makeScalar("172+900"),
        existingRoadLength: makeScalar("56.355 km"),
        proposedRoadLength: makeScalar("56.230 km"),
        alignmentSections: {
          extractedValue: ["Dediapada greenfield bypass"],
          ...BASE_META,
        },
        majorJunctions: {
          extractedValue: ["Sagbara Chokdi"],
          ...BASE_META,
        },
        rightOfWay: makeScalar("30 m"),
      },
    });
    expect(valid.success).toBe(true);

    const rawArrayRejected = chunkExtractionResponseSchema.safeParse({
      HIGHWAY_ALIGNMENT: {
        chainageStart: makeScalar("116+670"),
        chainageEnd: makeScalar("172+900"),
        existingRoadLength: makeScalar("56.355 km"),
        proposedRoadLength: makeScalar("56.230 km"),
        alignmentSections: ["Dediapada greenfield bypass"],
        majorJunctions: ["Sagbara Chokdi"],
        rightOfWay: makeScalar("30 m"),
      },
    });
    expect(rawArrayRejected.success).toBe(false);
  });

  it("coerces unambiguous positive integer strings and rejects invalid/unsafe numeric values", () => {
    const valid = chunkExtractionResponseSchema.safeParse({
      BRIDGES_STRUCTURES: {
        structures: [
          {
            extractedValue: {
              bridgeIdentification: "Karjan River Bridge",
              chainage: "162+830",
              structureType: "Major Bridge",
              spanArrangement: "3 x 30m",
              totalLength: "90m",
              carriagewayWidth: "12m",
              numberOfSpans: "3",
              foundationType: "Pile",
              otherDimensions: null,
            },
            ...BASE_META,
            sourcePageNumber: "15",
          },
        ],
      },
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.BRIDGES_STRUCTURES?.structures[0].sourcePageNumber).toBe(15);
      expect(valid.data.BRIDGES_STRUCTURES?.structures[0].extractedValue?.numberOfSpans).toBe(3);
    }

    for (const badVal of ["3.5", "-2", "0", "three", "", "9007199254740993", "+3"]) {
      const badPage = chunkExtractionResponseSchema.safeParse({
        PROJECT_METADATA: {
          projectName: makeScalar("NH-753B", { sourcePageNumber: badVal }),
          nationalHighwayNumber: makeScalar("NH-753B"),
          state: makeScalar("Gujarat"),
          startingLocation: makeScalar("GJ/MH Border"),
          endingLocation: makeScalar("Netrang"),
          projectCorridorLength: makeScalar("56.23 km"),
          designSpeed: makeScalar("100 km/h"),
          numberOfLanes: makeScalar("4-Lane"),
          projectType: makeScalar("HAM"),
          estimatedProjectCost: makeScalar("1252.68 Cr"),
          packageInformation: makeScalar(null, { extractionStatus: "NOT_FOUND", sourcePageNumber: null, evidenceSnippet: null, confidence: 0 }),
        },
      });
      expect(badPage.success).toBe(false);
    }
  });

  it("normalizes supported flat key-value objects in pavement fields and rejects ambiguous/malformed objects", () => {
    const valid = chunkExtractionResponseSchema.safeParse({
      PAVEMENT_DESIGN: {
        layers: [
          {
            extractedValue: {
              pavementLayer: "BC",
              material: "VG-40",
              layerThickness: { value: 40, unit: "mm" },
              cbrValues: "10%",
              designParameters: { trafficMSA: 75, designCBR: "10%" },
            },
            ...BASE_META,
          },
        ],
      },
    });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.PAVEMENT_DESIGN?.layers[0].extractedValue?.layerThickness).toBe(
        "value: 40; unit: mm"
      );
      expect(valid.data.PAVEMENT_DESIGN?.layers[0].extractedValue?.designParameters).toBe(
        "trafficMSA: 75; designCBR: 10%"
      );
    }

    for (const badObj of [{}, { nested: { a: 1 } }, { empty: "" }, { arr: [1, 2] }, ["40mm"]]) {
      const bad = chunkExtractionResponseSchema.safeParse({
        PAVEMENT_DESIGN: {
          layers: [
            {
              extractedValue: {
                pavementLayer: "BC",
                material: "VG-40",
                layerThickness: badObj,
                cbrValues: "10%",
                designParameters: null,
              },
              ...BASE_META,
            },
          ],
        },
      });
      expect(bad.success).toBe(false);
    }
  });

  it("preserves NOT_FOUND null fields and throws GeminiMalformedResponseError on malformed responses", () => {
    const notFound = chunkExtractionResponseSchema.safeParse({
      HIGHWAY_ALIGNMENT: {
        chainageStart: makeScalar(null, {
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        }),
        chainageEnd: makeScalar(null, {
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        }),
        existingRoadLength: makeScalar(null, {
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        }),
        proposedRoadLength: makeScalar(null, {
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        }),
        alignmentSections: {
          extractedValue: null,
          sourceDocumentId: "doc-1",
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        },
        majorJunctions: {
          extractedValue: null,
          sourceDocumentId: "doc-1",
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        },
        rightOfWay: makeScalar(null, {
          sourcePageNumber: null,
          evidenceSnippet: null,
          confidence: 0,
          extractionStatus: "NOT_FOUND",
        }),
      },
    });
    expect(notFound.success).toBe(true);

    expect(() => parseGeminiJsonResponse("")).toThrow(GeminiMalformedResponseError);
    expect(() => parseGeminiJsonResponse("{not json")).toThrow(GeminiMalformedResponseError);
    expect(() =>
      parseGeminiJsonResponse(JSON.stringify({ HIGHWAY_ALIGNMENT: { alignmentSections: ["raw"] } }))
    ).toThrow(GeminiMalformedResponseError);
  });
});
