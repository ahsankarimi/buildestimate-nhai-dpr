import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openValidatedPptxArchive,
  parsePptxPresentationStreaming,
  PPTX_SECURITY_LIMITS,
  runPptxPreflight,
  streamPptxEntryWithSax,
  type PptxSlideExtractionResult,
} from "../../src/modules/pptx";

interface ZipEntryInput {
  name: string;
  content: Buffer | string;
  compress?: boolean;
  bitFlag?: number;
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
    const bitFlag = entry.bitFlag ?? 0;
    const crc = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(bitFlag, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, compressedBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(bitFlag, 8);
    centralHeader.writeUInt16LE(method, 10);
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

function buildMinimalPptx(overrides?: {
  contentTypesXml?: string;
  rootRelsXml?: string;
  presentationXml?: string;
  presentationRelsXml?: string;
  slide1Xml?: string;
  extraEntries?: ZipEntryInput[];
}): Buffer {
  const entries: ZipEntryInput[] = [
    {
      name: "[Content_Types].xml",
      content:
        overrides?.contentTypesXml ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content:
        overrides?.rootRelsXml ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
    },
    {
      name: "ppt/presentation.xml",
      content:
        overrides?.presentationXml ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId1"/>
  </p:sldIdLst>
  <p:sldSz cx="9144000" cy="6858000"/>
</p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      content:
        overrides?.presentationRelsXml ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
    },
    {
      name: "ppt/slides/slide1.xml",
      content:
        overrides?.slide1Xml ??
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>NH-753B PATSC Overview</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`,
    },
  ];

  if (overrides?.extraEntries) {
    entries.push(...overrides.extraEntries);
  }
  return buildZipBuffer(entries);
}

describe("Module 5.2A — PPTX Security Preflight & Slide-Wise Extraction", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "nhai-pptx-test-"));
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function writeTemp(name: string, buf: Buffer | string): string {
    const p = path.join(tempDir, name);
    fs.writeFileSync(p, buf);
    return p;
  }

  function sha256File(p: string): string {
    return createHash("sha256").update(fs.readFileSync(p)).digest("hex");
  }

  it("1 & 24. parses minimal PPTX cleanly without modifying source file", async () => {
    const filePath = writeTemp("minimal.pptx", buildMinimalPptx());
    const beforeHash = sha256File(filePath);

    const parsed = await parsePptxPresentationStreaming(filePath, {
      sourceDocumentId: "doc-1",
      sourceFileHash: beforeHash,
    });

    expect(parsed.totalSlides).toBe(1);
    expect(parsed.metadata.slideWidthEmu).toBe(9144000);
    expect(parsed.slides[0].slideTitle).toBe("NH-753B PATSC Overview");
    expect(parsed.slides[0].items[0]).toMatchObject({
      sourceDocumentId: "doc-1",
      sourceFileHash: beforeHash,
      slideNumber: 1,
      slideOrder: 1,
      sourcePartPath: "ppt/slides/slide1.xml",
      shapeId: "2",
      shapeName: "Title 1",
      contentType: "SLIDE_TITLE",
      extractionStatus: "EXTRACTED",
    });
    expect(sha256File(filePath)).toBe(beforeHash);
  });

  it("2-9. resolves presentation order from relationships, hidden slides, grouped shapes, tables/merged cells, notes, charts, media, and OLE warnings", async () => {
    const pptxBuf = buildMinimalPptx({
      presentationXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="257" r:id="rId2"/>
    <p:sldId id="256" r:id="rId1"/>
  </p:sldIdLst>
</p:presentation>`,
      presentationRelsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
</Relationships>`,
      slide1Xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld show="0" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="10" name="Group 1"/></p:nvGrpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="11" name="Grouped Box"/><p:nvPr/></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>Inside Group</a:t></a:r></a:p></p:txBody>
        </p:sp>
      </p:grpSp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="12" name="Table 1"/></p:nvGraphicFramePr>
        <a:graphic><a:graphicData>
          <a:tbl>
            <a:tr>
              <a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>Merged Header</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc hMerge="1"><a:txBody><a:p/></a:txBody></a:tc>
            </a:tr>
            <a:tr>
              <a:tc><a:txBody><a:p><a:r><a:t>Item A</a:t></a:r></a:p></a:txBody></a:tc>
              <a:tc><a:txBody><a:p/></a:txBody></a:tc>
            </a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
      extraEntries: [
        {
          name: "ppt/slides/slide2.xml",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Title 2"/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>First Presented Slide</a:t></a:r><a:br/><a:r><a:t>Line 2</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>`,
        },
        {
          name: "ppt/slides/_rels/slide2.xml.rels",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="../embeddings/oleObject1.bin"/>
</Relationships>`,
        },
        {
          name: "ppt/notesSlides/notesSlide1.xml",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker Note Text</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>`,
        },
        {
          name: "ppt/charts/chart1.xml",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>Cost Breakdown</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea><c:barChart><c:ser><c:tx><c:v>Civil Works</c:v></c:tx></c:ser></c:barChart></c:plotArea>
  </c:chart>
</c:chartSpace>`,
        },
        { name: "ppt/media/image1.png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
        { name: "ppt/embeddings/oleObject1.bin", content: Buffer.from("OLE") },
        { name: "ppt/vbaProject.bin", content: Buffer.from("VBA") },
      ],
    });

    const filePath = writeTemp("rich.pptx", pptxBuf);
    const parsed = await parsePptxPresentationStreaming(filePath);

    // Slide 2 in filename is presentation slideOrder 1
    expect(parsed.totalSlides).toBe(2);
    expect(parsed.hiddenSlideCount).toBe(1);
    expect(parsed.preflight.hasVbaMacros).toBe(true);
    expect(parsed.preflight.oleObjectCount).toBe(1);

    const first = parsed.slides[0];
    expect(first.slideOrder).toBe(1);
    expect(first.sourcePartPath).toBe("ppt/slides/slide2.xml");
    expect(first.slideTitle).toBe("First Presented Slide\nLine 2");
    expect(first.notesText).toBe("Speaker Note Text");
    expect(first.items.some((i) => i.contentType === "SPEAKER_NOTE")).toBe(true);
    expect(first.chartReferences[0]).toMatchObject({
      chartTitle: "Cost Breakdown",
      seriesNames: ["Civil Works"],
    });
    expect(first.mediaReferences[0]).toMatchObject({
      targetPartPath: "ppt/media/image1.png",
      mediaType: "IMAGE",
    });
    expect(first.unsupportedObjects).toContain("ppt/embeddings/oleObject1.bin");

    const second = parsed.slides[1];
    expect(second.slideOrder).toBe(2);
    expect(second.sourcePartPath).toBe("ppt/slides/slide1.xml");
    expect(second.isHidden).toBe(true);
    expect(second.items.some((i) => i.text === "Inside Group")).toBe(true);
    expect(second.tables[0]).toMatchObject({
      tableIndex: 0,
      rowCount: 2,
      colCount: 2,
      hasMergedCells: true,
      extractionStatus: "NEEDS_REVIEW",
    });
    expect(second.tables[0].rows[1].cells[1].isEmpty).toBe(true);
  });

  it("10-22. enforces all ZIP/XML/relationship security rejections", async () => {
    // 10. Missing required part
    const missingPartPath = writeTemp(
      "missing-part.pptx",
      buildZipBuffer([{ name: "_rels/.rels", content: "<Relationships/>" }])
    );
    await expect(runPptxPreflight(missingPartPath)).rejects.toMatchObject({
      code: "MISSING_REQUIRED_PART",
    });

    // 11. Invalid ZIP
    const invalidZipPath = writeTemp("invalid.pptx", Buffer.from("not-a-zip"));
    await expect(runPptxPreflight(invalidZipPath)).rejects.toMatchObject({
      code: "MALFORMED_PPTX",
    });

    // 12. ZIP path traversal
    const traversalPath = writeTemp(
      "traversal.pptx",
      buildZipBuffer([{ name: "../escape.xml", content: "<x/>" }])
    );
    await expect(runPptxPreflight(traversalPath)).rejects.toMatchObject({
      code: "ZIP_PATH_TRAVERSAL_REJECTED",
    });

    // 13. Duplicate normalized paths
    const dupPath = writeTemp(
      "duplicate.pptx",
      buildZipBuffer([
        { name: "ppt/slides/slide1.xml", content: "<x/>" },
        { name: "ppt\\slides\\slide1.xml", content: "<y/>" },
      ])
    );
    await expect(runPptxPreflight(dupPath)).rejects.toMatchObject({
      code: "DUPLICATE_ZIP_ENTRY",
    });

    // 14. Encrypted ZIP entry
    const encryptedPath = writeTemp(
      "encrypted.pptx",
      buildZipBuffer([{ name: "ppt/presentation.xml", content: "<x/>", bitFlag: 0x1 }])
    );
    await expect(runPptxPreflight(encryptedPath)).rejects.toMatchObject({
      code: "ENCRYPTED_ENTRY_REJECTED",
    });

    // 15. ZIP entry count limit
    const tooManyPath = writeTemp("too-many.pptx", buildMinimalPptx());
    await expect(
      runPptxPreflight(tooManyPath, {
        ...PPTX_SECURITY_LIMITS,
        maxZipEntries: 2,
      })
    ).rejects.toMatchObject({ code: "TOO_MANY_ZIP_ENTRIES" });

    // 16. Uncompressed size limit
    const tooBigUncompPath = writeTemp(
      "too-big-uncomp.pptx",
      buildMinimalPptx({
        extraEntries: [
          {
            name: "ppt/media/big.bin",
            content: Buffer.alloc(5000, 1),
            compress: false,
          },
        ],
      })
    );
    await expect(
      runPptxPreflight(tooBigUncompPath, {
        ...PPTX_SECURITY_LIMITS,
        maxTotalUncompressedBytes: 2000,
      })
    ).rejects.toMatchObject({ code: "TOTAL_UNCOMPRESSED_TOO_LARGE" });

    // 17. Compression ratio limit
    const ratioBombPath = writeTemp(
      "ratio-bomb.pptx",
      buildMinimalPptx({
        extraEntries: [{ name: "ppt/media/bomb.bin", content: Buffer.alloc(30_000, 0) }],
      })
    );
    await expect(runPptxPreflight(ratioBombPath)).rejects.toMatchObject({
      code: "COMPRESSION_RATIO_EXCEEDED",
    });

    // 18. External relationships
    const extRelPath = writeTemp(
      "external-rel.pptx",
      buildMinimalPptx({
        presentationRelsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="https://evil.example.com/slide1.xml" TargetMode="External"/>
</Relationships>`,
      })
    );
    await expect(runPptxPreflight(extRelPath)).rejects.toMatchObject({
      code: "EXTERNAL_RELATIONSHIP_REJECTED",
    });

    // 19. DTD / ENTITY rejection
    const dtdPath = writeTemp(
      "dtd.pptx",
      buildMinimalPptx({
        slide1Xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!DOCTYPE sld [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
      })
    );
    await expect(parsePptxPresentationStreaming(dtdPath)).rejects.toMatchObject({
      code: "DTD_OR_ENTITY_REJECTED",
    });

    // 20. Malformed XML
    const badXmlPath = writeTemp(
      "bad-xml.pptx",
      buildMinimalPptx({
        slide1Xml: `<p:sld><unclosed></p:sld>`,
      })
    );
    await expect(parsePptxPresentationStreaming(badXmlPath)).rejects.toMatchObject({
      code: "MALFORMED_PPTX",
    });

    // 22. Corrupted relationship reference
    const badRelPath = writeTemp(
      "bad-rel.pptx",
      buildMinimalPptx({
        presentationXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId999"/></p:sldIdLst>
</p:presentation>`,
      })
    );
    await expect(runPptxPreflight(badRelPath)).rejects.toMatchObject({
      code: "CORRUPTED_RELATIONSHIP",
    });
  });

  it("23. supports memory-bounded streaming with collectSlidesInMemory: false", async () => {
    const filePath = writeTemp("stream-only.pptx", buildMinimalPptx());
    const streamed: PptxSlideExtractionResult[] = [];

    const parsed = await parsePptxPresentationStreaming(filePath, {
      collectSlidesInMemory: false,
      onSlide: (slide) => {
        streamed.push(slide);
      },
    });

    expect(parsed.totalSlides).toBe(1);
    expect(parsed.slides).toEqual([]);
    expect(streamed).toHaveLength(1);
    expect(streamed[0].slideTitle).toBe("NH-753B PATSC Overview");
  });

  it("25-33. targeted correctness regressions: duplicate relIds, missing slide target, SAX exceptions, grouped shapes, table+text, multi-para/br, chart series vs cached values, provenance, and 40-slide streaming", async () => {
    // 25. Duplicate relationship IDs rejected
    const dupRelPath = writeTemp(
      "dup-rel.pptx",
      buildMinimalPptx({
        presentationRelsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
      })
    );
    await expect(runPptxPreflight(dupRelPath)).rejects.toMatchObject({
      code: "CORRUPTED_RELATIONSHIP",
    });

    // 26. Missing slide relationship target rejected
    const missingSlideTargetPath = writeTemp(
      "missing-slide-target.pptx",
      buildMinimalPptx({
        presentationRelsXml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/nonexistent.xml"/>
</Relationships>`,
      })
    );
    await expect(runPptxPreflight(missingSlideTargetPath)).rejects.toMatchObject({
      code: "MISSING_REQUIRED_PART",
    });

    // 27. Exception thrown inside SAX handler rejects cleanly and closes archive
    const validForSaxErr = writeTemp("sax-err.pptx", buildMinimalPptx());
    const opened = await openValidatedPptxArchive(validForSaxErr);
    try {
      const slideEntry = opened.index.entries.get("ppt/slides/slide1.xml")!;
      await expect(
        streamPptxEntryWithSax(opened.index.zipFile, slideEntry, {
          onOpenTag() {
            throw new Error("SYNTHETIC_SAX_CALLBACK_ERROR");
          },
        })
      ).rejects.toThrow("SYNTHETIC_SAX_CALLBACK_ERROR");
    } finally {
      opened.index.zipFile.close();
    }

    // 28-32. Multiple grouped shapes, table followed by normal text, multi-para + <a:br/>, chart series vs cached values, and media/chart provenance
    const complexSlidePath = writeTemp(
      "complex-slide.pptx",
      buildMinimalPptx({
        slide1Xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
  <p:cSld>
    <p:spTree>
      <p:grpSp>
        <p:nvGrpSpPr><p:cNvPr id="10" name="Group A"/></p:nvGrpSpPr>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="11" name="GroupBox1"/><p:nvPr/></p:nvSpPr>
          <p:txBody><a:p><a:r><a:t>Group One Text</a:t></a:r></a:p></p:txBody>
        </p:sp>
        <p:sp>
          <p:nvSpPr><p:cNvPr id="12" name="GroupBox2"/><p:nvPr/></p:nvSpPr>
          <p:txBody>
            <a:p><a:r><a:t>Para 1</a:t></a:r><a:br/><a:r><a:t>Line 1b</a:t></a:r></a:p>
            <a:p><a:r><a:t>Para 2</a:t></a:r></a:p>
          </p:txBody>
        </p:sp>
      </p:grpSp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="20" name="BOQ Table"/></p:nvGraphicFramePr>
        <a:graphic><a:graphicData>
          <a:tbl>
            <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Row1Col1</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          </a:tbl>
        </a:graphicData></a:graphic>
      </p:graphicFrame>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="30" name="PostTableText"/><p:nvPr/></p:nvSpPr>
        <p:txBody><a:p><a:r><a:t>After Table Normal Text</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="40" name="Site Photo 1"/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rIdImg1"/></p:blipFill>
      </p:pic>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="50" name="Budget Chart"/></p:nvGraphicFramePr>
        <a:graphic><a:graphicData><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>`,
        extraEntries: [
          {
            name: "ppt/slides/_rels/slide1.xml.rels",
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/photo1.jpg"/>
  <Relationship Id="rIdChart1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>
</Relationships>`,
          },
          { name: "ppt/media/photo1.jpg", content: Buffer.from([0xff, 0xd8, 0xff]) },
          {
            name: "ppt/charts/chart1.xml",
            content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <c:chart>
    <c:title><c:tx><c:rich><a:p><a:r><a:t>Package Cost Summary</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:plotArea>
      <c:barChart>
        <c:ser>
          <c:tx><c:strRef><c:strCache><c:pt idx="0"><c:v>Roadworks</c:v></c:pt></c:strCache></c:strRef></c:tx>
          <c:cat><c:strRef><c:strCache><c:pt idx="0"><c:v>2026</c:v></c:pt></c:strCache></c:strRef></c:cat>
          <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>999999</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
        <c:ser>
          <c:tx><c:v>Structures</c:v></c:tx>
          <c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>555555</c:v></c:pt></c:numCache></c:numRef></c:val>
        </c:ser>
      </c:barChart>
    </c:plotArea>
  </c:chart>
</c:chartSpace>`,
          },
        ],
      })
    );

    const complexParsed = await parsePptxPresentationStreaming(complexSlidePath);
    const s = complexParsed.slides[0];
    expect(s.items.some((i) => i.shapeName === "GroupBox1" && i.text === "Group One Text")).toBe(true);
    expect(s.items.some((i) => i.shapeName === "GroupBox2" && i.text === "Para 1\nLine 1b\nPara 2")).toBe(true);
    expect(s.tables).toHaveLength(1);
    expect(s.tables[0].rows[0].cells[0].cellText).toBe("Row1Col1");
    expect(s.items.some((i) => i.shapeName === "PostTableText" && i.text === "After Table Normal Text")).toBe(true);
    expect(s.mediaReferences[0]).toMatchObject({
      relationshipId: "rIdImg1",
      shapeId: "40",
      shapeName: "Site Photo 1",
      targetPartPath: "ppt/media/photo1.jpg",
    });
    expect(s.chartReferences[0]).toMatchObject({
      relationshipId: "rIdChart1",
      shapeId: "50",
      shapeName: "Budget Chart",
      chartTitle: "Package Cost Summary",
      seriesNames: ["Roadworks", "Structures"],
    });

    // 33. 40 slides in streaming callback mode (collectSlidesInMemory: false) with immediate discard
    const slideIdsXml: string[] = [];
    const slideRelsXml: string[] = [];
    const slideEntries: ZipEntryInput[] = [];
    for (let i = 1; i <= 40; i++) {
      slideIdsXml.push(`<p:sldId id="${255 + i}" r:id="rId${i}"/>`);
      slideRelsXml.push(
        `<Relationship Id="rId${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i}.xml"/>`
      );
      slideEntries.push({
        name: `ppt/slides/slide${i}.xml`,
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Slide ${i}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:sld>`,
      });
    }
    const fortySlidesPath = writeTemp(
      "forty-slides.pptx",
      buildZipBuffer([
        {
          name: "[Content_Types].xml",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
        },
        {
          name: "_rels/.rels",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
        },
        {
          name: "ppt/presentation.xml",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${slideIdsXml.join("")}</p:sldIdLst></p:presentation>`,
        },
        {
          name: "ppt/_rels/presentation.xml.rels",
          content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slideRelsXml.join("")}</Relationships>`,
        },
        ...slideEntries,
      ])
    );

    let receivedCount = 0;
    let lastSlideOrder = 0;
    let lastSlideTitle: string | null = null;
    let orderStrictlyIncreasing = true;

    const fortyParsed = await parsePptxPresentationStreaming(fortySlidesPath, {
      collectSlidesInMemory: false,
      onSlide: (slide) => {
        receivedCount += 1;
        if (slide.slideOrder !== lastSlideOrder + 1) {
          orderStrictlyIncreasing = false;
        }
        lastSlideOrder = slide.slideOrder;
        lastSlideTitle = slide.slideTitle;
        // Slide object intentionally discarded immediately (no array retention)
      },
    });
    expect(fortyParsed.totalSlides).toBe(40);
    expect(fortyParsed.slides).toEqual([]);
    expect(receivedCount).toBe(40);
    expect(orderStrictlyIncreasing).toBe(true);
    expect(lastSlideOrder).toBe(40);
    expect(lastSlideTitle).toBe("Slide 40");

    // 34. Corrupted deflated payload in slide1.xml is rejected during streaming decompression
    const validBuf = buildMinimalPptx();
    const corruptPayload = Buffer.from(validBuf);
    const sigIdx = corruptPayload.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    corruptPayload[sigIdx - 4] ^= 0xff;
    const corruptDeflatePath = writeTemp("corrupt-deflate.pptx", corruptPayload);
    await expect(
      parsePptxPresentationStreaming(corruptDeflatePath)
    ).rejects.toMatchObject({
      code: "MALFORMED_PPTX",
    });

    // 35. Central-directory uncompressedSize mismatch is rejected by yauzl validateEntrySizes
    const sizeMismatchBuf = Buffer.from(validBuf);
    const firstCdIdx = sizeMismatchBuf.indexOf(
      Buffer.from([0x50, 0x4b, 0x01, 0x02])
    );
    // Offset 24 in central directory entry is uncompressedSize (uint32LE)
    sizeMismatchBuf.writeUInt32LE(50, firstCdIdx + 24);
    const sizeMismatchPath = writeTemp("size-mismatch.pptx", sizeMismatchBuf);
    await expect(
      parsePptxPresentationStreaming(sizeMismatchPath)
    ).rejects.toMatchObject({
      code: "MALFORMED_PPTX",
    });

    // 36. Stored-entry (method=0) CRC-32 mismatch is caught by streaming CRC-32 check
    const storedValidBuf = buildZipBuffer([
      {
        name: "[Content_Types].xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
        compress: false,
      },
      {
        name: "_rels/.rels",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
        compress: false,
      },
      {
        name: "ppt/presentation.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
        compress: false,
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>`,
        compress: false,
      },
      {
        name: "ppt/slides/slide1.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
        compress: false,
      },
    ]);
    const storedCrcMismatch = Buffer.from(storedValidBuf);
    const storedCdIdx = storedCrcMismatch.indexOf(
      Buffer.from([0x50, 0x4b, 0x01, 0x02])
    );
    // Offset 16 in central directory entry is crc32 (uint32LE)
    storedCrcMismatch.writeUInt32LE(0xdeadbeef, storedCdIdx + 16);
    const storedCrcPath = writeTemp("stored-crc-mismatch.pptx", storedCrcMismatch);
    await expect(
      parsePptxPresentationStreaming(storedCrcPath)
    ).rejects.toMatchObject({
      code: "MALFORMED_PPTX",
    });
  });
});
