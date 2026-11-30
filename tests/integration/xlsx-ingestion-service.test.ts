import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { and, eq } from "drizzle-orm";
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDatabaseConnection, type DatabaseConnection } from "@/db";
import { runMigrations } from "@/db/migrate";
import {
  auditLogs,
  xlsxSheetRows,
  xlsxWorkbooks,
  xlsxWorksheets,
} from "@/db/schema";
import { registerProjectDataset, rescanProjectDataset } from "@/modules/datasets/service";
import { createProjectSchema } from "@/modules/projects/schemas";
import { createProject } from "@/modules/projects/service";
import {
  getWorkbookDetail,
  getWorksheetRows,
  ingestManifestXlsxFile,
  XlsxServiceError,
} from "@/modules/xlsx/ingestion-service";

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
    localHeader.writeUInt16LE(0, 6);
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

function buildSyntheticFormulaAndErrorXlsx(rowCount: number): Buffer {
  const rowsXml: string[] = [
    `<row r="1">
      <c r="A1" t="n"><f>SUM(B1:B2)</f><v>150.5</v></c>
      <c r="B1"><f>SUM(C1:C2)</f><v/></c>
      <c r="C1"><f>SUM(D1:D2)</f></c>
      <c r="D1" t="e"><f>1/0</f><v>#DIV/0!</v></c>
      <c r="E1" t="e"><v>#REF!</v></c>
      <c r="F1" t="e"><v>#CUSTOM_ERR!</v></c>
    </row>`,
  ];
  for (let r = 2; r <= rowCount; r++) {
    rowsXml.push(
      `<row r="${r}"><c r="A${r}" t="n"><v>${r * 10}</v></c></row>`
    );
  }

  return buildZipBuffer([
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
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
    <sheet name="Estimate " sheetId="1" state="visible" r:id="rId1"/>
    <sheet name="HiddenRates" sheetId="2" state="veryHidden" r:id="rId2"/>
  </sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
</Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowsXml.join("")}</sheetData>
  <mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>
</worksheet>`,
    },
    {
      name: "xl/worksheets/sheet2.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData><row r="1"><c r="A1" t="n"><v>99</v></c></row></sheetData>
</worksheet>`,
    },
  ]);
}

