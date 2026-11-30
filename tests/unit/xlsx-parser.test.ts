import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import ExcelJS from "exceljs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  parseXlsxWorkbookStreaming,
} from "../../src/modules/xlsx/parser";
import {
  resolvePackageRelationshipTarget,
  runXlsxPreflight,
} from "../../src/modules/xlsx/preflight";
import {
  XLSX_SECURITY_LIMITS,
  XlsxParseError,
  type ParsedXlsxWorksheet,
} from "../../src/modules/xlsx/types";

interface ZipEntryInput {
  name: string;
  content: Buffer | string;
  compress?: boolean;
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
    const useDeflate = entry.compress !== false;
    const compressedBuf = useDeflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressedBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function buildMinimalXlsx(overrides: {
  workbookXml?: string;
  workbookRelsXml?: string;
  sheet1Xml?: string;
  sharedStringsXml?: string;
  stylesXml?: string;
  extraEntries?: ZipEntryInput[];
}): Buffer {
  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml =
    overrides.workbookXml ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Sheet1" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml =
    overrides.workbookRelsXml ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`;

  const sheet1Xml =
    overrides.sheet1Xml ??
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="n"><v>42</v></c>
    </row>
  </sheetData>
</worksheet>`;

  const entries: ZipEntryInput[] = [
    { name: "[Content_Types].xml", content: contentTypesXml },
    { name: "_rels/.rels", content: rootRelsXml },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
    { name: "xl/worksheets/sheet1.xml", content: sheet1Xml },
  ];

  if (overrides.sharedStringsXml) {
    entries.push({
      name: "xl/sharedStrings.xml",
      content: overrides.sharedStringsXml,
    });
  }
  if (overrides.stylesXml) {
    entries.push({
      name: "xl/styles.xml",
      content: overrides.stylesXml,
    });
  }
  if (overrides.extraEntries) {
    entries.push(...overrides.extraEntries);
  }

  return buildZipBuffer(entries);
}

describe("XLSX security pre-flight and streaming parser", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nhai-xlsx-test-"));
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeTempFile(name: string, data: Buffer | string): string {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, data);
    return filePath;
  }

