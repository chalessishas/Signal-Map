import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseIcalDate, parseVEvents, unescapeIcal, unfoldLines } from "@/lib/ingest/ical-parser";
import { normalizeHeelLifeEvent } from "@/lib/ingest/heellife-parser";
import { normalizeUncCalendarEvent } from "@/lib/ingest/unc-calendar-parser";
import { normalizeCpaEvent } from "@/lib/ingest/cpa-parser";

describe("iCal parser", () => {
  it("unfolds folded lines and unescapes iCal characters", () => {
    const folded = "SUMMARY:Spring\\, Campus\r\n  Concert\\nPart 2";
    const unfolded = unfoldLines(folded);
    assert.equal(unfolded, "SUMMARY:Spring\\, Campus Concert\\nPart 2");
    assert.equal(unescapeIcal("Room 101\\, Davis\\; Floor 2\\nBring ID"), "Room 101, Davis; Floor 2\nBring ID");
  });

  it("preserves TZID casing and parses US timezones accurately (regression test)", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:evt-1",
      "SUMMARY:Data Workshop",
      "DTSTART;TZID=America/New_York:20260710T140000",
      "DTEND;VALUE=DATE-TIME;TZID=\"America/Chicago\":20260710T150000",
      "LOCATION:Davis Library\\, Room 214",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const events = parseVEvents(ics);
    assert.equal(events.length, 1);
    assert.equal(events[0].dtstart, "TZID=America/New_York:20260710T140000");
    assert.equal(events[0].dtend, "TZID=America/Chicago:20260710T150000");

    // 14:00 EDT (UTC-4) -> 18:00Z
    assert.equal(parseIcalDate(events[0].dtstart!)?.toISOString(), "2026-07-10T18:00:00.000Z");
    // 15:00 CDT (UTC-5) -> 20:00Z (previously broken because TZID was uppercased and fell back to Eastern!)
    assert.equal(parseIcalDate(events[0].dtend!)?.toISOString(), "2026-07-10T20:00:00.000Z");
  });

  it("parses UTC, floating Eastern, and VALUE=DATE timestamps consistently", () => {
    assert.equal(parseIcalDate("20260115T190000Z")?.toISOString(), "2026-01-15T19:00:00.000Z");
    // Floating local time in winter -> EST (UTC-5)
    assert.equal(parseIcalDate("20260115T140000")?.toISOString(), "2026-01-15T19:00:00.000Z");
    // All-day date in winter -> midnight EST = 05:00Z
    assert.equal(parseIcalDate("20260115")?.toISOString(), "2026-01-15T05:00:00.000Z");
    // All-day date in summer -> midnight EDT = 04:00Z
    assert.equal(parseIcalDate("VALUE=DATE:20260715")?.toISOString(), "2026-07-15T04:00:00.000Z");
  });
});

describe("Heel Life, UNC Calendar, and CPA parsers", () => {
  it("normalizes Heel Life events, detects CLE, filters online, and validates campus coords", () => {
    // Pure online event is dropped
    assert.equal(
      normalizeHeelLifeEvent({
        id: "1",
        name: "Virtual Info Session",
        startsOn: "2026-04-20T18:00:00Z",
        location: "Online",
      }),
      null,
    );

    // Valid on-campus CLE event
    const parsed = normalizeHeelLifeEvent({
      id: "42",
      name: "Research Ethics Talk",
      description: "<p>Learn about&nbsp;ethics.</p>",
      startsOn: "2026-04-20T18:00:00Z",
      endsOn: "2026-04-20T19:30:00Z",
      location: "Student Union 2502",
      organizationName: "CUAB",
      categoryIds: [19455],
      categoryNames: ["Academic"],
      latitude: "35.9100",
      longitude: "-79.0476",
    });

    assert.ok(parsed);
    assert.equal(parsed.sourceId, "heellife-42");
    assert.equal(parsed.description, "Learn about ethics.");
    assert.equal(parsed.isCLE, true);
    assert.equal(parsed.latitude, 35.91);
    assert.equal(parsed.longitude, -79.0476);

    // Off-campus coords are stripped
    const offCampus = normalizeHeelLifeEvent({
      id: "43",
      name: "Away Retreat",
      startsOn: "2026-04-20T18:00:00Z",
      location: "Raleigh",
      latitude: "35.7796",
      longitude: "-78.6382",
    });
    assert.ok(offCampus);
    assert.equal(offCampus.latitude, undefined);
    assert.equal(offCampus.longitude, undefined);
  });

  it("expands multi-instance UNC Calendar events and detects CLE mentions", () => {
    const items = normalizeUncCalendarEvent({
      event: {
        id: 900,
        title: "AI Seminar",
        description: "Counts for CLE credit!",
        location_name: "Sitterson Hall",
        department_name: "CS Dept",
        filters: { event_types: [{ name: "Lecture" }] },
        event_instances: [
          { event_instance: { id: 9001, start: "2026-04-21T14:00:00-04:00", end: "2026-04-21T15:00:00-04:00" } },
          { event_instance: { id: 9002, start: "2026-04-28T14:00:00-04:00" } },
        ],
      },
    });

    assert.equal(items.length, 2);
    assert.equal(items[0].sourceId, "unc-calendar-9001");
    assert.equal(items[1].sourceId, "unc-calendar-9002");
    assert.equal(items[0].isCLE, true);
    assert.equal(items[0].category, "Lecture");
  });

  it("parses CPA prose date in Eastern Time and picks venue-specific coordinates", () => {
    const refNow = new Date("2026-03-01T12:00:00.000Z");
    const parsed = normalizeCpaEvent(
      {
        id: 77,
        date: "2026-03-01T10:00:00",
        title: { rendered: "Chamber Music &amp; Strings" },
        content: {
          rendered: "<p>Join us at Gerrard Hall on Saturday, March 14, 2026 at 7:30 PM.</p>",
        },
        link: "https://carolinaperformingarts.org/events/chamber",
        slug: "chamber",
      },
      refNow,
    );

    assert.ok(parsed);
    assert.equal(parsed.title, "Chamber Music & Strings");
    assert.equal(parsed.locationText, "Gerrard Hall");
    // 2026-03-14 is EDT (after March 8 spring-forward), so 7:30 PM EDT = 23:30 UTC
    assert.equal(parsed.startTime.toISOString(), "2026-03-14T23:30:00.000Z");
    assert.equal(parsed.latitude, 35.9119);
  });
});
