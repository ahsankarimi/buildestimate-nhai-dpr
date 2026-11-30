import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  checkDatabaseHealth,
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/db";
import { runMigrations } from "@/db/migrate";
import { auditLogs, documents } from "@/db/schema";
import { createProjectSchema } from "@/modules/projects/schemas";
import {
  createProject,
  DuplicateProjectCodeError,
  listProjects,
} from "@/modules/projects/service";

describe("Projects Service & Migrations (Integration)", () => {
  let conn: DatabaseConnection;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);
  });

  afterEach(() => {
    conn.client.close();
  });

  it("applies all 10 tables and passes database health check", async () => {
    const health = await checkDatabaseHealth(conn);
    expect(health.connected).toBe(true);
    expect(health.schemaReady).toBe(true);

    const tablesResult = await conn.client.execute(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
    );

    const names = tablesResult.rows.map((r) => String(r.name)).sort();
    expect(names).toEqual(
      expect.arrayContaining([
        "audit_logs",
        "boq_items",
        "documents",
        "extracted_facts",
        "observations",
        "pages",
        "projects",
        "schedule_activities",
        "standard_rules",
        "validation_findings",
      ])
    );
  });

  it("creates a project, writes an audit log, and rejects duplicate project codes", async () => {
    const input = createProjectSchema.parse({
      projectCode: "NHAI-NH48-2026-001",
      name: "6-Laning of Gurugram – Kotputli Corridor",
      highwayNumber: "NH-48",
      state: "Rajasthan",
      corridorLengthKm: 126.4,
      projectType: "EPC",
      estimatedCostCr: 2850.5,
      consultantName: "InfraTech DPR Advisors",
    });

    const created = await createProject(input, conn.db);
    expect(created.id).toBeTruthy();
    expect(created.projectCode).toBe("NHAI-NH48-2026-001");

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, created.id));
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe("PROJECT_CREATED");

    await expect(createProject(input, conn.db)).rejects.toThrow(
      DuplicateProjectCodeError
    );
  });

  it("lists, filters, and aggregates project summary metrics accurately", async () => {
    await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-NH44-2026-01",
        name: "Ambala Bypass Package",
        highwayNumber: "NH-44",
        state: "Haryana",
        corridorLengthKm: 40.5,
        projectType: "HAM",
        estimatedCostCr: 1100,
        status: "ACTIVE",
      }),
      conn.db
    );

    await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-NH19-2026-02",
        name: "Varanasi Ring Road Phase II",
        highwayNumber: "NH-19",
        state: "Uttar Pradesh",
        corridorLengthKm: 60.25,
        projectType: "EPC",
        dprStage: "IN_REVIEW",
        estimatedCostCr: 1950.25,
        status: "ON_HOLD",
      }),
      conn.db
    );

    const all = await listProjects({}, conn.db);
    expect(all.total).toBe(2);
    expect(all.summary).toEqual({
      totalProjects: 2,
      activeProjects: 1,
      totalCorridorKm: 100.75,
      totalEstimatedCostCr: 3050.25,
    });

    const filtered = await listProjects(
      { search: "Varanasi", projectType: "EPC" },
      conn.db
    );
    expect(filtered.total).toBe(1);
    expect(filtered.projects[0].projectCode).toBe("NHAI-NH19-2026-02");
  });

  it("enforces foreign key integrity on child tables", async () => {
    const now = new Date().toISOString();
    await expect(
      conn.db.insert(documents).values({
        id: randomUUID(),
        projectId: "non-existent-project-id",
        title: "Orphan DPR Document",
        documentType: "MAIN_REPORT",
        fileName: "orphan.pdf",
        storageKey: "uploads/orphan.pdf",
        mimeType: "application/pdf",
        fileSizeBytes: 1024,
        sha256Checksum: "abc123",
        createdAt: now,
        updatedAt: now,
      })
    ).rejects.toThrow();
  });
});