  it("1-5. preserves formula cached states (PRESENT, EMPTY_ELEMENT, MISSING_ELEMENT), formula/non-formula errors, and unknown t='e' literals", async () => {
    const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="n"><f>SUM(B1:B2)</f><v>150.5</v></c>
      <c r="B1"><f>SUM(C1:C2)</f><v/></c>
      <c r="C1"><f>SUM(D1:D2)</f></c>
    </row>
    <row r="2">
      <c r="A2" t="e"><f>1/0</f><v>#DIV/0!</v></c>
      <c r="B2" t="e"><v>#REF!</v></c>
      <c r="C2" t="e"><f>VLOOKUP(A1,Z1:Z5,1,0)</f><v>#N/A</v></c>
      <c r="D2" t="e"><v>#VALUE!</v></c>
      <c r="E2" t="e"><v>#CUSTOM_ERR!</v></c>
    </row>
  </sheetData>
</worksheet>`;

    const filePath = writeTempFile(
      "formulas-and-errors.xlsx",
      buildMinimalXlsx({ sheet1Xml }),
    );
    const parsed = await parseXlsxWorkbookStreaming(filePath);
    const rows = parsed.worksheets[0].rows;

    const row1 = rows[0].cells;
    expect(row1[0]).toMatchObject({
      address: "A1",
      formula: "SUM(B1:B2)",
      cachedValue: 150.5,
      cachedValueState: "PRESENT",
      valueType: "FORMULA",
      isFormulaError: false,
      errorLiteral: null,
    });
    expect(row1[1]).toMatchObject({
      address: "B1",
      formula: "SUM(C1:C2)",
      cachedValue: null,
      cachedValueState: "EMPTY_ELEMENT",
      valueType: "FORMULA",
      isFormulaError: false,
      errorLiteral: null,
    });
    expect(row1[2]).toMatchObject({
      address: "C1",
      formula: "SUM(D1:D2)",
      cachedValue: null,
      cachedValueState: "MISSING_ELEMENT",
      valueType: "FORMULA",
      isFormulaError: false,
      errorLiteral: null,
    });

    const row2 = rows[1].cells;
    expect(row2[0]).toMatchObject({
      address: "A2",
      formula: "1/0",
      cachedValue: "#DIV/0!",
      cachedValueState: "PRESENT",
      valueType: "FORMULA",
      isFormulaError: true,
      errorLiteral: "#DIV/0!",
      isUnknownError: false,
    });
    expect(row2[1]).toMatchObject({
      address: "B2",
      formula: null,
      rawValue: "#REF!",
      valueType: "ERROR",
      isFormulaError: false,
      errorLiteral: "#REF!",
      isUnknownError: false,
    });
    expect(row2[2]).toMatchObject({
      address: "C2",
      formula: "VLOOKUP(A1,Z1:Z5,1,0)",
      cachedValue: "#N/A",
      valueType: "FORMULA",
      isFormulaError: true,
      errorLiteral: "#N/A",
      isUnknownError: false,
    });
    expect(row2[3]).toMatchObject({
      address: "D2",
      formula: null,
      rawValue: "#VALUE!",
      valueType: "ERROR",
      isFormulaError: false,
      errorLiteral: "#VALUE!",
      isUnknownError: false,
    });
    expect(row2[4]).toMatchObject({
      address: "E2",
      formula: null,
      rawValue: "#CUSTOM_ERR!",
      valueType: "ERROR",
      isFormulaError: false,
      errorLiteral: "UNKNOWN_ERROR",
      isUnknownError: true,
    });
  });

  it("6-10. parses ExcelJS workbook with visible/hidden/veryHidden sheets, trailing spaces, hidden rows/cols, merged cells, shared strings, dates, percentages, and currency formats", async () => {
    const wb = new ExcelJS.Workbook();

    const visibleSheet = wb.addWorksheet("Abs-SR(RE) ");
    visibleSheet.state = "visible";

    // Hidden column range B:D (3 columns) and single hidden column F
    visibleSheet.getColumn(2).hidden = true;
    visibleSheet.getColumn(3).hidden = true;
    visibleSheet.getColumn(4).hidden = true;
    visibleSheet.getColumn(6).hidden = true;

    const r1 = visibleSheet.getRow(1);
    r1.getCell(1).value = "NH-753B Road Estimate";
    r1.getCell(2).value = "Hidden Col B";
    visibleSheet.mergeCells("A1:C1");

    const r2 = visibleSheet.getRow(2);
    r2.hidden = true;
    r2.getCell(1).value = -125.5;

    const r3 = visibleSheet.getRow(3);
    r3.getCell(1).value = new Date(Date.UTC(2026, 8, 15));
    r3.getCell(1).numFmt = "dd-mm-yyyy";

    r3.getCell(2).value = 0.18;
    r3.getCell(2).numFmt = "0.00%";

    r3.getCell(3).value = 1234567.89;
    r3.getCell(3).numFmt = '"₹"#,##0.00';

    const hiddenSheet = wb.addWorksheet("HiddenWork");
    hiddenSheet.state = "hidden";
    hiddenSheet.getCell("A1").value = "Internal note";

    const veryHiddenSheet = wb.addWorksheet("VeryHiddenRates");
    veryHiddenSheet.state = "veryHidden";
    veryHiddenSheet.getCell("A1").value = 999;

    const filePath = path.join(tempDir, "rich-exceljs.xlsx");
    await wb.xlsx.writeFile(filePath);

    const streamedSheets: ParsedXlsxWorksheet[] = [];
    const parsed = await parseXlsxWorkbookStreaming(filePath, {
      collectRowsInMemory: false,
      onWorksheet: (ws) => {
        streamedSheets.push(ws);
      },
    });

    expect(parsed.worksheets).toHaveLength(3);
    expect(parsed.preflight.worksheets).toHaveLength(3);
    expect(parsed.worksheets[0].rows).toEqual([]); // collectRowsInMemory: false
    expect(streamedSheets).toHaveLength(3);

    const s1 = streamedSheets[0];
    expect(s1.sheetName).toBe("Abs-SR(RE) ");
    expect(s1.visibilityState).toBe("visible");
    expect(s1.hiddenRowCount).toBe(1);
    expect(s1.hiddenColCount).toBe(4);
    expect(s1.hiddenColRanges).toEqual([
      { min: 2, max: 2, count: 1 },
      { min: 3, max: 3, count: 1 },
      { min: 4, max: 4, count: 1 },
      { min: 6, max: 6, count: 1 },
    ]);
    expect(s1.mergedRanges).toEqual(["A1:C1"]);

    expect(s1.rows[0].cells[0]).toMatchObject({
      address: "A1",
      rawValue: "NH-753B Road Estimate",
      isMergedAnchor: true,
      mergeRange: "A1:C1",
    });
    expect(s1.rows[1].isHidden).toBe(true);
    expect(s1.rows[1].cells[0].rawValue).toBe(-125.5);

    expect(s1.rows[2].cells[0]).toMatchObject({
      address: "A3",
      numFmt: "dd-mm-yyyy",
      numberCategory: "DATE",
    });
    expect(s1.rows[2].cells[1]).toMatchObject({
      address: "B3",
      rawValue: 0.18,
      numFmtId: 10,
      numberCategory: "PERCENTAGE",
    });
    expect(s1.rows[2].cells[2]).toMatchObject({
      address: "C3",
      rawValue: 1234567.89,
      numFmt: '"₹"#,##0.00',
      numberCategory: "CURRENCY",
    });

    expect(streamedSheets[1]).toMatchObject({
      sheetName: "HiddenWork",
      visibilityState: "hidden",
    });
    expect(streamedSheets[2]).toMatchObject({
      sheetName: "VeryHiddenRates",
      visibilityState: "veryHidden",
    });

    // Also verify OOXML ranged <col min="2" max="5" hidden="1"/> counting
    const rangedColXlsx = writeTempFile(
      "ranged-hidden-cols.xlsx",
      buildMinimalXlsx({
        sheet1Xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="2" max="5" width="10" hidden="1"/>
  </cols>
  <sheetData>
    <row r="1"><c r="A1" t="n"><v>1</v></c></row>
  </sheetData>
</worksheet>`,
      }),
    );
    const rangedParsed = await parseXlsxWorkbookStreaming(rangedColXlsx);
    expect(rangedParsed.worksheets[0].hiddenColCount).toBe(4);
    expect(rangedParsed.worksheets[0].hiddenColRanges).toEqual([
      { min: 2, max: 5, count: 4 },
    ]);
  });

  it("11. enforces ZIP entry count limit and compression ratio limit", async () => {
    // Ratio > 100x: 20,000 zero bytes compresses to ~35 bytes (~570x)
    const bombBuffer = Buffer.alloc(20_000, 0);
    const ratioBombPath = writeTempFile(
      "ratio-bomb.xlsx",
      buildMinimalXlsx({
        extraEntries: [{ name: "xl/media/bomb.bin", content: bombBuffer }],
      }),
    );

    await expect(runXlsxPreflight(ratioBombPath)).rejects.toMatchObject({
      name: "XlsxParseError",
      code: "COMPRESSION_RATIO_EXCEEDED",
    });

    // Entry count > 5000
    const manyEntries: ZipEntryInput[] = [];
    for (let i = 0; i < XLSX_SECURITY_LIMITS.maxZipEntries + 1; i++) {
      manyEntries.push({
        name: `e/${i}.txt`,
        content: Buffer.alloc(0),
        compress: false,
      });
    }
    const manyEntriesPath = writeTempFile(
      "too-many-entries.xlsx",
      buildZipBuffer(manyEntries),
    );

    await expect(runXlsxPreflight(manyEntriesPath)).rejects.toMatchObject({
      name: "XlsxParseError",
      code: "TOO_MANY_ZIP_ENTRIES",
    });
  }, 15_000);

  it("12. rejects external relationships (TargetMode='External'), URI schemes, and .. traversal", async () => {
    expect(() =>
      resolvePackageRelationshipTarget(
        "xl",
        "https://evil.example.com/payload.xml",
        "External",
        "rId1",
      ),
    ).toThrowError(XlsxParseError);

    expect(() =>
      resolvePackageRelationshipTarget(
        "xl",
        "file:///etc/passwd",
        undefined,
        "rId2",
      ),
    ).toThrowError(XlsxParseError);

    expect(() =>
      resolvePackageRelationshipTarget(
        "xl",
        "../../outside.xml",
        undefined,
        "rId3",
      ),
    ).toThrowError(XlsxParseError);

    const externalRelXlsx = writeTempFile(
      "external-rel.xlsx",
      buildMinimalXlsx({
        workbookRelsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="https://evil.example.com/sheet1.xml" TargetMode="External"/>
</Relationships>`,
      }),
    );

    await expect(runXlsxPreflight(externalRelXlsx)).rejects.toMatchObject({
      code: "EXTERNAL_RELATIONSHIP_REJECTED",
    });
  });

  it("13. rejects DTD / XXE declarations in XML entries", async () => {
    const xxePath = writeTempFile(
      "xxe.xlsx",
      buildMinimalXlsx({
        sheet1Xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!DOCTYPE worksheet [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData/>
</worksheet>`,
      }),
    );

    await expect(parseXlsxWorkbookStreaming(xxePath)).rejects.toMatchObject({
      code: "DTD_OR_ENTITY_REJECTED",
    });
  });

  it("14. rejects malformed, empty, and missing XLSX files", async () => {
    const missingPath = path.join(tempDir, "does-not-exist.xlsx");
    await expect(runXlsxPreflight(missingPath)).rejects.toMatchObject({
      code: "FILE_NOT_FOUND",
    });

    const emptyPath = writeTempFile("empty.xlsx", Buffer.alloc(0));
    await expect(runXlsxPreflight(emptyPath)).rejects.toMatchObject({
      code: "FILE_EMPTY",
    });

    const corruptPath = writeTempFile(
      "corrupt.xlsx",
      Buffer.from("not-a-zip-archive"),
    );
    await expect(runXlsxPreflight(corruptPath)).rejects.toMatchObject({
      code: "MALFORMED_XLSX",
    });
  });
});
