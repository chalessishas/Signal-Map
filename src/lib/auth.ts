// src/lib/auth.ts
// Shared timing-safe auth verification, URL/redirect sanitization, HTML escaping, and rate limiting.

import { timingSafeEqual } from "crypto";
import type { NextRequest } from "next/server";

/** Constant-time string comparison to prevent timing side-channel leaks. */
export function safeCompare(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** Extract token from an `Authorization: Bearer <token>` header. */
export function extractBearerToken(authHeader: string | null | undefined): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export type AuthHeaderInputs = {
  authorization?: string | null;
  adminHeader?: string | null;
  internalHeader?: string | null;
  vercelCronHeader?: string | null;
  queryToken?: string | null;
};

/** Verify ADMIN_TOKEN via Authorization Bearer, x-admin-token, x-internal-secret, or ?token=. Fails closed. */
export function verifyAdminToken(
  inputs: AuthHeaderInputs,
  expectedAdminToken = process.env.ADMIN_TOKEN,
): boolean {
  if (!expectedAdminToken) return false;
  const bearer = extractBearerToken(inputs.authorization);
  return (
    safeCompare(bearer, expectedAdminToken) ||
    safeCompare(inputs.adminHeader, expectedAdminToken) ||
    safeCompare(inputs.internalHeader, expectedAdminToken) ||
    safeCompare(inputs.queryToken, expectedAdminToken)
  );
}

/**
 * Verify cron/admin authentication.
 * Supports:
 * - Vercel Cron `Authorization: Bearer <CRON_SECRET>`
 * - Legacy `x-vercel-cron-secret: <CRON_SECRET>`
 * - Admin token (`ADMIN_TOKEN`) via Bearer, `x-admin-token`, `x-internal-secret`, or `?token=`
 * Fails closed when neither secret is configured.
 */
export function verifyCronOrAdminToken(
  inputs: AuthHeaderInputs,
  env: { adminToken?: string; cronSecret?: string } = {
    adminToken: process.env.ADMIN_TOKEN,
    cronSecret: process.env.CRON_SECRET,
  },
): boolean {
  const { adminToken, cronSecret } = env;
  if (!adminToken && !cronSecret) return false;

  if (cronSecret) {
    const bearer = extractBearerToken(inputs.authorization);
    if (safeCompare(bearer, cronSecret) || safeCompare(inputs.vercelCronHeader, cronSecret)) {
      return true;
    }
  }

  return verifyAdminToken(inputs, adminToken);
}

function readRequestAuthInputs(request: NextRequest): AuthHeaderInputs {
  return {
    authorization: request.headers.get("authorization"),
    adminHeader: request.headers.get("x-admin-token"),
    internalHeader: request.headers.get("x-internal-secret"),
    vercelCronHeader: request.headers.get("x-vercel-cron-secret"),
    queryToken: request.nextUrl.searchParams.get("token"),
  };
}

export function verifyAdminRequest(request: NextRequest): boolean {
  return verifyAdminToken(readRequestAuthInputs(request));
}

export function verifyCronRequest(request: NextRequest): boolean {
  return verifyCronOrAdminToken(readRequestAuthInputs(request));
}

/**
 * Sanitize an internal redirect path (e.g. OAuth `next` param) to prevent Open Redirects.
 * Only permits same-origin relative paths starting with a single `/`.
 */
export function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || /[\\\r\n]/.test(trimmed)) {
    return "/";
  }
  try {
    const parsed = new URL(trimmed, "https://signalmap.invalid");
    if (parsed.origin !== "https://signalmap.invalid") return "/";
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

/** Validate that a URL uses an explicit http: or https: scheme (blocks javascript:, data:, etc.). */
export function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Escape HTML special characters for safe interpolation into raw HTML sinks (e.g. Leaflet tooltips). */
export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ── Lightweight in-memory sliding-window rate limiter ──

const rateLimitStore = new Map<string, number[]>();
const MAX_RATE_LIMIT_KEYS = 1000;

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  now = Date.now(),
): { allowed: boolean; retryAfterSec: number } {
  const cutoff = now - windowMs;
  const existing = (rateLimitStore.get(key) ?? []).filter((ts) => ts > cutoff);

  if (existing.length >= maxRequests) {
    const oldest = existing[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateLimitStore.set(key, existing);
    return { allowed: false, retryAfterSec };
  }

  existing.push(now);
  rateLimitStore.set(key, existing);

  // Periodically prune stale buckets to keep memory bounded
  if (rateLimitStore.size > MAX_RATE_LIMIT_KEYS) {
    for (const [k, timestamps] of rateLimitStore) {
      const fresh = timestamps.filter((ts) => ts > cutoff);
      if (fresh.length === 0) rateLimitStore.delete(k);
      else rateLimitStore.set(k, fresh);
    }
  }

  return { allowed: true, retryAfterSec: 0 };
}

export function resetRateLimitStore(): void {
  rateLimitStore.clear();
}
