import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  copyResponseCookies,
  hasUnsafePathSequence,
  isSegmentPrefix,
  shouldRedirectToLogin,
} from "../src/lib/middleware-policy";

test("isSegmentPrefix matches exact segment and child paths only", () => {
  assert.equal(isSegmentPrefix("/auth", "/auth"), true);
  assert.equal(isSegmentPrefix("/auth/login", "/auth"), true);
  assert.equal(isSegmentPrefix("/auth/callback", "/auth"), true);
  assert.equal(isSegmentPrefix("/auth-evil", "/auth"), false);
  assert.equal(isSegmentPrefix("/api", "/api"), true);
  assert.equal(isSegmentPrefix("/api/ai/suggest", "/api"), true);
  assert.equal(isSegmentPrefix("/apiv2/test", "/api"), false);
});

test("shouldRedirectToLogin allows landing, auth, and API paths without redirect", () => {
  assert.equal(shouldRedirectToLogin("/", false), false);
  assert.equal(shouldRedirectToLogin("/auth/login", false), false);
  assert.equal(shouldRedirectToLogin("/auth/register", false), false);
  assert.equal(shouldRedirectToLogin("/auth/callback", false), false);
  assert.equal(shouldRedirectToLogin("/api/ai/suggest", false), false);
  assert.equal(shouldRedirectToLogin("/api/ai/coach", false), false);
});

test("shouldRedirectToLogin fails closed on protected routes and traversal sequences", () => {
  assert.equal(shouldRedirectToLogin("/dashboard", false), true);
  assert.equal(shouldRedirectToLogin("/dashboard/coach", false), true);
  assert.equal(shouldRedirectToLogin("/auth-fake", false), true);
  assert.equal(shouldRedirectToLogin("/api-fake", false), true);
  assert.equal(shouldRedirectToLogin("/auth/../dashboard", false), true);
  assert.equal(shouldRedirectToLogin("/api/../dashboard", false), true);
  assert.equal(shouldRedirectToLogin("/auth/%2e%2e/dashboard", false), true);
  assert.equal(shouldRedirectToLogin("/auth/..%2fdashboard", false), true);
  assert.equal(shouldRedirectToLogin("/auth\\..\\dashboard", false), true);
  assert.equal(hasUnsafePathSequence("/api/ai/suggest"), false);

  assert.equal(shouldRedirectToLogin("/dashboard", true), false);
  assert.equal(shouldRedirectToLogin("/dashboard/coach", true), false);
});

test("copyResponseCookies transfers all cookies onto replacement redirect responses", () => {
  const sourceCookies = [
    { name: "sb-access-token", value: "", maxAge: 0, path: "/" },
    { name: "sb-refresh-token", value: "", maxAge: 0, path: "/" },
  ];
  const copied: Array<Record<string, unknown>> = [];

  copyResponseCookies(
    { cookies: { getAll: () => sourceCookies } },
    { cookies: { set: (cookie) => copied.push(cookie) } },
  );

  assert.deepEqual(copied, sourceCookies);
});

test("src/middleware.ts matcher excludes root static assets and catches nested/spoofed paths", () => {
  const middlewareSrc = fs.readFileSync(
    path.join(process.cwd(), "src", "middleware.ts"),
    "utf8",
  );
  const match = middlewareSrc.match(/matcher:\s*\[\s*"([^"]+)"/);
  assert.ok(match, "Expected static matcher string in src/middleware.ts");

  const pattern = match[1].replace(/\\\\/g, "\\");
  const regex = new RegExp(`^${pattern}$`);

  for (const excluded of [
    "/robots.txt",
    "/robots.txt/",
    "/ROBOTS.TXT",
    "/sitemap.xml",
    "/sitemap.xml/",
    "/SITEMAP.XML",
    "/favicon.ico",
    "/manifest.json",
    "/sw.js",
    "/_next/static",
    "/_next/static/chunks/app.js",
    "/_next/image",
    "/_next/image/test",
    "/icon.png",
    "/globe.svg",
  ]) {
    assert.equal(
      regex.test(excluded),
      false,
      `Expected middleware matcher to exclude ${excluded}`,
    );
  }

  for (const included of [
    "/",
    "/dashboard",
    "/dashboard/nutrition",
    "/dashboard/plans/123.png",
    "/dashboard/plans/123.ico",
    "/dashboard/sessions/abc.svg",
    "/api/ai/coach.png",
    "/_next/static-evil",
    "/_next/image-evil",
    "/auth/login",
    "/api/ai/suggest",
    "/api/ai/coach",
    "/robots.txt/admin",
    "/robotsXtxt",
    "/swXjs",
  ]) {
    assert.equal(
      regex.test(included),
      true,
      `Expected middleware matcher to include ${included}`,
    );
  }
});
