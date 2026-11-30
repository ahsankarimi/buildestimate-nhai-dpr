import { describe, expect, it } from "vitest";
import {
  createProjectSchema,
  listProjectsQuerySchema,
} from "@/modules/projects/schemas";

describe("createProjectSchema", () => {
  it("validates and normalizes a valid NHAI DPR project payload", () => {
    const parsed = createProjectSchema.parse({
      projectCode: " nhai-nh44-2026-001 ",
      name: "4-Laning of Ambala – Kaithal Section",
      highwayNumber: "NH-44",
      state: "Haryana",
      corridorLengthKm: 48.5,
      projectType: "HAM",
      consultantName: "",
      estimatedCostCr: "",
    });

    expect(parsed.projectCode).toBe("NHAI-NH44-2026-001");
    expect(parsed.dprStage).toBe("DRAFT");
    expect(parsed.status).toBe("ACTIVE");
    expect(parsed.consultantName).toBeNull();
    expect(parsed.estimatedCostCr).toBeNull();
  });

  it("rejects invalid project codes and non-positive lengths", () => {
    const result = createProjectSchema.safeParse({
      projectCode: "bad code!",
      name: "AB",
      highwayNumber: "N",
      state: "X",
      corridorLengthKm: -5,
      projectType: "INVALID_MODE",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const fields = result.error.issues.map((issue) => issue.path.join("."));
      expect(fields).toContain("projectCode");
      expect(fields).toContain("name");
      expect(fields).toContain("highwayNumber");
      expect(fields).toContain("state");
      expect(fields).toContain("corridorLengthKm");
      expect(fields).toContain("projectType");
    }
  });
});

describe("listProjectsQuerySchema", () => {
  it("applies default pagination values", () => {
    const parsed = listProjectsQuerySchema.parse({});
    expect(parsed.limit).toBe(50);
    expect(parsed.offset).toBe(0);
    expect(parsed.search).toBeUndefined();
  });

  it("rejects out-of-bounds pagination", () => {
    expect(listProjectsQuerySchema.safeParse({ limit: 500 }).success).toBe(
      false
    );
    expect(listProjectsQuerySchema.safeParse({ offset: -1 }).success).toBe(
      false
    );
  });
});
