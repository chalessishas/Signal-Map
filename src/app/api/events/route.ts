import { addDays } from "date-fns";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { DEFAULT_EVENT_DURATION_MS } from "@/lib/time";

const MAX_WINDOW_DAYS = 90;

const querySchema = z.object({
  buildingId: z.string().min(1).optional(),
  category: z.string().min(1).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

export async function GET(request: NextRequest) {
  const params = Object.fromEntries(request.nextUrl.searchParams.entries());
  const parsed = querySchema.safeParse(params);

  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid query" }, { status: 400 });
  }

  const { buildingId, category, from, to } = parsed.data;
  const now = new Date();
  const fromDate = from ?? now;
  const toDate = to ?? addDays(fromDate, 3);

  if (toDate < fromDate) {
    return NextResponse.json({ error: "`to` must be on or after `from`" }, { status: 400 });
  }

  const maxToDate = addDays(fromDate, MAX_WINDOW_DAYS);
  const clampedToDate = toDate > maxToDate ? maxToDate : toDate;
  const nullEndCutoff = new Date(fromDate.getTime() - DEFAULT_EVENT_DURATION_MS);

  // Include both:
  // 1. Events starting within the window (upcoming)
  // 2. Events that started before `from` and are still ongoing (explicit endTime >= from,
  //    or null endTime started within DEFAULT_EVENT_DURATION_MS before `from`)
  const events = await prisma.event.findMany({
    where: {
      status: "ACTIVE",
      buildingId,
      category,
      OR: [
        { startTime: { gte: fromDate, lte: clampedToDate } },
        { startTime: { lt: fromDate }, endTime: { gte: fromDate } },
        { startTime: { lt: fromDate, gte: nullEndCutoff }, endTime: null },
      ],
    },
    orderBy: { startTime: "asc" },
  });

  return NextResponse.json({
    from: fromDate.toISOString(),
    to: clampedToDate.toISOString(),
    items: events,
  });
}
