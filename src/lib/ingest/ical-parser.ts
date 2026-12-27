/**
 * Generic iCal (.ics) parser — no external dependencies.
 * Parses VEVENT blocks into ParsedEvent objects.
 * Used for UNC Libraries and UNC Athletics feeds.
 */
import type { ParsedEvent } from "@/lib/ingest/types";
import { CAMPUS_TIMEZONE, zonedWallTimeToUtc } from "@/lib/time";

export type VEvent = {
  uid?: string;
  summary?: string;
  description?: string;
  dtstart?: string;
  dtend?: string;
  location?: string;
  url?: string;
  organizer?: string;
  categories?: string;
  geo?: string;
};

export function unfoldLines(raw: string): string {
  // iCal "folding": a long line is split by CRLF/LF + space/tab
  return raw.replace(/\r?\n[ \t]/g, "");
}

export function unescapeIcal(value: string): string {
  return value
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\")
    .trim();
}

/** Map legacy/Windows/lowercase timezone labels to canonical IANA identifiers. */
const TZID_ALIASES: Record<string, string> = {
  "america/new_york": "America/New_York",
  "us/eastern": "America/New_York",
  "eastern standard time": "America/New_York",
  "est": "America/New_York",
  "edt": "America/New_York",
  "america/chicago": "America/Chicago",
  "us/central": "America/Chicago",
  "central standard time": "America/Chicago",
  "america/denver": "America/Denver",
  "us/mountain": "America/Denver",
  "mountain standard time": "America/Denver",
  "america/los_angeles": "America/Los_Angeles",
  "us/pacific": "America/Los_Angeles",
  "pacific standard time": "America/Los_Angeles",
  "utc": "UTC",
  "etc/utc": "UTC",
};

function resolveTimeZone(rawTzid: string | undefined): string {
  if (!rawTzid) return CAMPUS_TIMEZONE;
  const cleaned = rawTzid.replace(/^["']|["']$/g, "").trim();
  const aliased = TZID_ALIASES[cleaned.toLowerCase()];
  if (aliased) return aliased;

  // Verify the runtime's Intl database accepts the timezone; otherwise fall back to campus ET.
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: cleaned });
    return cleaned;
  } catch {
    return CAMPUS_TIMEZONE;
  }
}

