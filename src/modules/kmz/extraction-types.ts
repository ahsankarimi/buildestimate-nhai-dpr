import type { KmzPreflightResult } from "./types";

export type KmlExtractionStatus =
  | "EXTRACTED"
  | "EMPTY"
  | "NEEDS_REVIEW"
  | "UNSUPPORTED"
  | "ERROR";

export interface KmlWarning {
  code: string;
  message: string;
  sourceEntryPath?: string;
  placemarkIndex?: number;
  line?: number;
}

export interface KmlCoordinateTuple {
  index: number;
  raw: string;
  longitude: number | null;
  latitude: number | null;
  altitude: number | null;
  hasAltitude: boolean;
  isValid: boolean;
  isZeroOrigin: boolean;
  warning: string | null;
}

export interface KmlCoordinateBlock {
  coordinateBlockIndex: number;
  sourceEntryPath: string;
  coordinateText: string;
  tuples: KmlCoordinateTuple[];
  validCount: number;
  invalidCount: number;
  zeroOriginCount: number;
}

export interface KmlPointGeometry {
  kind: "Point";
  altitudeMode: string | null;
  coordinateBlock: KmlCoordinateBlock | null;
}

export interface KmlLineStringGeometry {
  kind: "LineString";
  altitudeMode: string | null;
  coordinateBlock: KmlCoordinateBlock | null;
}

export interface KmlPolygonGeometry {
  kind: "Polygon";
  altitudeMode: string | null;
  outerRing: KmlCoordinateBlock | null;
  innerRings: Array<{
    ringIndex: number;
    coordinateBlock: KmlCoordinateBlock;
  }>;
}

export interface KmlMultiGeometry {
  kind: "MultiGeometry";
  geometries: KmlGeometry[];
}

export interface KmlUnsupportedGeometry {
  kind: "Unsupported";
  tagName: string;
  rawName: string | null;
  warning: string;
}

export type KmlGeometry =
  | KmlPointGeometry
  | KmlLineStringGeometry
  | KmlPolygonGeometry
  | KmlMultiGeometry
  | KmlUnsupportedGeometry;

export interface KmlLookAt {
  longitude: number | null;
  latitude: number | null;
  rawRange: string | null;
  range: number | null;
  tilt: number | null;
  heading: number | null;
  altitude: number | null;
  altitudeMode: string | null;
  warnings: KmlWarning[];
}

export interface KmlExtendedData {
  simpleData: Array<{
    schemaName: string | null;
    name: string;
    value: string;
  }>;
  untypedData: Array<{
    name: string;
    value: string;
  }>;
}

export interface KmlStyleSummary {
  id: string | null;
  iconHref: string | null;
  lineColor: string | null;
  lineWidth: string | null;
  polyColor: string | null;
}

export interface KmlStyleMapSummary {
  id: string | null;
  pairs: Array<{ key: string; styleUrl: string }>;
}

export interface KmlFolderNode {
  name: string | null;
  path: string[];
  depth: number;
  placemarkCount: number;
}

export interface KmlNetworkLinkRef {
  name: string | null;
  href: string | null;
  line: number;
}

export interface KmlDocumentSummary {
  sourceEntryPath: string;
  kmlNamespace: string | null;
  isSupportedNamespace: boolean;
  documentName: string | null;
  lookAt: KmlLookAt | null;
  folders: KmlFolderNode[];
  styles: KmlStyleSummary[];
  styleMaps: KmlStyleMapSummary[];
  networkLinks: KmlNetworkLinkRef[];
  groundOverlayCount: number;
  placemarkCount: number;
  duplicateIds: string[];
  warnings: KmlWarning[];
}

export interface KmlPlacemark {
  sourceManifestFileId?: string;
  sourceDocumentId?: string;
  sourceFileHash?: string;
  sourceEntryPath: string;
  kmlDocumentName: string | null;
  placemarkIndex: number;
  placemarkId: string | null;
  name: string | null;
  description: string | null;
  folderPath: string[];
  styleUrl: string | null;
  inlineStyle: KmlStyleSummary | null;
  extendedData: KmlExtendedData | null;
  geometries: KmlGeometry[];
  extractionStatus: KmlExtractionStatus;
  warnings: KmlWarning[];
}

export interface KmzParsedResult {
  sourceFormat: "KMZ" | "KML";
  preflight: KmzPreflightResult;
  documents: KmlDocumentSummary[];
  placemarks: KmlPlacemark[];
  totalPlacemarks: number;
  totalGeometries: number;
  totalPointGeometries: number;
  totalMultiGeometryPlacemarks: number;
  totalLineStrings: number;
  totalPolygons: number;
  totalCoordinateBlocks: number;
  totalCoordinateTuples: number;
  totalZeroOriginTuples: number;
  totalInvalidTuples: number;
  warnings: KmlWarning[];
}
