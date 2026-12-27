// src/lib/newscast.ts
// Campus morning briefing: RSS news + weather + today's events → AI script → TTS

import { isSafeHttpUrl } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { decodeDashScopeSseAudio } from "@/lib/radio";
import {
  CAMPUS_TIMEZONE,
  DEFAULT_EVENT_DURATION_MS,
  formatEasternDateTime,
  getEasternDateUtcMidnight,
  getEndOfEasternDay,
} from "@/lib/time";

// ── RSS Sources ──

export type NewsItem = { title: string; url: string; source: string; summary?: string };

const RSS_FEEDS = [
  {
    name: "Daily Tar Heel",
    url: "https://www.dailytarheel.com/xml/feed/firehose.xml",
  },
  {
    name: "UNC The Well",
    url: "https://www.unc.edu/feed/",
  },
  {
    name: "Chapelboro",
    url: "https://chapelboro.com/category/news/feed",
  },
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
};

/** Decode named and numeric HTML entities commonly found in RSS feeds. */
export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/** Parse RSS XML into news items. Lightweight, no external dependency. */
export function parseRssItems(xml: string, sourceName: string, limit: number): NewsItem[] {
  const items: NewsItem[] = [];
  const itemRegex = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const rawTitle = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]?.trim() ?? "";
    const rawLink = block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i)?.[1]?.trim() ?? "";
    const rawDesc = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i)?.[1]?.trim() ?? "";

    const title = decodeHtmlEntities(rawTitle).replace(/\s+/g, " ").trim();
    const candidateLink = decodeHtmlEntities(rawLink).trim();
    const url = isSafeHttpUrl(candidateLink) ? candidateLink : "";
    const summary = decodeHtmlEntities(rawDesc.replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 200);

    if (title) items.push({ title, url, source: sourceName, summary });
  }
  return items;
}

export async function fetchNews(): Promise<NewsItem[]> {
  const allItems: NewsItem[] = [];

  for (const feed of RSS_FEEDS) {
    try {
      const res = await fetch(feed.url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; SignalMap/1.0; +https://hdmap.live)",
          "Accept": "application/rss+xml, application/xml, text/xml, */*",
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) continue;
      const xml = await res.text();
      // Daily Tar Heel: take top 5, others: top 3
      const limit = feed.name === "Daily Tar Heel" ? 5 : 3;
      allItems.push(...parseRssItems(xml, feed.name, limit));
    } catch {
      // Skip failing feeds silently
    }
  }

  return allItems;
}

// ── Weather ──

export type Weather = { temp: number; condition: string; high: number; low: number };

