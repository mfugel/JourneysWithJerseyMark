// Vercel serverless function: the admin page's Visitors tab (2026-12-20).
//
// Reads this site's own Vercel Web Analytics numbers (on since 2026-04-24)
// through Vercel's query API, so Mark sees visitors, top pages, where people
// came from, countries and devices inside admin.html without a Vercel login.
//
// Same lock as repo-file.js: the browser sends the admin key in a POST body,
// it is checked here on every call, and the Vercel key never leaves the server.
//
// Env vars on the journeys-with-jersey-mark Vercel project:
//   JM_ADMIN_KEY            — the admin key (already set for repo-file.js)
//   VERCEL_ANALYTICS_TOKEN  — a Vercel access token scoped to THIS project only
//                             ("Journeys visitors page"), stored as a secret.
// Read only in practice: this function only ever calls the analytics query API.

const PROJECT = "prj_JQl3m9ZoWAH9kSTd5imc9Eej8CBv";
const TEAM = "team_vjTGKNj0naln0qtSvS6l1EPN";
const BASE = "https://api.vercel.com/v1/query/web-analytics/visits";
const ALLOWED_DAYS = [7, 30, 90];
const OWN_SITE = /(^|\.)journeyswithjerseymark\.com$/i;

/** Constant-time compare, same as repo-file.js and verify-pin.js. */
function pinMatches(given, expected) {
  if (typeof given !== "string" || given.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < given.length; i++) {
    mismatch |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return mismatch === 0;
}

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const list = (d) => (Array.isArray(d) ? d : []);

function sourceName(host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  if (!h) return "Direct or app";
  if (/(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(h) || h.startsWith("l.facebook") || h.startsWith("m.facebook")) return "Facebook";
  if (/(^|\.)instagram\.com$/.test(h)) return "Instagram";
  if (/(^|\.)(youtube\.com|youtu\.be)$/.test(h)) return "YouTube";
  if (/(^|\.)google\./.test(h)) return "Google";
  if (/(^|\.)bing\.com$/.test(h)) return "Bing";
  if (/(^|\.)duckduckgo\.com$/.test(h)) return "DuckDuckGo";
  if (/(^|\.)staytonight\.app$/.test(h)) return "StayTonight";
  return h;
}

function pageName(path) {
  const p = String(path || "/").split("?")[0];
  if (p === "/" || p === "/index.html") return "Home";
  if (p.startsWith("/admin") || p.startsWith("/api")) return "";
  return p.replace(/\.html$/, "").replace(/^\//, "");
}

function mergeBy(rows, nameOf) {
  const out = new Map();
  for (const r of rows) {
    const k = nameOf(r.key);
    if (!k) continue;
    const prev = out.get(k) || { name: k, visitors: 0, pageviews: 0 };
    prev.visitors += r.visitors;
    prev.pageviews += r.pageviews;
    out.set(k, prev);
  }
  return [...out.values()].sort((a, b) => b.visitors - a.visitors).slice(0, 12);
}

async function query(token, path, params) {
  const url = new URL(`${BASE}/${path}`);
  url.searchParams.set("projectId", PROJECT);
  url.searchParams.set("teamId", TEAM);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10000),
  });
  if (res.status === 401 || res.status === 403) {
    const e = new Error("Vercel refused the key. It may have expired or been removed.");
    e.status = 502;
    throw e;
  }
  if (!res.ok) throw new Error(`Vercel answered ${res.status}.`);
  const body = await res.json();
  return body && body.data;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

  const expectedKey = process.env.JM_ADMIN_KEY;
  if (!expectedKey || expectedKey.length < 24) {
    return res.status(500).json({ message: "JM_ADMIN_KEY not configured, or shorter than 24 characters" });
  }
  const body = req.body || {};
  if (!pinMatches(body.key || "", expectedKey)) {
    return res.status(401).json({ message: "Not authorised" });
  }

  const token = (process.env.VERCEL_ANALYTICS_TOKEN || "").trim();
  if (!token) {
    return res.status(200).json({ configured: false, message: "Vercel isn't connected yet (VERCEL_ANALYTICS_TOKEN is not set)." });
  }

  const days = ALLOWED_DAYS.includes(Number(body.days)) ? Number(body.days) : 30;
  const now = new Date();
  const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const since = new Date(until.getTime() - days * 86400000);
  const common = { since: since.toISOString(), until: until.toISOString() };

  try {
    const [total, byDay, refs, paths, countries, devices] = await Promise.all([
      query(token, "count", common),
      query(token, "aggregate", { ...common, by: "day", limit: "100" }),
      query(token, "aggregate", { ...common, by: "referrerHostname", limit: "50" }),
      query(token, "aggregate", { ...common, by: "requestPath", limit: "50" }),
      query(token, "aggregate", { ...common, by: "country", limit: "20" }),
      query(token, "aggregate", { ...common, by: "deviceType", limit: "10" }),
    ]);
    const rows = (d, key) => list(d).map((p) => ({ key: String(p[key] ?? ""), visitors: num(p.visitors), pageviews: num(p.pageviews) }));
    const t = total && !Array.isArray(total) ? total : {};
    const DEVICE = { mobile: "Phone", desktop: "Computer", tablet: "Tablet" };
    return res.status(200).json({
      configured: true,
      days,
      totals: { visitors: num(t.visitors), pageviews: num(t.pageviews) },
      byDay: list(byDay).map((p) => ({ day: String(p.timestamp ?? "").slice(0, 10), visitors: num(p.visitors), pageviews: num(p.pageviews) })),
      sources: mergeBy(rows(refs, "referrerHostname").filter((r) => !OWN_SITE.test(r.key)), sourceName),
      pages: mergeBy(rows(paths, "requestPath"), pageName),
      countries: mergeBy(rows(countries, "country"), (k) => k || "Unknown"),
      devices: mergeBy(rows(devices, "deviceType"), (k) => DEVICE[k] || k || "Unknown"),
    });
  } catch (error) {
    return res.status(error.status || 502).json({ configured: true, message: error.message || "Vercel could not be reached." });
  }
}
