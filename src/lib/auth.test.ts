import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  checkRateLimit,
  escapeHtml,
  isSafeHttpUrl,
  resetRateLimitStore,
  safeCompare,
  sanitizeRedirectPath,
  verifyAdminToken,
  verifyCronOrAdminToken,
} from "@/lib/auth";

describe("auth & security helpers", () => {
  beforeEach(() => {
    resetRateLimitStore();
  });

  it("safeCompare performs exact constant-time equality", () => {
    assert.equal(safeCompare("secret-123", "secret-123"), true);
    assert.equal(safeCompare("secret-123", "secret-124"), false);
    assert.equal(safeCompare("short", "longer-secret"), false);
    assert.equal(safeCompare("", ""), false);
    assert.equal(safeCompare(null, "abc"), false);
  });

  it("verifyAdminToken accepts Bearer, x-admin-token, x-internal-secret, and query token; fails closed", () => {
    assert.equal(verifyAdminToken({ queryToken: "tok" }, undefined), false);
    assert.equal(verifyAdminToken({ authorization: "Bearer my-secret" }, "my-secret"), true);
    assert.equal(verifyAdminToken({ adminHeader: "my-secret" }, "my-secret"), true);
    assert.equal(verifyAdminToken({ internalHeader: "my-secret" }, "my-secret"), true);
    assert.equal(verifyAdminToken({ queryToken: "my-secret" }, "my-secret"), true);
    assert.equal(verifyAdminToken({ authorization: "Bearer wrong" }, "my-secret"), false);
  });

  it("verifyCronOrAdminToken accepts Vercel Bearer CRON_SECRET, legacy header, and admin token", () => {
    const env = { adminToken: "admin-xyz", cronSecret: "cron-abc" };

    // Fails closed when neither secret is configured
    assert.equal(verifyCronOrAdminToken({ queryToken: "anything" }, {}), false);

    // Vercel Cron sends Authorization: Bearer <CRON_SECRET>
    assert.equal(verifyCronOrAdminToken({ authorization: "Bearer cron-abc" }, env), true);
    // Legacy header still supported
    assert.equal(verifyCronOrAdminToken({ vercelCronHeader: "cron-abc" }, env), true);
    // Admin Bearer & header also accepted
    assert.equal(verifyCronOrAdminToken({ authorization: "Bearer admin-xyz" }, env), true);
    assert.equal(verifyCronOrAdminToken({ adminHeader: "admin-xyz" }, env), true);
    assert.equal(verifyCronOrAdminToken({ queryToken: "admin-xyz" }, env), true);
    // Wrong token rejected
    assert.equal(verifyCronOrAdminToken({ authorization: "Bearer nope" }, env), false);
    // CRON_SECRET works even if ADMIN_TOKEN is unset
    assert.equal(
      verifyCronOrAdminToken({ authorization: "Bearer cron-abc" }, { cronSecret: "cron-abc" }),
      true,
    );
  });

  it("sanitizeRedirectPath blocks open redirects and permits valid internal paths", () => {
    assert.equal(sanitizeRedirectPath(null), "/");
    assert.equal(sanitizeRedirectPath(""), "/");
    assert.equal(sanitizeRedirectPath("/building/abc123?tab=events#now"), "/building/abc123?tab=events#now");
    assert.equal(sanitizeRedirectPath("//evil.com"), "/");
    assert.equal(sanitizeRedirectPath("///evil.com/path"), "/");
    assert.equal(sanitizeRedirectPath("https://evil.com"), "/");
    assert.equal(sanitizeRedirectPath("/\\evil.com"), "/");
    assert.equal(sanitizeRedirectPath("javascript:alert(1)"), "/");
    assert.equal(sanitizeRedirectPath("/ok\r\nSet-Cookie: a=b"), "/");
  });

  it("isSafeHttpUrl allows only http/https schemes", () => {
    assert.equal(isSafeHttpUrl("https://hdmap.live/news"), true);
    assert.equal(isSafeHttpUrl("http://dailytarheel.com/article"), true);
    assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
    assert.equal(isSafeHttpUrl("data:text/html,<script>alert(1)</script>"), false);
    assert.equal(isSafeHttpUrl("not-a-url"), false);
    assert.equal(isSafeHttpUrl(""), false);
  });

  it("escapeHtml encodes HTML metacharacters", () => {
    assert.equal(
      escapeHtml(`<img src="x" onerror='alert(1)'> & hall`),
      "&lt;img src=&quot;x&quot; onerror=&#39;alert(1)&#39;&gt; &amp; hall",
    );
  });

  it("checkRateLimit enforces sliding window and resets after expiry", () => {
    const t0 = 1_000_000;
    assert.equal(checkRateLimit("ip1", 2, 10_000, t0).allowed, true);
    assert.equal(checkRateLimit("ip1", 2, 10_000, t0 + 1000).allowed, true);

    const blocked = checkRateLimit("ip1", 2, 10_000, t0 + 2000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSec >= 8);

    // Different key is unaffected
    assert.equal(checkRateLimit("ip2", 2, 10_000, t0 + 2000).allowed, true);

    // After first request expires (>10s), ip1 is allowed again
    assert.equal(checkRateLimit("ip1", 2, 10_000, t0 + 10_001).allowed, true);
  });
});
