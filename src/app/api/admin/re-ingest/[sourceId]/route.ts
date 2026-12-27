import { NextRequest, NextResponse } from "next/server";
import { verifyAdminRequest } from "@/lib/auth";
import { ingestSource } from "@/lib/ingest/service";
import { prisma } from "@/lib/prisma";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ sourceId: string }> }
) {
  if (!verifyAdminRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { sourceId } = await context.params;
  if (!sourceId) {
    return NextResponse.json({ error: "Missing sourceId" }, { status: 400 });
  }

  const existing = await prisma.eventSource.findUnique({
    where: { id: sourceId },
    select: { id: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Source not found" }, { status: 404 });
  }

  try {
    const result = await ingestSource(sourceId);
    return NextResponse.json(result);
  } catch (error) {
    console.error(`Re-ingest failed for ${sourceId}:`, error);
    return NextResponse.json({ error: "Re-ingest failed" }, { status: 500 });
  }
}