describe("Module 5.1B-3 — XLSX Ingestion Service & Persistence", () => {
  let conn: DatabaseConnection;
  let projectAId: string;
  let projectBId: string;
  let tempWorkspace: string;
  let tempDatasetDir: string;

  beforeEach(async () => {
    conn = createDatabaseConnection({ url: ":memory:" });
    await runMigrations(conn);

    const projectA = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-51B3-A",
        name: "XLSX Ingestion Test Project A",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 32,
        projectType: "HAM",
      }),
      conn.db
    );
    projectAId = projectA.id;

    const projectB = await createProject(
      createProjectSchema.parse({
        projectCode: "NHAI-51B3-B",
        name: "XLSX Ingestion Test Project B",
        highwayNumber: "NH-753B",
        state: "Gujarat",
        corridorLengthKm: 18,
        projectType: "EPC",
      }),
      conn.db
    );
    projectBId = projectB.id;

    tempWorkspace = mkdtempSync(path.join(os.tmpdir(), "nhai-51b3-ws-"));
    tempDatasetDir = path.join(tempWorkspace, "data", "nhai-test");
    mkdirSync(path.join(tempDatasetDir, "04-PATSC"), { recursive: true });
  });

  afterEach(() => {
    conn.client.close();
    if (tempWorkspace) {
      rmSync(tempWorkspace, { recursive: true, force: true });
    }
  });

  it("ingests registered XLSX with 250-row batches, formulas, cached states, errors, hidden sheets, merged cells, and audit log", async () => {
    const xlsxPath = path.join(tempDatasetDir, "04-PATSC", "estimate-520.xlsx");
    writeFileSync(xlsxPath, buildSyntheticFormulaAndErrorXlsx(520));
    const notesPath = path.join(tempDatasetDir, "DATASET_INVENTORY.md");
    writeFileSync(notesPath, "# Inventory\n");

    const reg = await registerProjectDataset(
      projectAId,
      { datasetName: "NH Test", datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    const xlsxManifestFile = reg.detail.files.find((f) =>
      f.relativePath.endsWith("estimate-520.xlsx")
    )!;
    const mdManifestFile = reg.detail.files.find((f) =>
      f.relativePath.endsWith("DATASET_INVENTORY.md")
    )!;

    const batchLog: Array<{ sheetIndex: number; batchIndex: number; count: number }> = [];
    const result = await ingestManifestXlsxFile(
      projectAId,
      xlsxManifestFile.id,
      undefined,
      {
        db: conn.db,
        workspaceRoot: tempWorkspace,
        onBeforeRowBatchInsert: (ctx) => {
          batchLog.push({
            sheetIndex: ctx.sheetIndex,
            batchIndex: ctx.batchIndex,
            count: ctx.rowCountInBatch,
          });
        },
      }
    );

    expect(result.cached).toBe(false);
    expect(result.reprocessed).toBe(false);
    expect(result.detail.workbook.ingestionStatus).toBe("PARSED");
    expect(result.detail.workbook.worksheetCount).toBe(2);
    expect(result.detail.workbook.veryHiddenSheetCount).toBe(1);
    expect(result.detail.workbook.totalFormulas).toBe(4);
    expect(result.detail.workbook.totalErrorCells).toBe(3);
    expect(result.detail.workbook.totalMergedRanges).toBe(1);

    // 520 rows -> 250, 250, 20; sheet 2 has 1 row -> 1
    expect(batchLog).toEqual([
      { sheetIndex: 1, batchIndex: 0, count: 250 },
      { sheetIndex: 1, batchIndex: 1, count: 250 },
      { sheetIndex: 1, batchIndex: 2, count: 20 },
      { sheetIndex: 2, batchIndex: 0, count: 1 },
    ]);

    const ws1 = result.detail.worksheets[0];
    const ws2 = result.detail.worksheets[1];
    expect(ws1.sheetName).toBe("Estimate ");
    expect(ws1.visibilityState).toBe("visible");
    expect(ws1.mergedRanges).toEqual(["A1:B1"]);
    expect(ws1.formulasWithCachedValue).toBe(2);
    expect(ws1.formulasWithEmptyCachedElement).toBe(1);
    expect(ws1.formulasWithoutCachedElement).toBe(1);
    expect(ws1.formulaErrorCount).toBe(1);
    expect(ws1.nonFormulaErrorCount).toBe(2);
    expect(ws1.unknownErrorCount).toBe(1);
    expect(ws2.sheetName).toBe("HiddenRates");
    expect(ws2.visibilityState).toBe("veryHidden");

    const page1 = await getWorksheetRows(
      projectAId,
      ws1.id,
      { offset: 0, limit: 10 },
      { db: conn.db }
    );
    expect(page1.totalRows).toBe(520);
    expect(page1.rows[0].hasFormula).toBe(true);
    expect(page1.rows[0].hasError).toBe(true);
    expect(page1.rows[0].hasEmptyCachedFormula).toBe(true);
    expect(page1.rows[0].cells[0]).toMatchObject({
      address: "A1",
      formula: "SUM(B1:B2)",
      cachedValue: 150.5,
      cachedValueState: "PRESENT",
      isMergedAnchor: true,
      mergeRange: "A1:B1",
    });
    expect(page1.rows[0].cells[1]).toMatchObject({
      address: "B1",
      cachedValue: null,
      cachedValueState: "EMPTY_ELEMENT",
    });
    expect(page1.rows[0].cells[2]).toMatchObject({
      address: "C1",
      cachedValue: null,
      cachedValueState: "MISSING_ELEMENT",
    });
    expect(page1.rows[0].cells[3]).toMatchObject({
      address: "D1",
      errorLiteral: "#DIV/0!",
      isFormulaError: true,
    });
    expect(page1.rows[0].cells[4]).toMatchObject({
      address: "E1",
      errorLiteral: "#REF!",
      isFormulaError: false,
    });
    expect(page1.rows[0].cells[5]).toMatchObject({
      address: "F1",
      errorLiteral: "UNKNOWN_ERROR",
      isUnknownError: true,
    });

    const auditEntries = await conn.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.projectId, projectAId),
          eq(auditLogs.action, "XLSX_INGESTED")
        )
      );
    expect(auditEntries).toHaveLength(1);

    // Non-.xlsx manifest file rejected
    await expect(
      ingestManifestXlsxFile(projectAId, mdManifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempWorkspace,
      })
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });

    // Cross-project isolation enforced across all 3 service functions
    await expect(
      ingestManifestXlsxFile(projectBId, xlsxManifestFile.id, undefined, {
        db: conn.db,
        workspaceRoot: tempWorkspace,
      })
    ).rejects.toMatchObject({ code: "MANIFEST_FILE_NOT_FOUND" });

    await expect(
      getWorkbookDetail(projectBId, result.detail.workbook.id, { db: conn.db })
    ).rejects.toMatchObject({ code: "WORKBOOK_NOT_FOUND" });

    await expect(
      getWorksheetRows(projectBId, ws1.id, undefined, { db: conn.db })
    ).rejects.toMatchObject({ code: "WORKSHEET_NOT_FOUND" });
  });

  it("supports idempotent repeat ingestion and forced reprocessing", async () => {
    const xlsxPath = path.join(tempDatasetDir, "04-PATSC", "idempotent.xlsx");
    writeFileSync(xlsxPath, buildSyntheticFormulaAndErrorXlsx(5));

    const reg = await registerProjectDataset(
      projectAId,
      { datasetName: "NH Idempotent", datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    const fileId = reg.detail.files[0].id;

    const first = await ingestManifestXlsxFile(projectAId, fileId, undefined, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });
    expect(first.cached).toBe(false);
    expect(first.reprocessed).toBe(false);

    const repeat = await ingestManifestXlsxFile(projectAId, fileId, undefined, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });
    expect(repeat.cached).toBe(true);
    expect(repeat.reprocessed).toBe(false);
    expect(repeat.detail.workbook.id).toBe(first.detail.workbook.id);

    const forced = await ingestManifestXlsxFile(
      projectAId,
      fileId,
      { force: true },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    expect(forced.cached).toBe(false);
    expect(forced.reprocessed).toBe(true);
    expect(forced.detail.workbook.id).not.toBe(first.detail.workbook.id);

    const wbRows = await conn.db.select().from(xlsxWorkbooks);
    expect(wbRows).toHaveLength(1);
  });

  it("rejects SHA-256 mismatch and missing source files", async () => {
    const xlsxPath = path.join(tempDatasetDir, "04-PATSC", "tampered.xlsx");
    writeFileSync(xlsxPath, buildSyntheticFormulaAndErrorXlsx(3));

    const reg = await registerProjectDataset(
      projectAId,
      { datasetName: "NH Tamper", datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    const fileId = reg.detail.files[0].id;

    // Modify file on disk without rescanning manifest
    writeFileSync(xlsxPath, buildSyntheticFormulaAndErrorXlsx(4));
    await expect(
      ingestManifestXlsxFile(projectAId, fileId, undefined, {
        db: conn.db,
        workspaceRoot: tempWorkspace,
      })
    ).rejects.toBeInstanceOf(XlsxServiceError);
    await expect(
      ingestManifestXlsxFile(projectAId, fileId, undefined, {
        db: conn.db,
        workspaceRoot: tempWorkspace,
      })
    ).rejects.toMatchObject({ code: "SHA256_MISMATCH" });

    // Remove file from disk
    unlinkSync(xlsxPath);
    await expect(
      ingestManifestXlsxFile(projectAId, fileId, undefined, {
        db: conn.db,
        workspaceRoot: tempWorkspace,
      })
    ).rejects.toMatchObject({ code: "SOURCE_FILE_MISSING" });
  });

  it("rolls back completely on mid-ingestion DB failure and preserves prior successful data on failed re-ingestion", async () => {
    const xlsxPath = path.join(tempDatasetDir, "04-PATSC", "rollback.xlsx");
    writeFileSync(xlsxPath, buildSyntheticFormulaAndErrorXlsx(300));

    const reg = await registerProjectDataset(
      projectAId,
      { datasetName: "NH Rollback", datasetRoot: "data/nhai-test" },
      { db: conn.db, workspaceRoot: tempWorkspace }
    );
    const fileId = reg.detail.files[0].id;

    // 1. Deliberate failure on second batch of initial ingestion -> zero partial records
    await expect(
      ingestManifestXlsxFile(projectAId, fileId, undefined, {
        db: conn.db,
        workspaceRoot: tempWorkspace,
        onBeforeRowBatchInsert: ({ batchIndex }) => {
          if (batchIndex === 1) {
            throw new Error("SYNTHETIC_MID_INGESTION_DB_FAILURE");
          }
        },
      })
    ).rejects.toThrow("SYNTHETIC_MID_INGESTION_DB_FAILURE");

    expect(await conn.db.select().from(xlsxWorkbooks)).toHaveLength(0);
    expect(await conn.db.select().from(xlsxWorksheets)).toHaveLength(0);
    expect(await conn.db.select().from(xlsxSheetRows)).toHaveLength(0);
    expect(
      await conn.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.action, "XLSX_INGESTED"))
    ).toHaveLength(0);

    // 2. Successful initial ingestion
    const initial = await ingestManifestXlsxFile(projectAId, fileId, undefined, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });
    const wbId = initial.detail.workbook.id;

    // 3. Re-ingest with corrupted file after rescan -> fails validation BEFORE deleting prior data
    const wbBuilder = new ExcelJS.Workbook();
    wbBuilder.addWorksheet("Temp");
    await wbBuilder.xlsx.writeFile(xlsxPath);
    writeFileSync(xlsxPath, Buffer.from("corrupt-xlsx-bytes"));
    await rescanProjectDataset(projectAId, reg.detail.manifest.id, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });

    await expect(
      ingestManifestXlsxFile(
        projectAId,
        fileId,
        { force: true },
        { db: conn.db, workspaceRoot: tempWorkspace }
      )
    ).rejects.toMatchObject({ code: "MALFORMED_XLSX" });

    // Prior successful data remains intact!
    const preserved = await getWorkbookDetail(projectAId, wbId, { db: conn.db });
    expect(preserved.workbook.id).toBe(wbId);
    expect(preserved.worksheets[0].rowCount).toBe(300);

    // 4. Valid file + mid-transaction failure during forced re-ingestion -> rolls back to prior successful data!
    writeFileSync(xlsxPath, buildSyntheticFormulaAndErrorXlsx(310));
    await rescanProjectDataset(projectAId, reg.detail.manifest.id, {
      db: conn.db,
      workspaceRoot: tempWorkspace,
    });

    await expect(
      ingestManifestXlsxFile(
        projectAId,
        fileId,
        { force: true },
        {
          db: conn.db,
          workspaceRoot: tempWorkspace,
          onBeforeRowBatchInsert: ({ batchIndex }) => {
            if (batchIndex === 1) {
              throw new Error("SYNTHETIC_REINGESTION_DB_FAILURE");
            }
          },
        }
      )
    ).rejects.toThrow("SYNTHETIC_REINGESTION_DB_FAILURE");

    const stillPreserved = await getWorkbookDetail(projectAId, wbId, {
      db: conn.db,
    });
    expect(stillPreserved.workbook.id).toBe(wbId);
    expect(stillPreserved.worksheets[0].rowCount).toBe(300);
    expect(await conn.db.select().from(xlsxSheetRows)).toHaveLength(301);
  });
});
