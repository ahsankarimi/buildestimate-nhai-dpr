import type sax from "sax";
import {
  buildPreflightResultFromIndex,
  detectKmzOrKmlFormat,
  openValidatedKmzArchive,
  streamKmzEntryWithSax,
  streamStandaloneKmlWithSax,
  type SaxStreamHandlers,
} from "./preflight";
import {
  KMZ_SECURITY_LIMITS,
  KmzParseError,
  type KmzPreflightResult,
  type KmzSecurityLimits,
} from "./types";
import type {
  KmlCoordinateBlock,
  KmlCoordinateTuple,
  KmlDocumentSummary,
  KmlExtendedData,
  KmlExtractionStatus,
  KmlFolderNode,
  KmlGeometry,
  KmlLookAt,
  KmlMultiGeometry,
  KmlNetworkLinkRef,
  KmlPlacemark,
  KmlPolygonGeometry,
  KmlStyleMapSummary,
  KmlStyleSummary,
  KmlWarning,
  KmzParsedResult,
} from "./extraction-types";

const SUPPORTED_KML_NAMESPACES = new Set<string>([
  "http://earth.google.com/kml/2.0",
  "http://earth.google.com/kml/2.1",
  "http://earth.google.com/kml/2.2",
  "http://www.opengis.net/kml/2.2",
]);

function getAttrValue(
  attrs: Record<string, string | sax.QualifiedAttribute>,
  key: string
): string | undefined {
  const val = attrs[key];
  if (typeof val === "string") return val;
  if (val && typeof val === "object" && "value" in val) return val.value;
  return undefined;
}

function getLocalName(rawName: string): string {
  const idx = rawName.indexOf(":");
  return idx >= 0 ? rawName.slice(idx + 1) : rawName;
}

function parseFiniteOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

/**
 * Parses a KML `<coordinates>` text block into typed tuples while preserving
 * the original raw text, tuple order, altitude distinction, and (0,0) tuples.
 */
export function parseKmlCoordinateBlock(
  rawText: string,
  blockIndex: number,
  sourceEntryPath: string,
  remainingBudget: number
): KmlCoordinateBlock {
  const trimmed = rawText.trim();
  const rawTuples = trimmed.length > 0 ? trimmed.split(/\s+/).filter(Boolean) : [];

  if (rawTuples.length > remainingBudget) {
    throw new KmzParseError(
      `Coordinate tuple count exceeds configured limit in '${sourceEntryPath}'.`,
      "COORDINATE_LIMIT_EXCEEDED"
    );
  }

  const tuples: KmlCoordinateTuple[] = [];
  let validCount = 0;
  let invalidCount = 0;
  let zeroOriginCount = 0;

  for (let i = 0; i < rawTuples.length; i++) {
    const raw = rawTuples[i];
    const parts = raw.split(",");
    if (parts.length !== 2 && parts.length !== 3) {
      invalidCount += 1;
      tuples.push({
        index: i,
        raw,
        longitude: null,
        latitude: null,
        altitude: null,
        hasAltitude: false,
        isValid: false,
        isZeroOrigin: false,
        warning: `Malformed coordinate tuple '${raw}' (expected 2 or 3 comma-separated values).`,
      });
      continue;
    }

    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    const hasAltitude = parts.length === 3 && parts[2].trim().length > 0;
    const alt = hasAltitude ? Number(parts[2]) : null;

    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      (alt !== null && !Number.isFinite(alt))
    ) {
      invalidCount += 1;
      tuples.push({
        index: i,
        raw,
        longitude: null,
        latitude: null,
        altitude: null,
        hasAltitude,
        isValid: false,
        isZeroOrigin: false,
        warning: `Non-finite coordinate value in tuple '${raw}'.`,
      });
      continue;
    }

    if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
      invalidCount += 1;
      tuples.push({
        index: i,
        raw,
        longitude: lon,
        latitude: lat,
        altitude: alt,
        hasAltitude,
        isValid: false,
        isZeroOrigin: false,
        warning: `Out-of-range lon/lat (${lon}, ${lat}) in tuple '${raw}'.`,
      });
      continue;
    }

    const isZeroOrigin = lon === 0 && lat === 0;
    if (isZeroOrigin) {
      zeroOriginCount += 1;
    }
    validCount += 1;
    tuples.push({
      index: i,
      raw,
      longitude: lon,
      latitude: lat,
      altitude: alt,
      hasAltitude,
      isValid: true,
      isZeroOrigin,
      warning: null,
    });
  }

  return {
    coordinateBlockIndex: blockIndex,
    sourceEntryPath,
    coordinateText: rawText,
    tuples,
    validCount,
    invalidCount,
    zeroOriginCount,
  };
}

