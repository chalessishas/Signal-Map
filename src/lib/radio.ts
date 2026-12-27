// src/lib/radio.ts

import { CAMPUS_TIMEZONE, getZonedDateParts } from "@/lib/time";

export type Period = "morning" | "daytime" | "evening" | "night";

export type PeriodConfig = {
  label: string;
  emotion: string;
  announcementInterval: number; // every N tracks
};

export const PERIOD_CONFIG: Record<Period, PeriodConfig> = {
  morning: { label: "Morning", emotion: "cheerful, energetic, upbeat", announcementInterval: 2 },
  daytime: { label: "Daytime", emotion: "calm, steady, relaxed", announcementInterval: 4 },
  evening: { label: "Evening", emotion: "warm, friendly, inviting", announcementInterval: 3 },
  night:   { label: "Night",   emotion: "soft, soothing, gentle whisper", announcementInterval: 6 },
};

/** Returns the current period based on US Eastern time. */
export function getCurrentPeriod(now = new Date()): Period {
  const { hour } = getZonedDateParts(now, CAMPUS_TIMEZONE);

  if (hour >= 7 && hour < 9) return "morning";
  if (hour >= 9 && hour < 17) return "daytime";
  if (hour >= 17 && hour < 21) return "evening";
  return "night";
}

export type Track = {
  title: string;
  artist: string;
  file: string;
  duration: number;
};

export type Manifest = Record<Period, Track[]>;

/** Shuffle an array (Fisher-Yates). */
export function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Decode a DashScope SSE response body into concatenated raw audio bytes.
 * Each SSE chunk carries an independently base64-encoded payload.
 */
export function decodeDashScopeSseAudio(body: string): Buffer {
  const dataLines = body.split(/\r?\n/).filter((l) => l.startsWith("data:"));
  const buffers: Buffer[] = [];

  for (const line of dataLines) {
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;

    let parsed: { code?: string; message?: string; output?: { audio?: { data?: string } } };
    try {
      parsed = JSON.parse(payload);
    } catch {
      continue;
    }

    if (parsed.code) {
      throw new Error(`DashScope TTS: ${parsed.code} ${parsed.message ?? ""}`.trim());
    }

    const b64 = parsed.output?.audio?.data;
    if (b64) {
      buffers.push(Buffer.from(b64, "base64"));
    }
  }

  if (buffers.length === 0) {
    throw new Error("DashScope TTS: no audio data in response");
  }

  return Buffer.concat(buffers);
}

/**
 * Repair RIFF/data chunk sizes on a streamed WAV buffer so all browsers play
 * the complete concatenated PCM payload instead of stopping after chunk 1.
 */
export function finalizeWavBuffer(raw: Buffer): Buffer {
  if (
    raw.length >= 44 &&
    raw.subarray(0, 4).toString("ascii") === "RIFF" &&
    raw.subarray(8, 12).toString("ascii") === "WAVE" &&
    raw.subarray(36, 40).toString("ascii") === "data"
  ) {
    const out = Buffer.from(raw);
    out.writeUInt32LE(out.length - 8, 4);
    out.writeUInt32LE(out.length - 44, 40);
    return out;
  }
  return raw;
}

/** Call DeepSeek to generate announcement text. */
export async function generateAnnouncementText(
  period: Period,
  eventsDescription: string,
): Promise<string> {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY not set");

  const config = PERIOD_CONFIG[period];
  const etTime = new Intl.DateTimeFormat("en-US", {
    timeZone: CAMPUS_TIMEZONE,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date());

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
          content: `You are a UNC Chapel Hill campus radio host. Speak in English. Tone: ${config.emotion}. Keep it under 60 words. Be natural and human.`,
        },
        {
          role: "user",
          content: `It's ${etTime} ET. ${eventsDescription ? `Upcoming events: ${eventsDescription}.` : "No major events right now."} Give a short radio transition.`,
        },
      ],
      max_tokens: 150,
      temperature: 0.9,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!res.ok) throw new Error(`DeepSeek API error: ${res.status}`);
  const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("DeepSeek API returned empty announcement");
  return content;
}

/** Call DashScope qwen3-tts-flash to synthesize speech. Returns base64 WAV audio. */
export async function synthesizeSpeech(text: string): Promise<string> {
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
        input: {
          text,
          voice: "Ethan",
          language_type: "English",
        },
      }),
      signal: AbortSignal.timeout(30_000),
    },
  );

  if (!res.ok) throw new Error(`DashScope TTS error: ${res.status}`);

  const body = await res.text();
  const combined = decodeDashScopeSseAudio(body);
  return finalizeWavBuffer(combined).toString("base64");
}
