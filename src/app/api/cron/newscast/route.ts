// /api/cron/newscast — Generate today's morning briefing
// Triggered daily by Vercel Cron or manually via admin
import { NextRequest, NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/auth";
import { generateTodayNewscast } from "@/lib/newscast";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!verifyCronRequest(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const { episode, isNew } = await generateTodayNewscast();
    return NextResponse.json({
      ok: true,
      isNew,
      episode: {
        id: episode.id,
        date: episode.date,
        title: episode.title,
        hasAudio: !!episode.audioBase64,
        durationSec: episode.durationSec,
      },
    });
  } catch (err) {
    console.error("Newscast generation failed:", err);
    return NextResponse.json({ error: "Generation failed" }, { status: 500 });
  }
}