function createKmlDocumentExtractor(params: {
  sourceEntryPath: string;
  sourceManifestFileId?: string;
  sourceDocumentId?: string;
  sourceFileHash?: string;
  startingPlacemarkIndex: number;
  startingCoordBlockIndex: number;
  remainingCoordBudget: () => number;
  onTuplesParsed: (count: number) => void;
}) {
  const stack: string[] = [];
  const folderStack: KmlFolderNode[] = [];
  const folders: KmlFolderNode[] = [];
  const styles: KmlStyleSummary[] = [];
  const styleMaps: KmlStyleMapSummary[] = [];
  const networkLinks: KmlNetworkLinkRef[] = [];
  const placemarks: KmlPlacemark[] = [];
  const docWarnings: KmlWarning[] = [];
  const seenIds = new Set<string>();
  const duplicateIds = new Set<string>();

  let kmlNamespace: string | null = null;
  let isSupportedNamespace = true;
  let documentName: string | null = null;
  let lookAt: KmlLookAt | null = null;
  let groundOverlayCount = 0;

  let placemarkCounter = params.startingPlacemarkIndex;
  let coordBlockCounter = params.startingCoordBlockIndex;

  let currentText = "";
  let inDocumentLookAt = false;
  let currentLookAt: KmlLookAt | null = null;

  let currentStyle: KmlStyleSummary | null = null;
  let styleContext: "IconStyle" | "LineStyle" | "PolyStyle" | null = null;
  let currentStyleMap: KmlStyleMapSummary | null = null;
  let currentPair: { key: string | null; styleUrl: string | null } | null = null;

  let currentNetworkLink: KmlNetworkLinkRef | null = null;
  let currentPlacemark: KmlPlacemark | null = null;
  let currentExtendedData: KmlExtendedData | null = null;
  let currentSchemaName: string | null = null;
  let currentDataName: string | null = null;

  // Recursive geometry stack for MultiGeometry + direct geometries
  const multiGeomStack: KmlMultiGeometry[] = [];
  let activeLeafGeometry: KmlGeometry | null = null;
  let polygonRingMode: "outer" | "inner" | null = null;
  let polygonInnerRingCounter = 0;

  let totalGeometries = 0;
  let totalPointGeometries = 0;
  let totalMultiGeometryPlacemarks = 0;
  let totalLineStrings = 0;
  let totalPolygons = 0;
  let totalCoordinateBlocks = 0;
  let totalCoordinateTuples = 0;
  let totalZeroOriginTuples = 0;
  let totalInvalidTuples = 0;

  const pushGeometryToParent = (geom: KmlGeometry) => {
    if (multiGeomStack.length > 0) {
      multiGeomStack[multiGeomStack.length - 1].geometries.push(geom);
    } else if (currentPlacemark) {
      currentPlacemark.geometries.push(geom);
    }
  };

  const handlers: SaxStreamHandlers = {
    onOpenTag: (node, line) => {
      const fullName = node.name;
      const localName = getLocalName(fullName);
      const attrs = node.attributes as Record<
        string,
        string | sax.QualifiedAttribute
      >;
      stack.push(fullName);

      const idAttr = getAttrValue(attrs, "id");
      if (idAttr) {
        if (seenIds.has(idAttr)) {
          duplicateIds.add(idAttr);
          docWarnings.push({
            code: "DUPLICATE_ELEMENT_ID",
            message: `Duplicate XML id='${idAttr}' detected in '${params.sourceEntryPath}'.`,
            sourceEntryPath: params.sourceEntryPath,
            line,
          });
        }
        seenIds.add(idAttr);
      }

      if (localName === "kml") {
        kmlNamespace = getAttrValue(attrs, "xmlns") ?? null;
        if (kmlNamespace && !SUPPORTED_KML_NAMESPACES.has(kmlNamespace)) {
          isSupportedNamespace = false;
          docWarnings.push({
            code: "UNSUPPORTED_KML_NAMESPACE",
            message: `Unsupported KML namespace '${kmlNamespace}' in '${params.sourceEntryPath}'; attempting best-effort extraction.`,
            sourceEntryPath: params.sourceEntryPath,
            line,
          });
        }
      } else if (localName === "Folder") {
        const nodeFolder: KmlFolderNode = {
          name: null,
          path: folderStack.map((f) => f.name ?? "(unnamed)"),
          depth: folderStack.length,
          placemarkCount: 0,
        };
        folderStack.push(nodeFolder);
      } else if (localName === "LookAt" && !currentPlacemark) {
        inDocumentLookAt = true;
        currentLookAt = {
          longitude: null,
          latitude: null,
          rawRange: null,
          range: null,
          tilt: null,
          heading: null,
          altitude: null,
          altitudeMode: null,
          warnings: [],
        };
      } else if (localName === "Style") {
        currentStyle = {
          id: idAttr ?? null,
          iconHref: null,
          lineColor: null,
          lineWidth: null,
          polyColor: null,
        };
      } else if (
        currentStyle &&
        (localName === "IconStyle" ||
          localName === "LineStyle" ||
          localName === "PolyStyle")
      ) {
        styleContext = localName;
      } else if (localName === "StyleMap") {
        currentStyleMap = { id: idAttr ?? null, pairs: [] };
      } else if (currentStyleMap && localName === "Pair") {
        currentPair = { key: null, styleUrl: null };
      } else if (localName === "NetworkLink") {
        currentNetworkLink = { name: null, href: null, line };
      } else if (localName === "GroundOverlay") {
        groundOverlayCount += 1;
        docWarnings.push({
          code: "GROUND_OVERLAY_UNSUPPORTED",
          message: `GroundOverlay at line ${line} in '${params.sourceEntryPath}' is not georeferenced/rendered in Phase 5.2C-2.`,
          sourceEntryPath: params.sourceEntryPath,
          line,
        });
      } else if (localName === "Placemark") {
        placemarkCounter += 1;
        if (folderStack.length > 0) {
          folderStack[folderStack.length - 1].placemarkCount += 1;
        }
        currentPlacemark = {
          sourceManifestFileId: params.sourceManifestFileId,
          sourceDocumentId: params.sourceDocumentId,
          sourceFileHash: params.sourceFileHash,
          sourceEntryPath: params.sourceEntryPath,
          kmlDocumentName: documentName,
          placemarkIndex: placemarkCounter,
          placemarkId: idAttr ?? null,
          name: null,
          description: null,
          folderPath: folderStack.map((f) => f.name ?? "(unnamed)"),
          styleUrl: null,
          inlineStyle: null,
          extendedData: null,
          geometries: [],
          extractionStatus: "EXTRACTED",
          warnings: [],
        };
      } else if (currentPlacemark && localName === "ExtendedData") {
        currentExtendedData = { simpleData: [], untypedData: [] };
      } else if (currentExtendedData && localName === "SchemaData") {
        currentSchemaName = getAttrValue(attrs, "schemaUrl") ?? null;
      } else if (currentExtendedData && localName === "SimpleData") {
        currentDataName = getAttrValue(attrs, "name") ?? null;
      } else if (currentExtendedData && localName === "Data") {
        currentDataName = getAttrValue(attrs, "name") ?? null;
      } else if (currentPlacemark && localName === "MultiGeometry") {
        totalGeometries += 1;
        const mg: KmlMultiGeometry = {
          kind: "MultiGeometry",
          geometries: [],
        };
        multiGeomStack.push(mg);
      } else if (currentPlacemark && localName === "Point") {
        totalGeometries += 1;
        totalPointGeometries += 1;
        activeLeafGeometry = {
          kind: "Point",
          altitudeMode: null,
          coordinateBlock: null,
        };
      } else if (currentPlacemark && localName === "LineString") {
        totalGeometries += 1;
        totalLineStrings += 1;
        activeLeafGeometry = {
          kind: "LineString",
          altitudeMode: null,
          coordinateBlock: null,
        };
      } else if (currentPlacemark && localName === "Polygon") {
        totalGeometries += 1;
        totalPolygons += 1;
        polygonInnerRingCounter = 0;
        activeLeafGeometry = {
          kind: "Polygon",
          altitudeMode: null,
          outerRing: null,
          innerRings: [],
        };
      } else if (
        activeLeafGeometry?.kind === "Polygon" &&
        localName === "outerBoundaryIs"
      ) {
        polygonRingMode = "outer";
      } else if (
        activeLeafGeometry?.kind === "Polygon" &&
        localName === "innerBoundaryIs"
      ) {
        polygonRingMode = "inner";
      } else if (
        currentPlacemark &&
        (fullName === "gx:Track" ||
          fullName === "gx:MultiTrack" ||
          localName === "Model")
      ) {
        const warnMsg = `Unsupported geometry element <${fullName}> at line ${line} in '${params.sourceEntryPath}'.`;
        const geom: KmlGeometry = {
          kind: "Unsupported",
          tagName: fullName,
          rawName: null,
          warning: warnMsg,
        };
        pushGeometryToParent(geom);
        currentPlacemark.warnings.push({
          code: "UNSUPPORTED_GEOMETRY_ELEMENT",
          message: warnMsg,
          sourceEntryPath: params.sourceEntryPath,
          placemarkIndex: currentPlacemark.placemarkIndex,
          line,
        });
      }

      currentText = "";
    },

    onText: (text) => {
      currentText += text;
    },

    onCloseTag: (fullName, line) => {
      const localName = getLocalName(fullName);
      const trimmed = currentText.trim();
      const parentRaw = stack[stack.length - 2] ?? "";
      const parentLocal = getLocalName(parentRaw);

      if (inDocumentLookAt && currentLookAt) {
        if (localName === "longitude") {
          currentLookAt.longitude = parseFiniteOptionalNumber(trimmed);
        } else if (localName === "latitude") {
          currentLookAt.latitude = parseFiniteOptionalNumber(trimmed);
        } else if (localName === "range") {
          currentLookAt.rawRange = trimmed || null;
          currentLookAt.range = parseFiniteOptionalNumber(trimmed);
          if (trimmed && currentLookAt.range === null) {
            const warn: KmlWarning = {
              code: "NON_FINITE_LOOKAT_RANGE",
              message: `Non-finite <LookAt><range> value '${trimmed}' preserved as raw string with numeric range=null.`,
              sourceEntryPath: params.sourceEntryPath,
              line,
            };
            currentLookAt.warnings.push(warn);
            docWarnings.push(warn);
          }
        } else if (localName === "tilt") {
          currentLookAt.tilt = parseFiniteOptionalNumber(trimmed);
        } else if (localName === "heading") {
          currentLookAt.heading = parseFiniteOptionalNumber(trimmed);
        } else if (localName === "altitude") {
          currentLookAt.altitude = parseFiniteOptionalNumber(trimmed);
        } else if (localName === "altitudeMode") {
          currentLookAt.altitudeMode = trimmed || null;
        } else if (localName === "LookAt") {
          lookAt = currentLookAt;
          inDocumentLookAt = false;
          currentLookAt = null;
        }
      }

      if (localName === "name" && trimmed) {
        if (parentLocal === "Document" && documentName === null) {
          documentName = trimmed;
        } else if (
          parentLocal === "Folder" &&
          folderStack.length > 0 &&
          folderStack[folderStack.length - 1].name === null
        ) {
          const curFolder = folderStack[folderStack.length - 1];
          curFolder.name = trimmed;
          curFolder.path = folderStack.map((f) => f.name ?? "(unnamed)");
        } else if (
          parentLocal === "Placemark" &&
          currentPlacemark &&
          currentPlacemark.name === null
        ) {
          currentPlacemark.name = trimmed;
        } else if (
          parentLocal === "NetworkLink" &&
          currentNetworkLink &&
          currentNetworkLink.name === null
        ) {
          currentNetworkLink.name = trimmed;
        }
      } else if (
        localName === "description" &&
        parentLocal === "Placemark" &&
        currentPlacemark
      ) {
        currentPlacemark.description = currentText;
      } else if (
        localName === "styleUrl" &&
        parentLocal === "Placemark" &&
        currentPlacemark
      ) {
        currentPlacemark.styleUrl = trimmed || null;
      } else if (currentStyle) {
        if (localName === "href" && styleContext === "IconStyle") {
          currentStyle.iconHref = trimmed || null;
        } else if (localName === "color" && styleContext === "LineStyle") {
          currentStyle.lineColor = trimmed || null;
        } else if (localName === "width" && styleContext === "LineStyle") {
          currentStyle.lineWidth = trimmed || null;
        } else if (localName === "color" && styleContext === "PolyStyle") {
          currentStyle.polyColor = trimmed || null;
        } else if (
          localName === "IconStyle" ||
          localName === "LineStyle" ||
          localName === "PolyStyle"
        ) {
          styleContext = null;
        } else if (localName === "Style") {
          if (currentPlacemark) {
            currentPlacemark.inlineStyle = currentStyle;
          } else {
            styles.push(currentStyle);
          }
          currentStyle = null;
        }
      } else if (currentStyleMap) {
        if (currentPair && localName === "key") {
          currentPair.key = trimmed || null;
        } else if (currentPair && localName === "styleUrl") {
          currentPair.styleUrl = trimmed || null;
        } else if (localName === "Pair" && currentPair) {
          if (currentPair.key && currentPair.styleUrl) {
            currentStyleMap.pairs.push({
              key: currentPair.key,
              styleUrl: currentPair.styleUrl,
            });
          }
          currentPair = null;
        } else if (localName === "StyleMap") {
          styleMaps.push(currentStyleMap);
          currentStyleMap = null;
        }
      } else if (currentNetworkLink) {
        if (localName === "href") {
          currentNetworkLink.href = trimmed || null;
        } else if (localName === "NetworkLink") {
          networkLinks.push(currentNetworkLink);
          docWarnings.push({
            code: "EXTERNAL_NETWORK_LINK_DETECTED",
            message: `NetworkLink '${currentNetworkLink.name ?? "(unnamed)"}' (${currentNetworkLink.href ?? "no href"}) detected; external URLs are never fetched.`,
            sourceEntryPath: params.sourceEntryPath,
            line: currentNetworkLink.line,
          });
          currentNetworkLink = null;
        }
      }

      if (currentExtendedData) {
        if (localName === "SimpleData" && currentDataName !== null) {
          currentExtendedData.simpleData.push({
            schemaName: currentSchemaName,
            name: currentDataName,
            value: trimmed,
          });
          currentDataName = null;
        } else if (localName === "value" && parentLocal === "Data" && currentDataName !== null) {
          currentExtendedData.untypedData.push({
            name: currentDataName,
            value: trimmed,
          });
          currentDataName = null;
        } else if (localName === "SchemaData") {
          currentSchemaName = null;
        } else if (localName === "ExtendedData" && currentPlacemark) {
          currentPlacemark.extendedData = currentExtendedData;
          currentExtendedData = null;
        }
      }

      if (
        localName === "altitudeMode" &&
        activeLeafGeometry &&
        activeLeafGeometry.kind !== "MultiGeometry" &&
        activeLeafGeometry.kind !== "Unsupported"
      ) {
        // Preserve exact source spelling (e.g. KML 2.0 "clampedToGround")
        activeLeafGeometry.altitudeMode = trimmed || null;
      } else if (localName === "coordinates" && activeLeafGeometry) {
        coordBlockCounter += 1;
        totalCoordinateBlocks += 1;
        const block = parseKmlCoordinateBlock(
          currentText,
          coordBlockCounter,
          params.sourceEntryPath,
          params.remainingCoordBudget()
        );
        params.onTuplesParsed(block.tuples.length);
        totalCoordinateTuples += block.tuples.length;
        totalZeroOriginTuples += block.zeroOriginCount;
        totalInvalidTuples += block.invalidCount;

        if (activeLeafGeometry.kind === "Point") {
          activeLeafGeometry.coordinateBlock = block;
          if (block.tuples.length > 1 && currentPlacemark) {
            currentPlacemark.warnings.push({
              code: "POINT_MULTIPLE_TUPLES",
              message: `Point geometry has ${block.tuples.length} coordinate tuples; all tuples preserved verbatim.`,
              sourceEntryPath: params.sourceEntryPath,
              placemarkIndex: currentPlacemark.placemarkIndex,
              line,
            });
          }
        } else if (activeLeafGeometry.kind === "LineString") {
          activeLeafGeometry.coordinateBlock = block;
        } else if (activeLeafGeometry.kind === "Polygon") {
          const poly = activeLeafGeometry as KmlPolygonGeometry;
          if (polygonRingMode === "outer") {
            poly.outerRing = block;
          } else if (polygonRingMode === "inner") {
            poly.innerRings.push({
              ringIndex: polygonInnerRingCounter,
              coordinateBlock: block,
            });
            polygonInnerRingCounter += 1;
          }
        }

        if (block.zeroOriginCount > 0 && currentPlacemark) {
          currentPlacemark.warnings.push({
            code: "ZERO_ORIGIN_TUPLE_PRESENT",
            message: `Geometry contains ${block.zeroOriginCount} zero-origin (0,0) coordinate tuple(s); preserved verbatim for review.`,
            sourceEntryPath: params.sourceEntryPath,
            placemarkIndex: currentPlacemark.placemarkIndex,
            line,
          });
        }
        if (block.invalidCount > 0 && currentPlacemark) {
          currentPlacemark.warnings.push({
            code: "INVALID_COORDINATE_TUPLE",
            message: `Geometry contains ${block.invalidCount} invalid/malformed coordinate tuple(s).`,
            sourceEntryPath: params.sourceEntryPath,
            placemarkIndex: currentPlacemark.placemarkIndex,
            line,
          });
        }
      } else if (
        activeLeafGeometry?.kind === "Polygon" &&
        (localName === "outerBoundaryIs" || localName === "innerBoundaryIs")
      ) {
        polygonRingMode = null;
      } else if (
        activeLeafGeometry &&
        (localName === "Point" ||
          localName === "LineString" ||
          localName === "Polygon")
      ) {
        pushGeometryToParent(activeLeafGeometry);
        activeLeafGeometry = null;
      } else if (localName === "MultiGeometry" && multiGeomStack.length > 0) {
        const completed = multiGeomStack.pop()!;
        pushGeometryToParent(completed);
      } else if (localName === "Folder" && folderStack.length > 0) {
        folders.push(folderStack.pop()!);
      } else if (localName === "Placemark" && currentPlacemark) {
        if (
          currentPlacemark.geometries.some((g) => g.kind === "MultiGeometry")
        ) {
          totalMultiGeometryPlacemarks += 1;
        }

        let status: KmlExtractionStatus = "EXTRACTED";
        if (currentPlacemark.geometries.length === 0) {
          status = "EMPTY";
          currentPlacemark.warnings.push({
            code: "PLACEMARK_EMPTY_GEOMETRY",
            message: `Placemark '${currentPlacemark.name ?? "(unnamed)"}' has no geometries.`,
            sourceEntryPath: params.sourceEntryPath,
            placemarkIndex: currentPlacemark.placemarkIndex,
            line,
          });
        } else if (
          currentPlacemark.geometries.every((g) => g.kind === "Unsupported")
        ) {
          status = "UNSUPPORTED";
        } else if (currentPlacemark.warnings.length > 0) {
          status = "NEEDS_REVIEW";
        }

        currentPlacemark.extractionStatus = status;
        placemarks.push(currentPlacemark);
        currentPlacemark = null;
      }

      stack.pop();
      currentText = "";
    },
  };

  return {
    handlers,
    finalizeDocument: (): {
      document: KmlDocumentSummary;
      placemarks: KmlPlacemark[];
      stats: {
        placemarkCounter: number;
        coordBlockCounter: number;
        totalGeometries: number;
        totalPointGeometries: number;
        totalMultiGeometryPlacemarks: number;
        totalLineStrings: number;
        totalPolygons: number;
        totalCoordinateBlocks: number;
        totalCoordinateTuples: number;
        totalZeroOriginTuples: number;
        totalInvalidTuples: number;
      };
    } => ({
      document: {
        sourceEntryPath: params.sourceEntryPath,
        kmlNamespace,
        isSupportedNamespace,
        documentName,
        lookAt,
        folders,
        styles,
        styleMaps,
        networkLinks,
        groundOverlayCount,
        placemarkCount: placemarks.length,
        duplicateIds: [...duplicateIds],
        warnings: docWarnings,
      },
      placemarks,
      stats: {
        placemarkCounter,
        coordBlockCounter,
        totalGeometries,
        totalPointGeometries,
        totalMultiGeometryPlacemarks,
        totalLineStrings,
        totalPolygons,
        totalCoordinateBlocks,
        totalCoordinateTuples,
        totalZeroOriginTuples,
        totalInvalidTuples,
      },
    }),
  };
}

