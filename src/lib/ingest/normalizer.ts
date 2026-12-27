import { prisma } from "@/lib/prisma";
import type { ParsedEvent } from "@/lib/ingest/types";

function simplify(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

const STOP_WORDS = new Set(["at", "in", "of", "on", "to", "by", "or", "an", "as", "is", "it", "the", "and"]);

/** Split into lowercase alpha-only tokens for word-level matching */
function tokenize(text: string): string[] {
  const all = text
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((t) => t.length > 1);
  const filtered = all.filter((t) => !STOP_WORDS.has(t));
  return filtered.length > 0 ? filtered : all;
}

/**
 * Score how well `source` matches `candidate`.
 * Returns a value between 0 (no match) and 1 (perfect).
 * Uses a combination of substring inclusion and token overlap.
 */
export function matchScore(source: string, candidate: string): number {
  const sSimple = simplify(source);
  const cSimple = simplify(candidate);

  // Exact substring match (strongest signal). Guard against short substrings
  // matching everything — e.g. "hall" as a candidate would otherwise score 1
  // against any event location containing "hall" ("Smith Hall 102", etc).
  // Require the shorter side to be ≥5 chars so abbreviations/generic words
  // don't trigger a perfect match.
  const shorterLen = Math.min(sSimple.length, cSimple.length);
  if (shorterLen >= 5 && (sSimple.includes(cSimple) || cSimple.includes(sSimple))) return 1;

  // Token overlap — for "Davis Library" matching "Davis Lib" or reordered words
  const sTokens = tokenize(source);
  const cTokens = tokenize(candidate);
  if (cTokens.length === 0) return 0;

  let matched = 0;
  for (const ct of cTokens) {
    const tokenMatched = sTokens.some((st) => {
      if (st === ct) return true;
      const minLen = Math.min(st.length, ct.length);
      if (minLen >= 4) return st.includes(ct) || ct.includes(st);
      if (minLen === 3) return st.startsWith(ct) || ct.startsWith(st);
      return false;
    });
    if (tokenMatched) matched++;
  }

  const overlap = matched / cTokens.length;
  // Require at least 60% token overlap to avoid false positives
  return overlap >= 0.6 ? overlap * 0.9 : 0;
}

/** Haversine distance in meters */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export type BuildingRow = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  aliases: string;
};

/** Common abbreviations used in event location text */
const ABBREVIATIONS: Record<string, string> = {
  "gl": "greenlaw",
  "dey": "dey hall",
  "ch": "carolina hall",
  "sa": "student union",
  "su": "student union",
  "mh": "memorial hall",
  "gb": "genome sciences building",
  "fd": "fetzer",
  "mas": "medical education building",
  "pcm": "phillips hall",
};

type DirectTarget = {
  name: string;
  legacyId: string;
};

/**
 * Direct location text → canonical building target mappings for locations the
 * fuzzy matcher can't resolve (typos, informal names, sub-locations).
 * Resolved dynamically against `buildings` by canonical name (with legacy ID fallback)
 * so both production (`bld_xxx` IDs) and freshly seeded databases (CUIDs) work safely
 * without ever producing a dangling foreign key.
 */
const DIRECT_MAPPINGS: Record<string, DirectTarget> = {
  // Typos
  "aumni hall": { name: "Alumni Hall", legacyId: "bld_015" },
  // Informal / partial names
  "genome science": { name: "Genome Sciences Building", legacyId: "bld_020" },
  "genome": { name: "Genome Sciences Building", legacyId: "bld_020" },
  "smith": { name: "Dean E. Smith Center", legacyId: "bld_026" },
  "bell": { name: "Bell Hall", legacyId: "bld_076" },
  "cuab": { name: "Student Union", legacyId: "bld_001" },
  "cuab suite": { name: "Student Union", legacyId: "bld_001" },
  "library data services": { name: "Davis Library", legacyId: "bld_018" },
  "media and design center": { name: "Curtis Media Center", legacyId: "bld_143" },
  "weaver": { name: "Student Union", legacyId: "bld_001" },
  "weavers grove": { name: "Student Union", legacyId: "bld_001" },
  "weavers grove build": { name: "Student Union", legacyId: "bld_001" },
  "carolina women's center": { name: "Student Union", legacyId: "bld_001" },
};

function resolveDirectTarget(target: DirectTarget, buildings: BuildingRow[]): string | undefined {
  const targetLower = target.name.toLowerCase();
  const byName = buildings.find((b) => b.name.toLowerCase() === targetLower);
  if (byName) return byName.id;
  const byLegacyId = buildings.find((b) => b.id === target.legacyId);
  return byLegacyId?.id;
}

