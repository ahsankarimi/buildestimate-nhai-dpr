import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  configureSqlitePragmas,
  createDatabaseConnection,
  type DatabaseConnection,
} from "@/db";
import { runMigrations } from "@/db/migrate";
import { auditLogs, pages } from "@/db/schema";
import { getDocumentDetails, uploadDocumentsToProject } from "@/modules/documents/service";
import { LocalFileStorage } from "@/modules/documents/storage/local-storage";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import { createDigitalTextPdf } from "../fixtures/pdf-fixtures";

interface WorkerResult {
  code: number | null;
  status: string;
  errorName?: string;
  message?: string;
}

function runWorkerProcess(
  workerScriptPath: string,
  envOverrides: Record<string, string>,
  args: string[]
): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    const child = spawn(process.execPath, [tsxCli, workerScriptPath, ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...envOverrides },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const killTimer = setTimeout(() => {
      child.kill();
    }, 35_000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (err) => {
      clearTimeout(killTimer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
      const lastLine = lines[lines.length - 1] ?? "";
      try {
        const parsed = JSON.parse(lastLine) as Omit<WorkerResult, "code">;
        resolve({ code, ...parsed });
      } catch {
        reject(
          new Error(
            `Worker exited with code ${code}. stdout=${stdout} stderr=${stderr}`
          )
        );
      }
    });
  });
}