export async function fetchWeather(): Promise<Weather | null> {
  try {
    const res = await fetch(
      "https://api.weather.gov/gridpoints/RAH/59,62/forecast",
      {
        headers: { "User-Agent": "SignalMap-Newscast/1.0 (hdmap.live)" },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) return null;
    const data = await res.json();
    const today = data.properties?.periods?.[0];
    const tonight = data.properties?.periods?.[1];
    if (!today) return null;
    return {
      temp: today.temperature,
      condition: today.shortForecast,
      high: today.temperature,
      low: tonight?.temperature ?? today.temperature - 10,
    };
  } catch {
    return null;
  }
}

// ── Today's Events ──

async function fetchTodayEvents(): Promise<string> {
  const now = new Date();
  const endOfTodayET = getEndOfEasternDay(now);
  const nullEndCutoff = new Date(now.getTime() - DEFAULT_EVENT_DURATION_MS);

  const events = await prisma.event.findMany({
    where: {
      status: "ACTIVE",
      startTime: { lte: endOfTodayET },
      OR: [
        { endTime: { gte: now } },
        { endTime: null, startTime: { gte: nullEndCutoff } },
      ],
    },
    orderBy: { startTime: "asc" },
    take: 5,
    include: { building: { select: { name: true } } },
  });

  if (events.length === 0) return "";

  return events
    .map((e) => {
      const loc = e.building?.name ?? e.locationText ?? "campus";
      const time = formatEasternDateTime(e.startTime, "time");
      return `"${e.title}" at ${loc} (${time})`;
    })
    .join("; ");
}

// ── Script Generation ──

export async function generateNewscastScript(
  news: NewsItem[],
  weather: Weather | null,
  eventsDesc: string,
): Promise<string> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY not set");

  const dateStr = new Intl.DateTimeFormat("en-US", {
    timeZone: CAMPUS_TIMEZONE,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(new Date());

  const weatherLine = weather
    ? `Weather: ${weather.temp}°F, ${weather.condition}. High ${weather.high}°F, low ${weather.low}°F.`
    : "Weather data unavailable.";

  const newsLines = news.length > 0
    ? news.map((n, i) => `${i + 1}. [${n.source}] ${n.title}${n.summary ? ` — ${n.summary}` : ""}`).join("\n")
    : "No major news today.";

  const eventsLine = eventsDesc
    ? `Today's campus events: ${eventsDesc}`
    : "No major events on campus today.";

  const res = await fetch("https://api.deepseek.com/chat/completions", {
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
          content: `You are "Signal," the AI anchor of Tar Heel Morning Brief — a 2-3 minute campus radio news segment for UNC Chapel Hill students.

Style: warm, concise, conversational — like a friend catching you up over coffee. Use natural transitions between topics. Reference "we" and "our campus." End with an upbeat sign-off.

Structure:
1. Greeting + date + weather (2 sentences)
2. Top news stories (1-2 sentences each, max 4 stories)
3. Campus events highlight (1-2 sentences)
4. Sign-off with encouragement

Keep total length under 400 words. Speak in English only.`,
        },
        {
          role: "user",
          content: `Date: ${dateStr}\n\n${weatherLine}\n\nTop stories:\n${newsLines}\n\n${eventsLine}\n\nGenerate the morning briefing script.`,
        },
      ],
      max_tokens: 600,
      temperature: 0.8,
    }),
    signal: AbortSignal.timeout(25_000),
  });

  if (!res.ok) throw new Error(`DeepSeek API error: ${res.status}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("DeepSeek API returned empty script");
  return content;
}

// ── Long-form TTS (split into chunks, synthesize each, concatenate PCM) ──

export type PcmAudioFormat = {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
};

const DEFAULT_PCM_FORMAT: PcmAudioFormat = {
  sampleRate: 16000,
  numChannels: 1,
  bitsPerSample: 16,
};

/**
 * Inspect a synthesized chunk buffer: if it starts with a standard 44-byte RIFF/WAVE
 * header, extract the actual PCM format and strip the header; otherwise treat it as raw PCM.
 */
export function extractPcmAndFormat(audio: Buffer): { pcm: Buffer; format: PcmAudioFormat } {
  if (
    audio.length >= 44 &&
    audio.subarray(0, 4).toString("ascii") === "RIFF" &&
    audio.subarray(8, 12).toString("ascii") === "WAVE"
  ) {
    const numChannels = audio.readUInt16LE(22) || DEFAULT_PCM_FORMAT.numChannels;
    const sampleRate = audio.readUInt32LE(24) || DEFAULT_PCM_FORMAT.sampleRate;
    const bitsPerSample = audio.readUInt16LE(34) || DEFAULT_PCM_FORMAT.bitsPerSample;
    return {
      pcm: audio.subarray(44),
      format: { sampleRate, numChannels, bitsPerSample },
    };
  }
  return { pcm: audio, format: DEFAULT_PCM_FORMAT };
}

/** Combine synthesized chunk buffers into a single valid WAV file and compute its duration. */
export function buildWavFromPcmChunks(
  rawChunks: Buffer[],
): { wav: Buffer; durationSec: number; format: PcmAudioFormat } {
  let detectedFormat = DEFAULT_PCM_FORMAT;
  const pcmBuffers: Buffer[] = [];

  for (let i = 0; i < rawChunks.length; i++) {
    const { pcm, format } = extractPcmAndFormat(rawChunks[i]);
    if (i === 0) detectedFormat = format;
    pcmBuffers.push(pcm);
  }

  const pcmData = Buffer.concat(pcmBuffers);
  const { sampleRate, numChannels, bitsPerSample } = detectedFormat;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmData.length;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);

  const durationSec = byteRate > 0 ? Math.round(dataSize / byteRate) : 0;
  return { wav: Buffer.concat([header, pcmData]), durationSec, format: detectedFormat };
}

/** Synthesize a single chunk (<500 chars) via DashScope. Returns raw chunk buffer (with WAV header if present). */
async function ttsChunk(text: string): Promise<Buffer> {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  if (!apiKey) throw new Error("DASHSCOPE_API_KEY not set");

  const res = await fetch(
    "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-DashScope-SSE": "enable",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "qwen3-tts-flash",
        input: { text, voice: "Ethan", language_type: "English" },
      }),
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!res.ok) throw new Error(`DashScope TTS error: ${res.status}`);

  const body = await res.text();
  return decodeDashScopeSseAudio(body);
}

/** Split an oversized sentence at word boundaries so every piece fits within maxLen. */
function splitOversizedSegment(segment: string, maxLen: number): string[] {
  const pieces: string[] = [];
  let remaining = segment.trim();

  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf(" ", maxLen);
    if (cut <= 0) cut = maxLen;
    pieces.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }

  if (remaining) pieces.push(remaining);
  return pieces;
}

/** Split text into ~450-char chunks at sentence boundaries (guaranteeing each chunk <= maxLen). */
export function splitIntoChunks(text: string, maxLen = 450): string[] {
  const normalized = text.trim();
  if (!normalized) return [];

  const sentences = normalized.split(/(?<=[.!?])\s+/).flatMap((s) =>
    s.length > maxLen ? splitOversizedSegment(s, maxLen) : [s],
  );

  const chunks: string[] = [];
  let current = "";

  for (const s of sentences) {
    if (current.length + s.length + 1 > maxLen && current) {
      chunks.push(current.trim());
      current = s;
    } else {
      current += (current ? " " : "") + s;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}

/** Synthesize long text by chunking → TTS each → concatenate PCM → WAV + duration. */
export async function synthesizeLongSpeechWithMeta(
  text: string,
): Promise<{ audioBase64: string; durationSec: number }> {
  const chunks = splitIntoChunks(text);
  if (chunks.length === 0) {
    throw new Error("Cannot synthesize empty newscast script");
  }

  const rawChunks: Buffer[] = [];
  for (const chunk of chunks) {
    rawChunks.push(await ttsChunk(chunk));
  }

  const { wav, durationSec } = buildWavFromPcmChunks(rawChunks);
  return { audioBase64: wav.toString("base64"), durationSec };
}

/** Synthesize long text by chunking → TTS each → concatenate PCM → base64 WAV. */
export async function synthesizeLongSpeech(text: string): Promise<string> {
  const { audioBase64 } = await synthesizeLongSpeechWithMeta(text);
  return audioBase64;
}

// ── Full Pipeline ──

export async function generateTodayNewscast(): Promise<{
  episode: {
    id: string;
    date: Date;
    title: string;
    script: string;
    audioBase64: string | null;
    durationSec: number | null;
  };
  isNew: boolean;
}> {
  // Store one episode per America/New_York calendar day (normalized as YYYY-MM-DDT00:00:00.000Z)
  const now = new Date();
  const todayKeyDate = getEasternDateUtcMidnight(now);

  const existing = await prisma.newscastEpisode.findUnique({
    where: { date: todayKeyDate },
  });

  if (existing) {
    return { episode: existing, isNew: false };
  }

  // Generate new episode
  const [news, weather, eventsDesc] = await Promise.all([
    fetchNews(),
    fetchWeather(),
    fetchTodayEvents(),
  ]);

  const script = await generateNewscastScript(news, weather, eventsDesc);

  const dateStr = new Intl.DateTimeFormat("en-US", {
    timeZone: CAMPUS_TIMEZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(now);

  const title = `Tar Heel Morning Brief — ${dateStr}`;

  // TTS
  let audioBase64: string | null = null;
  let durationSec: number | null = null;
  try {
    const synthesized = await synthesizeLongSpeechWithMeta(script);
    audioBase64 = synthesized.audioBase64;
    durationSec = synthesized.durationSec;
  } catch (err) {
    console.error("Newscast TTS failed:", err);
  }

  const episode = await prisma.newscastEpisode.create({
    data: {
      date: todayKeyDate,
      title,
      script,
      audioBase64,
      durationSec,
      sources: JSON.stringify(news.map((n) => ({ title: n.title, url: n.url, source: n.source }))),
      weather: weather ? JSON.stringify(weather) : null,
    },
  });

  return { episode, isNew: true };
}
