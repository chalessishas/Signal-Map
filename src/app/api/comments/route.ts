import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { createSupabaseServer } from "@/lib/supabase/server";

const createSchema = z
  .object({
    content: z.string().trim().min(1, "Comment cannot be empty").max(1000),
    eventId: z.string().min(1).optional(),
    buildingId: z.string().min(1).optional(),
    parentId: z.string().min(1).optional(),
  })
  .refine((d) => d.eventId || d.buildingId, {
    message: "Must specify eventId or buildingId",
  });

const authorSelect = { name: true, avatarUrl: true } as const;

export async function POST(request: NextRequest) {
  const supabase = await createSupabaseServer();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  if (parsed.data.eventId) {
    const event = await prisma.event.findUnique({
      where: { id: parsed.data.eventId },
      select: { id: true },
    });
    if (!event) {
      return NextResponse.json({ error: "Event not found" }, { status: 400 });
    }
  }

  if (parsed.data.buildingId) {
    const building = await prisma.building.findUnique({
      where: { id: parsed.data.buildingId },
      select: { id: true },
    });
    if (!building) {
      return NextResponse.json({ error: "Building not found" }, { status: 400 });
    }
  }

  if (parsed.data.parentId) {
    const parent = await prisma.comment.findUnique({
      where: { id: parsed.data.parentId },
      select: { eventId: true, buildingId: true },
    });
    if (!parent) {
      return NextResponse.json({ error: "Parent comment not found" }, { status: 400 });
    }
    if (
      parent.eventId !== (parsed.data.eventId ?? null) ||
      parent.buildingId !== (parsed.data.buildingId ?? null)
    ) {
      return NextResponse.json(
        { error: "Parent comment belongs to a different event/building" },
        { status: 400 },
      );
    }
  }

  await prisma.userProfile.upsert({
    where: { id: user.id },
    update: {},
    create: {
      id: user.id,
      email: user.email || `${user.id}@no-email.local`,
      name: user.user_metadata?.name ?? null,
      avatarUrl: user.user_metadata?.avatar_url ?? null,
    },
  });

  const comment = await prisma.comment.create({
    data: { ...parsed.data, authorId: user.id },
    include: { author: { select: authorSelect } },
  });

  return NextResponse.json({ comment }, { status: 201 });
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const eventId = searchParams.get("eventId");
  const buildingId = searchParams.get("buildingId");

  if (!eventId && !buildingId) {
    return NextResponse.json({ error: "Specify eventId or buildingId" }, { status: 400 });
  }

  const comments = await prisma.comment.findMany({
    where: {
      ...(eventId ? { eventId } : {}),
      ...(buildingId ? { buildingId } : {}),
      parentId: null,
    },
    include: {
      author: { select: authorSelect },
      replies: {
        include: { author: { select: authorSelect } },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ comments });
}
