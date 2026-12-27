// src/lib/time.ts
// Timezone-safe helpers anchored to UNC Chapel Hill's timezone (America/New_York).

export const CAMPUS_TIMEZONE = "America/New_York";

/** Default assumed duration for events that omit endTime (2 hours). */
export const DEFAULT_EVENT_DURATION_MS = 2 * 60 * 60 * 1000;

export type DateParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

/** Extract wall-clock date/time components in a specific IANA timezone. */
export function getZonedDateParts(date: Date, timeZone = CAMPUS_TIMEZONE): DateParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes) =>
    Number.parseInt(parts.find((p) => p.type === type)?.value ?? "0", 10);

  return {
    year: lookup("year"),
    month: lookup("month"),
    day: lookup("day"),
    hour: lookup("hour") % 24,
    minute: lookup("minute"),
    second: lookup("second"),
  };
}

/**
 * Compute the UTC offset in milliseconds for `date` in `timeZone`.
 * Example: EST (UTC-5) returns -18_000_000; EDT (UTC-4) returns -14_400_000.
 */
export function getTimezoneOffsetMs(date: Date, timeZone = CAMPUS_TIMEZONE): number {
  // Truncate sub-second milliseconds because Intl.DateTimeFormat operates at second precision.
  const truncatedMs = Math.floor(date.getTime() / 1000) * 1000;
  const p = getZonedDateParts(new Date(truncatedMs), timeZone);
  const zonedAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return zonedAsUtcMs - truncatedMs;
}

/**
 * Convert wall-clock date/time components in an IANA timezone to a UTC Date.
 * Performs a two-pass offset adjustment to remain accurate across DST boundaries.
 */
export function zonedWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms = 0,
  timeZone = CAMPUS_TIMEZONE,
): Date {
  const guessMs = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  const offset1 = getTimezoneOffsetMs(new Date(guessMs), timeZone);
  const pass1Ms = guessMs - offset1;
  const offset2 = getTimezoneOffsetMs(new Date(pass1Ms), timeZone);
  return new Date(guessMs - offset2);
}

/** Returns 23:59:59.999 of the current calendar day in America/New_York. */
export function getEndOfEasternDay(now = new Date()): Date {
  const { year, month, day } = getZonedDateParts(now, CAMPUS_TIMEZONE);
  return zonedWallTimeToUtc(year, month, day, 23, 59, 59, 999, CAMPUS_TIMEZONE);
}

/** Returns the YYYY-MM-DD calendar date in America/New_York. */
export function getEasternDateKey(now = new Date()): string {
  const { year, month, day } = getZonedDateParts(now, CAMPUS_TIMEZONE);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Returns midnight UTC for the current America/New_York calendar date.
 * Matches `/api/newscast?date=YYYY-MM-DD` lookups consistently across server timezones.
 */
export function getEasternDateUtcMidnight(now = new Date()): Date {
  return new Date(`${getEasternDateKey(now)}T00:00:00.000Z`);
}

/**
 * Determine whether an event is currently happening.
 * Events without an explicit `endTime` remain live for DEFAULT_EVENT_DURATION_MS (2h)
 * rather than indefinitely.
 */
export function isEventHappeningNow(
  startTime: Date,
  endTime: Date | null | undefined,
  now = new Date(),
): boolean {
  if (startTime > now) return false;
  if (endTime) return endTime >= now;
  return now.getTime() - startTime.getTime() <= DEFAULT_EVENT_DURATION_MS;
}

/** Format a Date in America/New_York for server-rendered pages and APIs. */
export function formatEasternDateTime(
  date: Date,
  style: "short" | "weekday" | "time" = "short",
): string {
  if (style === "time") {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: CAMPUS_TIMEZONE,
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(date);
  }

  return new Intl.DateTimeFormat("en-US", {
    timeZone: CAMPUS_TIMEZONE,
    ...(style === "weekday" ? { weekday: "short" as const } : {}),
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}
