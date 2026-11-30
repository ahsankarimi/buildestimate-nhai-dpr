import type {
  CrossDocCorroboratingGeographySignal,
  CrossDocIdentityMismatch,
  CrossDocIdentityResolution,
  CrossDocIdentitySignal,
  CrossDocTemplateArtifactSignal,
} from "./types";

export interface ProjectIdentityInput {
  id: string;
  projectCode: string;
  name: string;
  highwayNumber: string | null;
  state: string | null;
}

const KNOWN_INDIAN_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
] as const;

const STATE_LOOKUP = new Map<string, string>(
  KNOWN_INDIAN_STATES.map((state) => [state.toLowerCase(), state])
);

/**
 * Normalizes highway codes such as "NH 753B", "nh-753 b", or "NH753B" to "NH-753B".
 */
export function normalizeHighwayCode(
  raw: string | null | undefined
): string | null {
  if (!raw) return null;
  const match = raw.match(/\bNH[\s-]*(\d+)\s*([A-Za-z]{0,3})\b/i);
  if (!match) return null;
  const digits = match[1];
  const suffix = (match[2] ?? "").toUpperCase();
  return `NH-${digits}${suffix}`;
}

/**
 * Extracts all unique canonical highway codes from arbitrary text in order of appearance.
 */
export function extractHighwayCodes(
  raw: string | null | undefined
): string[] {
  if (!raw) return [];
  const regex = /\bNH[\s-]*(\d+)\s*([A-Za-z]{0,3})\b/gi;
  const seen = new Set<string>();
  const ordered: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const code = `NH-${match[1]}${(match[2] ?? "").toUpperCase()}`;
    if (!seen.has(code)) {
      seen.add(code);
      ordered.push(code);
    }
  }
  return ordered;
}

/**
 * Normalizes a state name when it matches a known Indian state or UT.
 */
export function normalizeStateName(
  raw: string | null | undefined
): string | null {
  if (!raw) return null;
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed) return null;
  const known = STATE_LOOKUP.get(collapsed.toLowerCase());
  if (known) return known;
  return collapsed;
}

/**
 * Extracts known Indian state names from arbitrary text in order of appearance.
 */
export function extractStateNames(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const state of KNOWN_INDIAN_STATES) {
    const escaped = state.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`\\b${escaped}\\b`, "i");
    if (regex.test(raw) && !seen.has(state)) {
      seen.add(state);
      found.push(state);
    }
  }
  return found;
}

interface ConsensusPick {
  consensus: string | null;
  hasConflict: boolean;
  supportingLabels: string[];
  supportingCandidateKeys: string[];
}

function pickConsensus(
  entries: Array<{
    value: string;
    sourceLabel: string;
    candidateKey?: string;
  }>
): ConsensusPick {
  if (entries.length === 0) {
    return {
      consensus: null,
      hasConflict: false,
      supportingLabels: [],
      supportingCandidateKeys: [],
    };
  }

  const counts = new Map<
    string,
    { count: number; labels: string[]; candidateKeys: string[] }
  >();
  for (const entry of entries) {
    const bucket = counts.get(entry.value) ?? {
      count: 0,
      labels: [],
      candidateKeys: [],
    };
    bucket.count += 1;
    if (!bucket.labels.includes(entry.sourceLabel)) {
      bucket.labels.push(entry.sourceLabel);
    }
    if (
      entry.candidateKey &&
      !bucket.candidateKeys.includes(entry.candidateKey)
    ) {
      bucket.candidateKeys.push(entry.candidateKey);
    }
    counts.set(entry.value, bucket);
  }

  if (counts.size === 1) {
    const [value, info] = Array.from(counts.entries())[0];
    return {
      consensus: value,
      hasConflict: false,
      supportingLabels: info.labels,
      supportingCandidateKeys: info.candidateKeys,
    };
  }

  // Multiple distinct primary values exist -> primary artifact conflict.
  return {
    consensus: null,
    hasConflict: true,
    supportingLabels: [],
    supportingCandidateKeys: [],
  };
}

/**
 * Evaluates project identity against non-KMZ primary DPR artifact signals.
 *
 * Rules:
 * - Never mutates the project record.
 * - KMZ geographic metadata is recorded as corroborating context only and never
 *   independently proves highway identity.
 * - Template-suspect artifacts (e.g. PPTX Slide 1 Rectangle 3 "NH-20 / NH-154")
 *   are isolated as potential template artifacts instead of overriding primary consensus.
 * - Cross-artifact agreement is classified as corroboration with unknown
 *   independent lineage, never as independently verified real-world truth.
 * - Any DB-vs-artifact mismatch or unresolved identity blocks project-anchored
 *   engineering comparisons (`engineeringComparisonBlocked = true`).
 */