/**
 * Parses a `.kmz` archive or standalone `.kml` file with strict security preflight,
 * streaming XML parsing, and lossless geometry/coordinate preservation.
 */
export async function parseKmzOrKmlStreaming(
  filePath: string,
  options?: {
    sourceManifestFileId?: string;
    sourceDocumentId?: string;
    sourceFileHash?: string;
    limits?: KmzSecurityLimits;
  }
): Promise<KmzParsedResult> {
  const limits = options?.limits ?? KMZ_SECURITY_LIMITS;
  const { format, fileSizeBytes } = await detectKmzOrKmlFormat(
    filePath,
    limits
  );

  const documents: KmlDocumentSummary[] = [];
  const placemarks: KmlPlacemark[] = [];
  const allWarnings: KmlWarning[] = [];

  let placemarkIndex = 0;
  let coordBlockIndex = 0;
  let totalTuplesBudgetUsed = 0;

  let totalGeometries = 0;
  let totalPointGeometries = 0;
  let totalMultiGeometryPlacemarks = 0;
  let totalLineStrings = 0;
  let totalPolygons = 0;
  let totalCoordinateBlocks = 0;
  let totalCoordinateTuples = 0;
  let totalZeroOriginTuples = 0;
  let totalInvalidTuples = 0;

  let preflight: KmzPreflightResult;

  if (format === "KMZ") {
    const index = await openValidatedKmzArchive(filePath, fileSizeBytes, limits);
    try {
      preflight = buildPreflightResultFromIndex(fileSizeBytes, index);
      for (const w of preflight.warnings) {
        allWarnings.push({ code: "PREFLIGHT_NOTE", message: w });
      }

      for (const entryPath of index.kmlEntryPaths) {
        const entry = index.entries.get(entryPath);
        if (!entry) continue;

        const extractor = createKmlDocumentExtractor({
          sourceEntryPath: entryPath,
          sourceManifestFileId: options?.sourceManifestFileId,
          sourceDocumentId: options?.sourceDocumentId,
          sourceFileHash: options?.sourceFileHash,
          startingPlacemarkIndex: placemarkIndex,
          startingCoordBlockIndex: coordBlockIndex,
          remainingCoordBudget: () =>
            limits.maxCoordinatesPerFile - totalTuplesBudgetUsed,
          onTuplesParsed: (n) => {
            totalTuplesBudgetUsed += n;
          },
        });

        await streamKmzEntryWithSax(
          index.zipFile,
          entry,
          entryPath,
          extractor.handlers,
          limits
        );

        const done = extractor.finalizeDocument();
        documents.push(done.document);
        placemarks.push(...done.placemarks);
        allWarnings.push(...done.document.warnings);
        for (const pm of done.placemarks) {
          allWarnings.push(...pm.warnings);
        }

        placemarkIndex = done.stats.placemarkCounter;
        coordBlockIndex = done.stats.coordBlockCounter;
        totalGeometries += done.stats.totalGeometries;
        totalPointGeometries += done.stats.totalPointGeometries;
        totalMultiGeometryPlacemarks += done.stats.totalMultiGeometryPlacemarks;
        totalLineStrings += done.stats.totalLineStrings;
        totalPolygons += done.stats.totalPolygons;
        totalCoordinateBlocks += done.stats.totalCoordinateBlocks;
        totalCoordinateTuples += done.stats.totalCoordinateTuples;
        totalZeroOriginTuples += done.stats.totalZeroOriginTuples;
        totalInvalidTuples += done.stats.totalInvalidTuples;
      }
    } finally {
      index.zipFile.close();
    }
  } else {
    preflight = {
      sourceFormat: "KML",
      fileSizeBytes,
      zipEntryCount: 0,
      totalCompressedBytes: fileSizeBytes,
      totalUncompressedBytes: fileSizeBytes,
      compressionRatio: 1,
      kmlEntryPaths: [filePath],
      nonKmlEntryPaths: [],
      entries: [],
      warnings: [],
    };

    const extractor = createKmlDocumentExtractor({
      sourceEntryPath: filePath,
      sourceManifestFileId: options?.sourceManifestFileId,
      sourceDocumentId: options?.sourceDocumentId,
      sourceFileHash: options?.sourceFileHash,
      startingPlacemarkIndex: 0,
      startingCoordBlockIndex: 0,
      remainingCoordBudget: () =>
        limits.maxCoordinatesPerFile - totalTuplesBudgetUsed,
      onTuplesParsed: (n) => {
        totalTuplesBudgetUsed += n;
      },
    });

    await streamStandaloneKmlWithSax(filePath, extractor.handlers, limits);

    const done = extractor.finalizeDocument();
    documents.push(done.document);
    placemarks.push(...done.placemarks);
    allWarnings.push(...done.document.warnings);
    for (const pm of done.placemarks) {
      allWarnings.push(...pm.warnings);
    }

    totalGeometries = done.stats.totalGeometries;
    totalPointGeometries = done.stats.totalPointGeometries;
    totalMultiGeometryPlacemarks = done.stats.totalMultiGeometryPlacemarks;
    totalLineStrings = done.stats.totalLineStrings;
    totalPolygons = done.stats.totalPolygons;
    totalCoordinateBlocks = done.stats.totalCoordinateBlocks;
    totalCoordinateTuples = done.stats.totalCoordinateTuples;
    totalZeroOriginTuples = done.stats.totalZeroOriginTuples;
    totalInvalidTuples = done.stats.totalInvalidTuples;
  }

  return {
    sourceFormat: format,
    preflight,
    documents,
    placemarks,
    totalPlacemarks: placemarks.length,
    totalGeometries,
    totalPointGeometries,
    totalMultiGeometryPlacemarks,
    totalLineStrings,
    totalPolygons,
    totalCoordinateBlocks,
    totalCoordinateTuples,
    totalZeroOriginTuples,
    totalInvalidTuples,
    warnings: allWarnings,
  };
}