describe("Phase 2D — True Multi-Process Concurrency & Lease Fencing", () => {
  let tempDir: string;
  let dbUrl: string;
  let storageDir: string;
  let conn: DatabaseConnection;
  let projectId: string;
  let workerScriptPath: string;

  beforeEach(async () => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), "nhai-mp-p2d-"));
    const dbFile = path.join(tempDir, "mp-test.db");
    dbUrl = `file:${dbFile}`;
    storageDir = path.join(tempDir, "storage");

    conn = createDatabaseConnection({ url: dbUrl });
    await configureSqlitePragmas(conn.client, dbUrl);
    await runMigrations(conn);

    const project = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-MP-2D",
        name: "Multi-Process Test Project",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 56.23,
        projectType: "HAM",
      }),
      conn.db
    );
    projectId = project.id;

    workerScriptPath = path.join(tempDir, "worker.ts");
    writeFileSync(
      workerScriptPath,
      `import fs from "node:fs";
import { configureSqlitePragmas, createDatabaseConnection } from ${JSON.stringify(path.resolve(process.cwd(), "src/db/index.ts"))};
import { processDocumentById } from ${JSON.stringify(path.resolve(process.cwd(), "src/modules/documents/service.ts"))};
import { LocalFileStorage } from ${JSON.stringify(path.resolve(process.cwd(), "src/modules/documents/storage/local-storage.ts"))};

const [documentId, projectId, mode, signalFile] = process.argv.slice(2);
const conn = createDatabaseConnection({ url: process.env.DATABASE_URL! });
const storage = new LocalFileStorage(process.env.STORAGE_ROOT!);

(async () => {
  try {
    await configureSqlitePragmas(conn.client, process.env.DATABASE_URL!);
    if (mode === "delayed-stale") {
      await processDocumentById(
        documentId,
        { projectId, staleThresholdMs: 60000, heartbeatIntervalMs: 0 },
        {
          db: conn.db,
          storage,
          pdfProcessor: async (_buf, opts) => {
            const deadline = Date.now() + 30000;
            while (signalFile && !fs.existsSync(signalFile) && Date.now() < deadline) {
              await new Promise((r) => setTimeout(r, 50));
            }
            const page = {
              pageNumber: 1,
              widthPoints: 612,
              heightPoints: 792,
              rotation: 0,
              sectionHeading: null,
              rawText: "Delayed worker text",
              charCount: 19,
              textSource: "DIGITAL" as const,
              ocrRequired: false,
              ocrStatus: "NOT_NEEDED" as const,
              ocrLanguage: null,
              ocrText: null,
              ocrConfidence: null,
              ocrError: null,
              tables: [],
              extractionStatus: "EXTRACTED" as const,
              extractionMeta: { hasImages: false, textItemCount: 1, tableCount: 0, isScanned: false },
            };
            await opts?.onBatch?.([page]);
            return {
              pageCount: 1,
              totalTables: 0,
              metadata: {
                title: "Delayed",
                author: null,
                subject: null,
                creator: null,
                producer: null,
                pdfFormatVersion: "1.7",
                creationDate: null,
                modificationDate: null,
              },
              pages: [page],
            };
          },
        }
      );
    } else if (mode === "reclaim-stale") {
      await processDocumentById(
        documentId,
        { projectId, staleThresholdMs: 80, heartbeatIntervalMs: 0 },
        { db: conn.db, storage }
      );
    } else {
      await processDocumentById(documentId, { projectId }, { db: conn.db, storage });
    }
    console.log(JSON.stringify({ status: "OK" }));
  } catch (err) {
    console.log(
      JSON.stringify({
        status: "ERR",
        errorName: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
      })
    );
  } finally {
    conn.client.close();
  }
})();
`,
      "utf8"
    );
  });

  afterEach(async () => {
    await conn.client.execute("PRAGMA wal_checkpoint(TRUNCATE);").catch(() => {});
    conn.client.close();
    await new Promise((r) => setTimeout(r, 300));
    try {
      rmSync(tempDir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 200,
      });
    } catch {
      // Windows libsql native handle may linger briefly after client.close(); remove non-locked contents.
      for (const entry of [storageDir, workerScriptPath, path.join(tempDir, "release.txt")]) {
        try {
          rmSync(entry, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  });

  it("allows only one of two separate Node.js processes to claim and process the same document", async () => {
    const pdfBuffer = await createDigitalTextPdf({ title: "Concurrent MP PDF" });
    const storage = new LocalFileStorage(storageDir);
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "SCHEDULE",
        files: [{ name: "mp-concurrent.pdf", type: "application/pdf", buffer: pdfBuffer }],
      },
      { db: conn.db, storage }
    );

    const env = { DATABASE_URL: dbUrl, STORAGE_ROOT: storageDir };
    const [resA, resB] = await Promise.all([
      runWorkerProcess(workerScriptPath, env, [uploaded.id, projectId, "normal"]),
      runWorkerProcess(workerScriptPath, env, [uploaded.id, projectId, "normal"]),
    ]);

    const statuses = [resA.status, resB.status].sort();
    expect(statuses).toEqual(["ERR", "OK"]);
    const loser = resA.status === "ERR" ? resA : resB;
    expect(loser.errorName).toBe("DocumentProcessingConflictError");

    const finalDoc = await getDocumentDetails(
      uploaded.id,
      { projectId },
      { db: conn.db }
    );
    expect(finalDoc.ingestionStatus).toBe("PARSED");
    expect(finalDoc.pageCount).toBe(1);
  }, 45_000);

  it("prevents an older worker from overwriting a newer reclaiming worker via lease fencing", async () => {
    const pdfBuffer = await createDigitalTextPdf({
      title: "Lease Fencing MP PDF",
      bodyText: "Lease Fencing MP PDF body content",
    });
    const storage = new LocalFileStorage(storageDir);
    const [uploaded] = await uploadDocumentsToProject(
      {
        projectId,
        documentType: "DRAWINGS",
        files: [{ name: "mp-lease.pdf", type: "application/pdf", buffer: pdfBuffer }],
      },
      { db: conn.db, storage }
    );

    const signalFile = path.join(tempDir, "release.txt");
    const env = { DATABASE_URL: dbUrl, STORAGE_ROOT: storageDir };
    const delayedWorkerPromise = runWorkerProcess(workerScriptPath, env, [
      uploaded.id,
      projectId,
      "delayed-stale",
      signalFile,
    ]);

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const current = await getDocumentDetails(
        uploaded.id,
        { projectId },
        { db: conn.db }
      );
      if (current.ingestionStatus === "PROCESSING") {
        break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 150));

    const reclaimerResult = await runWorkerProcess(workerScriptPath, env, [
      uploaded.id,
      projectId,
      "reclaim-stale",
    ]);
    writeFileSync(signalFile, "go", "utf8");
    const delayedResult = await delayedWorkerPromise;

    expect(reclaimerResult.status).toBe("OK");
    expect(delayedResult.status).toBe("ERR");
    expect(delayedResult.errorName).toBe("DocumentProcessingConflictError");

    const finalDoc = await getDocumentDetails(
      uploaded.id,
      { projectId },
      { db: conn.db }
    );
    expect(finalDoc.ingestionStatus).toBe("PARSED");
    expect(finalDoc.pageCount).toBe(1);

    const storedPages = await conn.db
      .select()
      .from(pages)
      .where(eq(pages.documentId, uploaded.id));
    expect(storedPages).toHaveLength(1);
    expect(storedPages[0]?.rawText).toContain("Lease Fencing MP PDF");

    const logs = await conn.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.entityId, uploaded.id));
    expect(logs.some((l) => l.action === "DOCUMENT_PROCESSING_FAILED")).toBe(false);
  }, 45_000);
});
