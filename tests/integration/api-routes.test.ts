import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getHealth } from "@/app/api/health/route";
import {
  GET as getProjects,
  POST as createProjectRoute,
} from "@/app/api/projects/route";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

describe("API Route Handlers Integration", () => {
  let originalDbUrl: string | undefined;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    process.env.DATABASE_URL = ":memory:";

    const conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;
  });

  afterEach(() => {
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    if (globalCache.__nhaiDprDb) {
      globalCache.__nhaiDprDb.client.close();
      delete globalCache.__nhaiDprDb;
    }

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
  });

  it("GET /api/health reports real database connectivity and schema status", async () => {
    const req = new NextRequest("http://localhost:3000/api/health");
    const res = await getHealth(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe("ok");
    expect(body.database.connected).toBe(true);
    expect(body.database.schemaReady).toBe(true);
  });

  it("GET /api/health returns 503 degraded when database has not been migrated", async () => {
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb?.client.close();
    globalCache.__nhaiDprDb = createDatabaseConnection({ url: ":memory:" });

    const req = new NextRequest("http://localhost:3000/api/health");
    const res = await getHealth(req);
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.status).toBe("degraded");
    expect(body.database.connected).toBe(true);
    expect(body.database.schemaReady).toBe(false);
  });

  it("POST /api/projects validates payloads, prevents duplicates, and GET /api/projects returns persisted rows", async () => {
    const invalidJsonReq = new NextRequest(
      "http://localhost:3000/api/projects",
      {
        method: "POST",
        body: "{bad-json",
        headers: { "Content-Type": "application/json" },
      }
    );
    const invalidJsonRes = await createProjectRoute(invalidJsonReq);
    expect(invalidJsonRes.status).toBe(400);

    const invalidPayloadReq = new NextRequest(
      "http://localhost:3000/api/projects",
      {
        method: "POST",
        body: JSON.stringify({ projectCode: "X", name: "A" }),
        headers: { "Content-Type": "application/json" },
      }
    );
    const invalidPayloadRes = await createProjectRoute(invalidPayloadReq);
    const invalidPayloadBody = await invalidPayloadRes.json();
    expect(invalidPayloadRes.status).toBe(400);
    expect(invalidPayloadBody.error.details.length).toBeGreaterThan(0);

    const validPayload = {
      projectCode: "nhai-nh27-2026-101",
      name: "4-Laning of Porbandar – Dwarka Section",
      highwayNumber: "NH-27",
      state: "Gujarat",
      corridorLengthKm: 117.6,
      projectType: "HAM",
      estimatedCostCr: 2145.8,
    };

    const createReq = new NextRequest("http://localhost:3000/api/projects", {
      method: "POST",
      body: JSON.stringify(validPayload),
      headers: { "Content-Type": "application/json" },
    });
    const createRes = await createProjectRoute(createReq);
    const createBody = await createRes.json();

    expect(createRes.status).toBe(201);
    expect(createBody.project.projectCode).toBe("NHAI-NH27-2026-101");

    const dupReq = new NextRequest("http://localhost:3000/api/projects", {
      method: "POST",
      body: JSON.stringify(validPayload),
      headers: { "Content-Type": "application/json" },
    });
    const dupRes = await createProjectRoute(dupReq);
    expect(dupRes.status).toBe(409);

    const listReq = new NextRequest(
      "http://localhost:3000/api/projects?search=Gujarat"
    );
    const listRes = await getProjects(listReq);
    const listBody = await listRes.json();

    expect(listRes.status).toBe(200);
    expect(listBody.total).toBe(1);
    expect(listBody.projects[0].highwayNumber).toBe("NH-27");
    expect(listBody.summary.totalCorridorKm).toBe(117.6);
  });
});
