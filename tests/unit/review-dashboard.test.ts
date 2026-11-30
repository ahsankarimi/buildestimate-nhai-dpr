import { describe, expect, it } from "vitest";
import {
  createObservationBodySchema,
  listAuditLogsQuerySchema,
  listObservationsQuerySchema,
  reviewDashboardQuerySchema,
  updateObservationStatusBodySchema,
} from "@/modules/review-dashboard/route-helpers";
import { OBSERVATION_STATUS_TRANSITIONS } from "@/modules/review-dashboard/types";

describe("review-dashboard schemas & transition rules", () => {
  const uuid1 = "11111111-1111-4111-8111-111111111111";
  const uuid2 = "22222222-2222-4222-8222-222222222222";

  it("enforces bounded pagination (default 25, max 50) across query schemas", () => {
    expect(reviewDashboardQuerySchema.parse({})).toEqual({
      offset: 0,
      limit: 25,
    });
    expect(
      listObservationsQuerySchema.safeParse({ limit: 51 }).success
    ).toBe(false);
    expect(
      listAuditLogsQuerySchema.safeParse({ offset: -1 }).success
    ).toBe(false);
  });

  it("enforces mutual exclusivity of findingId and crossDocFindingId and strict bodies", () => {
    const both = createObservationBodySchema.safeParse({
      observationType: "TECHNICAL_QUERY",
      comment: "Check both",
      findingId: uuid1,
      crossDocFindingId: uuid2,
    });
    expect(both.success).toBe(false);

    const extra = updateObservationStatusBodySchema.safeParse({
      status: "IN_DISCUSSION",
      unexpected: true,
    });
    expect(extra.success).toBe(false);
  });

  it("defines exact allowed status transitions", () => {
    expect(OBSERVATION_STATUS_TRANSITIONS.OPEN).toEqual(["IN_DISCUSSION"]);
    expect(OBSERVATION_STATUS_TRANSITIONS.IN_DISCUSSION).toEqual(["CLOSED"]);
    expect(OBSERVATION_STATUS_TRANSITIONS.CLOSED).toEqual(["IN_DISCUSSION"]);
  });
});
