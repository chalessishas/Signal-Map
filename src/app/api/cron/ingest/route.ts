import { NextRequest, NextResponse } from "next/server";
import { verifyCronRequest } from "@/lib/auth";
import { ingestAllSources } from "@/lib/ingest/service";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // allow up to 60s for ingestion

/**
 * GET /api/cron/ingest
 *
 * Triggers a full ingest of all event sources.
 * Requires valid CRON_SECRET (Authorization: Bearer or x-vercel-cron-secret)
 * or ADMIN_TOKEN (Authorization: Bearer, x-admin-token, x-internal-secret, or ?token=).
 */
export async function GET(request: NextRequest) {
  if (!verifyCronRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const results = await ingestAllSources();
    const totalNew = results.reduce((s, r) => s + r.newCount, 0);
    const totalUpdated = results.reduce((s, r) => s + r.updatedCount, 0);

    return NextResponse.json({
      ok: true,
      sources: results.length,
      newEvents: totalNew,
      updatedEvents: totalUpdated,
      results,
    });
  } catch (error) {
    console.error("Cron ingest failed:", error);
    return NextResponse.json({ ok: false, error: "Ingest failed" }, { status: 500 });
  }
}
