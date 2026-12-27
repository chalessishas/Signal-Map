/**
 * Parser for Carolina Performing Arts (carolinaperformingarts.org)
 * Uses the WordPress REST API — events as custom post type.
 */
import type { ParsedEvent } from "@/lib/ingest/types";
import { CAMPUS_TIMEZONE, zonedWallTimeToUtc } from "@/lib/time";

export type WPEvent = {
  id: number;
  date: string;
  title: { rendered: string };
  content: { rendered: string };
  link: string;
  slug: string;
  class_list?: string[];
  yoast_head_json?: {
    schema?: {
      "@graph"?: Array<{
        "@type"?: string | string[];
        startDate?: string;
        endDate?: string;
        location?: { name?: string; address?: { streetAddress?: string } };
        name?: string;
      }>;
    };
  };
};

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#?\w+;/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function extractDateFromContent(html: string): { start?: Date; end?: Date } {
  // Try to find date patterns in content like "Friday, March 14, 2025 at 7:30 PM"
  const datePattern =
    /(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})(?:\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*([AP]M))?/i;
  const match = html.match(datePattern);
  if (match) {
    const month = MONTHS[match[1].toLowerCase()];
    const day = Number.parseInt(match[2], 10);
    const year = Number.parseInt(match[3], 10);
    let hour = 0;
    let minute = 0;
    if (match[4] && match[5] && match[6]) {
      hour = Number.parseInt(match[4], 10) % 12;
      if (match[6].toUpperCase() === "PM") hour += 12;
      minute = Number.parseInt(match[5], 10);
    }
    const d = zonedWallTimeToUtc(year, month, day, hour, minute, 0, 0, CAMPUS_TIMEZONE);
    if (!Number.isNaN(d.getTime())) {
      return { start: d, end: undefined };
    }
  }
  return {};
}

// Known CPA venue coordinates
const VENUE_COORDS: Record<string, { lat: number; lng: number }> = {
  "Memorial Hall":     { lat: 35.9117, lng: -79.0506 },
  "Gerrard Hall":      { lat: 35.9119, lng: -79.0512 },
  "Paul Green Theatre": { lat: 35.9100, lng: -79.0546 },
  "Forest Theatre":    { lat: 35.9104, lng: -79.0556 },
};

export function normalizeCpaEvent(item: WPEvent, now = new Date()): ParsedEvent | null {
  const title = stripHtml(item.title.rendered);
  if (!title) return null;

  const contentText = stripHtml(item.content.rendered);
  const description = contentText.slice(0, 500) || undefined;

  // Try to extract dates from Schema.org data
  let startTime: Date | undefined;
  let endTime: Date | undefined;

  const graph = item.yoast_head_json?.schema?.["@graph"];
  if (graph) {
    for (const node of graph) {
      const nodeType = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
      if (nodeType.some((t) => t === "Event" || t === "MusicEvent" || t === "TheaterEvent")) {
        if (node.startDate) startTime = new Date(node.startDate);
        if (node.endDate) endTime = new Date(node.endDate);
        break;
      }
    }
  }

  // Fallback: parse from content or use post date
  if (!startTime || isNaN(startTime.getTime())) {
    const extracted = extractDateFromContent(item.content.rendered);
    startTime = extracted.start;
    endTime = extracted.end;
  }

  // Last resort: use post date (at least we show it somewhere)
  if (!startTime || isNaN(startTime.getTime())) {
    startTime = new Date(item.date);
  }

  if (!startTime || isNaN(startTime.getTime())) return null;

  // Skip past events
  if (startTime < new Date(now.getTime() - 24 * 60 * 60 * 1000)) return null;

  // Location — most CPA events are at Memorial Hall or Gerrard Hall
  let locationText = "Memorial Hall";
  const content = item.content.rendered.toLowerCase();
  if (content.includes("gerrard hall")) {
    locationText = "Gerrard Hall";
  } else if (content.includes("playmakers")) {
    locationText = "Paul Green Theatre";
  } else if (content.includes("forest theatre")) {
    locationText = "Forest Theatre";
  }

  // Use venue-specific coordinates instead of hardcoding Memorial Hall
  const coords = VENUE_COORDS[locationText] ?? VENUE_COORDS["Memorial Hall"];

  return {
    sourceId: `cpa-${item.id}`,
    title,
    description,
    startTime,
    endTime: endTime && !isNaN(endTime.getTime()) ? endTime : undefined,
    locationText,
    organizer: "Carolina Performing Arts",
    category: "Performance",
    latitude: coords.lat,
    longitude: coords.lng,
  };
}

export async function parseCPA(url: string): Promise<ParsedEvent[]> {
  const allEvents: ParsedEvent[] = [];
  const perPage = 100;
  const maxPages = 3;

  for (let page = 1; page <= maxPages; page++) {
    const apiUrl = `${url}/wp-json/wp/v2/event?per_page=${perPage}&page=${page}&orderby=date&order=asc`;

    try {
      const response = await fetch(apiUrl, {
        headers: { "User-Agent": "SignalMapBot/1.0" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) {
        if (response.status === 400) break; // No more pages
        console.error(`CPA API returned ${response.status} on page ${page}`);
        break;
      }

      const items = (await response.json()) as WPEvent[];
      if (items.length === 0) break;

      for (const item of items) {
        const parsed = normalizeCpaEvent(item);
        if (parsed) allEvents.push(parsed);
      }

      // Check total pages
      const totalPages = parseInt(response.headers.get("X-WP-TotalPages") ?? "1", 10);
      if (page >= totalPages) break;
    } catch (err) {
      console.error(`CPA fetch error on page ${page}:`, err);
      break;
    }
  }

  console.log(`Fetched ${allEvents.length} events from Carolina Performing Arts`);
  return allEvents;
}