/**
 * Text-only resolution (Strategies 0 / 1a / 1b without coordinate fallback).
 * Extracted so callers can iterate over split multi-location strings
 * ("Phillips 215 / Sitterson 102") part-by-part.
 */
export function resolveByText(locationText: string, buildings: BuildingRow[]): string | undefined {
  // Strategy 0: Direct mapping for known typos/informal names
  const locLower = locationText.toLowerCase().replace(/\s+\d+$/, "").trim(); // strip trailing room numbers
  for (const [pattern, target] of Object.entries(DIRECT_MAPPINGS)) {
    if (
      locLower === pattern ||
      locLower.startsWith(pattern + " ") ||
      locLower.startsWith(pattern + ",") ||
      locLower.startsWith(pattern + "-")
    ) {
      const resolvedId = resolveDirectTarget(target, buildings);
      if (resolvedId) return resolvedId;
    }
  }

  // Strategy 1a: Abbreviation prefix (e.g. "GL-0104" → "greenlaw")
  const prefixMatch = locationText.match(/^([A-Za-z]{2,4})[\s\-]/);
  if (prefixMatch) {
    const abbr = prefixMatch[1].toLowerCase();
    const expanded = ABBREVIATIONS[abbr];
    if (expanded) {
      for (const building of buildings) {
        if (matchScore(building.name, expanded) >= 0.6) {
          return building.id;
        }
      }
    }
  }

  // Strategy 1b: Score each building (name + aliases) against the location text
  let bestScore = 0;
  let bestId: string | undefined;

  for (const building of buildings) {
    let aliases: string[] = [];
    try {
      const parsed = JSON.parse(building.aliases);
      if (Array.isArray(parsed)) aliases = parsed;
    } catch {
      // malformed aliases — skip
    }

    const labels = [building.name, ...aliases];
    for (const label of labels) {
      const score = matchScore(locationText, label);
      if (score > bestScore) {
        bestScore = score;
        bestId = building.id;
      }
    }
  }

  // Require at least 0.6 to avoid false positives
  return bestId && bestScore >= 0.6 ? bestId : undefined;
}

export async function resolveBuildingId(
  locationText: string | undefined,
  lat: number | undefined,
  lng: number | undefined,
  buildings: BuildingRow[]
): Promise<string | undefined> {
  // Strategy 1: Match by name/alias with scored fuzzy matching
  if (locationText) {
    // Split multi-location strings like "Phillips 215 / Sitterson 102" or
    // "Kenan Stadium; Carmichael" — try each part, return first success.
    // When no delimiter is present, parts = [locationText] (original behavior).
    const parts = /[\/;]/.test(locationText)
      ? locationText.split(/\s*[\/;]\s*/).map((p) => p.trim()).filter(Boolean)
      : [locationText];

    for (const part of parts) {
      const id = resolveByText(part, buildings);
      if (id) return id;
    }
  }

  // Strategy 2: Match by coordinates (find nearest building within 100m)
  if (lat !== undefined && lng !== undefined) {
    let bestId: string | undefined;
    let bestDist = 100; // max 100 meters

    for (const building of buildings) {
      const dist = distanceMeters(lat, lng, building.lat, building.lng);
      if (dist < bestDist) {
        bestDist = dist;
        bestId = building.id;
      }
    }

    if (bestId) return bestId;
  }

  // No-match logging — feature-flagged so prod stays quiet by default.
  // Flip SIGNAL_MAP_LOG_UNMATCHED=1 in Vercel env to accumulate a long-tail
  // sample of unresolved locationText for data-driven DIRECT_MAPPINGS expansion.
  if (process.env.SIGNAL_MAP_LOG_UNMATCHED === "1" && locationText) {
    console.warn(`[normalizer] unmatched location: "${locationText}" (lat=${lat ?? "?"}, lng=${lng ?? "?"})`);
  }

  return undefined;
}

export async function normalizeEvents(events: ParsedEvent[]) {
  const buildings = await prisma.building.findMany({
    select: { id: true, name: true, lat: true, lng: true, aliases: true },
  });

  const normalized = [] as Array<ParsedEvent & { buildingId?: string }>;

  for (const event of events) {
    const buildingId = await resolveBuildingId(
      event.locationText,
      event.latitude,
      event.longitude,
      buildings
    );
    normalized.push({ ...event, buildingId });
  }

  return normalized;
}
