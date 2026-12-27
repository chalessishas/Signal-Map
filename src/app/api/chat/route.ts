// /api/chat — AI activity recommendations based on real event data
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimit } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CAMPUS_TIMEZONE, DEFAULT_EVENT_DURATION_MS } from "@/lib/time";

export const dynamic = "force-dynamic";

const CHAT_RATE_LIMIT = 15;
const CHAT_RATE_WINDOW_MS = 60_000;

export async function POST(req: NextRequest) {
  const clientIp =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown";

  const rate = checkRateLimit(`chat:${clientIp}`, CHAT_RATE_LIMIT, CHAT_RATE_WINDOW_MS);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many messages. Please wait a moment and try again." },
      { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rawMessage =
    body && typeof body === "object" && "message" in body
      ? (body as { message?: unknown }).message
      : undefined;

  if (typeof rawMessage !== "string") {
    return NextResponse.json({ error: "Invalid message" }, { status: 400 });
  }

  const message = rawMessage.trim();
  if (!message || message.length > 500) {
    return NextResponse.json({ error: "Invalid message" }, { status: 400 });
  }

  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "Chat unavailable" }, { status: 503 });
  }

  // Fetch ongoing + next 48 hours of active events for context
  const now = new Date();
  const in48Hours = new Date(now.getTime() + 48 * 60 * 60 * 1000);
  const nullEndCutoff = new Date(now.getTime() - DEFAULT_EVENT_DURATION_MS);

  const events = await prisma.event.findMany({
    where: {
      status: "ACTIVE",
      startTime: { lte: in48Hours },
      OR: [
        { startTime: { gte: now } },
        { endTime: { gte: now } },
        { endTime: null, startTime: { gte: nullEndCutoff } },
      ],
    },
    orderBy: { startTime: "asc" },
    take: 30,
    include: { building: { select: { name: true } } },
  });

  const eventLines = events
    .map((e) => {
      const loc = e.building?.name ?? e.locationText ?? "TBD";
      const time = new Intl.DateTimeFormat("en-US", {
        timeZone: CAMPUS_TIMEZONE,
        weekday: "short",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(e.startTime);
      const isNow = e.startTime <= now;
      const cle = e.isCLE ? " [CLE]" : "";
      const statusTag = isNow ? " [HAPPENING NOW]" : "";
      return `- ${e.title} | ${loc} | ${time}${statusTag}${cle}${e.category ? ` | ${e.category}` : ""}`;
    })
    .join("\n");

  let res: Response;
  try {
    res = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "deepseek-chat",
        messages: [
          {
            role: "system",
            content: `You are Signal, a friendly UNC Chapel Hill campus assistant on SignalMap (hdmap.live). You help students find activities and events.

You have access to real-time campus event data. Answer based ONLY on the events listed below. If no events match the question, say so honestly.

Be concise (2-5 sentences), warm, and helpful. Use the event name, location, and time in your recommendations. If an event is marked [CLE], mention it gives Campus Life Experience credit. Reply in the same language the user writes in.

Current events (ongoing & next 48 hours):
${eventLines || "No events found in the next 48 hours."}`,
          },
          { role: "user", content: message },
        ],
        max_tokens: 300,
        temperature: 0.7,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    console.error("Chat DeepSeek fetch failed:", err);
    return NextResponse.json({ error: "AI unavailable" }, { status: 502 });
  }

  if (!res.ok) {
    return NextResponse.json({ error: "AI unavailable" }, { status: 502 });
  }

  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const reply = data.choices?.[0]?.message?.content?.trim();
  if (!reply) {
    return NextResponse.json({ error: "AI unavailable" }, { status: 502 });
  }

  return NextResponse.json({ reply });
}