export function parseIcalDate(value: string): Date | undefined {
  // Formats: 20260301T190000Z, 20260301T190000, 20260301, TZID=...:20260301T190000
  let cleaned = value.trim();
  let tzid: string | undefined;

  // Extract TZID prefix case-insensitively while preserving timezone value
  const tzidMatch = cleaned.match(/^TZID=([^:]+):(.+)$/i);
  if (tzidMatch) {
    tzid = tzidMatch[1];
    cleaned = tzidMatch[2].trim();
  }

  // VALUE=DATE:20260301 or bare 20260301 (all-day event anchored to campus Eastern midnight)
  const valueDateMatch = cleaned.match(/^(?:VALUE=DATE:)?(\d{4})(\d{2})(\d{2})$/i);
  if (valueDateMatch) {
    const [, y, mo, d] = valueDateMatch;
    const date = zonedWallTimeToUtc(
      Number.parseInt(y, 10),
      Number.parseInt(mo, 10),
      Number.parseInt(d, 10),
      0,
      0,
      0,
      0,
      resolveTimeZone(tzid),
    );
    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  // 20260301T190000Z or 20260301T190000
  const dtMatch = cleaned.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/i);
  if (dtMatch) {
    const [, y, mo, d, h, mi, s, z] = dtMatch;

    if (z) {
      const date = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
      return Number.isNaN(date.getTime()) ? undefined : date;
    }

    const timeZone = resolveTimeZone(tzid);
    const date = zonedWallTimeToUtc(
      Number.parseInt(y, 10),
      Number.parseInt(mo, 10),
      Number.parseInt(d, 10),
      Number.parseInt(h, 10),
      Number.parseInt(mi, 10),
      Number.parseInt(s, 10),
      0,
      timeZone,
    );
    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  // Fallback: try native parsing
  const date = new Date(cleaned);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function parseVEvents(ical: string): VEvent[] {
  const unfolded = unfoldLines(ical);
  const lines = unfolded.split(/\r?\n/);
  const events: VEvent[] = [];
  let current: VEvent | null = null;

  for (const line of lines) {
    if (line === "BEGIN:VEVENT") {
      current = {};
      continue;
    }
    if (line === "END:VEVENT") {
      if (current) events.push(current);
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = line.indexOf(":");
    if (colonIdx < 0) continue;

    // Preserve parameter value casing (e.g. TZID=America/New_York) while uppercasing property name
    const rawKey = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);
    const [propNameRaw, ...paramParts] = rawKey.split(";");
    const key = propNameRaw.toUpperCase();

    if (key === "DTSTART" || key === "DTEND") {
      const tzParam = paramParts.find((p) => /^TZID=/i.test(p));
      if (tzParam) {
        const tzVal = tzParam.slice(5).replace(/^["']|["']$/g, "");
        current[key.toLowerCase() as "dtstart" | "dtend"] = `TZID=${tzVal}:${value}`;
        continue;
      }
    }

    switch (key) {
      case "UID": current.uid = value; break;
      case "SUMMARY": current.summary = unescapeIcal(value); break;
      case "DESCRIPTION": current.description = unescapeIcal(value); break;
      case "DTSTART": current.dtstart = value; break;
      case "DTEND": current.dtend = value; break;
      case "LOCATION": current.location = unescapeIcal(value); break;
      case "URL": current.url = value; break;
      case "ORGANIZER": current.organizer = value; break;
      case "CATEGORIES": current.categories = unescapeIcal(value); break;
      case "GEO": current.geo = value; break;
    }
  }

  return events;
}

function isOnCampus(lat: number, lng: number): boolean {
  return lat >= 35.890 && lat <= 35.930 && lng >= -79.075 && lng <= -79.005;
}

export async function parseIcalFeed(
  url: string,
  sourcePrefix: string,
  defaultCategory?: string,
  defaultOrganizer?: string,
): Promise<ParsedEvent[]> {
  let icalText: string;
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "SignalMapBot/1.0" },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      console.error(`iCal feed returned ${response.status}: ${url}`);
      return [];
    }
    icalText = await response.text();
  } catch (err) {
    console.error(`iCal fetch error for ${url}:`, err);
    return [];
  }

  const vevents = parseVEvents(icalText);
  const now = new Date();
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000); // Allow events from yesterday
  const results: ParsedEvent[] = [];

  for (const ve of vevents) {
    if (!ve.summary) continue;

    const startTime = ve.dtstart ? parseIcalDate(ve.dtstart) : undefined;
    if (!startTime) continue;

    // Skip past events
    const endTime = ve.dtend ? parseIcalDate(ve.dtend) : undefined;
    const relevantEnd = endTime ?? startTime;
    if (relevantEnd < cutoff) continue;

    // Only include events within next 30 days
    const maxFuture = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    if (startTime > maxFuture) continue;

    // Parse geo if available
    let lat: number | undefined;
    let lng: number | undefined;
    if (ve.geo) {
      const parts = ve.geo.split(";");
      if (parts.length === 2) {
        const geoLat = parseFloat(parts[0]);
        const geoLng = parseFloat(parts[1]);
        if (!isNaN(geoLat) && !isNaN(geoLng) && isOnCampus(geoLat, geoLng)) {
          lat = geoLat;
          lng = geoLng;
        }
      }
    }

    const description = ve.description
      ? ve.description.replace(/\n+/g, " ").slice(0, 500)
      : undefined;

    results.push({
      sourceId: ve.uid ? `${sourcePrefix}-${ve.uid}` : undefined,
      title: ve.summary,
      description,
      startTime,
      endTime: endTime && !isNaN(endTime.getTime()) ? endTime : undefined,
      locationText: ve.location ?? undefined,
      organizer: defaultOrganizer ?? ve.organizer ?? undefined,
      category: ve.categories ?? defaultCategory ?? undefined,
      latitude: lat,
      longitude: lng,
    });
  }

  console.log(`Fetched ${results.length} events from iCal feed: ${url}`);
  return results;
}
