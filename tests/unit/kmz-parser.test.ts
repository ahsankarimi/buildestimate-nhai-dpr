import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  KMZ_SECURITY_LIMITS,
  KmzParseError,
  normalizeValidatedZipEntryName,
  parseKmzOrKmlStreaming,
} from "../../src/modules/kmz";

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

describe("Module 5.2C-2 — Secure KMZ/KML Preflight & Streaming Parser", () => {
  let tempDir: string;

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kmz-parser-test-"));
  });

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const writeTemp = (name: string, content: Buffer | string) => {
    const filePath = path.join(tempDir, name);
    fs.writeFileSync(filePath, content);
    return filePath;
  };

  it("1-5. parses valid KMZ, standalone KML, multiple KML entries, KML 2.0, LookAt inf, clampedToGround, Point/LineString/Polygon holes/MultiGeometry/ExtendedData", async () => {
    const kml20 = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://earth.google.com/kml/2.0">
  <Document>
    <name>Corridor Deck</name>
    <LookAt>
      <longitude>73.375</longitude>
      <latitude>21.637</latitude>
      <range>inf</range>
      <tilt>0</tilt>
      <heading>0</heading>
    </LookAt>
    <Folder>
      <name>Markers</name>
      <Placemark id="pm-1">
        <name>KM 116+670</name>
        <Point>
          <coordinates>73.833,21.533,12.5  0.000,0.000,0.000</coordinates>
        </Point>
      </Placemark>
      <Placemark id="pm-1">
        <name>Polygon With Hole</name>
        <ExtendedData>
          <Data name="chainage"><value>117+000</value></Data>
          <SchemaData schemaUrl="#RoadSchema"><SimpleData name="lanes">4</SimpleData></SchemaData>
        </ExtendedData>
        <Polygon>
          <altitudeMode>clampedToGround</altitudeMode>
          <outerBoundaryIs><LinearRing><coordinates>73.1,21.1,0 73.2,21.1,0 73.2,21.2,0 73.1,21.1,0</coordinates></LinearRing></outerBoundaryIs>
          <innerBoundaryIs><LinearRing><coordinates>73.12,21.12,0 73.15,21.12,0 73.15,21.15,0 73.12,21.12,0</coordinates></LinearRing></innerBoundaryIs>
        </Polygon>
      </Placemark>
    </Folder>
    <Placemark>
      <name>MultiGeom</name>
      <MultiGeometry>
        <LineString><altitudeMode>clampedToGround</altitudeMode><coordinates>73.3,21.3,10 73.4,21.4</coordinates></LineString>
        <LineString><coordinates>73.4,21.4,15 73.5,21.5,20</coordinates></LineString>
      </MultiGeometry>
    </Placemark>
  </Document>
</kml>`;

    const kml2 = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
  <Document><name>Extra Layer</name>
    <NetworkLink><name>Remote</name><Link><href>https://evil.example.com/feed.kml</href></Link></NetworkLink>
    <Placemark><name>Track PM</name><gx:Track><gx:coord>73.1 21.1 0</gx:coord></gx:Track></Placemark>
  </Document>
</kml>`;

    const kmzPath = writeTemp(
      "valid-multi.kmz",
      buildZipBuffer([
        { name: "doc.kml", content: kml20 },
        { name: "layers/extra.kml", content: kml2 },
      ])
    );

    const parsed = await parseKmzOrKmlStreaming(kmzPath, {
      sourceManifestFileId: "mf-1",
    });

    expect(parsed.sourceFormat).toBe("KMZ");
    expect(parsed.documents).toHaveLength(2);
    expect(parsed.documents[0].kmlNamespace).toBe("http://earth.google.com/kml/2.0");
    expect(parsed.documents[0].isSupportedNamespace).toBe(true);
    expect(parsed.documents[0].lookAt?.rawRange).toBe("inf");
    expect(parsed.documents[0].lookAt?.range).toBeNull();
    expect(parsed.documents[0].duplicateIds).toEqual(["pm-1"]);
    expect(parsed.totalPlacemarks).toBe(4);
    expect(parsed.totalPointGeometries).toBe(1);
    expect(parsed.totalMultiGeometryPlacemarks).toBe(1);
    expect(parsed.totalLineStrings).toBe(2);
    expect(parsed.totalPolygons).toBe(1);
    expect(parsed.totalZeroOriginTuples).toBe(1);

    const pm1 = parsed.placemarks[0];
    expect(pm1.folderPath).toEqual(["Markers"]);
    expect(pm1.extractionStatus).toBe("NEEDS_REVIEW");
    expect(pm1.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(["POINT_MULTIPLE_TUPLES", "ZERO_ORIGIN_TUPLE_PRESENT"])
    );

    const polyPm = parsed.placemarks[1];
    expect(polyPm.extendedData?.untypedData).toEqual([{ name: "chainage", value: "117+000" }]);
    expect(polyPm.extendedData?.simpleData).toEqual([
      { schemaName: "#RoadSchema", name: "lanes", value: "4" },
    ]);
    const poly = polyPm.geometries[0];
    expect(poly.kind).toBe("Polygon");
    if (poly.kind === "Polygon") {
      expect(poly.altitudeMode).toBe("clampedToGround");
      expect(poly.outerRing?.tuples).toHaveLength(4);
      expect(poly.innerRings).toHaveLength(1);
    }

    const mgPm = parsed.placemarks[2];
    expect(mgPm.geometries[0].kind).toBe("MultiGeometry");
    if (mgPm.geometries[0].kind === "MultiGeometry") {
      expect(mgPm.geometries[0].geometries).toHaveLength(2);
      const ls0 = mgPm.geometries[0].geometries[0];
      if (ls0.kind === "LineString") {
        expect(ls0.altitudeMode).toBe("clampedToGround");
        expect(ls0.coordinateBlock?.tuples[0].hasAltitude).toBe(true);
        expect(ls0.coordinateBlock?.tuples[1].hasAltitude).toBe(false);
      }
    }

    expect(parsed.documents[1].networkLinks).toHaveLength(1);
    expect(parsed.placemarks[3].extractionStatus).toBe("UNSUPPORTED");

    // Standalone KML
    const standalonePath = writeTemp("standalone.kml", kml20);
    const standalone = await parseKmzOrKmlStreaming(standalonePath);
    expect(standalone.sourceFormat).toBe("KML");
    expect(standalone.totalPlacemarks).toBe(3);
  });

  it("6-14. enforces ZIP traversal, duplicate entries, ZIP bomb/compression ratio, malformed ZIP/XML, DTD/XXE, unsupported namespace, invalid coordinates, and resource limits", async () => {
    // Malformed ZIP
    const badZip = writeTemp("bad.kmz", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]));
    await expect(parseKmzOrKmlStreaming(badZip)).rejects.toBeInstanceOf(KmzParseError);

    // ZIP traversal (rejected by yauzl or normalizeValidatedZipEntryName)
    const travKmz = writeTemp(
      "trav.kmz",
      buildZipBuffer([{ name: "../escape.kml", content: "<kml/>" }])
    );
    await expect(parseKmzOrKmlStreaming(travKmz)).rejects.toBeInstanceOf(
      KmzParseError
    );
    expect(() => normalizeValidatedZipEntryName("../escape.kml")).toThrow(
      KmzParseError
    );
    expect(() => normalizeValidatedZipEntryName("C:\\escape.kml")).toThrow(
      KmzParseError
    );
    expect(() => normalizeValidatedZipEntryName("/abs.kml")).toThrow(
      KmzParseError
    );

    // Duplicate entries
    const dupKmz = writeTemp(
      "dup.kmz",
      buildZipBuffer([
        { name: "doc.kml", content: "<kml/>" },
        { name: "doc.kml", content: "<kml/>" },
      ])
    );
    await expect(parseKmzOrKmlStreaming(dupKmz)).rejects.toMatchObject({
      code: "DUPLICATE_ZIP_ENTRY",
    });

    // Compression bomb (> 100x)
    const bombBuf = Buffer.alloc(25_000, 0x41);
    const bombKmz = writeTemp(
      "bomb.kmz",
      buildZipBuffer([{ name: "doc.kml", content: bombBuf }])
    );
    await expect(parseKmzOrKmlStreaming(bombKmz)).rejects.toMatchObject({
      code: "COMPRESSION_RATIO_EXCEEDED",
    });

    // DTD / XXE rejection
    const xxeKml = writeTemp(
      "xxe.kml",
      `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><kml><Document/></kml>`
    );
    await expect(parseKmzOrKmlStreaming(xxeKml)).rejects.toMatchObject({
      code: "DTD_OR_ENTITY_REJECTED",
    });

    // Malformed XML
    const badXml = writeTemp("bad.kml", `<?xml version="1.0"?><kml><Document></kml>`);
    await expect(parseKmzOrKmlStreaming(badXml)).rejects.toMatchObject({
      code: "MALFORMED_KML",
    });

    // Unsupported namespace + invalid coordinates
    const oddKml = writeTemp(
      "odd.kml",
      `<?xml version="1.0"?><kml xmlns="http://example.com/custom-kml"><Document>
        <Placemark><name>Bad Coords</name><Point><coordinates>999,21.5 NaN,21.5 badtuple</coordinates></Point></Placemark>
        <Placemark><name>Empty PM</name></Placemark>
      </Document></kml>`
    );
    const odd = await parseKmzOrKmlStreaming(oddKml);
    expect(odd.documents[0].isSupportedNamespace).toBe(false);
    expect(odd.totalInvalidTuples).toBe(3);
    expect(odd.placemarks[0].extractionStatus).toBe("NEEDS_REVIEW");
    expect(odd.placemarks[1].extractionStatus).toBe("EMPTY");

    // Resource limit (coordinate count limit)
    await expect(
      parseKmzOrKmlStreaming(oddKml, {
        limits: { ...KMZ_SECURITY_LIMITS, maxCoordinatesPerFile: 2 },
      })
    ).rejects.toMatchObject({ code: "COORDINATE_LIMIT_EXCEEDED" });
  });

  it("Real Source Verification (READ-ONLY): parses NH-753B Alignment R11.kmz with exact parity and unchanged SHA-256", async () => {
    const kmzPath = path.resolve(
      process.cwd(),
      "data",
      "nhai-nh753b",
      "05-Plan-Profile-Alignment",
      "Plan & Profile & Alignment Data",
      "NH-753B Alignment R11.kmz"
    );
    if (!fs.existsSync(kmzPath)) return;

    const shaBefore = createHash("sha256")
      .update(fs.readFileSync(kmzPath))
      .digest("hex")
      .toUpperCase();

    const parsed = await parseKmzOrKmlStreaming(kmzPath, {
      sourceManifestFileId: "e0febe3c-894d-4e9f-86f3-f4bf8710f7db",
      sourceFileHash: shaBefore,
    });

    const shaAfter = createHash("sha256")
      .update(fs.readFileSync(kmzPath))
      .digest("hex")
      .toUpperCase();

    expect(shaAfter).toBe(shaBefore);
    expect(parsed.sourceFormat).toBe("KMZ");
    expect(parsed.documents).toHaveLength(1);
    expect(parsed.documents[0].kmlNamespace).toBe("http://earth.google.com/kml/2.0");
    expect(parsed.documents[0].lookAt?.rawRange).toBe("inf");
    expect(parsed.documents[0].lookAt?.range).toBeNull();
    expect(parsed.totalPlacemarks).toBe(569);
    expect(parsed.totalPointGeometries).toBe(564);
    expect(parsed.totalMultiGeometryPlacemarks).toBe(5);
    expect(parsed.totalLineStrings).toBe(10_953);
    expect(parsed.totalCoordinateBlocks).toBe(11_517);
    expect(parsed.totalCoordinateTuples).toBe(28_122);
    expect(parsed.totalZeroOriginTuples).toBe(564);
    expect(parsed.totalInvalidTuples).toBe(0);
  });
});
