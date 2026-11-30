import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as getProjectXlsx } from "@/app/api/projects/[projectId]/xlsx/route";
import { POST as postIngestXlsx } from "@/app/api/projects/[projectId]/xlsx/[manifestFileId]/ingest/route";
import { GET as getWorkbookDetailRoute } from "@/app/api/projects/[projectId]/xlsx/[workbookId]/route";
import { GET as getWorksheetRowsRoute } from "@/app/api/projects/[projectId]/xlsx/[workbookId]/worksheets/[worksheetId]/rows/route";
import { XlsxWorkbookExplorerClient } from "@/components/xlsx/XlsxWorkbookExplorerClient";
import {
  createXlsxRequestCoordinator,
  executeLoadWorkbookDetail,
  executeLoadWorksheetRows,
  type RetryDescriptor,
  type WorkbookFetchCallbacks,
} from "@/components/xlsx/request-coordinator";
import type {
  XlsxWorkbookDetailDto,
  XlsxWorksheetRowsPageDto,
} from "@/modules/xlsx/ingestion-service";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import { registerProjectDataset } from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";

interface GlobalWithTestDb {
  __nhaiDprDb?: DatabaseConnection;
}

interface ZipEntryInput {
  name: string;
  content: Buffer | string;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.content)
      ? entry.content
      : Buffer.from(entry.content, "utf8");
    const compressedBuf = zlib.deflateRawSync(rawBuf);
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildTestXlsxBuffer(): Buffer {
  return buildZipBuffer([
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Abs-SR(RE) " sheetId="1" state="visible" r:id="rId1"/>
  </sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="n"><f>10+20</f><v>30</v></c>
      <c r="B1"><f>SUM(C1:C2)</f><v/></c>
      <c r="C1"><f>SUM(D1:D2)</f></c>
    </row>
    <row r="2">
      <c r="A2" t="e"><f>1/0</f><v>#DIV/0!</v></c>
      <c r="B2" t="e"><v>#REF!</v></c>
    </row>
    <row r="3">
      <c r="A3" t="n"><v>99</v></c>
    </row>
  </sheetData>
</worksheet>`,
    },
  ]);
}

describe("Module 5.1B-4 — XLSX API Routes & UI", () => {
  let originalDbUrl: string | undefined;
  let originalCwd: string;
  let conn: DatabaseConnection;
  let projectAId: string;
  let projectBId: string;
  let tempWorkspace: string;

  beforeEach(async () => {
    originalDbUrl = process.env.DATABASE_URL;
    originalCwd = process.cwd();
    process.env.DATABASE_URL = ":memory:";

    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const globalCache = globalThis as unknown as GlobalWithTestDb;
    globalCache.__nhaiDprDb = conn;

    const projA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-51B4-A",
        name: "XLSX API Test Project A",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 40,
        projectType: "HAM",
      }),
      conn.db
    );
    projectAId = projA.id;

    const projB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-51B4-B",
        name: "XLSX API Test Project B",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 20,
        projectType: "EPC",
      }),
      conn.db
    );
    projectBId = projB.id;

    tempWorkspace = mkdtempSync(path.join(os.tmpdir(), "nhai-51b4-api-"));
    const datasetDir = path.join(tempWorkspace, "data", "nhai-test");
    mkdirSync(path.join(datasetDir, "04-PATSC"), { recursive: true });
    writeFileSync(
      path.join(datasetDir, "04-PATSC", "cost-sample.xlsx"),
      buildTestXlsxBuffer()
    );
    writeFileSync(
      path.join(datasetDir, "DATASET_INVENTORY.md"),
      "# Test Inventory\n"
    );
    process.chdir(tempWorkspace);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    const globalCache = globalThis as unknown as GlobalWithTestDb;
    if (globalCache.__nhaiDprDb === conn) {
      delete globalCache.__nhaiDprDb;
    }
    conn.client.close();
    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    if (tempWorkspace) {
      rmSync(tempWorkspace, { recursive: true, force: true });
    }
  });

  it("handles project-scoped XLSX ingest, list, detail, pagination, idempotency, force reprocess, and error boundaries", async () => {
    const reg = await registerProjectDataset(
      projectAId,
      { datasetName: "NH Test", datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    const xlsxFile = reg.detail.files.find((f) =>
      f.relativePath.endsWith("cost-sample.xlsx")
    )!;
    const mdFile = reg.detail.files.find((f) =>
      f.relativePath.endsWith("DATASET_INVENTORY.md")
    )!;

    // 1. Reject invalid UUID & non-XLSX manifest file
    const badUuidRes = await postIngestXlsx(
      new NextRequest("http://localhost/api/projects/not-uuid/xlsx/not-uuid/ingest", {
        method: "POST",
      }),
      { params: Promise.resolve({ projectId: "not-uuid", manifestFileId: "not-uuid" }) }
    );
    expect(badUuidRes.status).toBe(400);

    const nonXlsxRes = await postIngestXlsx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${mdFile.id}/ingest`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ projectId: projectAId, manifestFileId: mdFile.id }) }
    );
    expect(nonXlsxRes.status).toBe(400);

    // 2. Successful ingestion
    const ingestRes = await postIngestXlsx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${xlsxFile.id}/ingest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force: false }),
        }
      ),
      { params: Promise.resolve({ projectId: projectAId, manifestFileId: xlsxFile.id }) }
    );
    expect(ingestRes.status).toBe(200);
    const ingestJson = await ingestRes.json();
    expect(ingestJson.cached).toBe(false);
    expect(ingestJson.reprocessed).toBe(false);
    expect(ingestJson.ingestionStatus).toBe("PARSED");
    const workbookId = ingestJson.workbookId as string;

    // 3. Idempotent duplicate ingestion
    const repeatRes = await postIngestXlsx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${xlsxFile.id}/ingest`,
        { method: "POST" }
      ),
      { params: Promise.resolve({ projectId: projectAId, manifestFileId: xlsxFile.id }) }
    );
    expect(repeatRes.status).toBe(200);
    const repeatJson = await repeatRes.json();
    expect(repeatJson.cached).toBe(true);
    expect(repeatJson.workbookId).toBe(workbookId);

    // 4. Forced reprocessing
    const forceRes = await postIngestXlsx(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${xlsxFile.id}/ingest`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force: true }),
        }
      ),
      { params: Promise.resolve({ projectId: projectAId, manifestFileId: xlsxFile.id }) }
    );
    expect(forceRes.status).toBe(200);
    const forceJson = await forceRes.json();
    expect(forceJson.reprocessed).toBe(true);
    const newWorkbookId = forceJson.workbookId as string;
    expect(newWorkbookId).not.toBe(workbookId);

    // 5. List project workbooks
    const listRes = await getProjectXlsx(
      new NextRequest(`http://localhost/api/projects/${projectAId}/xlsx`),
      { params: Promise.resolve({ projectId: projectAId }) }
    );
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.workbooks).toHaveLength(1);
    expect(listJson.workbooks[0].totalRowCount).toBe(3);

    // 6. Get workbook detail + cross-project rejection
    const detailRes = await getWorkbookDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${newWorkbookId}`
      ),
      { params: Promise.resolve({ projectId: projectAId, workbookId: newWorkbookId }) }
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.worksheets[0].sheetName).toBe("Abs-SR(RE) ");
    const worksheetId = detailJson.worksheets[0].id as string;

    const foreignDetailRes = await getWorkbookDetailRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectBId}/xlsx/${newWorkbookId}`
      ),
      { params: Promise.resolve({ projectId: projectBId, workbookId: newWorkbookId }) }
    );
    expect(foreignDetailRes.status).toBe(404);

    // 7. Paginated rows + invalid pagination rejection (> 500 or page=0) + cross-project rejection
    const rowsRes = await getWorksheetRowsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${newWorkbookId}/worksheets/${worksheetId}/rows?page=1&limit=2&onlyErrors=false`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          workbookId: newWorkbookId,
          worksheetId,
        }),
      }
    );
    expect(rowsRes.status).toBe(200);
    const rowsJson = await rowsRes.json();
    expect(rowsJson.totalRows).toBe(3);
    expect(rowsJson.rows).toHaveLength(2);
    expect(rowsJson.rows[0].cells[1].cachedValueState).toBe("EMPTY_ELEMENT");
    expect(rowsJson.rows[0].cells[2].cachedValueState).toBe("MISSING_ELEMENT");
    expect(rowsJson.rows[1].cells[0].isFormulaError).toBe(true);
    expect(rowsJson.rows[1].cells[1].isFormulaError).toBe(false);

    const overLimitRes = await getWorksheetRowsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${newWorkbookId}/worksheets/${worksheetId}/rows?page=1&limit=501`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          workbookId: newWorkbookId,
          worksheetId,
        }),
      }
    );
    expect(overLimitRes.status).toBe(400);

    const zeroPageRes = await getWorksheetRowsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectAId}/xlsx/${newWorkbookId}/worksheets/${worksheetId}/rows?page=0&limit=10`
      ),
      {
        params: Promise.resolve({
          projectId: projectAId,
          workbookId: newWorkbookId,
          worksheetId,
        }),
      }
    );
    expect(zeroPageRes.status).toBe(400);

    const foreignRowsRes = await getWorksheetRowsRoute(
      new NextRequest(
        `http://localhost/api/projects/${projectBId}/xlsx/${newWorkbookId}/worksheets/${worksheetId}/rows`
      ),
      {
        params: Promise.resolve({
          projectId: projectBId,
          workbookId: newWorkbookId,
          worksheetId,
        }),
      }
    );
    expect(foreignRowsRes.status).toBe(404);
  });

  it("renders XLSX Explorer UI in empty and populated states without exposing full paths", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(XlsxWorkbookExplorerClient, {
        projectId: projectAId,
        initialOverview: { workbooks: [], registeredXlsxFiles: [] },
      })
    );
    expect(emptyHtml).toContain("No registered `.xlsx` source documents found");

    const populatedHtml = renderToStaticMarkup(
      createElement(XlsxWorkbookExplorerClient, {
        projectId: projectAId,
        initialOverview: {
          workbooks: [
            {
              id: "wb-1",
              projectId: projectAId,
              manifestFileId: "mf-1",
              documentId: null,
              fileName: "Cost Estimate.xlsx",
              relativePath: "04-PATSC/Cost Estimate.xlsx",
              sha256: "a".repeat(64),
              fileSizeBytes: 2548000,
              zipEntryCount: 95,
              totalUncompressedBytes: 25000000,
              compressionRatio: 10,
              sharedStringsCount: 4000,
              worksheetCount: 74,
              hiddenSheetCount: 2,
              veryHiddenSheetCount: 1,
              totalFormulas: 84618,
              totalErrorCells: 1321,
              totalMergedRanges: 2015,
              ingestionStatus: "PARSED",
              ingestionError: null,
              ingestedAt: "2026-11-29T13:00:00.000Z",
              createdAt: "2026-11-29T13:00:00.000Z",
              updatedAt: "2026-11-29T13:00:00.000Z",
              totalRowCount: 30000,
            },
          ],
          registeredXlsxFiles: [
            {
              manifestFileId: "mf-1",
              manifestId: "m-1",
              datasetName: "NH-753B",
              fileName: "Cost Estimate.xlsx",
              relativePath: "04-PATSC/Cost Estimate.xlsx",
              fileSizeBytes: 2548000,
              sha256: "a".repeat(64),
              registrationStatus: "VERIFIED",
              ingestedWorkbookId: "wb-1",
              ingestionStatus: "PARSED",
              ingestedAt: "2026-11-29T13:00:00.000Z",
              lastVerifiedAt: "2026-11-29T13:00:00.000Z",
            },
            {
              manifestFileId: "mf-2",
              manifestId: "m-1",
              datasetName: "NH-753B",
              fileName: "Missing.xlsx",
              relativePath: "04-PATSC/Missing.xlsx",
              fileSizeBytes: 1024,
              sha256: "b".repeat(64),
              registrationStatus: "MISSING",
              ingestedWorkbookId: null,
              ingestionStatus: null,
              ingestedAt: null,
              lastVerifiedAt: "2026-11-29T13:00:00.000Z",
            },
          ],
        },
      })
    );
    expect(populatedHtml).toContain("Cost Estimate.xlsx");
    expect(populatedHtml).toContain("Reprocess");
    expect(populatedHtml).toContain("Rescan required");
    expect(populatedHtml).not.toContain(tempWorkspace);
  });

  it("handles all 10 request race-condition & lifecycle scenarios with typed callbacks", async () => {
    function createDeferred<T>() {
      let resolve!: (val: T) => void;
      let reject!: (err: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    }

    function makeMockRowsPage(worksheetId: string): XlsxWorksheetRowsPageDto {
      return {
        worksheet: {
          id: worksheetId,
          workbookId: "wb-mock",
          projectId: projectAId,
          sheetIndex: 1,
          sheetName: worksheetId,
          visibilityState: "visible",
          targetXmlPath: "xl/worksheets/sheet1.xml",
          rowCount: 10,
          colCount: 2,
          formulaCount: 0,
          formulasWithCachedValue: 0,
          formulasWithEmptyCachedElement: 0,
          formulasWithoutCachedElement: 0,
          formulaErrorCount: 0,
          nonFormulaErrorCount: 0,
          unknownErrorCount: 0,
          errorSummary: {},
          mergedRanges: [],
          hiddenRowIndices: [],
          hiddenColRanges: [],
          hiddenRowCount: 0,
          hiddenColCount: 0,
          extractionStatus: "PARSED",
          createdAt: "2026-11-29T00:00:00.000Z",
        },
        totalRows: 10,
        offset: 0,
        limit: 50,
        rows: [],
      };
    }

    function makeMockWorkbookDetail(
      workbookId: string,
      worksheetId: string
    ): XlsxWorkbookDetailDto {
      return {
        workbook: {
          id: workbookId,
          projectId: projectAId,
          manifestFileId: "mf-mock",
          documentId: null,
          fileName: `${workbookId}.xlsx`,
          relativePath: `04-PATSC/${workbookId}.xlsx`,
          sha256: "a".repeat(64),
          fileSizeBytes: 1024,
          zipEntryCount: 5,
          totalUncompressedBytes: 4096,
          compressionRatio: 4,
          sharedStringsCount: 0,
          worksheetCount: 1,
          hiddenSheetCount: 0,
          veryHiddenSheetCount: 0,
          totalFormulas: 0,
          totalErrorCells: 0,
          totalMergedRanges: 0,
          ingestionStatus: "PARSED",
          ingestionError: null,
          ingestedAt: "2026-11-29T00:00:00.000Z",
          createdAt: "2026-11-29T00:00:00.000Z",
          updatedAt: "2026-11-29T00:00:00.000Z",
        },
        worksheets: [
          {
            ...makeMockRowsPage(worksheetId).worksheet,
            workbookId,
          },
        ],
      };
    }

    function createHarness() {
      const coordinator = createXlsxRequestCoordinator();
      const state = {
        loadingWorkbook: false,
        loadingRows: false,
        errorMessage: null as string | null,
        retryRequest: null as RetryDescriptor | null,
        selectedWorkbook: null as XlsxWorkbookDetailDto | null,
        selectedWorksheetId: null as string | null,
        page: 1,
        limit: 50,
        onlyErrors: false,
        rowsPage: null as XlsxWorksheetRowsPageDto | null,
      };
      const callbacks: WorkbookFetchCallbacks = {
        setLoadingWorkbook: (v) => {
          state.loadingWorkbook = v;
        },
        setSelectedWorkbook: (wb) => {
          state.selectedWorkbook = wb;
        },
        setLoadingRows: (v) => {
          state.loadingRows = v;
        },
        setErrorMessage: (m) => {
          state.errorMessage = m;
        },
        setRetryRequest: (r) => {
          state.retryRequest = r;
        },
        setSelectedWorksheetId: (id) => {
          state.selectedWorksheetId = id;
        },
        setPage: (p) => {
          state.page = p;
        },
        setLimit: (l) => {
          state.limit = l;
        },
        setOnlyErrors: (b) => {
          state.onlyErrors = b;
        },
        setRowsPage: (data) => {
          state.rowsPage = data;
        },
      };
      return { coordinator, state, callbacks };
    }

    // 1 & 6 & 7 & 8: Rapid worksheet switching, stale response after newer success, stale error, stale finally
    {
      const { coordinator, state, callbacks } = createHarness();
      const d1 = createDeferred<Response>();
      const d2 = createDeferred<Response>();
      const d3 = createDeferred<Response>();
      const signals: AbortSignal[] = [];

      const mockFetch: typeof fetch = (_input, init) => {
        signals.push(init!.signal!);
        if (signals.length === 1) return d1.promise;
        if (signals.length === 2) return d2.promise;
        return d3.promise;
      };

      const p1 = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-1",
          nextPage: 1,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        mockFetch
      );
      const p2 = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-2",
          nextPage: 1,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        mockFetch
      );

      expect(signals[0].aborted).toBe(true);
      expect(state.loadingRows).toBe(true);

      // Stale p1 fails while p2 is still loading -> must NOT clear loadingRows or set errorMessage!
      d1.resolve(
        new Response(JSON.stringify({ error: { message: "Stale error" } }), {
          status: 500,
        })
      );
      await p1;
      expect(state.loadingRows).toBe(true);
      expect(state.errorMessage).toBeNull();

      // p2 succeeds
      d2.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-2")), { status: 200 })
      );
      await p2;
      expect(state.selectedWorksheetId).toBe("ws-2");
      expect(state.rowsPage?.worksheet.id).toBe("ws-2");
      expect(state.loadingRows).toBe(false);

      // Now p3 starts and p2 wasn't stale, but let's test stale response arriving after newer success (d3 resolves first, then another stale)
      const d4 = createDeferred<Response>();
      const p3 = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-3",
          nextPage: 1,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        mockFetch
      );
      const p4 = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-4",
          nextPage: 1,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        () => d4.promise
      );
      d4.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-4")), { status: 200 })
      );
      await p4;
      d3.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-3")), { status: 200 })
      );
      await p3;
      expect(state.selectedWorksheetId).toBe("ws-4");
      expect(state.rowsPage?.worksheet.id).toBe("ws-4");
    }

    // 2 & 3: Rapid workbook switching & workbook switch invalidates previous worksheet rows
    {
      const { coordinator, state, callbacks } = createHarness();
      const prevRowsDeferred = createDeferred<Response>();
      const wb1Deferred = createDeferred<Response>();
      const wb2Deferred = createDeferred<Response>();

      const staleRowsPromise = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-old",
          worksheetId: "ws-old",
          nextPage: 1,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        () => prevRowsDeferred.promise
      );

      let wbCalls = 0;
      const mockWbFetch: typeof fetch = (input) => {
        const url = String(input);
        if (url.includes("/rows")) {
          return Promise.resolve(
            new Response(JSON.stringify(makeMockRowsPage("ws-wb2")), {
              status: 200,
            })
          );
        }
        wbCalls++;
        return wbCalls === 1 ? wb1Deferred.promise : wb2Deferred.promise;
      };

      const w1 = executeLoadWorkbookDetail(
        coordinator,
        { projectId: projectAId, workbookId: "wb-1", limit: 50 },
        callbacks,
        mockWbFetch
      );
      const w2 = executeLoadWorkbookDetail(
        coordinator,
        { projectId: projectAId, workbookId: "wb-2", limit: 50 },
        callbacks,
        mockWbFetch
      );

      wb2Deferred.resolve(
        new Response(
          JSON.stringify(makeMockWorkbookDetail("wb-2", "ws-wb2")),
          { status: 200 }
        )
      );
      await w2;

      // Previous workbook's rows and wb-1 resolve late -> both must be ignored!
      prevRowsDeferred.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-old")), { status: 200 })
      );
      await staleRowsPromise;

      wb1Deferred.resolve(
        new Response(
          JSON.stringify(makeMockWorkbookDetail("wb-1", "ws-wb1")),
          { status: 200 }
        )
      );
      await w1;

      expect(state.selectedWorkbook?.workbook.id).toBe("wb-2");
      expect(state.selectedWorksheetId).toBe("ws-wb2");
      expect(state.rowsPage?.worksheet.id).toBe("ws-wb2");
      expect(state.loadingWorkbook).toBe(false);
    }

    // 4 & 5: Rapid pagination requests & rapid error-filter changes
    {
      const { coordinator, state, callbacks } = createHarness();
      const page2 = createDeferred<Response>();
      const page3Filter = createDeferred<Response>();
      let callIdx = 0;

      const mockPagFetch: typeof fetch = () => {
        callIdx++;
        return callIdx === 1 ? page2.promise : page3Filter.promise;
      };

      const pA = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-1",
          nextPage: 2,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        mockPagFetch
      );
      const pB = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-1",
          nextPage: 1,
          nextLimit: 25,
          nextOnlyErrors: true,
        },
        callbacks,
        mockPagFetch
      );

      page3Filter.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-1")), { status: 200 })
      );
      await pB;

      page2.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-1")), { status: 200 })
      );
      await pA;

      expect(state.page).toBe(1);
      expect(state.limit).toBe(25);
      expect(state.onlyErrors).toBe(true);
    }

    // 9: invalidateAll/unmount invalidates active requests and resets controller references
    {
      const { coordinator, state, callbacks } = createHarness();
      const d = createDeferred<Response>();
      let capturedSignal!: AbortSignal;

      const p = executeLoadWorksheetRows(
        coordinator,
        {
          projectId: projectAId,
          workbookId: "wb-1",
          worksheetId: "ws-1",
          nextPage: 1,
          nextLimit: 50,
          nextOnlyErrors: false,
        },
        callbacks,
        (_input, init) => {
          capturedSignal = init!.signal!;
          return d.promise;
        }
      );

      expect(coordinator.hasActiveRowsRequest()).toBe(true);
      coordinator.invalidateAll();
      expect(capturedSignal.aborted).toBe(true);
      expect(coordinator.hasActiveRowsRequest()).toBe(false);
      expect(coordinator.hasActiveWorkbookRequest()).toBe(false);

      d.resolve(
        new Response(JSON.stringify(makeMockRowsPage("ws-1")), { status: 200 })
      );
      await p;
      expect(state.rowsPage).toBeNull();
    }

    // 10: Workbook detail failure retains a valid retry descriptor
    {
      const { coordinator, state, callbacks } = createHarness();
      const ok = await executeLoadWorkbookDetail(
        coordinator,
        { projectId: projectAId, workbookId: "wb-fail", limit: 50 },
        callbacks,
        () =>
          Promise.resolve(
            new Response(
              JSON.stringify({ error: { message: "Workbook not found" } }),
              { status: 404 }
            )
          )
      );

      expect(ok).toBe(false);
      expect(state.errorMessage).toBe("Workbook not found");
      expect(state.retryRequest).toEqual({
        type: "workbook",
        workbookId: "wb-fail",
      });
      expect(state.loadingWorkbook).toBe(false);
    }
  });
});