export function resolveCrossDocIdentity(
  project: ProjectIdentityInput,
  signals: readonly CrossDocIdentitySignal[]
): CrossDocIdentityResolution {
  const projectHighwayCode =
    normalizeHighwayCode(project.highwayNumber) ??
    extractHighwayCodes(project.name)[0] ??
    null;
  const projectState = normalizeStateName(project.state);

  const corroboratingGeographySignals: CrossDocCorroboratingGeographySignal[] =
    [];
  const potentialTemplateArtifacts: CrossDocTemplateArtifactSignal[] = [];

  const primaryHighwayEntries: Array<{
    value: string;
    sourceLabel: string;
    candidateKey?: string;
  }> = [];
  const primaryStateEntries: Array<{
    value: string;
    sourceLabel: string;
    candidateKey?: string;
  }> = [];

  for (const signal of signals) {
    if (signal.isCorroboratingGeographyOnly || signal.sourceKind === "KMZ") {
      corroboratingGeographySignals.push({
        sourceLabel: signal.sourceLabel,
        sourceRecordId: signal.sourceRecordId,
        note: signal.lineageNote,
      });
      continue;
    }

    if (signal.isTemplateArtifactSuspect) {
      for (const code of signal.highwayCodes) {
        potentialTemplateArtifacts.push({
          detectedCode: code,
          rawText: signal.rawHighwayText ?? code,
          sourceLabel: signal.sourceLabel,
          sourceRecordId: signal.sourceRecordId,
          candidateKey: signal.candidateKey,
        });
      }
      continue;
    }

    for (const code of signal.highwayCodes) {
      primaryHighwayEntries.push({
        value: code,
        sourceLabel: signal.sourceLabel,
        candidateKey: signal.candidateKey,
      });
    }

    for (const state of signal.states) {
      primaryStateEntries.push({
        value: state,
        sourceLabel: signal.sourceLabel,
        candidateKey: signal.candidateKey,
      });
    }
  }

  const highwayConsensus = pickConsensus(primaryHighwayEntries);
  const stateConsensus = pickConsensus(primaryStateEntries);

  const confirmedDbArtifactMismatches: CrossDocIdentityMismatch[] = [];

  if (
    highwayConsensus.consensus &&
    projectHighwayCode &&
    highwayConsensus.consensus !== projectHighwayCode
  ) {
    confirmedDbArtifactMismatches.push({
      field: "highway_number",
      projectValue: projectHighwayCode,
      artifactValue: highwayConsensus.consensus,
      sourceLabels: highwayConsensus.supportingLabels,
      candidateKeys: highwayConsensus.supportingCandidateKeys,
    });
  }

  if (
    stateConsensus.consensus &&
    projectState &&
    stateConsensus.consensus.toLowerCase() !== projectState.toLowerCase()
  ) {
    confirmedDbArtifactMismatches.push({
      field: "state",
      projectValue: projectState,
      artifactValue: stateConsensus.consensus,
      sourceLabels: stateConsensus.supportingLabels,
      candidateKeys: stateConsensus.supportingCandidateKeys,
    });
  }

  // Flag any non-suspect highway code that disagrees with primary consensus if no single consensus emerged
  if (confirmedDbArtifactMismatches.length > 0) {
    return {
      identityStatus: "MISMATCH_BLOCKED",
      resolvedHighwayCode: null,
      projectHighwayCode,
      projectState,
      artifactConsensusHighwayCode: highwayConsensus.consensus,
      artifactConsensusState: stateConsensus.consensus,
      engineeringComparisonBlocked: true,
      blockReason:
        "Project database record conflicts with registered DPR source artifacts; project-anchored engineering comparisons are blocked until identity is resolved.",
      lineageClassification: "UNVERIFIED_CORROBORATION_UNKNOWN_LINEAGE",
      confirmedDbArtifactMismatches,
      potentialTemplateArtifacts,
      corroboratingGeographySignals,
    };
  }

  if (
    highwayConsensus.hasConflict ||
    stateConsensus.hasConflict ||
    !highwayConsensus.consensus ||
    !projectHighwayCode
  ) {
    return {
      identityStatus: "UNRESOLVED",
      resolvedHighwayCode: null,
      projectHighwayCode,
      projectState,
      artifactConsensusHighwayCode: highwayConsensus.consensus,
      artifactConsensusState: stateConsensus.consensus,
      engineeringComparisonBlocked: true,
      blockReason:
        "Highway identity could not be unambiguously resolved across non-KMZ primary source artifacts; project-anchored engineering comparisons are blocked.",
      lineageClassification: "UNRESOLVED",
      confirmedDbArtifactMismatches: [],
      potentialTemplateArtifacts,
      corroboratingGeographySignals,
    };
  }

  return {
    identityStatus: "MATCHED",
    resolvedHighwayCode: projectHighwayCode,
    projectHighwayCode,
    projectState,
    artifactConsensusHighwayCode: highwayConsensus.consensus,
    artifactConsensusState: stateConsensus.consensus,
    engineeringComparisonBlocked: false,
    blockReason: null,
    lineageClassification: "UNVERIFIED_CORROBORATION_UNKNOWN_LINEAGE",
    confirmedDbArtifactMismatches: [],
    potentialTemplateArtifacts,
    corroboratingGeographySignals,
  };
}
