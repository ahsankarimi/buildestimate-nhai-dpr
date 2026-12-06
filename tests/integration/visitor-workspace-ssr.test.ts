import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as postWorkspaceRoute } from "../../src/app/api/demo/workspace/route";
import { createDatabaseConnection } from "../../src/db";
import { runMigrations } from "../../src/db/migrate";
import { documents } from "../../src/db/schema/documents";
import { projects } from "../../src/db/schema/projects";
import { VISITOR_WORKSPACE_COOKIE_NAME } from "../../src/lib/auth";
import {
  DEFAULT_CANONICAL_PROJECT_ID,
  DEFAULT_SANDBOX_PROJECT_ID,
} from "../../src/lib/env";
import { resetRateLimitBucketsForTest } from "../../src/lib/rate-limit";

const mockCookieMap = new Map<string, string>();
const notFoundError = new Error("NEXT_NOT_FOUND");

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = mockCookieMap.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
  }),
}));

vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    connection: async () => {},
  };
});

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw notFoundError;
  },
}));

const TEST_SESSION_SECRET = "test-demo-session-secret-at-least-32-chars!!";
const TEST_PASSWORD = "strong-test-password-123";
const CANONICAL_DOC_ID = "11111111-1111-4111-8111-111111111111";

const ORIGINAL_ENV = { ...process.env };
const tempDirs: string[] = [];

function makeTempDbUrl(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "visitor-ssr-test-"));
  tempDirs.push(dir);
  return `file:${path.join(dir, "test.db")}`;
}

function makeRequest(url: string, body?: unknown, ip = "198.51.100.55"): NextRequest {
  return new NextRequest(url, {
    method: body !== undefined ? "POST" : "GET",
    headers: {
      host: "preview.example.com",
      "x-forwarded-host": "preview.example.com",
      "x-forwarded-proto": "https",
      origin: "https://preview.example.com",
      "x-forwarded-for": ip,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function extractCookieValue(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${VISITOR_WORKSPACE_COOKIE_NAME}=([^;]+)`).exec(
    setCookie
  );
  if (!match) throw new Error("Missing visitor workspace cookie.");
  return match[1]!;
}

beforeEach(async () => {
  resetRateLimitBucketsForTest();
  mockCookieMap.clear();
  const dbUrl = makeTempDbUrl();
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("DATABASE_URL", dbUrl);
  vi.stubEnv("DEMO_ACCESS_PASSWORD", TEST_PASSWORD);
  vi.stubEnv("DEMO_SESSION_SECRET", TEST_SESSION_SECRET);
  vi.stubEnv("PUBLIC_INTERACTIVE_DEMO", "true");
  vi.stubEnv("STORAGE_PROVIDER", "disabled");
  vi.stubEnv("OCR_PROVIDER", "disabled");

  const conn = createDatabaseConnection({ url: dbUrl });
  await runMigrations(conn);
  const now = "2026-12-01T00:00:00.000Z";
  await conn.db.insert(projects).values({
    id: DEFAULT_CANONICAL_PROJECT_ID,
    projectCode: "NHAI-NH753B-2026-V01",
    name: "NH-753B Canonical Showcase",
    highwayNumber: "NH-753B",
    state: "Gujarat",
    corridorLengthKm: 56.23,
    projectType: "HAM",
    dprStage: "DRAFT",
    status: "ACTIVE",
    createdAt: now,
    updatedAt: now,
  });
  await conn.db.insert(documents).values({
    id: CANONICAL_DOC_ID,
    projectId: DEFAULT_CANONICAL_PROJECT_ID,
    title: "NH-753B Canonical Report",
    documentType: "MAIN_REPORT",
    fileName: "nh753b.pdf",
    storageKey: "canonical/nh753b.pdf",
    mimeType: "application/pdf",
    fileSizeBytes: 5000,
    sha256Checksum: "a".repeat(64),
    ingestionStatus: "PARSED",
    createdAt: now,
    updatedAt: now,
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  process.env = { ...ORIGINAL_ENV };
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
});

describe("Phase 1 SSR Workspace Scoping (M2)", () => {
  it("DashboardDataShell does not seed legacy sandbox and shows only canonical + visitor's own workspace", async () => {
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", { seedSampleData: true }, "198.51.100.61")
    );
    const tokenA = extractCookieValue(resA);
    const projectA = ((await resA.json()) as { project: { id: string } }).project.id;

    const resB = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", { seedSampleData: true }, "198.51.100.62")
    );
    const projectB = ((await resB.json()) as { project: { id: string } }).project.id;

    mockCookieMap.set(VISITOR_WORKSPACE_COOKIE_NAME, tokenA);
    const { loadDashboardData } = await import(
      "../../src/modules/workspaces/ssr-loaders"
    );
    const { listing } = await loadDashboardData();
    const ids = listing.projects.map((p) => p.id);

    expect(ids).toContain(DEFAULT_CANONICAL_PROJECT_ID);
    expect(ids).toContain(projectA);
    expect(ids).not.toContain(projectB);
    expect(ids).not.toContain(DEFAULT_SANDBOX_PROJECT_ID);
  });

  it("loadDocumentViewerData allows visitor's own workspace doc & canonical doc, and rejects another visitor's doc with null", async () => {
    const resA = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", { seedSampleData: true }, "198.51.100.63")
    );
    const tokenA = extractCookieValue(resA);
    const projectA = ((await resA.json()) as { project: { id: string } }).project.id;

    const resB = await postWorkspaceRoute(
      makeRequest("https://preview.example.com/api/demo/workspace", { seedSampleData: true }, "198.51.100.64")
    );
    const tokenB = extractCookieValue(resB);

    const conn = createDatabaseConnection();
    const [docA] = await conn.db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.projectId, projectA))
      .limit(1);
    expect(docA).toBeDefined();

    const { loadDocumentViewerData } = await import(
      "../../src/modules/workspaces/ssr-loaders"
    );

    // Positive: Visitor A can view their own workspace document
    mockCookieMap.set(VISITOR_WORKSPACE_COOKIE_NAME, tokenA);
    const ownView = await loadDocumentViewerData(docA!.id);
    expect(ownView?.document.id).toBe(docA!.id);

    // Positive: Visitor B can view canonical NH-753B document
    mockCookieMap.set(VISITOR_WORKSPACE_COOKIE_NAME, tokenB);
    const canonicalView = await loadDocumentViewerData(CANONICAL_DOC_ID);
    expect(canonicalView?.document.id).toBe(CANONICAL_DOC_ID);

    // Negative: Visitor B cannot view Visitor A's document
    const forbiddenView = await loadDocumentViewerData(docA!.id);
    expect(forbiddenView).toBeNull();
  });
});
