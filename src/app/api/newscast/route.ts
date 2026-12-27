// /api/newscast — Fetch today's (or recent) newscast episodes
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function safeJsonParse<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function serializeEpisode(ep: {
  id: string;
  date: Date;
  title: string;
  script: string;
  audioBase64: string | null;
  durationSec: number | null;
  sources: string;
  weather: string | null;
  createdAt: Date;
}) {
  return {
    id: ep.id,
    date: ep.date,
    title: ep.title,
    script: ep.script,
    hasAudio: !!ep.audioBase64,
    audioBase64: ep.audioBase64,
    durationSec: ep.durationSec,
    sources: safeJsonParse<Array<{ title: string; url: string; source: string }>>(ep.sources, []),
    weather: safeJsonParse<{ temp: number; condition: string; high: number; low: number } | null>(
      ep.weather,
      null,
    ),
    createdAt: ep.createdAt,
  };
}

export async function GET(req: NextRequest) {
  const dateParam = req.nextUrl.searchParams.get("date"); // YYYY-MM-DD
  const rawLimit = req.nextUrl.searchParams.get("limit");
  const parsedLimit = rawLimit !== null ? Number.parseInt(rawLimit, 10) : 1;
  const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(parsedLimit, 7)) : 1;

  if (dateParam !== null) {
    if (!ISO_DATE_RE.test(dateParam)) {
      return NextResponse.json({ error: "Invalid date format (expected YYYY-MM-DD)" }, { status: 400 });
    }
    const target = new Date(`${dateParam}T00:00:00.000Z`);
    if (Number.isNaN(target.getTime()) || target.toISOString().slice(0, 10) !== dateParam) {
      return NextResponse.json({ error: "Invalid calendar date" }, { status: 400 });
    }

    const episode = await prisma.newscastEpisode.findUnique({
      where: { date: target },
      select: {
        id: true,
        date: true,
        title: true,
        script: true,
        audioBase64: true,
        durationSec: true,
        sources: true,
        weather: true,
        createdAt: true,
      },
    });
    if (!episode) {
      return NextResponse.json({ episode: null });
    }
    return NextResponse.json({ episode: serializeEpisode(episode) });
  }

  // Fetch most recent episodes
  const episodes = await prisma.newscastEpisode.findMany({
    orderBy: { date: "desc" },
    take: limit,
    select: {
      id: true,
      date: true,
      title: true,
      script: true,
      audioBase64: true,
      durationSec: true,
      sources: true,
      weather: true,
      createdAt: true,
    },
  });

  return NextResponse.json({
    episodes: episodes.map(serializeEpisode),
  });
}
