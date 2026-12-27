import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  decodeDashScopeSseAudio,
  finalizeWavBuffer,
  getCurrentPeriod,
  shuffle,
} from "@/lib/radio";
import {
  buildWavFromPcmChunks,
  decodeHtmlEntities,
  parseRssItems,
  splitIntoChunks,
} from "@/lib/newscast";

function makeTestWav(pcmBytes: Buffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcmBytes.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE((sampleRate * numChannels * bitsPerSample) / 8, 28);
  header.writeUInt16LE((numChannels * bitsPerSample) / 8, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcmBytes.length, 40);
  return Buffer.concat([header, pcmBytes]);
}

describe("radio helpers", () => {
  it("classifies Eastern Time periods accurately including midnight", () => {
    // 2026-01-15 (EST, UTC-5):
    assert.equal(getCurrentPeriod(new Date("2026-01-15T05:15:00.000Z")), "night"); // 00:15 EST
    assert.equal(getCurrentPeriod(new Date("2026-01-15T12:30:00.000Z")), "morning"); // 07:30 EST
    assert.equal(getCurrentPeriod(new Date("2026-01-15T18:00:00.000Z")), "daytime"); // 13:00 EST
    assert.equal(getCurrentPeriod(new Date("2026-01-15T23:30:00.000Z")), "evening"); // 18:30 EST
    assert.equal(getCurrentPeriod(new Date("2026-01-16T03:00:00.000Z")), "night"); // 22:00 EST
  });

  it("shuffles without mutating the input array", () => {
    const orig = [1, 2, 3, 4, 5];
    const out = shuffle(orig);
    assert.deepEqual(orig, [1, 2, 3, 4, 5]);
    assert.deepEqual([...out].sort((a, b) => a - b), orig);
  });

  it("decodes per-chunk DashScope SSE base64 audio and repairs WAV header lengths", () => {
    const chunk1Pcm = Buffer.alloc(100, 1);
    const chunk1Wav = makeTestWav(chunk1Pcm, 24000); // header says dataSize = 100
    const chunk2Pcm = Buffer.alloc(200, 2); // raw PCM continuation

    const sseBody = [
      `data: ${JSON.stringify({ output: { audio: { data: chunk1Wav.toString("base64") } } })}`,
      `data: ${JSON.stringify({ output: { audio: { data: chunk2Pcm.toString("base64") } } })}`,
      "data: [DONE]",
    ].join("\n");

    const decoded = decodeDashScopeSseAudio(sseBody);
    assert.equal(decoded.length, 44 + 100 + 200);

    const finalized = finalizeWavBuffer(decoded);
    assert.equal(finalized.readUInt32LE(4), finalized.length - 8);
    assert.equal(finalized.readUInt32LE(40), 300);
  });

  it("throws descriptive error when DashScope SSE returns an error code", () => {
    const errBody = `data: ${JSON.stringify({ code: "InvalidParameter", message: "bad text" })}`;
    assert.throws(() => decodeDashScopeSseAudio(errBody), /InvalidParameter/);
  });
});

describe("newscast helpers", () => {
  it("decodes HTML entities and parses RSS items while rejecting unsafe link schemes", () => {
    assert.equal(decodeHtmlEntities("UNC &amp; Chapel Hill&#8217;s &quot;Best&quot;"), 'UNC & Chapel Hill’s "Best"');

    const xml = `
      <rss><channel>
        <item>
          <title><![CDATA[Tar Heels Win &amp; Advance]]></title>
          <link>https://dailytarheel.com/story/1</link>
          <description><![CDATA[<p>Big victory&#8217;s recap.</p>]]></description>
        </item>
        <item>
          <title>Suspicious Feed Item</title>
          <link>javascript:alert(1)</link>
          <description>Details</description>
        </item>
      </channel></rss>
    `;

    const items = parseRssItems(xml, "Daily Tar Heel", 5);
    assert.equal(items.length, 2);
    assert.equal(items[0].title, "Tar Heels Win & Advance");
    assert.equal(items[0].url, "https://dailytarheel.com/story/1");
    assert.equal(items[0].summary, "Big victory’s recap.");
    // Unsafe javascript: URL is sanitized to empty string
    assert.equal(items[1].url, "");
  });

  it("splits long scripts at sentence boundaries and never exceeds maxLen", () => {
    const longNoPunct = Array(100).fill("chapelhill").join(" ");
    const chunks = splitIntoChunks(longNoPunct, 120);
    assert.ok(chunks.length > 5);
    for (const chunk of chunks) {
      assert.ok(chunk.length <= 120, `chunk exceeded maxLen: ${chunk.length}`);
    }
  });

  it("preserves actual WAV sample rate across combined PCM chunks and computes duration", () => {
    // 1 second of 24kHz mono 16-bit PCM = 48,000 bytes per chunk -> 2 chunks = 2 seconds
    const oneSecPcm = Buffer.alloc(48_000, 0);
    const wav1 = makeTestWav(oneSecPcm, 24000, 1, 16);
    const wav2 = makeTestWav(oneSecPcm, 24000, 1, 16);

    const { wav, durationSec, format } = buildWavFromPcmChunks([wav1, wav2]);
    assert.equal(format.sampleRate, 24000);
    assert.equal(durationSec, 2);
    assert.equal(wav.length, 44 + 96_000);
    assert.equal(wav.readUInt32LE(24), 24000);
    assert.equal(wav.readUInt32LE(40), 96_000);
  });
});
