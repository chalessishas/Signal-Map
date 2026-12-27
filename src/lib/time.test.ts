import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_EVENT_DURATION_MS,
  formatEasternDateTime,
  getEasternDateKey,
  getEasternDateUtcMidnight,
  getEndOfEasternDay,
  getTimezoneOffsetMs,
  getZonedDateParts,
  isEventHappeningNow,
  zonedWallTimeToUtc,
} from "@/lib/time";

describe("time helpers (America/New_York)", () => {
  it("computes accurate EST and EDT offsets", () => {
    const winter = new Date("2026-01-15T18:00:00.000Z"); // EST = UTC-5
    const summer = new Date("2026-07-15T18:00:00.000Z"); // EDT = UTC-4
    assert.equal(getTimezoneOffsetMs(winter), -5 * 60 * 60 * 1000);
    assert.equal(getTimezoneOffsetMs(summer), -4 * 60 * 60 * 1000);
  });

  it("converts wall-clock times accurately across DST transitions", () => {
    // 2026-03-08 is US spring-forward day (02:00 EST -> 03:00 EDT)
    const afterSpring = zonedWallTimeToUtc(2026, 3, 8, 3, 30, 0, 0, "America/New_York");
    assert.equal(afterSpring.toISOString(), "2026-03-08T07:30:00.000Z");

    // 2026-11-01 is US fall-back day (EST = UTC-5 after 2 AM)
    const afterFall = zonedWallTimeToUtc(2026, 11, 1, 23, 0, 0, 0, "America/New_York");
    assert.equal(afterFall.toISOString(), "2026-11-02T04:00:00.000Z");
  });

  it("returns 23:59:59.999 Eastern for end-of-day even when UTC is already next day", () => {
    // 2026-04-16T01:30:00Z = 2026-04-15 21:30 EDT (9:30 PM on Apr 15 in Chapel Hill)
    const lateEveningEt = new Date("2026-04-16T01:30:00.000Z");
    const endOfDay = getEndOfEasternDay(lateEveningEt);
    assert.equal(endOfDay.toISOString(), "2026-04-16T03:59:59.999Z");

    const parts = getZonedDateParts(endOfDay);
    assert.equal(parts.year, 2026);
    assert.equal(parts.month, 4);
    assert.equal(parts.day, 15);
    assert.equal(parts.hour, 23);
    assert.equal(parts.minute, 59);
    assert.equal(parts.second, 59);
  });

  it("derives Eastern date key and UTC-midnight storage date consistently", () => {
    // 2026-04-16T01:30:00Z is still Apr 15 in Chapel Hill (EDT)
    const lateEveningEt = new Date("2026-04-16T01:30:00.000Z");
    assert.equal(getEasternDateKey(lateEveningEt), "2026-04-15");
    assert.equal(getEasternDateUtcMidnight(lateEveningEt).toISOString(), "2026-04-15T00:00:00.000Z");
  });

  it("bounds null-endTime events to DEFAULT_EVENT_DURATION_MS instead of forever", () => {
    const now = new Date("2026-04-15T18:00:00.000Z");

    // Started 30 min ago with explicit endTime 1h from now -> live
    assert.equal(
      isEventHappeningNow(
        new Date(now.getTime() - 30 * 60_000),
        new Date(now.getTime() + 60 * 60_000),
        now,
      ),
      true,
    );

    // Started 30 min ago with no endTime -> live (within 2h window)
    assert.equal(
      isEventHappeningNow(new Date(now.getTime() - 30 * 60_000), null, now),
      true,
    );

    // Started 3 hours ago with no endTime -> NOT live (regression test for phantom T4 bug)
    assert.equal(
      isEventHappeningNow(
        new Date(now.getTime() - DEFAULT_EVENT_DURATION_MS - 60_000),
        null,
        now,
      ),
      false,
    );

    // Future event -> NOT live
    assert.equal(
      isEventHappeningNow(new Date(now.getTime() + 10 * 60_000), null, now),
      false,
    );
  });

  it("formats timestamps in Eastern Time regardless of server TZ", () => {
    // 2026-07-04T23:30:00Z = Jul 4, 7:30 PM EDT
    const d = new Date("2026-07-04T23:30:00.000Z");
    assert.equal(formatEasternDateTime(d, "time"), "7:30 PM");
    assert.match(formatEasternDateTime(d, "short"), /Jul 4.*7:30 PM/);
  });
});
