import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeHeatLevelsFromEvents } from "@/lib/events";

describe("computeHeatLevelsFromEvents", () => {
  // 2026-04-15 10:00 AM EDT = 2026-04-15T14:00:00.000Z
  const now = new Date("2026-04-15T14:00:00.000Z");
  const hoursFromNow = (h: number) => new Date(now.getTime() + h * 60 * 60 * 1000);

  it("assigns T4, T3, T2, T1, T0 according to urgency and Eastern calendar day", () => {
    const map = computeHeatLevelsFromEvents(
      [
        // T4: happening now
        { buildingId: "b-now", startTime: hoursFromNow(-0.5), endTime: hoursFromNow(1), isCLE: true },
        // T3: within 3 hours
        { buildingId: "b-3h", startTime: hoursFromNow(2), endTime: hoursFromNow(3), isCLE: false },
        // T2: between 3h and 6h
        { buildingId: "b-6h", startTime: hoursFromNow(5), endTime: hoursFromNow(6), isCLE: false },
        // T1: >6h away, still today in Eastern Time (10 AM + 10h = 8 PM EDT, same ET day even though 00:00 UTC next day!)
        { buildingId: "b-today-et", startTime: hoursFromNow(10), endTime: hoursFromNow(11), isCLE: true },
        // T0: >6h away, tomorrow in Eastern Time (10 AM + 16h = 2 AM EDT next day)
        { buildingId: "b-tomorrow-et", startTime: hoursFromNow(16), endTime: hoursFromNow(17), isCLE: false },
      ],
      now,
    );

    assert.equal(map.get("b-now")?.heatLevel, 4);
    assert.equal(map.get("b-now")?.happeningNowCount, 1);
    assert.equal(map.get("b-now")?.cleCount, 1);

    assert.equal(map.get("b-3h")?.heatLevel, 3);
    assert.equal(map.get("b-6h")?.heatLevel, 2);

    // Crucial timezone test: 8 PM EDT is 00:00 UTC next day — must still be T1 ("Later Today" in Chapel Hill)
    assert.equal(map.get("b-today-et")?.heatLevel, 1);
    assert.equal(map.get("b-today-et")?.cleCount, 1);

    assert.equal(map.get("b-tomorrow-et")?.heatLevel, 0);
    assert.equal(map.get("b-tomorrow-et")?.eventCount, 1);
  });

  it("does NOT mark stale null-endTime past events as T4 happening now", () => {
    const map = computeHeatLevelsFromEvents(
      [
        // Started 5 hours ago with null endTime -> expired (should be excluded)
        { buildingId: "b-stale", startTime: hoursFromNow(-5), endTime: null, isCLE: false },
        // Started 1 hour ago with null endTime -> still within 2h default duration -> T4
        { buildingId: "b-live-null", startTime: hoursFromNow(-1), endTime: null, isCLE: false },
      ],
      now,
    );

    assert.equal(map.has("b-stale"), false);
    assert.equal(map.get("b-live-null")?.heatLevel, 4);
    assert.equal(map.get("b-live-null")?.happeningNowCount, 1);
  });

  it("picks the earliest upcoming event even when input array is unsorted", () => {
    const map = computeHeatLevelsFromEvents(
      [
        { buildingId: "b-multi", startTime: hoursFromNow(8), endTime: hoursFromNow(9), isCLE: false },
        { buildingId: "b-multi", startTime: hoursFromNow(1.5), endTime: hoursFromNow(2.5), isCLE: true },
      ],
      now,
    );

    const data = map.get("b-multi");
    assert.ok(data);
    assert.equal(data.heatLevel, 3);
    assert.equal(data.eventCount, 2);
    assert.equal(data.cleCount, 1);
    assert.equal(data.nextEventStartsAt?.toISOString(), hoursFromNow(1.5).toISOString());
  });
});
