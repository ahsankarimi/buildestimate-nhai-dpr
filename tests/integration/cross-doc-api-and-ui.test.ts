import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  crossDocJobs,
  datasetManifests,
  projects,
} from "@/db/schema";

let activeTestConn: DatabaseConnection;

vi.mock("@/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db")>();
  return {
    ...actual,
    getDb: () => activeTestConn.db,
  };
});

import { GET as getFindingDetailRoute } from "@/app/api/projects/[projectId]/cross-doc/findings/[findingId]/route";
import { POST as postReviewRoute } from "@/app/api/projects/[projectId]/cross-doc/findings/[findingId]/review/route";
import { GET as getOverviewRoute } from "@/app/api/projects/[projectId]/cross-doc/route";
import { POST as postRunRoute } from "@/app/api/projects/[projectId]/cross-doc/run/route";
import { CrossDocExplorerClient } from "@/components/cross-doc/CrossDocExplorerClient";

describe("cross-doc API routes and UI states", () => {
  const nowStr = "2026-11-30T10:00:00.000Z";
  const projectA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const projectB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const manifestA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

  beforeEach(async () => {
    activeTestConn = createDatabaseConnection({ url: "file::memory:" });
    await runMigrations(activeTestConn);

    await activeTestConn.db.insert(projects).values([
      {
        id: projectA,
        projectCode: "NHAI-NH44-2026-V01",
        name: "Four Laning of NH-44",
        highwayNumber: "NH-44",
        state: "Haryana",
        corridorLengthKm: 42.5,
        projectType: "HAM",
        dprStage: "IN_REVIEW",
        status: "ACTIVE",
        createdAt: nowStr,
        updatedAt: nowStr,
      },
      {
        id: projectB,
        projectCode: "NHAI-OTHER-2026-V01",
        name: "Other Project",
        highwayNumber: "NH-99",
        state: "Maharashtra",
        corridorLengthKm: 10.0,
        projectType: "EPC",
        dprStage: "DRAFT",
        status: "ACTIVE",
        createdAt: nowStr,
        updatedAt: nowStr,
      },
    ]);

    await activeTestConn.db.insert(datasetManifests).values({
      id: manifestA,
      projectId: projectA,
      datasetName: "NH-753B DPR Dataset",
      datasetRoot: "data/nhai-nh753b",
      registrationStatus: "VERIFIED",
      totalFiles: 0,
      sourceFileCount: 0,
      inventoryFileCount: 0,
      totalBytes: 0,
      registeredAt: nowStr,
      lastScannedAt: nowStr,
      createdAt: nowStr,
      updatedAt: nowStr,
    });
  });

  afterEach(() => {
    activeTestConn.client.close();
  });

  it("rejects invalid UUIDs and strict body/query violations with 400", async () => {
    const badOverview = await getOverviewRoute(
      new NextRequest("http://localhost/api/projects/not-a-uuid/cross-doc"),
      { params: Promise.resolve({ projectId: "not-a-uuid" }) }
    );
    expect(badOverview.status).toBe(400);

    const badLimit = await getOverviewRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectA}/cross-doc?limit=99`
      ),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(badLimit.status).toBe(400);

    const badRunBody = await postRunRoute(
      new NextRequest(`http://localhost/api/projects/${projectA}/cross-doc/run`, {
        method: "POST",
        body: JSON.stringify({ force: false, extraField: true }),
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(badRunBody.status).toBe(400);

    const badFindingId = await getFindingDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectA}/cross-doc/findings/bad-id`
      ),
      { params: Promise.resolve({ projectId: projectA, findingId: "bad-id" }) }
    );
    expect(badFindingId.status).toBe(400);

    const badReviewAction = await postReviewRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectA}/cross-doc/findings/${projectA}/review`,
        {
          method: "POST",
          body: JSON.stringify({ action: "INVALID_ACTION" }),
        }
      ),
      { params: Promise.resolve({ projectId: projectA, findingId: projectA }) }
    );
    expect(badReviewAction.status).toBe(400);
  });

  it("runs audit, enforces cross-project IDOR 404, 409 active-job conflict, and untrusted reviewerIdentity handling", async () => {
    const runRes = await postRunRoute(
      new NextRequest(`http://localhost/api/projects/${projectA}/cross-doc/run`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(runRes.status).toBe(200);
    const runJson = await runRes.json();
    expect(runJson.identityStatus).toBe("MISMATCH_BLOCKED");

    const ovRes = await getOverviewRoute(
      new NextRequest(`http://localhost/api/projects/${projectA}/cross-doc`),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(ovRes.status).toBe(200);
    const ovJson = await ovRes.json();
    expect(ovJson.findings.length).toBeGreaterThan(0);

    const findingId = ovJson.findings[0].id as string;

    // Cross-project IDOR: Project B cannot read or review Project A's finding
    const idorGet = await getFindingDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectB}/cross-doc/findings/${findingId}`
      ),
      { params: Promise.resolve({ projectId: projectB, findingId }) }
    );
    expect(idorGet.status).toBe(404);

    const idorReview = await postReviewRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectB}/cross-doc/findings/${findingId}/review`,
        {
          method: "POST",
          body: JSON.stringify({ action: "ACKNOWLEDGED" }),
        }
      ),
      { params: Promise.resolve({ projectId: projectB, findingId }) }
    );
    expect(idorReview.status).toBe(404);

    // Legitimate review stores unauthenticated-local-demo regardless of spoofed reviewerIdentity
    const revRes = await postReviewRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectA}/cross-doc/findings/${findingId}/review`,
        {
          method: "POST",
          body: JSON.stringify({
            action: "ACKNOWLEDGED",
            comment: "Reviewed locally",
            reviewerIdentity: "spoofed-chief-engineer",
          }),
        }
      ),
      { params: Promise.resolve({ projectId: projectA, findingId }) }
    );
    expect(revRes.status).toBe(200);

    const detailRes = await getFindingDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectA}/cross-doc/findings/${findingId}`
      ),
      { params: Promise.resolve({ projectId: projectA, findingId }) }
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.reviews[0].reviewerIdentity).toBe(
      "unauthenticated-local-demo"
    );

    // Active live job returns 409 Conflict
    await activeTestConn.db.insert(crossDocJobs).values({
      id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      projectId: projectA,
      status: "RUNNING",
      identityStatus: "UNRESOLVED",
      inputSnapshotHash: "hash",
      ruleSetVersion: "1.0.0",
      leaseOwnerId: "live-worker",
      heartbeatAt: "2099-01-01T00:00:00.000Z",
      leaseExpiresAt: "2099-01-01T00:01:00.000Z",
      createdAt: nowStr,
      updatedAt: nowStr,
    });

    const conflictRes = await postRunRoute(
      new NextRequest(`http://localhost/api/projects/${projectA}/cross-doc/run`, {
        method: "POST",
        body: JSON.stringify({ force: true }),
      }),
      { params: Promise.resolve({ projectId: projectA }) }
    );
    expect(conflictRes.status).toBe(409);
  });

  it("renders CrossDocExplorerClient states with PARTIAL, MISSING_EVIDENCE, no-auth notice, and no misleading green PASS", () => {
    const emptyMarkup = renderToStaticMarkup(
      createElement(CrossDocExplorerClient, {
        project: {
          id: projectA,
          projectCode: "NHAI-NH44-2026-V01",
          name: "Four Laning of NH-44",
          highwayNumber: "NH-44",
          state: "Haryana",
          corridorLengthKm: 42.5,
        },
        initialJob: null,
        initialCoverageSummary: null,
        initialFindings: [],
        initialPagination: { offset: 0, limit: 25, total: 0 },
      })
    );
    expect(emptyMarkup).toContain("No completed cross-document audit job found yet.");
    expect(emptyMarkup).toContain("unauthenticated-local-demo");

    const activeMarkup = renderToStaticMarkup(
      createElement(CrossDocExplorerClient, {
        project: {
          id: projectA,
          projectCode: "NHAI-NH44-2026-V01",
          name: "Four Laning of NH-44",
          highwayNumber: "NH-44",
          state: "Haryana",
          corridorLengthKm: 42.5,
        },
        initialJob: {
          id: "job-1",
          projectId: projectA,
          status: "COMPLETED",
          identityStatus: "MISMATCH_BLOCKED",
          resolvedHighwayCode: null,
          inputSnapshotHash: "abc",
          ruleSetVersion: "1.0.0",
          leaseOwnerId: "w1",
          heartbeatAt: nowStr,
          leaseExpiresAt: nowStr,
          coverageSummaryJson: null,
          totalFindings: 1,
          confirmedCount: 1,
          potentialCount: 0,
          missingEvidenceCount: 11,
          uncertaintyCount: 1,
          errorMessage: null,
          archivedAt: null,
          startedAt: nowStr,
          completedAt: nowStr,
          createdAt: nowStr,
          updatedAt: nowStr,
        },
        initialCoverageSummary: {
          xlsxSheets: [
            {
              worksheetId: "ws-hcr",
              workbookId: "wb-1",
              fileName: "Curve.xlsx",
              sheetName: "HCR ",
              totalRows: 1047800,
              scannedRows: 2000,
              omittedRows: 1045800,
              coverageStatus: "PARTIAL",
            },
          ],
          pdfTotalCount: 11,
          pdfParsedCount: 0,
          pdfMissingCount: 11,
          evidenceItemCount: 25,
          evidenceItemCap: 2500,
          evidenceTruncated: false,
          kmzCorroboratingOnly: true,
        },
        initialFindings: [
          {
            id: "f-1",
            jobId: "job-1",
            projectId: projectA,
            ruleCode: "XDOC-META-001",
            ruleVersion: "1.0.0",
            domainCategory: "PROJECT_METADATA",
            severityDomain: "DATA_INTEGRITY",
            classification: "CONFIRMED_DISCREPANCY",
            severity: "CRITICAL",
            verificationStatus: "VERIFIED",
            title: "Project highway_number mismatch",
            explanation: "NH-44 vs NH-753B",
            expectedValue: "NH-753B",
            actualValue: "NH-44",
            differenceValue: "NH-44 != NH-753B",
            toleranceApplied: null,
            recommendedAction: "Reconcile",
            reviewerAction: "PENDING_REVIEW",
            reviewerComment: null,
            reviewedAt: null,
            dedupKey: "k1",
            createdAt: nowStr,
            updatedAt: nowStr,
          },
        ],
        initialPagination: { offset: 0, limit: 25, total: 1 },
      })
    );

    expect(activeMarkup).toContain("MISMATCH_BLOCKED");
    expect(activeMarkup).toContain("11 MISSING_EVIDENCE / 11 registered PDFs");
    expect(activeMarkup).toContain("1 PARTIAL worksheet(s)");
    expect(activeMarkup).toContain("Confirmed Discrepancy");
    expect(activeMarkup).not.toContain("Engineering Compliant");
  });
});
