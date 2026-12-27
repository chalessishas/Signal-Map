import { addDays } from "date-fns";
import { prisma } from "@/lib/prisma";
import {
  DEFAULT_EVENT_DURATION_MS,
  getEndOfEasternDay,
  isEventHappeningNow,
} from "@/lib/time";
import type { HeatLevel } from "@/lib/types";

export async function getBuildingEventsWindow(buildingId: string, days = 3) {
  const now = new Date();
  const until = addDays(now, days);
  const nullEndCutoff = new Date(now.getTime() - DEFAULT_EVENT_DURATION_MS);

  const events = await prisma.event.findMany({
    where: {
      buildingId,
      status: "ACTIVE",
      startTime: { lte: until },
      OR: [
        { endTime: { gte: now } },
        { endTime: null, startTime: { gte: nullEndCutoff } },
      ],
    },
    orderBy: { startTime: "asc" },
  });

  const nowEvents = events.filter((event) =>
    isEventHappeningNow(event.startTime, event.endTime, now),
  );

  const upcomingEvents = events.filter((event) => event.startTime > now);

  return { nowEvents, upcomingEvents };
}

export type BuildingHeatData = {
  heatLevel: HeatLevel;
  eventCount: number;
  happeningNowCount: number;
  nextEventStartsAt: Date | null;
  cleCount: number;
};

export type HeatEventInput = {
  buildingId: string | null;
  startTime: Date;
  endTime: Date | null;
  isCLE: boolean;
};

/**
 * Pure heat-level computation across buildings, anchored to UNC's Eastern Time calendar day.
 * Events without `endTime` remain live for DEFAULT_EVENT_DURATION_MS (2 hours) after startTime.
 */
export function computeHeatLevelsFromEvents(
  events: HeatEventInput[],
  now = new Date(),
): Map<string, BuildingHeatData> {
  const todayEnd = getEndOfEasternDay(now);

  // Group active/relevant events by building
  const byBuilding = new Map<string, HeatEventInput[]>();
  for (const event of events) {
    if (!event.buildingId) continue;
    const isLive = isEventHappeningNow(event.startTime, event.endTime, now);
    const isUpcoming = event.startTime > now;
    if (!isLive && !isUpcoming) continue;

    const arr = byBuilding.get(event.buildingId) ?? [];
    arr.push(event);
    byBuilding.set(event.buildingId, arr);
  }

  const result = new Map<string, BuildingHeatData>();

  for (const [buildingId, buildingEvents] of byBuilding) {
    // Ensure ascending startTime order so the first upcoming event is earliest
    const sorted = [...buildingEvents].sort(
      (a, b) => a.startTime.getTime() - b.startTime.getTime(),
    );

    let happeningNowCount = 0;
    let nextEventStartsAt: Date | null = null;
    let cleCount = 0;

    for (const event of sorted) {
      if (event.isCLE) cleCount++;

      if (isEventHappeningNow(event.startTime, event.endTime, now)) {
        happeningNowCount++;
      } else if (event.startTime > now && !nextEventStartsAt) {
        nextEventStartsAt = event.startTime;
      }
    }

    // Compute heat level
    let heatLevel: HeatLevel = 0;
    if (happeningNowCount > 0) {
      heatLevel = 4;
    } else if (nextEventStartsAt) {
      const hoursUntil = (nextEventStartsAt.getTime() - now.getTime()) / (1000 * 60 * 60);
      if (hoursUntil <= 3) {
        heatLevel = 3;
      } else if (hoursUntil <= 6) {
        heatLevel = 2;
      } else if (nextEventStartsAt <= todayEnd) {
        heatLevel = 1;
      }
    }

    result.set(buildingId, {
      heatLevel,
      eventCount: sorted.length,
      happeningNowCount,
      nextEventStartsAt,
      cleCount,
    });
  }

  return result;
}

export async function computeBuildingHeatLevels(category?: string): Promise<Map<string, BuildingHeatData>> {
  const now = new Date();
  const nullEndCutoff = new Date(now.getTime() - DEFAULT_EVENT_DURATION_MS);

  const events = await prisma.event.findMany({
    where: {
      status: "ACTIVE",
      buildingId: { not: null },
      startTime: { lte: addDays(now, 3) },
      OR: [
        { endTime: { gte: now } },
        { endTime: null, startTime: { gte: nullEndCutoff } },
      ],
      ...(category ? { category } : {}),
    },
    select: {
      buildingId: true,
      startTime: true,
      endTime: true,
      isCLE: true,
    },
    orderBy: { startTime: "asc" },
  });

  return computeHeatLevelsFromEvents(events, now);
}
