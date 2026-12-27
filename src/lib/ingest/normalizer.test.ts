import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  type BuildingRow,
  distanceMeters,
  matchScore,
  resolveBuildingId,
} from "@/lib/ingest/normalizer";

const CUID_BUILDINGS: BuildingRow[] = [
  {
    id: "cuid_union",
    name: "Student Union",
    lat: 35.909998,
    lng: -79.047607,
    aliases: JSON.stringify(["Carolina Union", "FPG", "Union"]),
  },
  {
    id: "cuid_alumni",
    name: "Alumni Hall",
    lat: 35.913173,
    lng: -79.051019,
    aliases: JSON.stringify(["Alumni Building"]),
  },
  {
    id: "cuid_davis",
    name: "Davis Library",
    lat: 35.910804,
    lng: -79.047745,
    aliases: JSON.stringify(["Walter Royal Davis Library", "Davis"]),
  },
  {
    id: "cuid_greenlaw",
    name: "Greenlaw Hall",
    lat: 35.91038,
    lng: -79.049264,
    aliases: JSON.stringify(["Greenlaw"]),
  },
  {
    id: "cuid_sitterson",
    name: "Sitterson Hall",
    lat: 35.909968,
    lng: -79.053235,
    aliases: JSON.stringify(["Sitterson", "CS Building"]),
  },
  {
    id: "cuid_malformed",
    name: "Memorial Hall",
    lat: 35.911176,
    lng: -79.052054,
    aliases: "{not valid json",
  },
];

describe("normalizer", () => {
  it("guards short substrings and stop words against false positives", () => {
    // "hall" (4 chars) must not trigger exact substring score 1
    assert.ok(matchScore("Smith Hall 102", "Hall") < 1);
    // "Davis Lib" matches "Davis Library" via token overlap
    assert.ok(matchScore("Davis Lib Room 201", "Davis Library") >= 0.6);
    // Short stop words ("at") should not spuriously match inside "stadium"
    assert.equal(matchScore("Meet at plaza", "Kenan Stadium"), 0);
  });

  it("computes Haversine distance accurately", () => {
    assert.equal(distanceMeters(35.91, -79.05, 35.91, -79.05), 0);
    // Student Union to Davis Library is ~90m
    const d = distanceMeters(35.909998, -79.047607, 35.910804, -79.047745);
    assert.ok(d > 75 && d < 105, `expected ~90m, got ${d}`);
  });

  it("resolves DIRECT_MAPPINGS by canonical name for CUID buildings without returning dangling bld_xxx IDs", async () => {
    // Typo mapping resolves to CUID of Alumni Hall
    assert.equal(
      await resolveBuildingId("Aumni Hall 0207", undefined, undefined, CUID_BUILDINGS),
      "cuid_alumni",
    );
    // Punctuated variant
    assert.equal(
      await resolveBuildingId("CUAB Suite, Room 3102", undefined, undefined, CUID_BUILDINGS),
      "cuid_union",
    );
    // Target building ("Curtis Media Center") is NOT in CUID_BUILDINGS -> must NOT return dangling "bld_143"!
    assert.equal(
      await resolveBuildingId("Media and Design Center", undefined, undefined, CUID_BUILDINGS),
      undefined,
    );
  });

  it("still resolves DIRECT_MAPPINGS via legacy bld_xxx ID when present", async () => {
    const legacyBuildings: BuildingRow[] = [
      { id: "bld_015", name: "Old Alumni Name", lat: 35.913, lng: -79.051, aliases: "[]" },
    ];
    assert.equal(
      await resolveBuildingId("Aumni Hall 101", undefined, undefined, legacyBuildings),
      "bld_015",
    );
  });

  it("resolves abbreviation prefixes and multi-location strings", async () => {
    assert.equal(
      await resolveBuildingId("GL-0104", undefined, undefined, CUID_BUILDINGS),
      "cuid_greenlaw",
    );
    assert.equal(
      await resolveBuildingId("MH 100", undefined, undefined, CUID_BUILDINGS),
      "cuid_malformed",
    );
    assert.equal(
      await resolveBuildingId("Off Campus Plaza / Sitterson 102", undefined, undefined, CUID_BUILDINGS),
      "cuid_sitterson",
    );
    assert.equal(
      await resolveBuildingId("Zoom; Davis Library", undefined, undefined, CUID_BUILDINGS),
      "cuid_davis",
    );
  });

  it("falls back to coordinates within 100m and rejects coordinates beyond 100m", async () => {
    // ~15m from Student Union
    assert.equal(
      await resolveBuildingId("Mystery Room", 35.9101, -79.0476, CUID_BUILDINGS),
      "cuid_union",
    );
    // ~500m away from all buildings
    assert.equal(
      await resolveBuildingId("Mystery Room", 35.92, -79.06, CUID_BUILDINGS),
      undefined,
    );
  });
});
