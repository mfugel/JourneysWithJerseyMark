// Vercel serverless function. The admin page used to hold a GitHub personal
// access token in the browser (localStorage, key `jm_admin_token`) and call
// api.github.com directly. That put a repository WRITE credential in a page
// served from a public repo, where any XSS, any browser extension with page
// access, and anyone who could reach that browser profile could read it — and
// the token in use had no expiry (Mark, 2026-11-28).
//
// Now the browser holds no credential at all. It sends the admin PIN, this
// function checks it, and the GitHub token lives only in GITHUB_ALBUM_TOKEN
// here on the server.
//
// Two env vars, both on the journeys-with-jersey-mark Vercel project:
//   JM_ADMIN_KEY       — a long random string, at least 24 chars. NOT the
//                        6-digit site PIN: see the note by the check below.
//   GITHUB_ALBUM_TOKEN — fine-grained PAT, ONLY this repo, Contents: read+write
//
// The key is checked on EVERY call, not once at login. A write endpoint that
// trusted a client-side "I logged in earlier" flag would let anyone on the
// internet commit to the repo.

const OWNER = "mfugel";
const REPO = "JourneysWithJerseyMark";
const BRANCH = "main";

// Only these files may be read or written. Without an allowlist this endpoint
// could write .github/workflows/*.yml, and a workflow file is arbitrary code
// execution with whatever secrets the repo holds. Anything the admin page
// cannot already edit does not belong here.
const ALLOWED = new Set([
  "albums.json",
  "videos.json",
  "gear.json",
  "music.json",
  "montage.json",
  "people.json",
  "wall.json",
]);

/** Length-equal check plus per-character OR, so comparison time does not leak
 *  how much of the secret was right. Same approach as verify-pin.js. */
function pinMatches(given, expected) {
  if (typeof given !== "string" || given.length !== expected.length) return false;
  let mismatch = 0;
  for (let i = 0; i < given.length; i++) {
    mismatch |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return mismatch === 0;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ message: "Method not allowed" });
  }

  const expectedKey = process.env.JM_ADMIN_KEY;
  const ghToken = process.env.GITHUB_ALBUM_TOKEN;
  if (!ghToken) return res.status(500).json({ message: "GITHUB_ALBUM_TOKEN not configured" });

  // A long random key, NOT the site's 6-digit PIN. This endpoint is reachable
  // by anyone on the internet and commits to the repository, so the only thing
  // standing in front of it must not be guessable: six digits is a million
  // combinations, which falls in about a day at ten requests a second, and a
  // serverless function has no shared memory to rate-limit with.
  // Generate one with:  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  if (!expectedKey || expectedKey.length < 24) {
    return res.status(500).json({ message: "JM_ADMIN_KEY not configured, or shorter than 24 characters" });
  }

  const body = req.body || {};
  if (!pinMatches(body.key || "", expectedKey)) {
    return res.status(401).json({ message: "Not authorised" });
  }

  const path = String(body.path || "");
  if (!ALLOWED.has(path)) {
    return res.status(403).json({ message: `Not an editable file: ${path}` });
  }

  const method = body.method === "PUT" ? "PUT" : "GET";
  const base = `https://api.github.com/repos/${OWNER}/${REPO}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${ghToken}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "jerseymark-admin",
  };

  try {
    let upstream;
    if (method === "GET") {
      // Cache-bust: the admin re-reads a file to get its current sha before
      // writing, and a stale read means a 409 on the write.
      upstream = await fetch(`${base}?ref=${BRANCH}&_=${Date.now()}`, { headers });
    } else {
      const payload = {
        message: String(body.message || `Update ${path} via admin page`),
        content: String(body.content || ""),
        branch: BRANCH,
      };
      if (body.sha) payload.sha = String(body.sha);
      upstream = await fetch(base, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    }

    // Mirror GitHub's status so the page's existing checks still work -
    // it treats 404 as "file does not exist yet", which is not an error.
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader("Content-Type", "application/json");
    return res.send(text || "{}");
  } catch (err) {
    // Never echo the token or the raw error, which can carry request details.
    return res.status(502).json({ message: "Could not reach GitHub. Try again." });
  }
}
