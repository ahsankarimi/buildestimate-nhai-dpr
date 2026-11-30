import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReviewDashboardClient } from "@/app/projects/[projectId]/review/ReviewDashboardClient";
import type { ReviewDashboardOverviewResult } from "@/modules/review-dashboard/types";

describe("Module 6 Step 4 — Review Dashboard UI & Navigation", () => {
  const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const now = "2026-11-30T10:00:00.000Z";

  const baseProject = {
    id: projectId,
    projectCode: "NHAI-NH44-2026-V01",
    name: "Four Laning of NH-44",
    highwayNumber: "NH-44",
    state: "Haryana",
    corridorLengthKm: 42.5,
  };

  const baseValidationSummary = {
    totalFindings: 0,
    passedCount: 0,
    warningCount: 0,
    failedCount: 0,
    needsReviewCount: 0,
    unverifiedCount: 0,
    byCategory: { BOQ: 0, QUANTITY: 0, SCHEDULE: 0, RULE_CHECK: 0 },
    bySeverity: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFO: 0 },
  };

  it("renders 0000–0007 migration-unavailable state, empty counts, no-auth banner, and non-compliance disclaimer", () => {
    const overview: ReviewDashboardOverviewResult = {
      project: baseProject,
      localDemoNotice:
        "Local Demo Review Context (No Auth / RBAC): Not production-secure multi-user access; actions are recorded under unauthenticated-local-demo.",
      crossDocAvailability: {
        available: false,
        reason: "MIGRATION_0008_NOT_APPLIED",
        message:
          "Cross-document tables are unavailable because migration 0008 has not been applied.",
      },
      crossDocObservationLinkAvailability: {
        available: false,
        reason: "MIGRATION_0008_NOT_APPLIED",
        message:
          "Cross-document observation linking is unavailable because migration 0008 has not been applied.",
      },
      crossDoc: null,
      validationSummary: baseValidationSummary,
      observationCounts: { open: 0, inDiscussion: 0, closed: 0, total: 0 },
      auditLogCount: 0,
    };

    const markup = renderToStaticMarkup(
      createElement(ReviewDashboardClient, {
        initialOverview: overview,
        initialObservations: {
          observations: [],
          crossDocObservationLinkAvailability:
            overview.crossDocObservationLinkAvailability,
          pagination: { offset: 0, limit: 25, total: 0 },
        },
        initialAuditLogs: {
          auditLogs: [],
          pagination: { offset: 0, limit: 25, total: 0 },
        },
        initialValidationFindings: [],
      })
    );

    expect(markup).toContain("CROSS-DOC UNAVAILABLE (MIGRATION_0008_NOT_APPLIED)");
    expect(markup).toContain("Unavailable (0008 Missing)");
    expect(markup).toContain("unauthenticated-local-demo");
    expect(markup).toContain("does not claim full NHAI/IRC/MoRTH/BIS compliance");
    expect(markup).toContain("Observations (0)");
    expect(markup).toContain("Audit Logs (0)");
  });

  it("renders 0000–0008 linking-unavailable notice and API error banner when initialError is set", () => {
    const overview: ReviewDashboardOverviewResult = {
      project: baseProject,
      localDemoNotice:
        "Local Demo Review Context (No Auth / RBAC): Not production-secure multi-user access; actions are recorded under unauthenticated-local-demo.",
      crossDocAvailability: {
        available: true,
        reason: "AVAILABLE",
        message: "Available",
      },
      crossDocObservationLinkAvailability: {
        available: false,
        reason: "MIGRATION_0009_NOT_APPLIED",
        message:
          "Cross-document observation linking is unavailable because migration 0009 has not been applied.",
      },
      crossDoc: {
        job: null,
        coverageSummary: null,
        findings: [],
        pagination: { offset: 0, limit: 25, total: 0 },
      },
      validationSummary: baseValidationSummary,
      observationCounts: { open: 2, inDiscussion: 1, closed: 0, total: 3 },
      auditLogCount: 4,
    };

    const markup = renderToStaticMarkup(
      createElement(ReviewDashboardClient, {
        initialOverview: overview,
        initialObservations: {
          observations: [
            {
              id: "obs-1",
              projectId,
              findingId: null,
              crossDocFindingId: null,
              documentId: null,
              pageId: null,
              authorName: "unauthenticated-local-demo",
              authorRole: "engineer",
              observationType: "DATA_GAP",
              status: "OPEN",
              comment: "Missing PDFs",
              createdAt: now,
              updatedAt: now,
            },
          ],
          crossDocObservationLinkAvailability:
            overview.crossDocObservationLinkAvailability,
          pagination: { offset: 0, limit: 25, total: 1 },
        },
        initialAuditLogs: {
          auditLogs: [
            {
              id: "log-1",
              projectId,
              entityType: "observation",
              entityId: "obs-1",
              action: "OBSERVATION_CREATED",
              actor: "engineer",
              metadataJson: JSON.stringify({ unauthenticatedDemoContext: true }),
              createdAt: now,
            },
          ],
          pagination: { offset: 0, limit: 25, total: 1 },
        },
        initialValidationFindings: [],
        initialError: "Simulated API validation error",
      })
    );

    expect(markup).toContain(
      "Cross-Document Observation Linking Unavailable (MIGRATION_0009_NOT_APPLIED)"
    );
    expect(markup).toContain("Simulated API validation error");
    expect(markup).toContain("Available (0008)");
    expect(markup).toContain("Observations (3)");
    expect(markup).toContain("Audit Logs (4)");
  });

  it("includes project-scoped Review & Observations navigation link in project workspace page", () => {
    const pageSource = readFileSync(
      path.resolve(process.cwd(), "src/app/projects/[projectId]/page.tsx"),
      "utf8"
    );
    expect(pageSource).toContain("/projects/${project.id}/review");
    expect(pageSource).toContain("Review &amp; Observations");
  });
});
