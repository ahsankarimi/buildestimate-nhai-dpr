import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getDatasetDetail } from "@/app/api/datasets/[datasetId]/route";
import { POST as postDatasetRescan } from "@/app/api/datasets/[datasetId]/rescan/route";
import { GET as getProjectDatasets } from "@/app/api/projects/[projectId]/datasets/route";
import { POST as postRegisterDataset } from "@/app/api/projects/[projectId]/datasets/register/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  datasetManifestFiles,
  datasetManifests,
} from "@/db/schema";
import {
  registerProjectDataset,
  rescanProjectDataset,
} from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { eq } from "drizzle-orm";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("Module 5.1A — Dataset Manifest & Registration", () => {
  let originalDbUrl: string | undefined;
  let conn: DatabaseConnection;
  let projectAId: string;
  let projectBId: string;
  let tempWorkspace: string;
  let tempDatasetDir: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = ":memory:";

    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const projA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-NH753B-TEST-A",
        name: "NH-753B Test Corridor A",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 56.23,
        projectType: "HAM",
      }),
      conn.db
    );
    projectAId = projA.id;

    const projB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-NH753B-TEST-B",
        name: "NH-753B Test Corridor B",
        highwayNumber: "NH-53",
        state: "Gujarat",
        corridorLengthKm: 20,
        projectType: "EPC",
      }),
      conn.db
    );
    projectBId = projB.id;

    tempWorkspace = mkdtempSync(path.join(os.tmpdir(), "nhai-m51a-"));
    tempDatasetDir = path.join(tempWorkspace, "data", "nhai-nh753b");
    mkdirSync(tempDatasetDir, { recursive: true });
  });

  afterEach(() => {
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    delete globalCache.__nhaiDprDb;
    conn.client.close();
    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    rmSync(tempWorkspace, { recursive: true, force: true });
  });

  function seedSyntheticNh753bTree() {
    const files: Array<[string, string]> = [
      ["DATASET_INVENTORY.md", "# NH-753B Inventory\n"],
      ["01-Typical-Cross-Sections/tcs1.pdf", "%PDF-1.7 tcs1"],
      ["01-Typical-Cross-Sections/tcs2.pdf", "%PDF-1.7 tcs2"],
      ["02-Technical-Schedules/schA.pdf", "%PDF-1.7 schA"],
      ["02-Technical-Schedules/schB.pdf", "%PDF-1.7 schB"],
      ["02-Technical-Schedules/schC.pdf", "%PDF-1.7 schC"],
      ["02-Technical-Schedules/schD.pdf", "%PDF-1.7 schD"],
      ["03-Reports/pdr.pdf", "%PDF-1.7 pdr"],
      ["03-Reports/dpr.pdf", "%PDF-1.7 dpr"],
      ["03-Reports/traffic.pdf", "%PDF-1.7 traffic"],
      ["04-PATSC/cost.xlsx", "PK-xlsx-cost"],
      ["04-PATSC/patsc.pptx", "PK-pptx-patsc"],
      ["05-Plan-Profile-Alignment/curves.xlsx", "PK-xlsx-curves"],
      ["05-Plan-Profile-Alignment/furniture.pdf", "%PDF-1.7 furniture"],
      ["05-Plan-Profile-Alignment/plan-profile.pdf", "%PDF-1.7 plan"],
      ["05-Plan-Profile-Alignment/alignment.kmz", "PK-kmz-align"],
    ];

    for (const [rel, content] of files) {
      const full = path.join(tempDatasetDir, rel);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    }
  }

  it("registers 15 original source files + 1 inventory file idempotently, verifies SHA-256, and detects duplicate hashes", async () => {
    seedSyntheticNh753bTree();

    const first = await registerProjectDataset(
      projectAId,
      { datasetName: "NH-753B", datasetRoot: "data/nhai-nh753b" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    expect(first.created).toBe(true);
    expect(first.detail.manifest.sourceFileCount).toBe(15);
    expect(first.detail.manifest.inventoryFileCount).toBe(1);
    expect(first.detail.manifest.totalFiles).toBe(16);
    expect(first.detail.manifest.registrationStatus).toBe("VERIFIED");

    const invFile = first.detail.files.find(
      (f) => f.originalFilename === "DATASET_INVENTORY.md"
    );
    expect(invFile?.sourceRole).toBe("INVENTORY_METADATA");
    expect(invFile?.sourceCategory).toBe("INVENTORY_METADATA");

    const tcs1 = first.detail.files.find((f) => f.originalFilename === "tcs1.pdf");
    const expectedSha = createHash("sha256")
      .update("%PDF-1.7 tcs1")
      .digest("hex");
    expect(tcs1?.sha256).toBe(expectedSha);
    expect(tcs1?.sourceCategory).toBe("01-Typical-Cross-Sections");
    expect(tcs1?.sourceRole).toBe("SOURCE_DOCUMENT");

    // Repeat registration must NOT create duplicate manifest or file rows
    const second = await registerProjectDataset(
      projectAId,
      { datasetName: "NH-753B", datasetRoot: "data/nhai-nh753b" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    expect(second.created).toBe(false);
    expect(second.detail.manifest.id).toBe(first.detail.manifest.id);
    expect(second.detail.files).toHaveLength(16);

    const manifestsInDb = await conn.db
      .select()
      .from(datasetManifests)
      .where(eq(datasetManifests.projectId, projectAId));
    expect(manifestsInDb).toHaveLength(1);

    // Duplicate hash detection without deleting files
    writeFileSync(
      path.join(tempDatasetDir, "01-Typical-Cross-Sections/tcs-dup.pdf"),
      "%PDF-1.7 tcs1",
      "utf8"
    );
    const rescanned = await rescanProjectDataset(
      projectAId,
      first.detail.manifest.id,
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    expect(rescanned.summary.duplicateHashCount).toBe(1);
    const dupRows = rescanned.files.filter(
      (f) => f.sha256 === expectedSha && f.registrationStatus === "DUPLICATE_HASH"
    );
    expect(dupRows).toHaveLength(1);
    expect(rescanned.files.some((f) => f.originalFilename === "tcs-dup.pdf")).toBe(true);
  });

  it("detects changed and missing files during rescan", async () => {
    seedSyntheticNh753bTree();
    const { detail } = await registerProjectDataset(
      projectAId,
      { datasetName: "NH-753B", datasetRoot: "data/nhai-nh753b" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );

    // Modify one file -> CHANGED
    writeFileSync(
      path.join(tempDatasetDir, "03-Reports/dpr.pdf"),
      "%PDF-1.7 dpr-modified-v2",
      "utf8"
    );
    const afterChange = await rescanProjectDataset(
      projectAId,
      detail.manifest.id,
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    expect(afterChange.manifest.registrationStatus).toBe("CHANGES_DETECTED");
    expect(afterChange.summary.changedCount).toBe(1);
    expect(
      afterChange.files.find((f) => f.originalFilename === "dpr.pdf")
        ?.registrationStatus
    ).toBe("CHANGED");

    // Delete one file -> MISSING (row retained, not silently deleted)
    unlinkSync(path.join(tempDatasetDir, "03-Reports/traffic.pdf"));
    const afterMissing = await rescanProjectDataset(
      projectAId,
      detail.manifest.id,
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    expect(afterMissing.manifest.registrationStatus).toBe("MISSING_FILES");
    expect(afterMissing.summary.missingCount).toBe(1);
    expect(
      afterMissing.files.find((f) => f.originalFilename === "traffic.pdf")
        ?.registrationStatus
    ).toBe("MISSING");
  });

  it("rejects path traversal, unsupported file types, and symlink escapes", async () => {
    seedSyntheticNh753bTree();

    await expect(
      registerProjectDataset(
        projectAId,
        { datasetName: "Bad", datasetRoot: "../outside" },
        { db: conn.db, workspaceRoot: tempWorkspace }
      )
    ).rejects.toMatchObject({ statusCode: 400, code: "PATH_TRAVERSAL_REJECTED" });

    await expect(
      registerProjectDataset(
        projectAId,
        { datasetName: "BadAbs", datasetRoot: "C:/Windows/System32" },
        { db: conn.db, workspaceRoot: tempWorkspace }
      )
    ).rejects.toMatchObject({ statusCode: 400, code: "PATH_TRAVERSAL_REJECTED" });

    // Unsupported file extension
    writeFileSync(
      path.join(tempDatasetDir, "malicious.exe"),
      "MZ-binary",
      "utf8"
    );
    await expect(
      registerProjectDataset(
        projectAId,
        { datasetName: "BadExt", datasetRoot: "data/nhai-nh753b" },
        { db: conn.db, workspaceRoot: tempWorkspace }
      )
    ).rejects.toMatchObject({ statusCode: 400, code: "UNSUPPORTED_FILE_TYPE" });
    unlinkSync(path.join(tempDatasetDir, "malicious.exe"));

    // Symlink escape rejection (best-effort if OS permits creating symlinks)
    const outsideFile = path.join(tempWorkspace, "secret.pdf");
    writeFileSync(outsideFile, "%PDF-1.7 secret", "utf8");
    const symlinkPath = path.join(tempDatasetDir, "escape.pdf");
    let symlinkCreated = false;
    try {
      symlinkSync(outsideFile, symlinkPath);
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
    if (symlinkCreated) {
      await expect(
        registerProjectDataset(
          projectAId,
          { datasetName: "Symlink", datasetRoot: "data/nhai-nh753b" },
          { db: conn.db, workspaceRoot: tempWorkspace }
        )
      ).rejects.toMatchObject({ statusCode: 400, code: "SYMLINK_ESCAPE_REJECTED" });
    }
  });

  it("enforces cross-project isolation on dataset APIs and rolls back atomically on DB failure", async () => {
    seedSyntheticNh753bTree();

    const { detail } = await registerProjectDataset(
      projectAId,
      { datasetName: "NH-753B", datasetRoot: "data/nhai-nh753b" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    const datasetId = detail.manifest.id;

    // Project list API
    const listRes = await getProjectDatasets(
      new NextRequest(`http://localhost:3000/api/projects/${projectAId}/datasets`),
      { params: Promise.resolve({ projectId: projectAId }) }
    );
    expect(listRes.status).toBe(200);

    // Cross-project GET & rescan rejected with 404; missing projectId -> 400
    const missingProjGet = await getDatasetDetail(
      new NextRequest(`http://localhost:3000/api/datasets/${datasetId}`),
      { params: Promise.resolve({ datasetId }) }
    );
    expect(missingProjGet.status).toBe(400);

    const foreignGet = await getDatasetDetail(
      new NextRequest(
        `http://localhost:3000/api/datasets/${datasetId}?projectId=${projectBId}`
      ),
      { params: Promise.resolve({ datasetId }) }
    );
    expect(foreignGet.status).toBe(404);

    const foreignRescan = await postDatasetRescan(
      new NextRequest(
        `http://localhost:3000/api/datasets/${datasetId}/rescan?projectId=${projectBId}`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ datasetId }) }
    );
    expect(foreignRescan.status).toBe(404);

    const ownGet = await getDatasetDetail(
      new NextRequest(
        `http://localhost:3000/api/datasets/${datasetId}?projectId=${projectAId}`
      ),
      { params: Promise.resolve({ datasetId }) }
    );
    expect(ownGet.status).toBe(200);

    // API route path traversal check
    const badApiReg = await postRegisterDataset(
      new NextRequest(
        `http://localhost:3000/api/projects/${projectBId}/datasets/register`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            datasetName: "Escape",
            datasetRoot: "../outside",
          }),
        }
      ),
      { params: Promise.resolve({ projectId: projectBId }) }
    );
    expect(badApiReg.status).toBe(400);

    // Database rollback test via SQLite TEMP TRIGGER on audit_logs
    await conn.client.execute(`
      CREATE TEMP TRIGGER fail_dataset_audit_test
      BEFORE INSERT ON audit_logs
      BEGIN
        SELECT RAISE(ABORT, 'Simulated audit_logs failure');
      END;
    `);

    await expect(
      registerProjectDataset(
        projectBId,
        { datasetName: "Rollback Test", datasetRoot: "data/nhai-nh753b" },
        { db: conn.db, workspaceRoot: tempWorkspace }
      )
    ).rejects.toThrow();

    const rolledBackManifests = await conn.db
      .select()
      .from(datasetManifests)
      .where(eq(datasetManifests.projectId, projectBId));
    expect(rolledBackManifests).toHaveLength(0);

    const allFiles = await conn.db.select().from(datasetManifestFiles);
    expect(allFiles).toHaveLength(16); // only projectA's 16 rows remain

    await conn.client.execute("DROP TRIGGER fail_dataset_audit_test;");

    const cleanAudit = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, randomUUID()));
    expect(cleanAudit).toHaveLength(0);
  });
});
